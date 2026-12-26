import json
import os
import shlex
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import events, names

import agy_hook
from agy_hook import on_ide_hook
from agy_ide import Turns, Watcher, is_ide

HOOK = Path(__file__).resolve().parents[1] / "agy_hook.py"
QUESTION = {"question": "Which database?", "options": ["Postgres", "SQLite"], "is_multi_select": False}
DONE, RUNNING, WAITING = 3, 2, 9


@pytest.fixture
def data(tmp_path):
    folder = tmp_path / "antigravity"
    (folder / "conversations").mkdir(parents=True)
    with sqlite3.connect(folder / "conversation_summaries.db") as db:
        db.execute("create table conversation_summaries (conversation_id text, status text)")
    return folder


@pytest.fixture
def turns(tmp_path):
    return Turns(tmp_path / "state", os.getpid())


@pytest.fixture
def hook(box, turns, data):
    def call(event, conversation="m1", root="m1", **fields):
        payload = {"hookEventName": event, "conversationId": conversation, "rootConversationId": root, "workspacePaths": ["/w/proj"],
                   "transcriptPath": str(data / "brain" / conversation / "logs/transcript.jsonl"), **fields}
        return on_ide_hook(payload, box, turns)
    return call


def steps(data, *statuses, conversation="m1"):
    with sqlite3.connect(data / "conversations" / f"{conversation}.db") as db:
        db.execute("create table if not exists steps (idx integer primary key, status integer)")
        for idx, status in enumerate(statuses):
            db.execute("insert or replace into steps values (?, ?)", (idx, status))


def summary(data, status, conversation="m1"):
    with sqlite3.connect(data / "conversation_summaries.db") as db:
        db.execute("delete from conversation_summaries where conversation_id = ?", (conversation,))
        db.execute("insert into conversation_summaries values (?, ?)", (conversation, f"CASCADE_RUN_STATUS_{status}"))


def kinds(box):
    return [event["kind"] for event in events(box.root)]


def start(hook, first=0, **fields):
    return hook("PreInvocation", invocationNum=0, initialNumSteps=first, **fields)


def test_work_and_stopping_are_reported_and_nothing_waits(box, app, hook, data):
    path = data / "brain/m1/logs/transcript.jsonl"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"type": "PLANNER_RESPONSE", "content": "要提交吗？"}))
    assert start(hook) == {}
    run = {"toolCall": {"name": "run_command", "args": {"CommandLine": "ls", "BypassSandbox": True}}}
    assert hook("PreToolUse", **run) == {}
    assert hook("PostToolUse", **run) == {}
    began = time.monotonic()
    assert hook("Stop", fullyIdle=True) == {}
    assert time.monotonic() - began < 1
    seen = events(box.root)
    assert [event["kind"] for event in seen] == ["prompt", "tool", "settled", "stop"]
    assert {(event["source"], event["tty"], event["cwd"], event["session"]) for event in seen} == {("IDE", None, "/w/proj", "m1")}
    assert (seen[1]["text"], seen[3]["text"], seen[3]["background"]) == ("ls", "要提交吗？", False)
    assert names(box.requests) == []


def test_an_error_is_reported(box, app, hook):
    hook("Stop", terminationReason="ERROR", error="Error 400")
    assert [(e["kind"], e["text"]) for e in events(box.root)] == [("failure", "Error 400")]


def test_a_question_can_be_answered(box, app, hook):
    app.answer_next(action="answer", answers={"Which database?": ["SQLite"]})
    answer = hook("PreToolUse", toolCall={"name": "ask_question", "args": {"questions": [QUESTION]}})
    assert answer["decision"] == "deny" and answer["reason"].endswith("Which database? → SQLite")
    assert (app.seen[0]["source"], app.seen[0]["blocking"]) == ("IDE", True)


def test_a_question_does_not_wait_without_the_overlay(box, hook):
    assert hook("PreToolUse", toolCall={"name": "ask_question", "args": {"questions": [QUESTION]}}) == {}


def test_a_wait_alerts_once_and_is_taken_back(box, app, hook, turns, data):
    watcher = Watcher(turns, box)
    steps(data, DONE, DONE, RUNNING)
    start(hook, first=2)
    watcher.look()
    steps(data, DONE, DONE, WAITING)
    watcher.look()
    watcher.look()
    assert kinds(box) == ["prompt", "attention"]
    assert (events(box.root)[1]["reason"], events(box.root)[1]["text"]) == ("permission_prompt", "在等你处理")
    steps(data, DONE, DONE, RUNNING)
    watcher.look()
    assert kinds(box) == ["prompt", "attention", "tool"]


def test_a_wait_left_over_from_an_earlier_turn_does_not_count(box, app, hook, turns, data):
    steps(data, DONE, WAITING, RUNNING)
    start(hook, first=2)
    Watcher(turns, box).look()
    assert kinds(box) == ["prompt"]


def test_a_subagents_wait_belongs_to_the_main_session(box, app, hook, turns, data):
    watcher = Watcher(turns, box)
    start(hook)
    start(hook, conversation="sub1")
    hook("Stop", fullyIdle=False)
    steps(data, WAITING, conversation="sub1")
    watcher.look()
    assert [(e["kind"], e["session"]) for e in events(box.root)] == [("prompt", "m1"), ("stop", "m1"), ("attention", "m1")]
    steps(data, DONE, conversation="sub1")
    watcher.look()
    assert (kinds(box)[-1], events(box.root)[-1]["background"]) == ("cleared", True)
    hook("Stop", conversation="sub1", fullyIdle=True)
    assert len(kinds(box)) == 4


