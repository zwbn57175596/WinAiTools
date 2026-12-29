import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import events, names

import processes
import session_watch
from session_watch import Register, Watcher

HOOK = Path(__file__).resolve().parents[1] / "overlay_hook.py"
WHERE = {"cwd": "/w/proj", "title": "", "tty": 3, "app": ""}


@pytest.fixture
def register(tmp_path):
    return Register(tmp_path / "claude")


@pytest.fixture
def agent():
    """Stands in for a Claude Code process."""
    started = []

    def start():
        started.append(subprocess.Popen(["sleep", "60"]))
        return started[-1]

    yield start
    for process in started:
        process.kill()
        process.wait()


def kill(process):
    process.kill()
    process.wait()


def kinds(box):
    return [(event["kind"], event["session"]) for event in events(box.root)]


def note(register, process, session):
    register.note(process.pid, {"session": session, **WHERE})


def test_a_session_whose_process_died_is_over_whatever_it_was_doing(box, app, register, agent):
    dead, alive = agent(), agent()
    note(register, dead, "s1")
    note(register, alive, "s2")
    for kind in ("reply", "permission", "question"):
        (box.requests / f"{kind}-s1-1.json").write_text("{\"session\": \"s1\"}")
    (box.requests / "reply-s2-1.json").write_text("{}")
    kill(dead)
    watcher = Watcher(register, box, clock=lambda: 0)
    assert watcher.look()
    assert ("end", "s1") in kinds(box) and ("end", "s2") not in kinds(box)
    assert names(box.requests) == ["reply-s2-1.json"]
    assert list(register.all()) == [alive.pid]


def test_a_session_that_goes_on_in_another_process_is_not_over(box, app, register, agent):
    old, new = agent(), agent()
    note(register, old, "s1")
    note(register, new, "s1")
    kill(old)
    Watcher(register, box, clock=lambda: 0).look()
    assert ("end", "s1") not in kinds(box)
    assert list(register.all()) == [new.pid]


def test_a_process_with_the_number_of_a_dead_one_is_another_one(box, app, register, agent):
    process = agent()
    note(register, process, "s1")
    path = register.folder / f"{process.pid}.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "started": "long ago"}))
    Watcher(register, box, clock=lambda: 0).look()
    assert kinds(box) == [("end", "s1")]


def test_says_once_a_minute_that_a_session_is_alive(box, app, register, agent):
    note(register, agent(), "s1")
    now = [0]
    watcher = Watcher(register, box, clock=lambda: now[0])
    for now[0] in (0, 3, 59, 60, 63):
        watcher.look()
    assert kinds(box) == [("alive", "s1")] * 2
    assert {key: events(box.root)[0][key] for key in WHERE} == WHERE


def test_when_the_processes_cannot_be_looked_up_nothing_is_over(box, app, register, agent, monkeypatch):
    note(register, agent(), "s1")
    monkeypatch.setattr(processes, "started", lambda pids: None)
    assert Watcher(register, box, clock=lambda: 0).look()
    assert kinds(box) == [] and len(register.all()) == 1


def test_a_broken_file_does_not_stop_the_others(box, app, register, agent):
    dead = agent()
    note(register, dead, "s1")
    (register.folder / "12.json").write_text("{")
    (register.folder / "13.json").write_text("[]")
    kill(dead)
    Watcher(register, box, clock=lambda: 0).look()
    assert kinds(box) == [("end", "s1")]


def test_without_the_overlay_only_the_register_is_kept(box, register, agent):
    dead, alive = agent(), agent()
    note(register, dead, "s1")
    note(register, alive, "s2")
    kill(dead)
    Watcher(register, box, clock=lambda: 0).look()
    assert kinds(box) == [] and list(register.all()) == [alive.pid]


def test_a_dead_process_is_not_registered(register, agent):
    process = agent()
    kill(process)
    note(register, process, "s1")
    assert register.all() == {}


def test_only_the_session_that_ended_is_forgotten(register, agent):
    process = agent()
    note(register, process, "new")
    register.forget(process.pid, "old")
    assert len(register.all()) == 1
    register.forget(process.pid, "new")
    assert register.all() == {}


def test_only_one_watches(register):
    lock = register.lock()
    assert register.watched() and register.lock() is None
    lock.close()
    assert not register.watched()


# --- the real program

@pytest.fixture
def home(tmp_path, box, app):
    environ = {**os.environ, "HOME": str(tmp_path / "home"), "WINAITOOLS_OVERLAY_DIR": str(box.root)}
    environ.pop("CLAUDE_CODE_ENTRYPOINT", None)
    yield environ
    # Whatever still watches leaves when nobody is registered.
    for path in (tmp_path / "home" / session_watch.STATES).glob("*.json"):
        path.unlink()


def session(home, payloads):
    """A process that runs hooks as Claude Code does and then stays open."""
    code = ("import subprocess, sys, json, time\n"
            "for p in json.loads(sys.argv[2]):\n"
            "    subprocess.run(['/bin/sh', '-c', sys.executable + ' ' + sys.argv[1] + ' event; true'], input=json.dumps(p).encode())\n"
            "print('ready', flush=True)\ntime.sleep(60)")
    process = subprocess.Popen([sys.executable, "-c", code, str(HOOK), json.dumps(payloads)], env=home, stdout=subprocess.PIPE)
    process.stdout.readline()
    return process


def until(check, seconds=12):
    deadline = time.monotonic() + seconds
    while not check() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert check()


def event(kind, session="s1"):
    return {"session_id": session, "cwd": "/w/proj", "hook_event_name": kind, "session_title": "t"}


def test_a_killed_session_disappears(home, box, tmp_path):
    process = session(home, [event("SessionStart"), event("UserPromptSubmit")])
    until(lambda: ("alive", "s1") in kinds(box))
    kill(process)
    until(lambda: ("end", "s1") in kinds(box))
    register = Register(tmp_path / "home" / session_watch.STATES)
    until(lambda: not register.watched())  # nobody left to watch


def test_clear_moves_the_process_to_the_new_session(home, box, tmp_path):
    process = session(home, [event("SessionStart"), event("SessionEnd"), event("SessionStart", "s2")])
    try:
        [entry] = Register(tmp_path / "home" / session_watch.STATES).all().values()
        assert (entry["session"], entry["title"], entry["cwd"]) == ("s2", "t", "/w/proj")
    finally:
        kill(process)


def test_runs_without_anybody_watching_are_not_registered(home, tmp_path):
    kill(session({**home, "CLAUDE_CODE_ENTRYPOINT": "sdk-cli"}, [event("SessionStart")]))
    assert Register(tmp_path / "home" / session_watch.STATES).all() == {}
