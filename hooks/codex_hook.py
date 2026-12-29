"""Codex hook that talks to the overlay.

Usage: codex_hook.py hook, with the hook JSON on stdin; codex_hook.py watch <session> <folder> waits for its end.
Sessions run in a background service that all terminals share, so the processes above a hook say nothing about where
its session is shown. The terminal's own program is found by its working directory instead.
Whatever goes wrong, it prints nothing and exits 0, so the terminal handles the prompt.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, NamedTuple

import processes
from overlay_hook import DECISION_SECONDS, REPLY_POLL, REPLY_SECONDS, describe, detail, place, session_process
from overlay_ipc import Mailbox, overlay_root

LOCKS = Path(".local/share/winaitools/codex")
SOURCE = "Codex"
WATCH_EVERY = 2
QUEUE_SECONDS = 30
NOT_INTERACTIVE = {"exec", "e", "review", "app-server", "exec-server", "mcp-server", "queue", "cloud", "apply"}
TAKES_VALUE = {"-c", "--config", "--enable", "--disable", "--remote", "--remote-auth-token-env", "--env", "-i", "--image", "-m", "--model",
               "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir", "-a", "--ask-for-approval"}
PLAN_QUESTION = "request_user_input"
FAILED = "你在浮窗里的回复没有送到，请到终端里重新发一次"


class Client(NamedTuple):
    pid: int
    started: int | str


def on_hook(payload: dict, box: Mailbox, clients: list[Client], queue: Callable[[str, str], bool]) -> str:
    """What to print. `queue` hands a message to a session as its user and tells whether that worked."""
    if not box.alive():
        return ""
    event, session = payload["hook_event_name"], payload["session_id"]
    message = _message(payload, clients)

    def post(kind: str, **extra) -> None:
        box.post_event({"kind": kind, **message, **extra})

    if event == "SessionStart":
        post("start")
    elif event == "SessionEnd":
        _forget(box, session)
        post("end")
    elif event == "UserPromptSubmit":
        box.cancel_replies(session)
        post("prompt")
    elif event == "Interrupt":
        _forget(box, session)  # the hook that waited was killed and left its request behind
        post("interrupted")
    elif event == "PreToolUse":
        if payload.get("tool_name") != PLAN_QUESTION:
            post("tool", text=describe(payload.get("tool_name", ""), payload.get("tool_input")))
        elif _may_ask(payload.get("transcript_path")):
            post("attention", text=_question(payload), reason="question")
    elif event == "PostToolUse":
        digest = _digest(payload)
        box.cancel_decisions(session, lambda request: request.get("digest") == digest)
        post("settled", digest=digest)
    elif event == "PermissionRequest":
        return _permission(payload, box, message, clients)
    elif event == "Stop":
        _stop(payload, box, message, clients, queue)
    return ""


def _permission(payload: dict, box: Mailbox, message: dict, clients: list[Client]) -> str:
    tool, args = payload["tool_name"], payload.get("tool_input")
    args = dict(args) if isinstance(args, dict) else {}
    if args.pop("sandbox_permissions", None) == "require_escalated":
        args["dangerouslyDisableSandbox"] = True
    answer = box.ask({"type": "permission", **message, "blocking": True, "tool": tool, "detail": detail(tool, args), "digest": _digest(payload)},
                     DECISION_SECONDS, _still_there(clients))
    decision = {"allow": {"behavior": "allow"}, "deny": {"behavior": "deny", "message": "用户在会话浮窗里拒绝了这次操作"}}.get(
        answer.get("action") if answer else None)
    return json.dumps({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": decision}}) if decision else ""


def _stop(payload: dict, box: Mailbox, message: dict, clients: list[Client], queue: Callable[[str, str], bool]) -> None:
    session = payload["session_id"]
    _forget(box, session)
    box.post_event({"kind": "stop", **message, "text": _text(payload.get("last_assistant_message")), "background": False})
    answer = box.ask({"type": "reply", **message}, REPLY_SECONDS, _still_there(clients), REPLY_POLL)
    text = _text(answer.get("text")).strip() if answer and answer.get("action") == "reply" else ""
    if text and not queue(session, text):
        box.post_event({"kind": "attention", **message, "text": FAILED, "reason": "reply"})


def _forget(box: Mailbox, session: str) -> None:
    box.cancel_replies(session)
    box.cancel_decisions(session, lambda request: True)


def _may_ask(transcript) -> bool:
    """Outside Plan mode Codex refuses to ask, but only its own record tells the mode: `permission_mode` stays "default"."""
    try:
        modes = re.findall(r'"collaboration_mode_kind":\s*"(\w+)"', Path(transcript).read_text(encoding="utf-8", errors="replace"))
    except (OSError, TypeError):
        return True
    return not modes or modes[-1] != "default"


def _question(payload: dict) -> str:
    try:
        return _text(payload["tool_input"]["questions"][0]["question"]) or "有问题要你选"
    except (KeyError, IndexError, TypeError):
        return "有问题要你选"


def _digest(payload: dict) -> str:
    """Ties a request to the call that settles it. Of the arguments only the command is the same in both."""
    args = payload.get("tool_input")
    call = json.dumps([payload.get("tool_name"), args.get("command") if isinstance(args, dict) else None], sort_keys=True)
    return hashlib.sha256(call.encode()).hexdigest()[:16]


def _text(value) -> str:
    return value if isinstance(value, str) else ""


def _message(payload: dict, clients: list[Client]) -> dict:
    where = {"tty": None, "app": ""}
    if len(clients) == 1:  # with several in one folder nobody knows which one it is
        where = place(clients[0].pid, processes.environment(clients[0].pid))
    return {"session": payload["session_id"], "agent": _text(payload.get("agent_id")), "cwd": _text(payload.get("cwd")), "source": SOURCE, **where}


def find_clients(folder: str) -> list[Client]:
    """The Codex programs that show a session of this folder in a terminal."""
    found = []
    for pid in processes.named("codex"):
        process = processes.find(pid)
        if process and is_interactive(processes.arguments(pid)) and processes.folder(pid) == folder:
            found.append(Client(pid, process.started))
    return found


def is_interactive(arguments: list[str]) -> bool:
    return _command(arguments) not in NOT_INTERACTIVE


def _command(arguments: list[str]) -> str:
    """The first word that is neither an option nor an option's value: a subcommand, or the start of a prompt."""
    words = iter(arguments[1:])
    for word in words:
        if word in TAKES_VALUE:
            next(words, None)
        elif not word.startswith("-"):
            return word
    return ""


