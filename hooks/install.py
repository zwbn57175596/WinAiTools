"""Add or remove the overlay's hooks in Claude Code's user settings, or in those of Antigravity's CLI, Codex or Copilot.

Usage: python3 hooks/install.py <install|uninstall|status> [claude|agy|codex|copilot]
       python3 hooks/install.py doctor    checks every part that an alert depends on
       python3 hooks/install.py test      sends a made-up approval to the overlay
Only touches entries whose command runs our own hook script. All agents share the installed scripts.
Claude Code keeps every account in a folder of its own (CLAUDE_CONFIG_DIR); all that are found are treated alike.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import copy
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Mapping

import processes

SOURCE = Path(__file__).resolve().parent
FILES = ("overlay_hook.py", "overlay_ipc.py", "agy_hook.py", "agy_ide.py", "agy_rules.py", "codex_hook.py",
         "copilot_hook.py", "copilot_log.py", "processes.py", "session_watch.py")
MARKER = "winaitools/hooks/overlay_hook.py"
HOME = Path.home() / ".local" / "share" / "winaitools"

BACKGROUND = {"async": True}
# event, matcher, mode, timeout in seconds, extra fields
ENTRIES = [
    ("SessionStart", None, "event", 5, {}),
    ("SessionEnd", None, "event", 5, {}),
    ("UserPromptSubmit", None, "event", 5, {}),
    ("Notification", None, "event", 5, {}),
    ("StopFailure", None, "event", 5, {}),
    ("Interrupt", None, "event", 5, {}),
    ("PreToolUse", "*", "event", 5, BACKGROUND),
    ("PostToolUse", "*", "event", 5, BACKGROUND),
    ("PostToolUseFailure", "*", "event", 5, BACKGROUND),
    ("PreToolUse", "AskUserQuestion", "question", 7230, {}),
    ("PermissionRequest", "*", "permission", 7230, {}),
    ("Stop", None, "stop", 43230, {"asyncRewake": True}),
]


def install(settings: Path, home: Path, overlay_dir: Path) -> Path | None:
    """Returns the backup path, or None when there was nothing to back up or change."""
    before = _load(settings)
    copy_files(home, overlay_dir)
    return save(settings, before, _with_ours(before, home))


def copy_files(home: Path, overlay_dir: Path) -> None:
    (home / "hooks").mkdir(parents=True, exist_ok=True)
    for name in FILES:
        shutil.copyfile(SOURCE / name, home / "hooks" / name)
    (home / "config.json").write_text(_config(overlay_dir), encoding="utf-8")


def files_current(home: Path, overlay_dir: Path) -> bool:
    try:
        return (home / "config.json").read_text(encoding="utf-8") == _config(overlay_dir) and all(
            (home / "hooks" / name).read_bytes() == (SOURCE / name).read_bytes() for name in FILES)
    except OSError:
        return False


def remove_files(home: Path) -> None:
    shutil.rmtree(home / "hooks", ignore_errors=True)
    (home / "config.json").unlink(missing_ok=True)
    if home.is_dir() and not any(home.iterdir()):
        home.rmdir()


def status(settings: Path, home: Path, overlay_dir: Path) -> str:
    """"connected", "outdated" (an older version of ours is in place) or "absent"."""
    data = _load(settings)
    if _without_ours(data) == data:
        return "absent"
    return "connected" if _with_ours(data, home) == data and files_current(home, overlay_dir) else "outdated"


def settings_files(user_home: Path, environ: Mapping[str, str]) -> list[Path]:
    """The settings of every Claude Code account: ~/.claude, each ~/.claude-* in use, and CLAUDE_CONFIG_DIR."""
    accounts = [folder for folder in sorted(user_home.glob(".claude-*"))
                if any((folder / name).is_file() for name in ("settings.json", ".claude.json"))]
    folders = [user_home / ".claude", *accounts]
    if environ.get("CLAUDE_CONFIG_DIR"):
        folders.append(Path(environ["CLAUDE_CONFIG_DIR"]))
    return list(dict.fromkeys(folder / "settings.json" for folder in folders))


def combined(states: list[str]) -> str:
    """One state for all accounts. "outdated" makes the overlay connect the ones that are missing."""
    return states[0] if len(set(states)) == 1 else "outdated"


def _config(overlay_dir: Path) -> str:
    return json.dumps({"overlay_dir": str(overlay_dir)})


def _with_ours(data: dict, home: Path) -> dict:
    data = _without_ours(data)
    hooks = data.setdefault("hooks", {})
    for event, matcher, mode, timeout, extra in ENTRIES:
        script = home / "hooks" / "overlay_hook.py"
        # A session may still hold this command after uninstalling. Python exits 2 for a missing
        # script, and Claude Code takes exit code 2 as "block".
        command = f"test ! -f {script} || exec /usr/bin/python3 {script} {mode}"
        group = {"hooks": [{"type": "command", "command": command, "timeout": timeout, **extra}]}
        if matcher:
            group = {"matcher": matcher, **group}
        hooks.setdefault(event, []).append(group)
    return data


def uninstall(settings: Path, home: Path, keep_files: bool = False) -> Path | None:
    before = _load(settings)
    backup = save(settings, before, _without_ours(before))
    if not keep_files:
        remove_files(home)
    return backup


def _without_ours(data: dict) -> dict:
    data = copy.deepcopy(data)
    hooks = data.get("hooks", {})
    for event in list(hooks):
        groups = []
        for group in hooks[event]:
            others = [hook for hook in group["hooks"] if MARKER not in hook.get("command", "")]
            if others or not group["hooks"]:
                groups.append({**group, "hooks": others})
        if groups or not hooks[event]:
            hooks[event] = groups
        else:
            del hooks[event]
    if not hooks:
        data.pop("hooks", None)
    return data


def read_object(path: Path) -> dict:
    """Raises ValueError if the file holds anything but a JSON object."""
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("最外层应该是一个对象")
    return data


def _load(settings: Path) -> dict:
    try:
        data = read_object(settings)
        for groups in data.get("hooks", {}).values():
            if not isinstance(groups, list):
                raise TypeError("hooks 下的每个事件都应该是列表")
            for group in groups:
                for hook in group["hooks"]:
                    hook.get("command", "")
        return data
    except (ValueError, AttributeError, KeyError, TypeError) as error:
        sys.exit(f"{settings} 的内容看不懂，没有做任何改动：{error!r}")


def save(settings: Path, before: dict, after: dict) -> Path | None:
    if after == before:
        return None
    target = settings.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    backup = None
    if target.exists():
        backup = settings.with_name(f"{settings.name}.bak-winaitools-{time.strftime('%Y%m%d-%H%M%S')}")
        shutil.copy2(target, backup)
    tmp = target.with_name(target.name + ".winaitools-tmp")
    tmp.touch(0o600)
    tmp.write_text(json.dumps(after, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if backup:
        shutil.copymode(target, tmp)
    os.replace(tmp, target)
    return backup


def overlay_dir() -> Path:
    if "WINAITOOLS_OVERLAY_DIR" in os.environ:  # for trying things out next to a running overlay
        return Path(os.environ["WINAITOOLS_OVERLAY_DIR"])
    if processes.MAC:
        return Path.home() / "Library" / "Application Support" / "WinAiTools" / "overlay"
    local = subprocess.run(["cmd.exe", "/c", "echo %LOCALAPPDATA%"], cwd="/mnt/c", capture_output=True, text=True, check=True).stdout.strip()
    root = subprocess.run(["wslpath", "-u", local], capture_output=True, text=True, check=True).stdout.strip()
    return Path(root) / "WinAiTools" / "overlay"


def main() -> None:
    import doctor
    import install_agy
    import install_codex
    import install_copilot

    if sys.argv[1:] in (["doctor"], ["test"]):
        place = doctor.Place(Path.home(), HOME, overlay_dir(), os.environ)
        sys.exit(doctor.report(place) if sys.argv[1] == "doctor" else doctor.try_out(place))
    action, agent = (sys.argv[1:] + ["claude"])[:2] if len(sys.argv) in (2, 3) else ("", "")
    agents = {
        "claude": (sys.modules[__name__], settings_files(Path.home(), os.environ)),
        "agy": (install_agy, [install_agy.GEMINI]),
        "codex": (install_codex, [install_codex.CODEX]),
        "copilot": (install_copilot, [install_copilot.COPILOT]),
    }
    if agent not in agents or action not in ("install", "uninstall", "status"):
        sys.exit(__doc__)
    ours, places = agents[agent]
    folder = overlay_dir()
    state = combined([ours.status(place, HOME, folder) for place in places])  # stops here if any of them cannot be read
    if action == "status":
        print(state)
        return
    if action == "install":
        backups = [ours.install(place, HOME, folder) for place in places]
    else:
        shared = any(_in_use(*other) for name, other in agents.items() if name != agent)
        backups = [ours.uninstall(place, HOME, keep_files=shared or place != places[-1]) for place in places]
    saved = "、".join(str(backup) for backup in backups if backup)
    print(f"完成。原配置备份在 {saved}" if saved else "完成，配置没有变化。")


def _in_use(other, places: list[Path]) -> bool:
    try:
        return any(other.status(place, HOME, Path()) in ("connected", "outdated") for place in places)
    except SystemExit:
        return True  # its settings cannot be read, so its hooks may still be there


if __name__ == "__main__":
    main()
