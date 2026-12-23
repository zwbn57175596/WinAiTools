"""Watches the conversations of an Antigravity IDE, whose agent is `agy --hub`, on Windows inside WSL.

The hooks do not tell when the IDE waits for the user or when a turn is interrupted. Antigravity's own
databases do. They are opened read-only, and their format may change: whatever cannot be read only
costs the alert.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import fcntl
import json
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path

import processes
from overlay_hook import place
from overlay_ipc import Mailbox

SOURCE = "IDE"
STEP_WAITS = 9
RUNNING, IDLE = "CASCADE_RUN_STATUS_RUNNING", "CASCADE_RUN_STATUS_IDLE"
WAITS = {"text": "在等你处理", "reason": "permission_prompt"}


def is_ide(pid: int) -> bool:
    return "--hub" in processes.arguments(pid)


def message(session: str, cwd: str, agent: str = "") -> dict:
    return {"session": session, "agent": agent, "cwd": cwd, "source": SOURCE, **place(None, os.environ)}


class Turns:
    """What the hooks tell the watcher: one file per conversation of one IDE process."""

    def __init__(self, folder: Path, pid: int):
        self.pid = pid
        self.folder = Path(folder) / f"ide-{pid}"

    def begin(self, conversation: str, session: str, cwd: str, data: Path, first: int) -> None:
        self._write(conversation, {"session": session, "cwd": cwd, "data": str(data), "first": first, "running": True})

    def finish(self, conversation: str) -> None:
        turn = self.all().get(conversation)
        if turn:
            self._write(conversation, {**turn, "running": False})

    def all(self) -> dict[str, dict]:
        turns = {}
        for path in sorted(self.folder.glob("*.json")):
            try:
                turns[path.stem] = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
        return turns

    def lock(self):
        """An open file while this process is the only watcher, else None."""
        self.folder.mkdir(parents=True, exist_ok=True)
        file = open(self.folder / "lock", "w")
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            file.close()
            return None
        return file

    def clear(self) -> None:
        for path in self.folder.glob("*"):
            path.unlink(missing_ok=True)
        if self.folder.is_dir():
            self.folder.rmdir()

    def _write(self, conversation: str, turn: dict) -> None:
        if not re.fullmatch(r"[\w-]+", conversation):
            raise ValueError("not a conversation id")
        self.folder.mkdir(parents=True, exist_ok=True)
        tmp = self.folder / f"{conversation}.tmp"
        tmp.write_text(json.dumps(turn), encoding="utf-8")
        os.replace(tmp, self.folder / f"{conversation}.json")


class Watcher:
    def __init__(self, turns: Turns, box: Mailbox):
        self.turns = turns
        self.box = box
        self._waiting = set()  # sessions with an alert
        self._ran = set()  # (conversation, first step) of turns the database called running

    def look(self) -> bool:
        """Reports what changed. Returns whether anything is running."""
        turns = self.turns.all()
        running = {name: turn for name, turn in turns.items() if turn["running"]}
        waiting = {turn["session"] for name, turn in running.items() if _waits(name, turn)}
        for session in waiting ^ self._waiting:
            if not self.box.alive():
                break  # tried again next time
            main = running.get(session)
            cwd = turns.get(session, {}).get("cwd", "")
            if session in waiting:
                self.box.post_event({"kind": "attention", **message(session, cwd), **WAITS})
                self._waiting.add(session)
                continue
            self._waiting.discard(session)
            if main:
                self.box.post_event({"kind": "tool", **message(session, cwd), "text": ""})
            elif session in turns:
                background = any(turn["session"] == session for turn in running.values())
                self.box.post_event({"kind": "cleared", **message(session, cwd), "background": background})
        for name, turn in running.items():
            self._check_interrupted(name, turn)
        return bool(running)

    def _check_interrupted(self, name: str, turn: dict) -> None:
        status = _run_status(name, turn)
        key = (name, turn["first"])
        if status == RUNNING:
            self._ran.add(key)
        if status != IDLE or key not in self._ran:  # at first it may still say what the last turn left behind
            return
        self._ran.discard(key)
        if not self.turns.all().get(name, {}).get("running"):
            return  # the Stop hook was faster
        self.turns.finish(name)
        if name == turn["session"] and self.box.alive():
            self.box.cancel_decisions(name, lambda request: not request.get("agent"))
            self.box.post_event({"kind": "interrupted", **message(name, turn["cwd"])})

    def end(self) -> None:
        """The IDE is gone, and with it all its sessions."""
        sessions = {turn["session"] for turn in self.turns.all().values()}
        self.turns.clear()
        if self.box.alive():
            for session in sorted(sessions):
                self.box.post_event({"kind": "end", **message(session, "")})


def _waits(conversation: str, turn: dict) -> bool:
    path = Path(turn["data"]) / "conversations" / f"{conversation}.db"
    return bool(_query(path, "select 1 from steps where status = ? and idx >= ? limit 1", STEP_WAITS, turn["first"]))


def _run_status(conversation: str, turn: dict) -> str:
    path = Path(turn["data"]) / "conversation_summaries.db"
    rows = _query(path, "select status from conversation_summaries where conversation_id = ?", conversation)
    return rows[0][0] if rows else ""


def _query(path: Path, sql: str, *values) -> list:
    try:
        with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=0.2)) as db:
            return db.execute(sql, values).fetchall()
    except sqlite3.Error:
        return []
