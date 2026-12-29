"""Claude Code hook that talks to the Windows overlay.

Usage: overlay_hook.py <event|question|permission|stop>, with the hook JSON on stdin.
       overlay_hook.py watch, started by the hooks, notices when sessions are gone (see session_watch.py).
Whatever goes wrong, it prints nothing and exits 0, so the terminal handles the prompt.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import hashlib
import json
import os
import signal
import sys
from pathlib import Path
from typing import Callable, Mapping

import processes
import session_watch
from overlay_ipc import Mailbox, overlay_root

DECISION_SECONDS = 7200
REPLY_SECONDS = 43200
TEXT_LIMIT = 100_000  # whole messages: cutting one inside a code block would hide the question after it
REPLY_POLL = 0.5
NOTHING = (0, "", "")
SHELLS = {"sh", "bash", "dash", "zsh"}

EVENT_KINDS = {
    "SessionStart": "start",
    "SessionEnd": "end",
    "UserPromptSubmit": "prompt",
    "PreToolUse": "tool",
    "PostToolUse": "settled",
    "PostToolUseFailure": "settled",
    "Interrupt": "interrupted",
    "StopFailure": "failure",
    "Notification": "attention",
}
ENDS_WAIT = {"prompt", "end", "interrupted"}
NEEDS_USER = {"permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"}
FILE_VERBS = {"Edit": "编辑", "NotebookEdit": "编辑", "Write": "写入", "Read": "读取"}

Result = tuple[int, str, str]


def run(mode: str, payload: dict, box: Mailbox) -> Result:
    if not box.alive():
        return NOTHING
    return {"event": _event, "question": _question, "permission": _permission, "stop": _stop}[mode](payload, box)


def _event(payload: dict, box: Mailbox) -> Result:
    kind = EVENT_KINDS.get(payload.get("hook_event_name"))
    if kind is None:
        return NOTHING
    if kind == "tool" and payload.get("tool_name") == "AskUserQuestion":
        return NOTHING  # the question hook reports it; "working" would wipe its alert
    session = payload["session_id"]
    extra = {}
    if kind == "attention":
        reason = payload.get("notification_type")
        if reason not in NEEDS_USER:
            return NOTHING
        extra = {"text": _text(payload.get("message")), "reason": reason}
    elif kind == "tool":
        extra = {"text": describe(payload.get("tool_name", ""), payload.get("tool_input"))}
    elif kind == "settled":
        digest = _digest(payload)
        extra = {"digest": digest}
        box.cancel_decisions(session, lambda request: request.get("digest") == digest)
    elif kind == "failure":
        extra = {"text": _text(payload.get("last_assistant_message"))}
    if kind in ENDS_WAIT:
        box.cancel_replies(session)
    if kind == "end":
        box.cancel_decisions(session, lambda request: True)
    _post(box, payload, kind, **extra)
    return NOTHING


def _question(payload: dict, box: Mailbox) -> Result:
    tool_input = payload["tool_input"]
    answer = _ask(box, payload, "question", DECISION_SECONDS, questions=tool_input["questions"])
    answers = _checked_answers(answer, tool_input["questions"])
    if answers is None:
        return NOTHING
    return _output(
        hookEventName="PreToolUse",
        permissionDecision="allow",
        updatedInput={**tool_input, "answers": answers},
    )


def _checked_answers(answer: dict | None, questions: list) -> dict | None:
    """The answers in the shape Claude Code expects, or None unless every question is answered from its own options."""
    if not answer or answer.get("action") != "answer" or not isinstance(answer.get("answers"), dict):
        return None
    result = {}
    for question in questions:
        chosen = answer["answers"].get(question["question"])
        labels = [option["label"] for option in question["options"]]
        if not isinstance(chosen, list) or not chosen or any(label not in labels for label in chosen):
            return None
        if len(chosen) > 1 and not question.get("multiSelect"):
            return None
        result[question["question"]] = ", ".join(chosen)
    return result


def _permission(payload: dict, box: Mailbox) -> Result:
    tool = payload["tool_name"]
    if tool == "AskUserQuestion":  # the question hook owns these
        return NOTHING
    if tool == "ExitPlanMode":
        _post(box, payload, "attention", text="计划写好了，等你确认", reason="plan")
        return NOTHING
    everything = detail(tool, payload.get("tool_input"))
    if payload.get("permission_mode") == "auto" and "permission_suggestions" not in payload:
        # Claude Code shows this prompt only after the hook, and shows it even if the hook allows the call.
        what = everything if tool == "Bash" else f"{tool} {everything}"
        _post(box, payload, "attention", text=f"到终端批准：{what}", reason="permission_prompt", digest=_digest(payload))
        return NOTHING
    answer = _ask(box, payload, "permission", DECISION_SECONDS, tool=tool, detail=everything, digest=_digest(payload))
    action = answer.get("action") if answer else None
    if action == "allow":
        decision = {"behavior": "allow"}
    elif action == "deny":
        decision = {"behavior": "deny", "message": "用户在会话浮窗里拒绝了这次操作"}
    else:
        return NOTHING
    return _output(hookEventName="PermissionRequest", decision=decision)


def _stop(payload: dict, box: Mailbox) -> Result:
    box.cancel_replies(payload["session_id"])
    box.cancel_decisions(payload["session_id"], lambda request: not request.get("agent"))
    _post(box, payload, "stop", text=_text(payload.get("last_assistant_message")),
          background=bool(payload.get("background_tasks")))
    answer = _ask(box, payload, "reply", REPLY_SECONDS, poll=REPLY_POLL)
    if not answer or answer.get("action") != "reply":
        return NOTHING
    text = _text(answer.get("text")).strip()
    return (2, "", f"用户在会话浮窗里回复：{text}") if text else NOTHING


def describe(tool: str, tool_input: dict | None) -> str:
    """What the tool call does, in one short line."""
    tool_input = tool_input if isinstance(tool_input, dict) else {}
    line = tool
    if tool == "Bash":
        line = _text(tool_input.get("description")) or _text(tool_input.get("command")) or tool
    elif tool in FILE_VERBS:
        line = f"{FILE_VERBS[tool]} {Path(_text(tool_input.get('file_path'))).name}".strip()
    line = line.strip().split("\n")[0]
    return line if len(line) <= 80 else line[:79] + "…"


def detail(tool: str, tool_input: dict | None) -> str:
    """Everything the user needs to see before approving. Never shortened."""
    tool_input = tool_input if isinstance(tool_input, dict) else {}
    rest = dict(tool_input)
    lines = []
    if rest.pop("dangerouslyDisableSandbox", False):
        lines.append("⚠ 不在沙盒里运行")
    if tool == "Bash" and isinstance(rest.get("command"), str):
        lines.append(rest.pop("command"))
    lines += [
        f"{key}: {value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)}"
        for key, value in rest.items()
    ]
    return "\n".join(lines)


def _digest(payload: dict) -> str:
    """Ties a permission request to the tool call that settles it; requests carry no tool_use_id."""
    call = json.dumps([payload.get("tool_name"), payload.get("tool_input")], sort_keys=True)
    return hashlib.sha256(call.encode()).hexdigest()[:16]


def _text(value) -> str:
    return value[-TEXT_LIMIT:] if isinstance(value, str) else ""


def _common(payload: dict) -> dict:
    where = place(session_process(os.getpid(), processes.find), os.environ)
    return {"session": payload["session_id"], "cwd": _text(payload.get("cwd")), "agent": _text(payload.get("agent_id")), **where}


def _post(box: Mailbox, payload: dict, kind: str, **extra) -> None:
    box.post_event({"kind": kind, **_common(payload), "title": _text(payload.get("session_title")), **extra})


def _ask(box: Mailbox, payload: dict, kind: str, timeout: float, poll: float = 0.1, **extra) -> dict | None:
    return box.ask({"type": kind, **_common(payload), **extra}, timeout, _session_watch(), poll)


def _output(**specific) -> Result:
    return 0, json.dumps({"hookSpecificOutput": specific}), ""


def session_process(pid: int, lookup: Callable) -> int | None:
    """The Claude Code process above this hook: the first ancestor that is not a shell."""
    entry = lookup(pid)
    while entry:
        pid = entry[1]
        entry = lookup(pid)
        if entry and entry[0] not in SHELLS:
            return pid
    return None


def place(pid: int | None, environ: Mapping[str, str]) -> dict:
    """Where the overlay can find a session: its terminal's number and, on macOS, the program that shows it."""
    # Everything a Mac program starts inherits its identifier, but tmux may have been started by another one.
    app = environ.get("__CFBundleIdentifier", "") if processes.MAC and "TMUX" not in environ else ""
    return {"tty": terminal(pid, environ), "app": app}


