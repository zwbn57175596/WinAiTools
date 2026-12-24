import copy
import json
import subprocess
import sys

import pytest

from install import SOURCE, combined, install, settings_files, status, uninstall

RTK = {"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook claude"}]}
DA = {"hooks": [{"type": "command", "command": "/mnt/c/x/da-hook.exe", "timeout": 5}]}
ORIGINAL = {"model": "opus", "theme": "暗色", "hooks": {"PreToolUse": [RTK, DA], "Stop": [DA]}}
OURS = "winaitools/hooks/overlay_hook.py"


@pytest.fixture
def home(tmp_path):
    return tmp_path / "share" / "winaitools"


@pytest.fixture
def settings(tmp_path):
    path = tmp_path / "claude" / "settings.json"
    path.parent.mkdir()
    path.write_text(json.dumps(ORIGINAL, indent=2, ensure_ascii=False))
    return path


@pytest.fixture
def overlay(tmp_path):
    return tmp_path / "overlay"


def load(path):
    return json.loads(path.read_text())


def ours(data):
    """(event, matcher, mode, timeout, async, asyncRewake) for each of our entries."""
    return {
        (event, group.get("matcher"), hook["command"].split()[-1], hook["timeout"],
         hook.get("async", False), hook.get("asyncRewake", False))
        for event, groups in data["hooks"].items() for group in groups for hook in group["hooks"]
        if OURS in hook["command"]
    }


def test_install_adds_every_entry(settings, home, overlay):
    install(settings, home, overlay)
    plain = {(e, None, "event", 5, False, False) for e in
             ("SessionStart", "SessionEnd", "UserPromptSubmit", "Notification", "StopFailure", "Interrupt")}
    assert ours(load(settings)) == plain | {
        ("PreToolUse", "*", "event", 5, True, False),
        ("PostToolUse", "*", "event", 5, True, False),
        ("PostToolUseFailure", "*", "event", 5, True, False),
        ("PreToolUse", "AskUserQuestion", "question", 7230, False, False),
        ("PermissionRequest", "*", "permission", 7230, False, False),
        ("Stop", None, "stop", 43230, False, True),
    }


def test_install_keeps_existing_hooks(settings, home, overlay):
    install(settings, home, overlay)
    data = load(settings)
    assert data["hooks"]["PreToolUse"][:2] == [RTK, DA]
    assert data["hooks"]["Stop"][0] == DA
    assert data["model"] == "opus" and "暗色" in settings.read_text()


def test_install_copies_hooks_and_config(settings, home, overlay):
    install(settings, home, overlay)
    assert (home / "hooks" / "overlay_hook.py").exists() and (home / "hooks" / "overlay_ipc.py").exists()
    assert load(home / "config.json") == {"overlay_dir": str(overlay)}


def test_hooks_left_in_a_running_session_do_not_block_it(settings, home, overlay):
    """Exit code 2 would block the tool call, and that is what python returns for a missing script."""
    install(settings, home, overlay)
    commands = [h["command"] for groups in load(settings)["hooks"].values() for g in groups for h in g["hooks"] if OURS in h["command"]]
    uninstall(settings, home)
    for command in commands:
        done = subprocess.run(["sh", "-c", command], input="{}", capture_output=True, text=True)
        assert (done.returncode, done.stdout, done.stderr) == (0, "", "")


def test_installed_command_keeps_the_exit_code(settings, home, overlay):
    install(settings, home, overlay)
    (home / "hooks" / "overlay_hook.py").write_text("import sys; sys.exit(2 if sys.argv[1:] == ['stop'] else 9)")
    command = load(settings)["hooks"]["Stop"][-1]["hooks"][0]["command"]
    assert subprocess.run(["sh", "-c", command]).returncode == 2


def test_status(settings, home, overlay):
    assert status(settings, home, overlay) == "absent"
    install(settings, home, overlay)
    assert status(settings, home, overlay) == "connected"
    uninstall(settings, home)
    assert status(settings, home, overlay) == "absent"


@pytest.mark.parametrize("spoil", [
    lambda s, h: s.write_text(s.read_text().replace("43230", "99")),
    lambda s, h: (h / "hooks" / "overlay_hook.py").write_text("old"),
    lambda s, h: (h / "hooks" / "overlay_ipc.py").unlink(),
    lambda s, h: (h / "config.json").write_text('{"overlay_dir": "/elsewhere"}'),
])
def test_status_notices_an_older_version(settings, home, overlay, spoil):
    install(settings, home, overlay)
    spoil(settings, home)
    assert status(settings, home, overlay) == "outdated"


def test_status_changes_nothing(settings, home, overlay):
    before = settings.read_bytes()
    status(settings, home, overlay)
    assert settings.read_bytes() == before and not home.exists()


def test_install_backs_up_first(settings, home, overlay):
    before = settings.read_bytes()
    backup = install(settings, home, overlay)
    assert backup.name.startswith("settings.json.bak-winaitools-")
    assert backup.read_bytes() == before


def test_install_twice_is_identical(settings, home, overlay):
    install(settings, home, overlay)
    before = settings.read_bytes()
    assert install(settings, home, overlay) is None
    assert settings.read_bytes() == before


def test_reinstall_updates_old_entry(settings, home, overlay):
    install(settings, home, overlay)
    want = ours(load(settings))
    settings.write_text(settings.read_text().replace("43230", "99"))
    install(settings, home, overlay)
    assert ours(load(settings)) == want


