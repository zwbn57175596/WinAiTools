"""Tells the Windows overlay about sessions of Antigravity's CLI (agy) and IDE.

Usage: agy_hook.py <hook|status|title|watch|watch-ide>
  hook    one of agy's hooks, with its JSON on stdin
  status  agy's status line command; shows nothing, but learns the mode and when agy asks for approval
  title   the same, in the place of the window title command
  watch   waits for an agy process to go away and says that its session ended
  watch-ide  the same for an IDE; also notices when it waits for the user (see agy_ide.py)

Only the interactive terminal runs a status line, and only then does a state file exist. Without one
the hooks do nothing, so `agy -p` is never held up. The IDE is told apart by its command line; there
only a question waits for the overlay, because a waiting Stop hook would block what the user types.
Whatever goes wrong, the hooks answer {} and agy asks by itself.
"""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import agy_ide
import agy_rules
from overlay_hook import DECISION_SECONDS, REPLY_POLL, REPLY_SECONDS, _checked_answers, _digest, _proc_entry, _text
from overlay_hook import detail, session_process, terminal
from overlay_ipc import Mailbox, overlay_root

STATES = Path(".local/share/winaitools/agy")
WATCH_EVERY = 2
LOOK_EVERY = 0.5
FILE_VERBS = {"edit_file": "编辑", "write_file": "写入", "read_file": "读取"}
APPROVAL = {"text": "在等你批准", "reason": "permission_prompt"}


class State:
    """What the status line last said about one agy process."""

    def __init__(self, folder: Path, pid: int):
        self.pid = pid
        self.path = Path(folder) / f"{pid}.json"
        self._busy = self.path.with_suffix(".busy")

    def read(self) -> dict | None:
        """None if the status line never ran in this process, or if the process is gone."""
        data = self.last()
        return data if data and data.get("started") == _started(self.pid) else None

    def last(self) -> dict | None:
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def write(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({**data, "started": _started(self.pid)}), encoding="utf-8")
        os.replace(tmp, self.path)

    @property
    def busy(self) -> bool:
        """The agent started working and has not stopped properly yet."""
        return self._busy.exists()

    @busy.setter
    def busy(self, value: bool) -> None:
        if value:
            self._busy.touch()
        else:
            self._busy.unlink(missing_ok=True)

    def clear(self) -> None:
        self.busy = False
        self.path.unlink(missing_ok=True)


def on_hook(payload: dict, box: Mailbox, state: State, gemini: Path) -> dict:
    """What to answer agy. {} decides nothing."""
    known = state.read()
    if known is None:
        return {}
    session = payload["rootConversationId"]
    agent = payload["conversationId"] if payload["conversationId"] != session else ""
    workspace = payload.get("workspacePaths") or [""]
    message = _message(state, session, _text(workspace[0]), agent)
    handler = {"PreInvocation": _invocation, "PreToolUse": _tool, "PostToolUse": _settled, "Stop": _stop}.get(payload["hookEventName"])
    return handler(payload, box, state, known, message, gemini) if handler else {}


def on_ide_hook(payload: dict, box: Mailbox, turns: agy_ide.Turns) -> dict:
    session, conversation, event = payload["rootConversationId"], payload["conversationId"], payload["hookEventName"]
    agent = conversation if conversation != session else ""
    cwd = _text((payload.get("workspacePaths") or [""])[0])
    message = agy_ide.message(session, cwd, agent)
    first = event == "PreInvocation" and payload.get("invocationNum") == 0
    if first:
        transcript = Path(payload["transcriptPath"])
        data = transcript.parents[[parent.name for parent in transcript.parents].index("brain") + 1]
        turns.begin(conversation, session, cwd, data, payload.get("initialNumSteps") or 0)
    elif event == "Stop":
        turns.finish(conversation)
    if not box.alive():
        return {}
    if first and not agent:
        box.post_event({"kind": "prompt", **message})
    elif event == "PreToolUse":
        tool, args = _call(payload)
        if tool == "ask_question":
            return _question(args, box, turns, message)
        box.post_event({"kind": "tool", **message, "text": describe(tool, args)})
    elif event == "PostToolUse":
        box.post_event({"kind": "settled", **message, "digest": _call_digest(payload)})
    elif event == "Stop" and not agent:
        _report_stop(payload, box, message)
    return {}


def _report_stop(payload: dict, box: Mailbox, message: dict) -> bool:
    """Returns whether subagents or background tasks are still running."""
    background = not payload.get("fullyIdle", True)
    if payload.get("terminationReason") == "ERROR":
        box.post_event({"kind": "failure", **message, "text": _text(payload.get("error"))})
    else:
        box.post_event({"kind": "stop", **message, "text": _last_words(payload.get("transcriptPath")), "background": background})
    return background


