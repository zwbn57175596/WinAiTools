"""Reads what Copilot writes down about a session while it runs: session-state/<id>/events.jsonl.

The format is internal to Copilot and may change. Whatever cannot be read is skipped.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import time
from pathlib import Path
from typing import Callable, NamedTuple

from overlay_hook import FILE_VERBS, _text, describe

SETTLES_WITHIN = 1  # seconds; VS Code answers in less than 0.3 if it does not ask the user
QUESTIONS = {"ask_user"}
FILE_TOOLS = {"view": "Read", "create": "Write", "edit": "Edit"}


class News(NamedTuple):
    activity: str = ""  # what the agent does now
    interrupted: bool = False
    failure: str | None = None


class Log:
    def __init__(self, path: Path, start: int = 0, clock: Callable[[], float] = time.monotonic):
        self.path = Path(path)
        self.words = ""  # the main agent's last message, if it has done nothing since
        self.agents = set()  # the subagents that are running
        self._clock = clock
        self._position = start
        self._rest = b""  # the beginning of a line that is still being written
        self._approvals = {}  # request → (since when, text)
        self._questions = {}  # tool call → text

    def follow(self, since: str) -> News:
        """Reads on. Only what the main agent did after `since` is news, because a turn before it may have been written down late."""
        news = News()
        for record in self._read():
            try:
                news = self._take(record, since, news)
            except (AttributeError, KeyError, TypeError):
                continue
        return news

    def waiting(self) -> str:
        """What the user is asked for, or "" if nothing."""
        asked = list(self._questions.values())
        asked += [text for began, text in self._approvals.values() if self._clock() - began >= SETTLES_WITHIN]
        return asked[0] if asked else ""

    def _take(self, record: dict, since: str, news: News) -> News:
        kind, data, agent = record["type"], record.get("data") or {}, record.get("agentId")
        if kind == "permission.requested":
            self._approvals[data["requestId"]] = (self._clock(), _approval(data.get("permissionRequest")))
        elif kind == "permission.completed":
            self._approvals.pop(data["requestId"], None)
        elif kind == "tool.execution_complete":
            self._questions.pop(data["toolCallId"], None)
        elif kind == "tool.execution_start" and data["toolName"] in QUESTIONS:
            self._questions[data["toolCallId"]] = _text(data["arguments"].get("message")) or "有问题要你选"
        elif kind == "subagent.started":
            self.agents.add(agent)
        elif kind in ("subagent.completed", "subagent.failed"):
            self.agents.discard(agent)
        elif kind == "abort":
            self._approvals.clear()
            self._questions.clear()
            self.agents.clear()
        if agent:
            return news
        if kind == "assistant.message":
            self.words = _text(data.get("content"))
        elif kind in ("assistant.turn_start", "tool.execution_start"):
            self.words = ""
        if _text(record.get("timestamp")) < since:
            return news
        if kind == "tool.execution_start" and data["toolName"] not in QUESTIONS:
            return news._replace(activity=_describe(data["toolName"], data.get("arguments")))
        if kind == "abort":
            return news._replace(interrupted=True)
        if kind == "session.error":
            return news._replace(failure=_text(data.get("message")))
        return news

    def _read(self) -> list[dict]:
        try:
            if self.path.stat().st_size < self._position:
                self._position, self._rest = 0, b""  # written anew
            with open(self.path, "rb") as file:
                file.seek(self._position)
                new = file.read()
        except OSError:
            return []
        self._position += len(new)
        *lines, self._rest = (self._rest + new).split(b"\n")
        records = []
        for line in lines:
            try:
                records.append(json.loads(line))
            except ValueError:
                continue
        return records


def _describe(tool: str, arguments) -> str:
    arguments = arguments if isinstance(arguments, dict) else {}
    if tool == "bash":
        return _short(_text(arguments.get("description")) or _text(arguments.get("command")) or tool)
    name = FILE_TOOLS.get(tool, tool)
    return describe(name, {"file_path": arguments.get("path")}) if name in FILE_VERBS else _short(tool)


def _approval(request) -> str:
    request = request if isinstance(request, dict) else {}
    what = next((text for text in map(_text, map(request.get, ("fullCommandText", "intention", "path"))) if text), "")
    return _short(f"等你批准：{what}") if what else "在等你批准"


def _short(text: str) -> str:
    line = text.strip().split("\n")[0]
    return line if len(line) <= 80 else line[:79] + "…"