def test_the_stop_button_is_noticed(box, app, hook, turns, data):
    watcher = Watcher(turns, box)
    summary(data, "IDLE")  # still what the last turn left behind
    start(hook)
    watcher.look()
    assert kinds(box) == ["prompt"]
    summary(data, "RUNNING")
    watcher.look()
    (box.requests / "question-m1-0.json").write_text(json.dumps({"session": "m1", "agent": ""}))
    summary(data, "IDLE")
    watcher.look()
    watcher.look()
    assert kinds(box) == ["prompt", "interrupted"]
    assert names(box.requests) == []


def test_a_turn_that_stopped_properly_was_not_interrupted(box, app, hook, turns, data):
    watcher = Watcher(turns, box)
    start(hook)
    summary(data, "RUNNING")
    watcher.look()
    hook("Stop", fullyIdle=True)
    summary(data, "IDLE")
    watcher.look()
    assert kinds(box) == ["prompt", "stop"]


@pytest.mark.parametrize("content", [None, b"not a database", b""])
def test_a_database_it_cannot_read_only_costs_the_alert(box, app, hook, turns, data, content):
    for path in (data / "conversations/m1.db", data / "conversation_summaries.db"):
        path.unlink(missing_ok=True)
        if content is not None:
            path.write_bytes(content)
    start(hook)
    Watcher(turns, box).look()
    assert kinds(box) == ["prompt"]
    assert not (content is None and (data / "conversations/m1.db").exists())


def test_an_alert_waits_for_the_overlay(box, hook, turns, data):
    start(hook)
    steps(data, WAITING)
    watcher = Watcher(turns, box)
    watcher.look()
    assert kinds(box) == []
    (box.root / "app.json").write_text("{}")
    watcher.look()
    assert kinds(box) == ["attention"]


def test_closing_the_ide_ends_every_session_once(box, app, hook, turns):
    start(hook)
    start(hook, conversation="sub1")
    start(hook, conversation="m2", root="m2")
    Watcher(turns, box).end()
    assert sorted((e["kind"], e["session"]) for e in events(box.root))[:2] == [("end", "m1"), ("end", "m2")]
    assert kinds(box).count("end") == 2
    assert turns.all() == {}


def test_a_passing_file_error_does_not_end_the_watch(box, app, tmp_path, monkeypatch):
    ide = subprocess.Popen(["sleep", "30"])
    turns = Turns(tmp_path / "state", ide.pid)
    turns.begin("m1", "m1", "/w/proj", tmp_path, 0)
    looks = []

    def look(self):
        looks.append(ide.poll())  # also reaps it
        if len(looks) == 3:
            ide.kill()
        if len(looks) == 1:
            raise OSError("the Windows drive is busy")
        return True

    monkeypatch.setattr(Watcher, "look", look)
    monkeypatch.setattr(agy_hook, "LOOK_EVERY", 0.05)
    monkeypatch.setattr(agy_hook, "WATCH_EVERY", 0.05)
    agy_hook.watch_ide(turns, box)
    assert len(looks) > 2
    assert kinds(box) == ["end"]


def test_only_one_watcher_runs(turns):
    first = turns.lock()
    assert first and turns.lock() is None
    first.close()
    assert turns.lock()


def test_a_strange_conversation_id_is_refused(box, app, turns, hook):
    with pytest.raises(ValueError):
        start(hook, conversation="../../x")


# Stands in for the IDE's agy: runs the commands it is given through sh.
AGY = "import subprocess, sys\nfor line in sys.stdin: subprocess.run(['sh', '-c', line]); print('done', flush=True)"


def test_the_whole_way_with_a_real_process(box, app, tmp_path, data):
    env = {**os.environ, "WINAITOOLS_OVERLAY_DIR": str(box.root), "HOME": str(tmp_path)}
    ide = subprocess.Popen([sys.executable, "-c", AGY, "--hub", "--hub-port=1"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
    deadline = time.monotonic() + 8
    while not is_ide(ide.pid) and time.monotonic() < deadline:
        time.sleep(0.01)  # its command line can be read only a moment after the start
    assert is_ide(ide.pid) and not is_ide(os.getpid())
    payload = {"hookEventName": "PreInvocation", "conversationId": "m1", "rootConversationId": "m1", "invocationNum": 0, "initialNumSteps": 0,
               "workspacePaths": ["/w/proj"], "transcriptPath": str(data / "brain/m1/logs/transcript.jsonl")}
    ide.stdin.write(f"printf %s {shlex.quote(json.dumps(payload))} | {sys.executable} {HOOK} hook\n")
    ide.stdin.flush()
    ide.stdout.readline()

    def until(want):
        deadline = time.monotonic() + 8
        while kinds(box) != want and time.monotonic() < deadline:
            time.sleep(0.05)
        assert kinds(box) == want

    steps(data, WAITING)
    until(["prompt", "attention"])
    ide.stdin.close()
    ide.wait(5)
    until(["prompt", "attention", "end"])
