import json
import subprocess
import sys
from pathlib import Path

import pytest

import install as claude
import install_agy as agy

LINT = {"PostToolUse": [{"matcher": "run_command", "hooks": [{"command": "./lint.sh"}]}]}
SETTINGS = {"toolPermission": "request-review", "theme": "暗色"}
MINE = {"type": "command", "command": "~/mine.sh"}
OURS = "winaitools/hooks/agy_hook.py"


@pytest.fixture
def home(tmp_path):
    return tmp_path / "share" / "winaitools"


@pytest.fixture
def overlay(tmp_path):
    return tmp_path / "overlay"


@pytest.fixture
def gemini(tmp_path):
    folder = tmp_path / "gemini"
    write(folder / "config/hooks.json", {"lint": LINT})
    write(folder / "antigravity-cli/settings.json", SETTINGS)
    return folder


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data, ensure_ascii=False))


def hooks(gemini):
    return json.loads((gemini / "config/hooks.json").read_text())


def settings(gemini):
    return json.loads((gemini / "antigravity-cli/settings.json").read_text())


def contents(gemini):
    return {path: path.read_bytes() for path in gemini.rglob("*") if path.is_file()}


def test_install_adds_our_group_and_the_status_line(gemini, home, overlay):
    agy.install(gemini, home, overlay)
    data = hooks(gemini)
    assert data["lint"] == LINT
    ours = data["winaitools"]
    plain = {event: ours[event][0]["timeout"] for event in ("PreInvocation", "Stop")}
    tools = {event: (ours[event][0]["matcher"], ours[event][0]["hooks"][0]["timeout"]) for event in ("PreToolUse", "PostToolUse")}
    assert (plain, tools) == ({"PreInvocation": 5, "Stop": 43230}, {"PreToolUse": ("*", 7230), "PostToolUse": ("*", 5)})
    assert set(ours) == {*plain, *tools}
    line = settings(gemini)["statusLine"]
    assert line["stack_with_default"] is True and line["command"].endswith(f"{OURS} status")
    assert {key: settings(gemini)[key] for key in SETTINGS} == SETTINGS
    assert "暗色" in (gemini / "antigravity-cli/settings.json").read_text()
    assert (home / "hooks/agy_hook.py").exists() and (home / "hooks/agy_rules.py").exists()


def test_install_backs_up_and_is_repeatable(gemini, home, overlay):
    agy.install(gemini, home, overlay)
    backups = sorted(path.name.split(".bak")[0] for path in gemini.rglob("*.bak-winaitools-*"))
    assert backups == ["hooks.json", "settings.json"]
    before = contents(gemini)
    agy.install(gemini, home, overlay)
    assert contents(gemini) == before


def test_install_without_any_files(tmp_path, home, overlay):
    agy.install(tmp_path / "gemini", home, overlay)
    assert set(hooks(tmp_path / "gemini")) == {"winaitools"}
    agy.uninstall(tmp_path / "gemini", home)
    assert (hooks(tmp_path / "gemini"), settings(tmp_path / "gemini")) == ({}, {})


def test_an_own_status_line_is_kept(gemini, home, overlay):
    write(gemini / "antigravity-cli/settings.json", {**SETTINGS, "statusLine": MINE})
    agy.install(gemini, home, overlay)
    assert settings(gemini)["statusLine"] == MINE
    assert settings(gemini)["title"]["command"].endswith(f"{OURS} title")
    agy.uninstall(gemini, home)
    assert settings(gemini) == {**SETTINGS, "statusLine": MINE}


@pytest.mark.parametrize("name, content", [
    ("antigravity-cli/settings.json", {"statusLine": MINE, "title": MINE}),
    ("antigravity-cli/settings.json", "{oops"),
    ("antigravity-cli/settings.json", "[]"),
    ("config/hooks.json", "{oops"),
    ("config/hooks.json", "[]"),
])
def test_it_changes_nothing_when_it_cannot_do_everything(gemini, home, overlay, name, content):
    write(gemini / name, content)
    before = contents(gemini)
    with pytest.raises(SystemExit) as stopped:
        agy.install(gemini, home, overlay)
    assert "没有做任何改动" in str(stopped.value)
    assert contents(gemini) == before and not home.exists()


def test_uninstall_restores_both_files(gemini, home, overlay):
    agy.install(gemini, home, overlay)
    agy.uninstall(gemini, home)
    assert (hooks(gemini), settings(gemini)) == ({"lint": LINT}, SETTINGS)
    assert not home.exists()


def test_uninstall_keeps_a_status_line_set_afterwards(gemini, home, overlay):
    agy.install(gemini, home, overlay)
    write(gemini / "antigravity-cli/settings.json", {**settings(gemini), "statusLine": MINE})
    agy.uninstall(gemini, home)
    assert settings(gemini) == {**SETTINGS, "statusLine": MINE}


def test_status(gemini, home, overlay, monkeypatch):
    assert agy.status(gemini, home, overlay) == "absent"
    agy.install(gemini, home, overlay)
    assert agy.status(gemini, home, overlay) == "connected"
    (home / "hooks/agy_rules.py").write_text("old")
    assert agy.status(gemini, home, overlay) == "outdated"


def test_status_without_agy(tmp_path, home, overlay, monkeypatch):
    monkeypatch.setattr(agy, "PROGRAM", tmp_path / "bin/agy")
    monkeypatch.setenv("PATH", str(tmp_path))
    assert agy.status(tmp_path / "gemini", home, overlay) == "unavailable"
    write(tmp_path / "bin/agy", "")
    assert agy.status(tmp_path / "gemini", home, overlay) == "absent"


def test_hooks_left_in_a_running_session_are_silent(gemini, home, overlay):
    agy.install(gemini, home, overlay)
    ours = hooks(gemini)["winaitools"]
    commands = [ours["Stop"][0]["command"], ours["PreToolUse"][0]["hooks"][0]["command"], settings(gemini)["statusLine"]["command"]]
    agy.uninstall(gemini, home)
    for command in commands:
        done = subprocess.run(["sh", "-c", command], input="{}", capture_output=True, text=True)
        assert (done.returncode, done.stdout, done.stderr) == (0, "", "")


@pytest.mark.parametrize("first, second", [("claude", "agy"), ("agy", "claude")])
def test_disconnecting_one_agent_leaves_the_other_working(tmp_path, first, second):
    env = {"HOME": str(tmp_path), "PATH": "/usr/bin:/bin", "WINAITOOLS_OVERLAY_DIR": str(tmp_path / "overlay"), "PYTHONUTF8": "1"}
    (tmp_path / ".gemini/antigravity-cli").mkdir(parents=True)

    def run(*args):
        script = Path(claude.__file__)
        return subprocess.run([sys.executable, str(script), *args], env=env, capture_output=True, text=True, check=True).stdout.strip()

    run("install", first)
    run("install", second)
    run("uninstall", first)
    assert (run("status", first), run("status", second)) == ("absent", "connected")
    assert (tmp_path / ".local/share/winaitools/config.json").exists()
    run("uninstall", second)
    assert not (tmp_path / ".local/share/winaitools").exists()