def _invocation(payload, box, state, known, message, gemini) -> dict:
    if message["agent"]:
        return {}
    state.busy = True
    if payload.get("invocationNum") == 0 and box.alive():
        box.cancel_replies(message["session"])
        box.post_event({"kind": "prompt", **message})
    return {}


def _tool(payload, box, state, known, message, gemini) -> dict:
    if not box.alive():
        return {}
    tool, args = _call(payload)
    if tool == "ask_question":
        return _question(args, box, state, message)
    box.post_event({"kind": "tool", **message, "text": describe(tool, args)})
    try:
        settings = agy_rules.load(gemini, message["cwd"])
    except (OSError, ValueError):
        return {}
    if not agy_rules.will_ask(tool, args, known.get("mode", ""), settings):
        return {}
    answer = _ask(box, state, message, "permission", DECISION_SECONDS, blocking=True,
                  tool="命令行" if tool == "run_command" else tool, detail=_detail(tool, args), digest=_call_digest(payload))
    action = answer.get("action") if answer else None
    if action == "allow":
        return {"decision": "auto_approve"}  # not "allow": this one still respects the user's own rules
    if action == "deny":
        return {"decision": "deny", "reason": "用户在会话浮窗里拒绝了这次操作"}
    return {}


def _question(args, box, process, message) -> dict:
    try:
        questions = [
            {"question": question["question"], "multiSelect": bool(question.get("is_multi_select")),
             "options": [{"label": label} for label in question["options"]]}
            for question in args["questions"]
        ]
    except (KeyError, TypeError):
        return {}
    if not questions or not all(q["options"] and all(isinstance(o["label"], str) for o in q["options"]) for q in questions):
        return {}
    answer = _ask(box, process, message, "question", DECISION_SECONDS, blocking=True, questions=questions)
    answers = _checked_answers(answer, questions)
    if answers is None:
        return {}
    # A hook cannot answer the question itself, but the model reads the reason of a refusal.
    lines = [f"{question} → {chosen}" for question, chosen in answers.items()]
    return {"decision": "deny", "reason": "\n".join(["这不是拒绝：用户已在会话浮窗里回答了这个问题，请按答案继续。", *lines])}


def _settled(payload, box, state, known, message, gemini) -> dict:
    if box.alive():
        box.post_event({"kind": "settled", **message, "digest": _call_digest(payload)})
    return {}


def _stop(payload, box, state, known, message, gemini) -> dict:
    if message["agent"]:
        return {}
    state.busy = False
    if not box.alive():
        return {}
    box.cancel_replies(message["session"])
    if _report_stop(payload, box, message):  # waiting would hold up what the subagents report back
        if known.get("pending"):
            box.post_event({"kind": "attention", **message, **APPROVAL})
        return {}
    answer = _ask(box, state, message, "reply", REPLY_SECONDS, poll=REPLY_POLL)
    text = _text(answer.get("text")).strip() if answer and answer.get("action") == "reply" else ""
    if not text:
        return {}
    state.busy = True
    return {"decision": "continue", "reason": f"用户在会话浮窗里回复：{text}"}


def on_status(payload: dict, box: Mailbox, state: State) -> None:
    """agy runs this whenever its state changes. Reports what the hooks do not get to see."""
    before = state.read() or {}
    idle = payload.get("agent_state") == "idle"
    now = {
        "idle": idle,
        "conversation": _text(payload.get("conversation_id")),
        "mode": _text(payload.get("cycle_mode")),
        "pending": bool(payload.get("tool_confirmation_pending")),
        "queued": bool(payload.get("pending_input_count")),
    }
    state.write(now)
    interrupted = idle and state.busy  # after Esc, or "no" at an approval, agy runs no Stop hook
    if interrupted:
        state.busy = False
    old = before.get("conversation", "")
    changed = {key for key in now if now[key] != before.get(key, type(now[key])())}
    if not (interrupted or changed - {"mode"}) or not box.alive():
        return
    cwd = _text(payload.get("cwd"))
    if "conversation" in changed and old:
        box.cancel_replies(old)
        box.post_event({"kind": "end", **_message(state, old, cwd)})
    if not now["conversation"]:
        return
    message = _message(state, now["conversation"], cwd)
    if "conversation" in changed:
        box.post_event({"kind": "start", **message, "title": _text(payload.get("conversation_title"))})
    if now["queued"]:
        box.cancel_replies(now["conversation"])  # the message typed in the terminal goes out once the Stop hook returns
    if "idle" in changed and idle:  # agy kills a waiting hook on Esc, so its request is still there
        box.cancel_replies(now["conversation"])
        box.cancel_decisions(now["conversation"], lambda request: not request.get("agent"))
    if interrupted:
        box.post_event({"kind": "interrupted", **message})
    if "pending" in changed and now["pending"]:
        box.post_event({"kind": "attention", **message, **APPROVAL})
    elif "pending" in changed and not interrupted:
        if idle:
            running = any(isinstance(agent, dict) and agent.get("status") == "running" for agent in payload.get("subagents") or [])
            box.post_event({"kind": "cleared", **message, "background": running})
        else:
            box.post_event({"kind": "tool", **message, "text": ""})


