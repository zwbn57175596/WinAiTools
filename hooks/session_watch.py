"""Notices when a Claude Code session is gone, whatever it was doing.

The hooks register each Claude Code process with the session it shows. A single detached process, started by the hooks
as `overlay_hook.py watch`, looks at all of them: it reports the end of a session whose process died, and says once a
minute that the others are alive. The overlay removes a session that it no longer hears of.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import fcntl
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

import processes
from overlay_ipc import Mailbox

STATES = Path(".local/share/winaitools/claude")
LOOK_EVERY = 3
ALIVE_EVERY = 60
PATIENCE = 1  # seconds to get the lock: a hook takes it for a moment to see whether somebody watches


class Register:
    """One file per Claude Code process: <pid>.json."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)

    def get(self, pid: int) -> dict | None:
        try:
            entry = json.loads(self._path(pid).read_text(encoding="utf-8"))
            return entry if entry["session"] and entry["started"] else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def all(self) -> dict[int, dict]:
        found = {int(path.stem): self.get(int(path.stem)) for path in self.folder.glob("*.json") if path.stem.isdigit()}
        return {pid: entry for pid, entry in found.items() if entry}

    def note(self, pid: int, entry: dict) -> None:
        """`entry` holds the session and what the overlay has to know to show it."""
        process = processes.find(pid)
        if process is None:
            return
        self.folder.mkdir(parents=True, exist_ok=True)
        tmp = self.folder / f"{pid}-{os.getpid()}.tmp"  # hooks of one session may run at the same time
        tmp.write_text(json.dumps({**entry, "started": process.started}), encoding="utf-8")
        os.replace(tmp, self._path(pid))

    def forget(self, pid: int, session: str) -> None:
        entry = self.get(pid)
        if entry and entry["session"] == session:
            self._path(pid).unlink(missing_ok=True)

    def lock(self, patience: float = 0):
        """An open file for as long as nobody else should watch, or None if somebody does."""
        self.folder.mkdir(parents=True, exist_ok=True)
        file = open(self.folder / "lock", "w")
        deadline = time.monotonic() + patience
        while True:
            try:
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return file
            except OSError:
                if time.monotonic() >= deadline:
                    file.close()
                    return None
                time.sleep(0.05)

    def watched(self) -> bool:
        lock = self.lock()
        if lock:
            lock.close()
        return lock is None

    def _path(self, pid: int) -> Path:
        return self.folder / f"{pid}.json"


class Watcher:
    def __init__(self, register: Register, box: Mailbox, clock: Callable[[], float] = time.monotonic):
        self.register = register
        self.box = box
        self._clock = clock
        self._told = None  # when the overlay last heard that the sessions are alive

    def look(self) -> bool:
        """Reports what changed. Returns whether there is still something to watch."""
        entries = self.register.all()
        if not entries:
            return False
        started = processes.started(list(entries))
        if started is None:
            return True  # nobody knows, so nothing is over
        alive = {pid: entry for pid, entry in entries.items() if started.get(pid) == entry["started"]}
        for pid, entry in entries.items():
            if pid in alive:
                continue
            self.register.forget(pid, entry["session"])
            if entry["session"] not in {other["session"] for other in alive.values()}:
                self._end(entry)
        if alive and (self._told is None or self._clock() - self._told >= ALIVE_EVERY):
            self._told = self._clock()
            if self.box.alive():
                for entry in alive.values():
                    self._post("alive", entry)
        return bool(alive)

    def _end(self, entry: dict) -> None:
        self.box.cancel_replies(entry["session"])
        self.box.cancel_decisions(entry["session"], lambda request: True)
        if self.box.alive():
            self._post("end", entry)

    def _post(self, kind: str, entry: dict) -> None:
        self.box.post_event({"kind": kind, "agent": "", **{key: entry.get(key) for key in ("session", "cwd", "title", "tty", "app")}})


def watch(register: Register, box: Mailbox, script: Path) -> None:
    version = _version(script)
    watcher = Watcher(register, box)
    lock = register.lock(PATIENCE)
    while lock:
        try:
            busy = watcher.look()
        except OSError:
            busy = True  # the Windows drive can be busy for a moment
        if not busy:
            lock.close()
            if not register.all():
                return
            lock = register.lock()  # somebody came just before we let go of it
            continue
        time.sleep(LOOK_EVERY)
        now = _version(script)
        if now is None:
            return  # uninstalled
        if now != version:
            os.execv(sys.executable, [sys.executable, str(script), "watch"])  # this lets go of the lock


def start(script: Path) -> None:
    subprocess.Popen([sys.executable, str(script), "watch"], start_new_session=True, cwd="/",
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _version(script: Path) -> list | None:
    """Changes with every installation. None if the hooks are gone."""
    try:
        return [(path.stat().st_mtime_ns, path.stat().st_size) for path in (script, Path(__file__))]
    except OSError:
        return None
