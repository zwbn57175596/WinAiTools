import os
import subprocess
import sys
import time

import pytest

import install
import overlay_hook
import processes


@pytest.fixture(params=["proc", "ps"])
def lookup(request, monkeypatch):
    """Both ways to ask work on Linux, so the one for macOS is tried here as well."""
    if request.param == "proc" and sys.platform == "darwin":
        pytest.skip("macOS has no /proc")
    monkeypatch.setattr(processes, "MAC", request.param == "ps")


def test_finds_a_process(lookup):
    me = processes.find(os.getpid())
    assert me.parent == os.getppid()
    assert "py" in me.name.lower()  # "Python" on macOS
    assert me == processes.find(os.getpid())


def test_a_dead_process_is_gone_even_before_it_is_collected(lookup):
    child = subprocess.Popen(["sleep", "30"])
    assert (processes.find(child.pid).name, processes.find(child.pid).parent) == ("sleep", os.getpid())
    child.kill()
    deadline = time.monotonic() + 5
    while processes.find(child.pid) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert processes.find(child.pid) is None
    child.wait()
    assert processes.find(child.pid) is None


def test_tells_when_several_processes_started_at_once(lookup):
    child = subprocess.Popen(["sleep", "30"])
    dead = subprocess.Popen(["sleep", "30"])
    dead.kill()
    dead.wait()
    try:
        assert processes.started([child.pid, dead.pid]) == {child.pid: processes.find(child.pid).started}
    finally:
        child.kill()
        child.wait()


def test_no_answer_from_ps_does_not_mean_that_everything_is_dead(monkeypatch):
    monkeypatch.setattr(processes, "MAC", True)
    monkeypatch.setattr(processes, "_run_ps", lambda *options: "")
    assert processes.started([7]) is None


def test_reads_the_arguments(lookup):
    child = subprocess.Popen(["sleep", "30.5"])
    try:
        assert "30.5" in processes.arguments(child.pid)
        assert processes.arguments(2**22 + 1) in ([], [""])
    finally:
        child.kill()
        child.wait()


@pytest.mark.parametrize("line, expected", [
    ("  501 ttys003  S+   Thu Dec 24 01:10:49 2026     claude\n", ("claude", 501, 3)),
    ("    1 ttys012  Ss   Thu Dec  4 01:10:49 2026     -zsh\n", ("zsh", 1, 12)),
    ("  900 ??       S    Thu Dec 24 01:10:49 2026     /Applications/My IDE.app/Contents/MacOS/agy\n", ("agy", 900, None)),
    ("  900 ttys003  Z+   Thu Dec 24 01:10:49 2026     (claude)\n", None),
    ("", None),
])
def test_understands_what_ps_says_on_a_mac(monkeypatch, line, expected):
    monkeypatch.setattr(processes, "MAC", True)
    monkeypatch.setattr(processes, "_ps", lambda pid, columns: line)
    found = processes.find(7)
    assert (found and found[:3]) == expected


def test_on_a_mac_messages_name_the_program_and_the_terminal(monkeypatch):
    monkeypatch.setattr(processes, "MAC", True)
    monkeypatch.setattr(processes, "_ps", lambda pid, columns: "1 ttys003 S+ Thu Dec 24 01:10:49 2026 claude")
    environ = {"__CFBundleIdentifier": "com.apple.Terminal"}
    assert overlay_hook.place(7, environ) == {"tty": 3, "app": "com.apple.Terminal"}
    assert overlay_hook.place(7, {**environ, "TMUX": "x"}) == {"tty": None, "app": ""}  # tmux may have been started elsewhere


def test_the_shared_folder_on_a_mac(monkeypatch, tmp_path):
    monkeypatch.setattr(processes, "MAC", True)
    monkeypatch.delenv("WINAITOOLS_OVERLAY_DIR", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert install.overlay_dir() == tmp_path / "Library/Application Support/WinAiTools/overlay"


def test_every_hook_module_is_installed():
    ours = {name for name in os.listdir(install.SOURCE) if name.endswith(".py") and not name.startswith(("install", "doctor"))}
    assert set(install.FILES) == ours