def _running(client: Client) -> bool:
    process = processes.find(client.pid)
    return process is not None and process.started == client.started


def _still_there(clients: list[Client]) -> Callable[[], bool]:
    return lambda: not clients or any(_running(client) for client in clients)


def watch(session: str, folder: str, box: Mailbox, locks: Path) -> None:
    """Codex reports the end of a session only a minute after its terminal is gone."""
    locks.mkdir(parents=True, exist_ok=True)
    path = locks / f"{session}.lock"
    with open(path, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return  # somebody watches it already
        clients = find_clients(folder)
        if not clients:
            return
        while clients:
            while any(_running(client) for client in clients):
                time.sleep(WATCH_EVERY)
            clients = find_clients(folder)  # it may have been resumed
        path.unlink(missing_ok=True)
        if box.alive():
            _forget(box, session)
            box.post_event({"kind": "end", "session": session, "agent": "", "cwd": folder, "source": SOURCE, "tty": None, "app": ""})


def queue_with(program: str) -> Callable[[str, str], bool]:
    def queue(session: str, text: str) -> bool:
        try:
            # "=" keeps a reply that starts with a dash from being taken for an option.
            return subprocess.run([program, "queue", f"--thread={session}", f"--message={text}"], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=QUEUE_SECONDS).returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False
    return queue


def _program() -> str:
    """The very Codex that runs this hook; the hook's PATH may lead to another one or to none."""
    pid = session_process(os.getpid(), processes.find)
    if pid is None:
        return "codex"
    if not processes.MAC:
        return os.readlink(f"/proc/{pid}/exe")
    return processes.program(pid) or "codex"


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    root = overlay_root()
    if root is None:
        return
    try:
        if sys.argv[1] == "watch":
            watch(sys.argv[2], sys.argv[3], Mailbox(root), Path.home() / LOCKS)
            return
        payload = json.loads(sys.stdin.buffer.read())
        if _headless():
            return  # nobody waits at a terminal
        clients = find_clients(_text(payload.get("cwd")))
        if clients and payload["hook_event_name"] in ("SessionStart", "UserPromptSubmit"):
            subprocess.Popen([sys.executable, os.path.abspath(__file__), "watch", payload["session_id"], payload["cwd"]], start_new_session=True,
                             cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        sys.stdout.buffer.write(on_hook(payload, Mailbox(root), clients, queue_with(_program())).encode())
    except Exception:
        pass  # the terminal takes over


def _headless() -> bool:
    """Whether no terminal can show this session: `codex exec` or the like runs the hook, or the Codex of an IDE does.

    An IDE has an app server of its own, and shows nothing while a hook waits. The one that all terminals share
    listens on a socket.
    """
    pid = session_process(os.getpid(), processes.find)
    arguments = processes.arguments(pid) if pid else []
    if _command(arguments) == "app-server":
        return not any("unix:" in word for word in arguments)
    return not is_interactive(arguments)


if __name__ == "__main__":
    main()
