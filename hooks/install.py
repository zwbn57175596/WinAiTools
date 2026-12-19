"""Add or remove the overlay's hooks in Claude Code's user settings.

Usage: python3 hooks/install.py <install|uninstall|status>
Only touches entries whose command runs our own hook script.
"""

import copy
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
FILES = ("overlay_hook.py", "overlay_ipc.py")
MARKER = "winaitools/hooks/overlay_hook.py"
SETTINGS = Path.home() / ".claude" / "settings.json"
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
    (home / "hooks").mkdir(parents=True, exist_ok=True)
    for name in FILES:
        shutil.copyfile(SOURCE / name, home / "hooks" / name)
    (home / "config.json").write_text(_config(overlay_dir), encoding="utf-8")
    return _save(settings, before, _with_ours(before, home))


def status(settings: Path, home: Path, overlay_dir: Path) -> str:
    """"connected", "outdated" (an older version of ours is in place) or "absent"."""
    data = _load(settings)
    if _without_ours(data) == data:
        return "absent"
    try:
        current = (
            _with_ours(data, home) == data
            and (home / "config.json").read_text(encoding="utf-8") == _config(overlay_dir)
            and all((home / "hooks" / name).read_bytes() == (SOURCE / name).read_bytes() for name in FILES)
        )
    except OSError:
        current = False
    return "connected" if current else "outdated"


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


def uninstall(settings: Path, home: Path) -> Path | None:
    before = _load(settings)
    backup = _save(settings, before, _without_ours(before))
    shutil.rmtree(home / "hooks", ignore_errors=True)
    (home / "config.json").unlink(missing_ok=True)
    if home.is_dir() and not any(home.iterdir()):
        home.rmdir()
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


def _load(settings: Path) -> dict:
    if not settings.exists():
        return {}
    try:
        data = json.loads(settings.read_text(encoding="utf-8"))
        for groups in data.get("hooks", {}).values():
            if not isinstance(groups, list):
                raise TypeError("hooks 下的每个事件都应该是列表")
            for group in groups:
                for hook in group["hooks"]:
                    hook.get("command", "")
        return data
    except (ValueError, AttributeError, KeyError, TypeError) as error:
        sys.exit(f"{settings} 的内容看不懂，没有做任何改动：{error!r}")


def _save(settings: Path, before: dict, after: dict) -> Path | None:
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


def windows_overlay_dir() -> Path:
    local = subprocess.run(["cmd.exe", "/c", "echo %LOCALAPPDATA%"], cwd="/mnt/c", capture_output=True, text=True, check=True).stdout.strip()
    root = subprocess.run(["wslpath", "-u", local], capture_output=True, text=True, check=True).stdout.strip()
    return Path(root) / "WinAiTools" / "overlay"


def main() -> None:
    action = sys.argv[1] if len(sys.argv) == 2 else ""
    if action == "status":
        print(status(SETTINGS, HOME, windows_overlay_dir()))
        return
    if action == "install":
        backup = install(SETTINGS, HOME, windows_overlay_dir())
    elif action == "uninstall":
        backup = uninstall(SETTINGS, HOME)
    else:
        sys.exit(__doc__)
    print(f"完成。原配置备份在 {backup}" if backup else "完成，配置没有变化。")


if __name__ == "__main__":
    main()
