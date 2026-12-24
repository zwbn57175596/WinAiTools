"""File mailbox shared by the WSL hooks and the Windows overlay.

See docs/superpowers/plans/2026-12-19-session-overlay.md for the file formats.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import os
import secrets
import time
from pathlib import Path
from typing import Callable

APP_STALE_SECONDS = 15
CONFIG = Path(".local/share/winaitools/config.json")


def overlay_root() -> Path | None:
    override = os.environ.get("WINAITOOLS_OVERLAY_DIR")
    if override:
        return Path(override)
    try:
        return Path(json.loads((Path.home() / CONFIG).read_text(encoding="utf-8"))["overlay_dir"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


class Mailbox:
    def __init__(self, root: Path, refresh: float = 2.0):
        self.root = Path(root)
        self.refresh = refresh
        self.events = self.root / "events"
        self.requests = self.root / "requests"
        self.answers = self.root / "answers"
        for folder in (self.events, self.requests, self.answers):
            folder.mkdir(parents=True, exist_ok=True)

    def alive(self) -> bool:
        """Whether the overlay refreshed app.json recently.

        Both timestamps come from the shared folder's own clock: the WSL clock can
        be off by minutes after the computer sleeps.
        """
        probe = self.root / f"probe-{secrets.token_hex(4)}.tmp"
        try:
            beat = (self.root / "app.json").stat().st_mtime
            probe.write_text("x")
            return probe.stat().st_mtime - beat < APP_STALE_SECONDS
        except OSError:
            return False
        finally:
            _remove(probe)

    def _closed(self) -> bool:
        """The overlay was quit on purpose: it removes app.json on the way out."""
        return not (self.root / "app.json").exists()

    def post_event(self, event: dict) -> None:
        name = f"{time.time_ns():019d}-{secrets.token_hex(4)}.json"
        _write(self.events / name, {"v": 1, **event})

    def cancel_replies(self, session: str) -> None:
        for path in self.requests.glob(f"reply-{session}-*.json"):
            _remove(path)

    def cancel_decisions(self, session: str, matches: Callable[[dict], bool]) -> None:
        """Ends the wait of permission and question hooks that the terminal has already dealt with."""
        for kind in ("permission", "question"):
            for path in self.requests.glob(f"{kind}-{session}-*.json"):
                request = _read(path)
                if request and matches(request):
                    _remove(path)

    def ask(self, request: dict, timeout: float, still_wanted: Callable[[], bool], poll: float = 0.1) -> dict | None:
        """Post a request and wait. None means: let the terminal handle it."""
        request_id = f"{request['type']}-{request['session']}-{secrets.token_hex(4)}"
        body = {"v": 1, "id": request_id, **request}
        path = self.requests / f"{request_id}.json"
        answer_path = self.answers / path.name
        deadline = time.monotonic() + timeout
        next_refresh = time.monotonic() + self.refresh
        silent_since = None  # right after the computer wakes up the overlay looks dead for a moment
        _write(path, body)
        try:
            while time.monotonic() < deadline:
                answer = _read(answer_path)
                if answer is not None:
                    return answer if answer.get("id") == request_id else None
                if time.monotonic() >= next_refresh:
                    silent_since = None if self.alive() else silent_since or time.monotonic()
                    if silent_since and (self._closed() or time.monotonic() - silent_since > 5 * self.refresh):
                        return None
                    if not still_wanted() or not _touch(path):
                        return None
                    next_refresh = time.monotonic() + self.refresh
                time.sleep(poll)
            return None
        finally:
            _remove(path)
            _remove(answer_path)


def _write(path: Path, data: dict) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def _remove(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass  # Windows refuses while a virus scanner has it open; the overlay clears stale files


def _touch(path: Path) -> bool:
    """Bump the mtime on the folder's own clock. False if the file is gone; never recreates it."""
    try:
        with open(path, "r+b") as file:
            file.write(b"{")
        return True
    except OSError:
        return False


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None
