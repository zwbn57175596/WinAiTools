"""Adds or removes the overlay's hooks for Copilot in VS Code. Run it through install.py.

They are in a file of their own, so nobody else's settings are touched.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import shutil
from pathlib import Path

from install import copy_files, files_current, remove_files

COPILOT = Path.home() / ".copilot"
NAME = "winaitools.json"
EVENTS = ("UserPromptSubmit", "Stop")  # not PreToolUse: Copilot refuses the tool call when that hook fails


def install(copilot: Path, home: Path, overlay_dir: Path) -> None:
    copy_files(home, overlay_dir)
    ours = _ours(copilot)
    ours.parent.mkdir(parents=True, exist_ok=True)
    ours.write_text(_content(home), encoding="utf-8")


def uninstall(copilot: Path, home: Path, keep_files: bool = False) -> None:
    _ours(copilot).unlink(missing_ok=True)
    shutil.rmtree(home / "copilot", ignore_errors=True)
    if not keep_files:
        remove_files(home)


def status(copilot: Path, home: Path, overlay_dir: Path) -> str:
    """"connected", "outdated", "absent", or "unavailable" without Copilot."""
    if not _ours(copilot).exists():
        return "absent" if copilot.is_dir() else "unavailable"
    current = _ours(copilot).read_text(encoding="utf-8", errors="replace") == _content(home)
    return "connected" if current and files_current(home, overlay_dir) else "outdated"


def _ours(copilot: Path) -> Path:
    return copilot / "hooks" / NAME


def _content(home: Path) -> str:
    script = home / "hooks" / "copilot_hook.py"
    # A session may still hold this command after uninstalling.
    command = f"test ! -f {script} || exec /usr/bin/python3 {script} hook"
    entry = {"type": "command", "command": command, "timeoutSec": 5}
    return json.dumps({"version": 1, "hooks": {event: [entry] for event in EVENTS}}, indent=2) + "\n"