def watch(state: State, box: Mailbox) -> None:
    """agy has no hook for leaving."""
    while state.read() is not None:
        time.sleep(WATCH_EVERY)
    known = state.last()
    state.clear()
    if known and known["conversation"] and box.alive():
        box.cancel_replies(known["conversation"])
        box.post_event({"kind": "end", **_message(state, known["conversation"], "")})


def watch_ide(turns: agy_ide.Turns, box: Mailbox) -> None:
    lock = turns.lock()
    if not lock:
        return
    started = _started(turns.pid)
    watcher = agy_ide.Watcher(turns, box)
    while started is not None and _started(turns.pid) == started:
        try:
            running = watcher.look()
        except OSError:
            running = True  # the Windows drive can be busy for a moment
        time.sleep(LOOK_EVERY if running else WATCH_EVERY)
    watcher.end()


def describe(tool: str, args: dict) -> str:
    """What the tool call does, in one short line."""
    line = tool
    if tool == "run_command":
        line = _text(args.get("toolSummary")) or _text(args.get("CommandLine")) or tool
    elif tool in FILE_VERBS:
        line = f"{FILE_VERBS[tool]} {Path(_text(args.get('Path'))).name}".strip()
    line = line.strip().split("\n")[0]
    return line if len(line) <= 80 else line[:79] + "…"


def _detail(tool: str, args: dict) -> str:
    if tool != "run_command":
        return detail(tool, args)
    rest = dict(args)
    return detail("Bash", {"command": rest.pop("CommandLine"), "dangerouslyDisableSandbox": rest.pop("BypassSandbox", False), **rest})


def _last_words(path) -> str:
    """The agent's last message. The transcript is one JSON object per line and may still be growing."""
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except (OSError, TypeError, ValueError):
        return ""
    for line in reversed(lines):
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict) and entry.get("type") == "PLANNER_RESPONSE" and _text(entry.get("content")).strip():
            return _text(entry["content"])
    return ""


def _call(payload: dict) -> tuple[str, dict]:
    call = payload["toolCall"]
    return call["name"], call.get("args") or {}


def _call_digest(payload: dict) -> str:
    tool, args = _call(payload)
    return _digest({"tool_name": tool, "tool_input": args})


def _message(state: State, session: str, cwd: str, agent: str = "") -> dict:
    return {"session": session, "agent": agent, "cwd": cwd, "source": "agy", "tty": terminal(state.pid, os.environ)}


def _ask(box: Mailbox, process: State | agy_ide.Turns, message: dict, kind: str, timeout: float, poll: float = 0.1, **extra) -> dict | None:
    return box.ask({"type": kind, **message, **extra}, timeout, lambda: _started(process.pid) is not None, poll)


def _started(pid: int) -> int | None:
    """When a process began. Together with the pid this names it for good; pids are used again."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    fields = stat[stat.rindex(")") + 2:].split()
    return None if fields[0] == "Z" else int(fields[19])


def _start_watching(pid: int, mode: str = "watch") -> None:
    subprocess.Popen([sys.executable, os.path.abspath(__file__), mode, str(pid)], start_new_session=True, cwd="/",
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # agy ends a waiting hook this way
    mode = sys.argv[1]
    states = Path.home() / STATES
    root = overlay_root()
    if mode == "watch":
        watch(State(states, int(sys.argv[2])), Mailbox(root))
        return
    if mode == "watch-ide":
        watch_ide(agy_ide.Turns(states, int(sys.argv[2])), Mailbox(root))
        return
    output = "{}" if mode == "hook" else ""
    try:
        payload = json.loads(sys.stdin.buffer.read())
        if mode == "title":
            output = Path(_text(payload.get("cwd"))).name
        pid = session_process(os.getpid(), _proc_entry)
        if root is not None and pid is not None:
            state = State(states, pid)
            if mode == "hook" and agy_ide.is_ide(pid):
                if payload["hookEventName"] == "PreInvocation":
                    _start_watching(pid, "watch-ide")  # leaves at once if there is one already
                output = json.dumps(on_ide_hook(payload, Mailbox(root), agy_ide.Turns(states, pid)))
            elif mode == "hook":
                output = json.dumps(on_hook(payload, Mailbox(root), state, Path.home() / ".gemini"))
            else:
                first = state.read() is None
                on_status(payload, Mailbox(root), state)
                if first:
                    _start_watching(pid)
    except Exception:
        pass  # the terminal takes over
    sys.stdout.buffer.write(output.encode())


if __name__ == "__main__":
    main()
