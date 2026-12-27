"""Finds out why alerts do not arrive. Run it through install.py: doctor only looks, test sends a made-up request."""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import os
import secrets
import subprocess
import time
from pathlib import Path
from typing import Callable, Iterator, Mapping, NamedTuple

import agy_rules
import install
import install_agy
import install_codex
import install_copilot
from overlay_ipc import Mailbox

PYTHON = "/usr/bin/python3"  # what the hooks run with
UNCOLLECTED_SECONDS = 30
SWITCH_SECONDS = 5
PATIENCE_SECONDS = 60
MARKS = {"ok": "✓", "note": "·", "bad": "✗"}
RECONNECT = "钩子和这份代码不一致。更新并重启浮窗，或在它的菜单里断开后重新连接"

Finding = tuple[str, str]  # ok, note or bad, and what to tell the user


class Place(NamedTuple):
    user_home: Path
    home: Path  # where the hooks are installed
    overlay_dir: Path
    environ: Mapping[str, str]


def report(place: Place) -> int:
    findings = check(place)
    for level, text in findings:
        print(MARKS[level], text)
    problems = sum(level == "bad" for level, _ in findings)
    print(f"\n发现 {problems} 个问题。" if problems else "\n没有发现问题。想听声音、试点击，运行 install.py test。")
    return 1 if problems else 0


def check(place: Place) -> list[Finding]:
    agents = [*_claude(place), *_agy(place), *_codex(place), *_copilot(place)]
    findings = [*_overlay(place.overlay_dir), _python(), *agents]
    # Hooks that are there but outdated or switched off have been reported already.
    if all(level == "note" for level, _ in agents):
        findings.append(("bad", "一个 agent 都没有连接。在浮窗的菜单里点「连接」"))
    return findings


def _overlay(folder: Path) -> Iterator[Finding]:
    problem = _overlay_problem(folder)
    if problem:
        yield "bad", problem
    else:
        yield "ok", f"浮窗正在运行，版本 {_version(folder)}"
        waiting = _uncollected(folder)
        if waiting:
            yield "bad", f"浮窗有 {waiting} 条消息没有收走。退出浮窗再打开"
    last = _last_error(folder.parent / "overlay.log")
    if last:
        yield "note", f"浮窗最后一次出错：{last}（overlay.log）"


def _overlay_problem(folder: Path) -> str:
    if not (folder / "app.json").exists():
        return "浮窗没有运行"
    return "" if Mailbox(folder).alive() else "浮窗没有反应。退出浮窗再打开"


def _version(folder: Path) -> str:
    try:
        return str(json.loads((folder / "app.json").read_text(encoding="utf-8"))["version"])
    except (OSError, ValueError, KeyError, TypeError):
        return "未知（0.6.0 或更早）"


def _uncollected(folder: Path) -> int:
    """Compares with the overlay's own file, because the clocks of WSL and Windows drift apart."""
    try:
        beat = (folder / "app.json").stat().st_mtime
    except OSError:
        return 0
    count = 0
    for path in (folder / "events").glob("*.json"):
        try:
            count += beat - path.stat().st_mtime > UNCOLLECTED_SECONDS
        except OSError:
            pass  # collected just now
    return count


def _last_error(log: Path) -> str:
    try:
        lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    return next((line.strip() for line in reversed(lines) if line[:2] == "20"), "")  # the others say where in the code


def _python() -> Finding:
    try:
        done = subprocess.run([PYTHON, "--version"], capture_output=True, text=True, timeout=20)
        if done.returncode == 0:
            return "ok", f"钩子用的 {done.stdout.strip()} 能运行"
    except (OSError, subprocess.TimeoutExpired):
        pass
    return "bad", f"{PYTHON} 不能运行，钩子都不会工作"


def _claude(place: Place) -> Iterator[Finding]:
    for settings in install.settings_files(place.user_home, place.environ):
        name = f"Claude Code {settings.parent}"
        yield from _connection(name, lambda: install.status(settings, place.home, place.overlay_dir))
        data = _object(settings)
        if data.get("disableAllHooks") is True:
            yield "bad", f"{name}：disableAllHooks 关掉了所有钩子"
        if _others_approve(data):
            yield "note", f"{name}：还有别的审批钩子，同一件事可能提醒两次"