def terminal(pid: int | None, environ: Mapping[str, str]) -> int | None:
    """The number of the terminal a process runs in, if the overlay can find the tab that shows it."""
    if pid is None or "TMUX" in environ or not (processes.MAC or "WT_SESSION" in environ):
        return None
    process = processes.find(pid)
    return process.terminal if process else None


def _register(payload: dict) -> None:
    """Keeps track of which process shows the session, for session_watch.py."""
    pid = session_process(os.getpid(), processes.find)
    if pid is None:
        return
    register = session_watch.Register(Path.home() / session_watch.STATES)
    session, title = payload["session_id"], _text(payload.get("session_title"))
    if payload.get("hook_event_name") == "SessionEnd":
        register.forget(pid, session)
        return
    known = register.get(pid)
    if not known or known["session"] != session or title not in ("", known.get("title")):
        register.note(pid, {"session": session, "cwd": _text(payload.get("cwd")), "title": title, **place(pid, os.environ)})
    if not register.watched():
        session_watch.start(Path(os.path.abspath(__file__)))


def _session_watch() -> Callable[[], bool]:
    pid = session_process(os.getpid(), processes.find)
    return lambda: pid is None or processes.find(pid) is not None


def main() -> int:
    # Claude Code ends a pending hook with SIGTERM when the user answers "no" in the terminal.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        if os.environ.get("CLAUDE_CODE_ENTRYPOINT", "").startswith("sdk"):
            return 0  # headless runs have nobody waiting at a terminal
        root = overlay_root()
        if root is None:
            return 0
        if sys.argv[1] == "watch":
            session_watch.watch(session_watch.Register(Path.home() / session_watch.STATES), Mailbox(root), Path(os.path.abspath(__file__)))
            return 0
        payload = json.loads(sys.stdin.buffer.read())
        try:
            _register(payload)
        except Exception:
            pass  # the list may be less accurate, but the hook still does its work
        code, out, err = run(sys.argv[1], payload, Mailbox(root))
        sys.stdout.buffer.write(out.encode())
        sys.stdout.flush()
        sys.stderr.buffer.write(err.encode())
        sys.stderr.flush()
        return code
    except Exception:
        return 0


if __name__ == "__main__":
    sys.exit(main())
