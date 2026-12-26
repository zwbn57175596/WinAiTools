"""Tells the overlay about Copilot's sessions in VS Code.

Usage: copilot_hook.py hook         one of Copilot's hooks, with its JSON on stdin
       copilot_hook.py question     the hook before Copilot asks the user something, with its JSON on stdin
       copilot_hook.py watch <pid>  follows the sessions of one VS Code until it is closed

The hooks report that a turn begins and ends, and never wait, except for the answer to a question: VS Code shows that
one only after the hook. The overlay lets go of it as soon as VS Code is in front. Everything else comes from Copilot's own record of
the session (see copilot_log.py): a hook cannot tell an approval that the user has to give from one that VS Code
gives by itself. VS Code restarts Copilot's process many times a day and puts idle sessions away, so a session
only ends with VS Code itself. Whatever goes wrong, the hooks print nothing and exit 0.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import os
import signal
import sys
import time
from pathlib import Path
from typing import Callable

import agy_ide
import processes
from agy_hook import _start_watching, _started
from copilot_log import Log
from overlay_hook import DECISION_SECONDS, _checked_answers, _text, place, session_process
from overlay_ipc import Mailbox, overlay_root

SOURCE = "Copilot"
STATES = Path(".local/share/winaitools/copilot")
LOOK_EVERY = 0.5
REST_EVERY = 2
PATIENCE = 1  # seconds for the last message to be written down


def message(session: str, cwd: str) -> dict:
    return {"session": session, "agent": "", "cwd": cwd, "source": SOURCE, **place(None, os.environ)}


class Turns(agy_ide.Turns):
    """What the hooks tell the watcher: one file per session of one VS Code process."""

    def start(self, session: str, cwd: str, log: Path, since: str, runtime: int) -> None:
        turn = self.all().get(session)
        if turn and (turn["running"] or turn["background"]):
            first = turn["first"]  # something from before may still be waiting for the user
        else:
            first = log.stat().st_size if log.exists() else 0
        self._write(session, {"session": session, "cwd": cwd, "log": str(log), "first": first, "since": since,
                              "runtime": [runtime, _started(runtime)], "running": True, "background": False})

    def stop(self, session: str, background: bool = False) -> None:
        turn = self.all().get(session)
        if turn:
            self._write(session, {**turn, "running": False, "background": background})


def on_hook(payload: dict, box: Mailbox, turns: Turns, copilot: Path, runtime: int) -> None:
    if payload.get("agent_id"):
        return  # a subagent's; the main session speaks for it
    session, cwd = payload["session_id"], _text(payload.get("cwd"))
    if payload["hook_event_name"] == "UserPromptSubmit":
        turns.start(session, cwd, copilot / "session-state" / session / "events.jsonl", _text(payload.get("timestamp")), runtime)
        if box.alive():
            box.post_event({"kind": "prompt", **message(session, cwd)})
    elif payload["hook_event_name"] == "Stop":
        turn = turns.all().get(session)
        log = _finished_log(turn) if turn else None
        background = bool(log and log.agents)
        turns.stop(session, background)
        if box.alive():
            box.post_event({"kind": "stop", **message(session, cwd), "text": log.words if log else "", "background": background})


def on_question(payload: dict, box: Mailbox, turns: Turns) -> dict | None:
    """What the hook prints, or None to let VS Code ask."""
    session = payload["session_id"]
    turn = turns.all().get(session)
    if payload["tool_name"] != "AskUserQuestion" or payload.get("agent_id") or not turn or not turn["running"] or not box.alive():
        return None
    fields = _fields(payload["tool_input"])
    if not fields:
        return None
    pid, started = turn["runtime"]

    def still_wanted() -> bool:
        return bool((turns.all().get(session) or {}).get("running")) and _started(pid) == started

    questions = [question for _, question, _ in fields]
    request = {"type": "question", **message(session, _text(payload.get("cwd"))), "blocking": True, "questions": questions}
    answer = box.ask(request, DECISION_SECONDS, still_wanted)
    if _checked_answers(answer, questions) is None:
        return None
    lines = [_answer(name, question["multiSelect"], values, answer["answers"][question["question"]]) for name, question, values in fields]
    # A hook cannot answer the question itself, but the model reads the reason of a refusal.
    reason = "\n".join(["这不是拒绝：用户已在会话浮窗里回答了这个问题，请按答案继续。", *lines])
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}


def _fields(asked: dict) -> list[tuple[str, dict, dict]]:
    """Each field of the form as (name, question for the overlay, label → value). Empty if it takes more than choosing."""
    try:
        properties = list(asked["requestedSchema"]["properties"].items())
        fields = [_field(name, field, asked["message"] if i == 0 else "", len(properties) == 1) for i, (name, field) in enumerate(properties)]
    except (AttributeError, KeyError, TypeError, ValueError):
        return []
    texts = {question["question"] for _, question, _ in fields}
    return fields if len(texts) == len(fields) else []  # the overlay tells the answers apart by the question


def _field(name: str, field: dict, message: str, alone: bool) -> tuple[str, dict, dict]:
    many = field["type"] == "array"
    choices = field["items"] if many else field
    if field["type"] == "boolean":
        values, labels = [True, False], ["是", "否"]
    elif "enum" in choices:
        values = choices["enum"]
        labels = choices.get("enumNames") or values
    else:
        titled = choices.get("oneOf") or choices["anyOf"]
        values, labels = [choice["const"] for choice in titled], [choice["title"] for choice in titled]
    if not labels or len(labels) != len(values) or len(set(labels)) != len(labels) or not all(isinstance(label, str) and label for label in labels):
        raise ValueError("not a list to choose from")
    preset = field.get("default")
    preset = preset if isinstance(preset, list) else [preset]
    options = [{"label": label, **({"description": "默认"} if value in preset else {})} for label, value in zip(labels, values)]
    title = "" if alone and message else _text(field.get("title")) or name
    text = "\n".join(part for part in (_text(message), title, _text(field.get("description"))) if part)
    return name, {"question": text, "multiSelect": many, "options": options}, dict(zip(labels, values))


def _answer(name: str, many: bool, values: dict, labels: list[str]) -> str:
    chosen = [values[label] for label in labels]
    shown = "" if chosen == labels else f"（{'、'.join(labels)}）"
    return f"{name} = {json.dumps(chosen if many else chosen[0], ensure_ascii=False)}{shown}"


def _finished_log(turn: dict) -> Log:
    log = Log(turn["log"], turn["first"])
    patience = time.monotonic() + PATIENCE
    log.follow("")
    while not log.words and time.monotonic() < patience:
        time.sleep(0.05)
        log.follow("")
    return log


class Watcher:
    def __init__(self, turns: Turns, box: Mailbox, clock: Callable[[], float] = time.monotonic):
        self.turns = turns
        self.box = box
        self._clock = clock
        self._logs = {}  # (session, where its turn begins) → Log
        self._shown = {}  # session → the alert that the overlay shows for it, and the state of the turn then

    def look(self) -> bool:
        """Reports what changed. Returns whether anything is running."""
        turns = {session: turn for session, turn in self.turns.all().items() if turn["running"] or turn["background"]}
        self._logs = {(session, turn["first"]): self._logs.get((session, turn["first"])) or Log(turn["log"], turn["first"], self._clock)
                      for session, turn in turns.items()}
        self._shown = {session: shown for session, shown in self._shown.items() if session in turns}
        for session, turn in turns.items():
            self._follow(session, turn, self._logs[session, turn["first"]])
        return bool(turns)

    def _follow(self, session: str, turn: dict, log: Log) -> None:
        news = log.follow(turn["since"])
        pid, started = turn["runtime"]
        gone = _started(pid) != started
        if self.turns.all().get(session) != turn:
            return  # a hook was faster
        if news.interrupted or gone:
            self._finish(session, turn, "interrupted")
        elif news.failure is not None:
            self._finish(session, turn, "failure", text=news.failure)
        elif turn["background"] and not log.agents:
            self._finish(session, turn, "stop", text="")
        else:
            self._show(session, turn, log.waiting(), news.activity)

    def _finish(self, session: str, turn: dict, kind: str, **extra) -> None:
        self.turns.stop(session)
        self._post(kind, turn, **extra)

    def _show(self, session: str, turn: dict, waiting: str, activity: str) -> None:
        shown = self._shown.get(session)
        wanted = (waiting, turn["since"], turn["running"]) if waiting else None
        if waiting and wanted != shown:
            # A new message and the end of the main turn take the alert away in the overlay, so it is sent again.
            if self._post("attention", turn, text=waiting, reason="permission_prompt"):
                self._shown[session] = wanted
        elif not waiting and shown:
            settled = self._post("tool", turn, text=activity) if turn["running"] else self._post("cleared", turn, background=True)
            if settled:
                del self._shown[session]
        elif not waiting and activity:
            self._post("tool", turn, text=activity)

    def _post(self, kind: str, turn: dict, **extra) -> bool:
        if not self.box.alive():
            return False
        self.box.post_event({"kind": kind, **message(turn["session"], turn["cwd"]), **extra})
        return True

    def end(self) -> None:
        """VS Code is gone, and with it all its sessions."""
        turns = self.turns.all()
        self.turns.clear()
        for turn in turns.values():
            self._post("end", turn)


def watch(turns: Turns, box: Mailbox) -> None:
    lock = turns.lock()
    if not lock:
        return
    started = _started(turns.pid)
    watcher = Watcher(turns, box)
    while started is not None and _started(turns.pid) == started:
        try:
            running = watcher.look()
        except OSError:
            running = True  # the Windows drive can be busy for a moment
        time.sleep(LOOK_EVERY if running else REST_EVERY)
    watcher.end()


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    states = Path.home() / STATES
    root = overlay_root()
    if sys.argv[1] == "watch":
        watch(Turns(states, int(sys.argv[2])), Mailbox(root))
        return
    try:
        payload = json.loads(sys.stdin.buffer.read())
        runtime = session_process(os.getpid(), processes.find)
        # Copilot's command line reads the same hooks. Only what VS Code starts runs without a terminal of its own.
        if root is None or runtime is None or "--headless" not in processes.arguments(runtime):
            return
        host = processes.find(runtime).parent
        if sys.argv[1] == "question":
            output = on_question(payload, Mailbox(root), Turns(states, host))
            if output:
                sys.stdout.buffer.write(json.dumps(output).encode())
            return
        copilot = Path(os.environ.get("COPILOT_HOME") or Path.home() / ".copilot")
        on_hook(payload, Mailbox(root), Turns(states, host), copilot, runtime)
        if payload["hook_event_name"] == "UserPromptSubmit":
            _start_watching(host, script=__file__)  # leaves at once if there is one already
    except Exception:
        pass  # only the alert is lost


if __name__ == "__main__":
    main()