def _agy(place: Place) -> Iterator[Finding]:
    gemini = place.user_home / ".gemini"
    yield from _connection("agy", lambda: install_agy.status(gemini, place.home, place.overlay_dir))
    if agy_rules.load(gemini, "").others_decide:
        yield "note", "agy：还有别的 PreToolUse 钩子，所以浮窗只提醒，不能直接批准"


def _codex(place: Place) -> Iterator[Finding]:
    codex = Path(place.environ.get("CODEX_HOME") or place.user_home / ".codex")
    findings = list(_connection("Codex", lambda: install_codex.status(codex, place.home, place.overlay_dir), "没有装，或者版本太旧"))
    yield from findings
    if findings[0][0] == "ok" and install_codex.untrusted(codex):
        yield "bad", "Codex：钩子还没有被信任，不会有提醒。重新启动 Codex，在它的提示里选「Trust all」"


def _copilot(place: Place) -> Iterator[Finding]:
    yield from _connection("Copilot", lambda: install_copilot.status(place.user_home / ".copilot", place.home, place.overlay_dir))


def _connection(name: str, status: Callable[[], str], missing: str = "没有装") -> Iterator[Finding]:
    try:
        state = status()
    except SystemExit as error:  # the installer refuses to touch what it cannot read
        yield "bad", f"{name}：{error}"
        return
    yield {
        "connected": ("ok", f"{name}：已连接"),
        "outdated": ("bad", f"{name}：{RECONNECT}"),
        "absent": ("note", f"{name}：没有连接"),
        "unavailable": ("note", f"{name}：{missing}"),
    }[state]


def _object(path: Path) -> dict:
    try:
        return install.read_object(path)
    except (OSError, ValueError):
        return {}


def _others_approve(data: dict) -> bool:
    try:
        return any(install.MARKER not in hook.get("command", "")
                   for group in data["hooks"]["PermissionRequest"] for hook in group["hooks"])
    except (KeyError, TypeError, AttributeError):
        return False


def try_out(place: Place, delay: float = SWITCH_SECONDS, patience: float = PATIENCE_SECONDS) -> int:
    """Sends a made-up approval through the installed hook, the way Claude Code would."""
    script = place.home / "hooks" / "overlay_hook.py"
    problem = _overlay_problem(place.overlay_dir) or ("" if script.exists() else "钩子还没有装。在浮窗的菜单里点「连接」")
    if problem:
        print(problem)
        return 1
    print(f"{delay:g} 秒后浮窗会响一声，并弹出一条假的批准请求。请现在切到别的窗口，停在终端里不会响。", flush=True)
    time.sleep(delay)

    call = {"session_id": f"winaitools-test-{secrets.token_hex(4)}", "session_title": "试响", "cwd": str(Path.cwd())}
    _hook(place, script, "event", {**call, "hook_event_name": "SessionStart"}, patience)
    try:
        answer = _hook(place, script, "permission", {**call, "hook_event_name": "PermissionRequest", "tool_name": "Bash",
                       "tool_input": {"command": "echo 这是试响，点哪个都不会执行命令"}}, patience)
    finally:
        _hook(place, script, "event", {**call, "hook_event_name": "SessionEnd"}, patience)
    if answer is None:
        print(f"{patience:g} 秒内没有点，请求已经收走。没看到卡片的话，运行 install.py doctor。")
        return 1
    try:
        behavior = json.loads(answer)["hookSpecificOutput"]["decision"]["behavior"]
    except (ValueError, KeyError, TypeError):
        print("浮窗没有给出回答。运行 install.py doctor 看看。")
        return 1
    print(f"收到了：{'允许' if behavior == 'allow' else '拒绝'}。从钩子到浮窗再回来，整条路都通。")
    return 0


def _hook(place: Place, script: Path, mode: str, payload: dict, patience: float) -> str | None:
    """What the hook printed, or None if it was still waiting when patience ran out."""
    # Without the entry point: the hook ignores headless sessions, and this may have been started by one.
    environ = {name: value for name, value in os.environ.items() if name != "CLAUDE_CODE_ENTRYPOINT"}
    environ["WINAITOOLS_OVERLAY_DIR"] = str(place.overlay_dir)
    process = subprocess.Popen([PYTHON, str(script), mode], env=environ, text=True, encoding="utf-8",
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        return process.communicate(json.dumps(payload), timeout=patience)[0]
    except subprocess.TimeoutExpired:
        return None
    finally:
        if process.poll() is None:
            process.terminate()  # it takes its request back
            process.communicate()
