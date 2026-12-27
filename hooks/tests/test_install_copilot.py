import json
import subprocess

import pytest

import install
import install_copilot as copilot

OTHER = '{"hooks": {"Stop": [{"command": "./mine.sh"}]}}'


@pytest.fixture
def home(tmp_path):
    return tmp_path / "share" / "winaitools"


@pytest.fixture
def overlay(tmp_path):
    return tmp_path / "overlay"


@pytest.fixture
def folder(tmp_path):
    hooks = tmp_path / ".copilot/hooks"
    hooks.mkdir(parents=True)
    (hooks / "mine.json").write_text(OTHER)
    return hooks.parent


def test_install_adds_a_file_of_our_own(folder, home, overlay):
    copilot.install(folder, home, overlay)
    data = json.loads((folder / "hooks/winaitools.json").read_text())
    assert data["version"] == 1 and set(data["hooks"]) == {"UserPromptSubmit", "Stop", "PreToolUse"}
    [asked] = data["hooks"].pop("PreToolUse")
    assert asked["matcher"] == "ask_user" and asked["timeoutSec"] > 7200
    for [entry] in data["hooks"].values():
        assert "winaitools/hooks/copilot_hook.py hook;" in entry["command"] and entry["timeoutSec"] == 5 and "matcher" not in entry
    assert (folder / "hooks/mine.json").read_text() == OTHER
    assert (home / "hooks/copilot_hook.py").exists() and (home / "hooks/copilot_log.py").exists()


@pytest.mark.parametrize("script", [None, "raise SystemExit(3)", "import os; os.kill(os.getpid(), 9)", "syntax error"])
def test_a_broken_hook_never_fails(folder, home, overlay, script):
    """Copilot refuses the tool call when its PreToolUse hook fails."""
    copilot.install(folder, home, overlay)
    installed = home / "hooks/copilot_hook.py"
    installed.unlink() if script is None else installed.write_text(script)
    for [entry] in json.loads((folder / "hooks/winaitools.json").read_text())["hooks"].values():
        done = subprocess.run(["/bin/sh", "-c", entry["command"]], input=b"{}", capture_output=True, timeout=20)
        assert (done.returncode, done.stdout) == (0, b"")


def test_status(folder, home, overlay, tmp_path):
    assert copilot.status(tmp_path / "none", home, overlay) == "unavailable"
    assert copilot.status(folder, home, overlay) == "absent"
    copilot.install(folder, home, overlay)
    assert copilot.status(folder, home, overlay) == "connected"
    (folder / "hooks/winaitools.json").write_text("{}")
    assert copilot.status(folder, home, overlay) == "outdated"


def test_uninstall_removes_only_ours(folder, home, overlay):
    copilot.install(folder, home, overlay)
    (home / "copilot").mkdir()
    copilot.uninstall(folder, home)
    assert [path.name for path in (folder / "hooks").iterdir()] == ["mine.json"]
    assert not home.exists()
    copilot.uninstall(folder, home)


@pytest.mark.parametrize("gone, left", [("copilot", "claude"), ("claude", "copilot")])
def test_the_shared_scripts_stay_while_another_agent_needs_them(folder, home, overlay, tmp_path, monkeypatch, gone, left):
    import install_agy
    import install_codex

    settings = tmp_path / ".claude/settings.json"
    monkeypatch.setattr(install, "HOME", home)
    monkeypatch.setattr(install, "overlay_dir", lambda: overlay)
    monkeypatch.setattr(install, "settings_files", lambda *_: [settings])
    monkeypatch.setattr(install_agy, "GEMINI", tmp_path / ".gemini")
    monkeypatch.setattr(install_codex, "CODEX", tmp_path / ".codex")
    monkeypatch.setattr(copilot, "COPILOT", folder)

    def run(action, agent):
        monkeypatch.setattr("sys.argv", ["install.py", action, agent])
        install.main()

    run("install", gone)
    run("install", left)
    run("uninstall", gone)
    assert (home / "hooks/copilot_hook.py").exists()
    run("uninstall", left)
    assert not home.exists()
