"""Adds or removes the overlay's hooks for Antigravity's CLI. Run it through install.py."""

from __future__ import annotations  # macOS comes with Python 3.9

import shutil
import sys
from pathlib import Path

from agy_rules import OUR_GROUP as GROUP
from install import copy_files, files_current, read_object, remove_files, save

GEMINI = Path.home() / ".gemini"
PROGRAM = Path.home() / ".local" / "bin" / "agy"
MARKER = "winaitools/hooks/agy_hook.py"
SLOTS = (("statusLine", "status", {"stack_with_default": True}), ("title", "title", {}))


def install(gemini: Path, home: Path, overlay_dir: Path) -> Path | None:
    """Returns the backup of the CLI's settings, or None when there was nothing to back up or change."""
    hooks, settings = _paths(gemini)
    old_hooks, old_settings = _load(hooks), _load(settings)
    new_hooks, new_settings = _with_ours(old_hooks, old_settings, home)
    copy_files(home, overlay_dir)
    save(hooks, old_hooks, new_hooks)
    return save(settings, old_settings, new_settings)


def uninstall(gemini: Path, home: Path, keep_files: bool = False) -> Path | None:
    hooks, settings = _paths(gemini)
    old_hooks, old_settings = _load(hooks), _load(settings)
    save(hooks, old_hooks, _hooks_without_ours(old_hooks))
    backup = save(settings, old_settings, _settings_without_ours(old_settings))
    shutil.rmtree(home / "agy", ignore_errors=True)
    if not keep_files:
        remove_files(home)
    return backup


def status(gemini: Path, home: Path, overlay_dir: Path) -> str:
    """"connected", "outdated", "absent", or "unavailable" without agy."""
    hooks, settings = (_load(path) for path in _paths(gemini))
    if GROUP not in hooks and _settings_without_ours(settings) == settings:
        present = (gemini / "antigravity-cli").exists() or PROGRAM.exists() or shutil.which("agy")
        return "absent" if present else "unavailable"
    return "connected" if _with_ours(hooks, settings, home) == (hooks, settings) and files_current(home, overlay_dir) else "outdated"


def _paths(gemini: Path) -> tuple[Path, Path]:
    return gemini / "config" / "hooks.json", gemini / "antigravity-cli" / "settings.json"


def _load(path: Path) -> dict:
    try:
        return read_object(path)
    except ValueError as error:
        sys.exit(f"{path} 的内容看不懂，没有做任何改动：{error!r}")


def _with_ours(hooks: dict, settings: dict, home: Path) -> tuple[dict, dict]:
    script = home / "hooks" / "agy_hook.py"

    def command(mode: str, **extra) -> dict:
        # A session may still hold this command after uninstalling.
        return {"type": "command", "command": f"test ! -f {script} || exec /usr/bin/python3 {script} {mode}", **extra}

    group = {
        "PreInvocation": [command("hook", timeout=5)],
        "PreToolUse": [{"matcher": "*", "hooks": [command("hook", timeout=7230)]}],
        "PostToolUse": [{"matcher": "*", "hooks": [command("hook", timeout=5)]}],
        "Stop": [command("hook", timeout=43230)],
    }
    settings = _settings_without_ours(settings)
    for slot, mode, extra in SLOTS:
        if slot not in settings:
            return {**hooks, GROUP: group}, {**settings, slot: command(mode, **extra)}
    sys.exit("Antigravity 的 statusLine 和 title 都已经有你自己的命令，浮窗没有地方可用，没有做任何改动。")


def _hooks_without_ours(hooks: dict) -> dict:
    return {name: group for name, group in hooks.items() if name != GROUP}


def _settings_without_ours(settings: dict) -> dict:
    ours = [slot for slot, *_ in SLOTS if isinstance(settings.get(slot), dict) and MARKER in str(settings[slot].get("command"))]
    return {key: value for key, value in settings.items() if key not in ours}