def test_uninstall_restores_original(settings, home, overlay):
    install(settings, home, overlay)
    uninstall(settings, home)
    assert load(settings) == ORIGINAL
    assert not home.exists()


def test_uninstall_restores_settings_without_hooks(settings, home, overlay):
    settings.write_text('{"model": "opus"}')
    install(settings, home, overlay)
    uninstall(settings, home)
    assert load(settings) == {"model": "opus"}


def test_uninstall_keeps_later_user_changes(settings, home, overlay):
    install(settings, home, overlay)
    data = load(settings)
    data["model"] = "sonnet"
    mine = {"type": "command", "command": "echo mine"}
    data["hooks"]["SessionStart"][0]["hooks"].append(mine)
    settings.write_text(json.dumps(data))
    uninstall(settings, home)
    want = copy.deepcopy(ORIGINAL)
    want["model"] = "sonnet"
    want["hooks"]["SessionStart"] = [{"hooks": [mine]}]
    assert load(settings) == want


def test_uninstall_when_never_installed(settings, home):
    before = settings.read_bytes()
    assert uninstall(settings, home) is None
    assert settings.read_bytes() == before


@pytest.mark.parametrize("broken", ['{"model": ', "[]", '{"hooks": []}', '{"hooks": {"Stop": {}}}'])
def test_broken_settings_are_left_untouched(settings, home, overlay, broken):
    settings.write_text(broken)
    with pytest.raises(SystemExit):
        install(settings, home, overlay)
    assert settings.read_text() == broken
    assert [p.name for p in settings.parent.iterdir()] == ["settings.json"]
    assert not home.exists()


def test_symlink_is_preserved(settings, home, overlay, tmp_path):
    real = tmp_path / "dotfiles.json"
    settings.rename(real)
    settings.symlink_to(real)
    install(settings, home, overlay)
    assert settings.is_symlink() and ours(load(real))


def test_permissions_are_preserved(settings, home, overlay):
    settings.chmod(0o600)
    backup = install(settings, home, overlay)
    assert settings.stat().st_mode & 0o777 == 0o600
    assert backup.stat().st_mode & 0o777 == 0o600


def test_missing_settings_file_is_created(settings, home, overlay):
    settings.unlink()
    assert install(settings, home, overlay) is None
    assert ours(load(settings))


# --- several accounts, each with its own folder

def test_finds_the_settings_of_every_account(tmp_path):
    for name in (".claude-work", ".claude-new", ".claude-backup"):
        (tmp_path / name).mkdir()
    (tmp_path / ".claude-work/settings.json").write_text("{}")
    (tmp_path / ".claude-new/.claude.json").write_text("{}")  # signed in, but no settings yet
    (tmp_path / ".claude-notes.md").write_text("")
    default, new, work = (tmp_path / name / "settings.json" for name in (".claude", ".claude-new", ".claude-work"))
    assert settings_files(tmp_path, {}) == [default, new, work]
    assert settings_files(tmp_path, {"CLAUDE_CONFIG_DIR": str(tmp_path / ".claude-work")}) == [default, new, work]
    elsewhere = tmp_path / "elsewhere"
    assert settings_files(tmp_path, {"CLAUDE_CONFIG_DIR": str(elsewhere)}) == [default, new, work, elsewhere / "settings.json"]


@pytest.mark.parametrize("states, expected", [
    (["connected"], "connected"), (["connected", "connected"], "connected"), (["absent", "absent"], "absent"),
    (["connected", "absent"], "outdated"), (["connected", "outdated"], "outdated")])
def test_one_state_for_all_accounts(states, expected):
    assert combined(states) == expected


@pytest.fixture
def accounts(tmp_path):
    files = [tmp_path / name / "settings.json" for name in (".claude", ".claude-work")]
    for file in files:
        file.parent.mkdir()
        file.write_text(json.dumps(ORIGINAL))
    return files


def installer(tmp_path, action):
    env = {"HOME": str(tmp_path), "WINAITOOLS_OVERLAY_DIR": str(tmp_path / "overlay"), "PATH": "/usr/bin:/bin", "PYTHONUTF8": "1"}
    return subprocess.run([sys.executable, str(SOURCE / "install.py"), action], env=env, capture_output=True, text=True)


def test_every_account_is_connected_and_disconnected(tmp_path, accounts):
    assert installer(tmp_path, "status").stdout == "absent\n"
    assert installer(tmp_path, "install").returncode == 0
    assert all(OURS in file.read_text() for file in accounts)
    assert installer(tmp_path, "status").stdout == "connected\n"
    accounts[1].write_text(json.dumps(ORIGINAL))
    assert installer(tmp_path, "status").stdout == "outdated\n"  # so that the overlay connects it as well
    assert installer(tmp_path, "install").returncode == 0
    assert installer(tmp_path, "uninstall").returncode == 0
    assert [load(file) for file in accounts] == [ORIGINAL, ORIGINAL]
    assert not (tmp_path / ".local/share/winaitools").exists()


def test_one_unreadable_account_leaves_all_untouched(tmp_path, accounts):
    before = accounts[0].read_text()
    accounts[1].write_text("{ broken")
    done = installer(tmp_path, "install")
    assert done.returncode == 1 and ".claude-work" in done.stderr
    assert (accounts[0].read_text(), accounts[1].read_text()) == (before, "{ broken")
    assert not (tmp_path / ".local/share/winaitools").exists()
