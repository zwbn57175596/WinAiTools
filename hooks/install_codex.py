"""Adds or removes the overlay's hooks for Codex. Run it through install.py.

The user has to trust every hook once, in Codex. It remembers that by the hook's place in the file and by its exact
text. So ours come last, nobody else's ever move, and the text stays the same from version to version.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import copy
import os
import pwd
import subprocess
import sys
from pathlib import Path

from install import copy_files, files_current, read_object, remove_files, save

CODEX = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
MARKER = "winaitools/hooks/codex_hook.py"
SHELL_SECONDS = 30
TOO_OLD = "这个 Codex 太旧，浮窗用不了，没有做任何改动。请先升级 Codex（例如 npm install -g @openai/codex@latest），再连接一次。"
MISSING = "没有找到 codex 命令，没有做任何改动。"

BACKGROUND = {"async": True}
# event, timeout in seconds, extra fields
ENTRIES = [
    ("SessionStart", 5, {}),
    ("SessionEnd", 3, {}),
    ("UserPromptSubmit", 5, {}),
    ("Interrupt", 3, {}),
    ("PreToolUse", 5, {}),
    ("PostToolUse", 5, {}),
    ("PermissionRequest", 7230, {}),
    ("Stop", 43230, BACKGROUND),
]


def install(codex: Path, home: Path, overlay_dir: Path) -> Path | None:
    path = codex / "hooks.json"
    before = _load(path)
    after = _with_ours(before, home)
    if after != before:  # an update of the scripts alone does not depend on it
        program_help = _help()
        if not program_help:
            sys.exit(MISSING)
        if not _can_queue(program_help):
            sys.exit(TOO_OLD)
    copy_files(home, overlay_dir)
    return save(path, before, after)


def uninstall(codex: Path, home: Path, keep_files: bool = False) -> Path | None:
    path = codex / "hooks.json"
    before = _load(path)
    backup = save(path, before, _without_ours(before))
    if not keep_files:
        remove_files(home)
    return backup


def status(codex: Path, home: Path, overlay_dir: Path) -> str:
    """"connected", "outdated", "absent", or "unavailable" without a Codex that is new enough."""
    data = _load(codex / "hooks.json")
    if not _places(data):
        return "absent" if codex.is_dir() and _can_queue(_help()) else "unavailable"
    return "connected" if _with_ours(data, home) == data and files_current(home, overlay_dir) else "outdated"


def untrusted(codex: Path) -> bool:
    """Whether Codex has not been told yet to run all of our hooks."""
    try:
        config = (codex / "config.toml").read_text(encoding="utf-8")
    except OSError:
        config = ""
    names = (f'"{codex / "hooks.json"}:{_snake(event)}:{group}:{hook}"' for event, group, hook in _places(_load(codex / "hooks.json")))
    return any(f"[hooks.state.{name}]" not in config for name in names)


def _snake(event: str) -> str:
    return "".join(f"_{letter.lower()}" if letter.isupper() else letter for letter in event).lstrip("_")


def _help() -> str:
    """What `codex --help` prints in the user's own shell, which knows where Codex is when we do not."""
    try:
        return subprocess.run([pwd.getpwuid(os.getuid()).pw_shell or "/bin/sh", "-lic", "codex --help"], stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=SHELL_SECONDS, start_new_session=True).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _can_queue(program_help: str) -> bool:
    return any(line.split()[:1] == ["queue"] for line in program_help.splitlines())


def _places(data: dict) -> list[tuple[str, int, int]]:
    return [(event, i, j) for event, groups in data.get("hooks", {}).items() for i, group in enumerate(groups)
            for j, hook in enumerate(group.get("hooks", [])) if MARKER in hook.get("command", "")]


def _with_ours(data: dict, home: Path) -> dict:
    data = copy.deepcopy(data)
    hooks = data.setdefault("hooks", {})
    script = home / "hooks" / "codex_hook.py"
    # A session may still hold this command after uninstalling.
    command = f"test ! -f {script} || exec /usr/bin/python3 {script} hook"
    places = {event: (i, j) for event, i, j in _places(data)}
    for event, timeout, extra in ENTRIES:
        ours = {"type": "command", "command": command, "timeout": timeout, **extra}
        if event in places:
            group, hook = places[event]
            hooks[event][group]["hooks"][hook] = ours
        else:
            hooks.setdefault(event, []).append({"hooks": [ours]})
    return data


def _without_ours(data: dict) -> dict:
    data = copy.deepcopy(data)
    hooks = data.get("hooks", {})
    for event, group, hook in reversed(_places(data)):
        del hooks[event][group]["hooks"][hook]
        # An empty group stays if others follow: without it they would move and lose the user's trust.
        while hooks[event] and hooks[event][-1] == {"hooks": []}:
            hooks[event].pop()
        if not hooks[event]:
            del hooks[event]
    if not hooks:
        data.pop("hooks", None)
    return data


def _load(path: Path) -> dict:
    try:
        data = read_object(path)
        for groups in data.get("hooks", {}).values():
            for group in groups:
                for hook in group.get("hooks", []):
                    hook.get("command", "")
        return data
    except (ValueError, AttributeError, TypeError) as error:
        sys.exit(f"{path} 的内容看不懂，没有做任何改动：{error!r}")
