import fcntl
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from conftest import events, names

import codex_hook
import processes
from codex_hook import Client, on_hook

BASE = {"session_id": "c1", "cwd": "/w/proj", "permission_mode": "default"}
RUN = {"tool_name": "Bash", "tool_input": {"command": "touch a"}}
ASKED = {"tool_name": "Bash", "tool_input": {"command": "touch a", "description": "Need it?", "sandbox_permissions": "require_escalated"}}
QUESTION = {"tool_name": "request_user_input", "tool_input": {"questions": [{"question": "Which database?"}]}}


@pytest.fixture
def me():
    return [Client(os.getpid(), processes.find(os.getpid()).started)]


@pytest.fixture
def hook(box, me):
    sent = []

    def run(event, clients=me, works=True, **fields):
        return on_hook({**BASE, "hook_event_name": event, **fields}, box, clients, lambda *message: sent.append(message) or works)
    run.sent = sent
    return run


def last(box):
    return events(box.root)[-1]


def soon(test):
    deadline = time.monotonic() + 5
    while not test() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert test()


@pytest.mark.parametrize("event, kind", [("SessionStart", "start"), ("SessionEnd", "end"), ("UserPromptSubmit", "prompt"), ("Interrupt", "interrupted")])
def test_events(box, app, hook, event, kind):
    assert hook(event) == ""
    assert {name: last(box)[name] for name in ("kind", "session", "cwd", "source", "agent")} == {
        "kind": kind, "session": "c1", "cwd": "/w/proj", "source": "Codex", "agent": ""}


def test_nothing_happens_without_the_overlay(box, hook):
    assert hook("PermissionRequest", **ASKED) == ""
    assert (names(box.events), names(box.requests)) == ([], [])


@pytest.mark.parametrize("action", ["allow", "deny"])
def test_approval(box, app, hook, action):
    app.answer_next("permission", action=action)
    decision = json.loads(hook("PermissionRequest", **ASKED))["hookSpecificOutput"]
    assert (decision["hookEventName"], decision["decision"]["behavior"]) == ("PermissionRequest", action)
    [request] = app.seen
    assert (request["blocking"], request["tool"], request["source"]) == (True, "Bash", "Codex")
    assert request["detail"].splitlines() == ["⚠ 不在沙盒里运行", "touch a", "description: Need it?"]


@pytest.mark.parametrize("answer", [{"action": "release"}, {"action": "other"}, {"action": "allow", "id": "wrong"}])
def test_anything_else_leaves_the_decision_to_the_terminal(box, app, hook, answer):
    app.answer_next("permission", **answer)
    assert hook("PermissionRequest", **ASKED) == ""


def test_the_call_that_settles_a_request_is_recognised(box, app, hook):
    app.answer_next("permission", action="allow")
    hook("PermissionRequest", **ASKED)
    hook("PostToolUse", **RUN)
    assert (last(box)["kind"], last(box)["digest"]) == ("settled", app.seen[0]["digest"])


def test_escape_takes_back_the_request_of_the_killed_hook(box, app, hook):
    (box.requests / "permission-c1-0.json").write_text(json.dumps({"digest": "x"}))
    (box.requests / "permission-c2-0.json").write_text(json.dumps({"digest": "x"}))
    hook("Interrupt")
    assert names(box.requests) == ["permission-c2-0.json"]


def test_questions_are_announced_unless_codex_refuses_to_ask_them(box, app, hook, tmp_path):
    turn = '{"payload":{"collaboration_mode_kind":"%s"}}\n'
    transcript = tmp_path / "rollout.jsonl"
    transcript.write_text(turn % "plan" + turn % "default" + '{"text":"half a li')
    hook("PreToolUse", **QUESTION, transcript_path=str(transcript))
    assert events(box.root) == []
    transcript.write_text(turn % "default" + turn % "plan")
    for path in (str(transcript), str(tmp_path / "missing"), None):  # when in doubt, tell the user
        hook("PreToolUse", **QUESTION, transcript_path=path)
    assert [event["kind"] for event in events(box.root)] == ["attention"] * 3
    assert (last(box)["kind"], last(box)["text"]) == ("attention", "Which database?")
    hook("PreToolUse", **RUN)
    assert (last(box)["kind"], last(box)["text"]) == ("tool", "touch a")


def test_a_reply_is_queued_as_the_users_words(box, app, hook):
    app.answer_next("reply", action="reply", text=" --可以\n继续 ")
    hook("Stop", last_assistant_message="May I?")
    assert hook.sent == [("c1", "--可以\n继续")]
    assert (last(box)["kind"], last(box)["text"]) == ("stop", "May I?")


def test_a_reply_that_does_not_arrive_is_reported(box, app, hook):
    app.answer_next("reply", action="reply", text="可以")
    hook("Stop", works=False)
    assert (last(box)["kind"], last(box)["text"]) == ("attention", codex_hook.FAILED)


def test_speaking_in_the_terminal_ends_the_wait(box, app, hook):
    waiting = threading.Thread(target=hook, args=("Stop",))
    waiting.start()
    soon(lambda: names(box.requests))
    hook("UserPromptSubmit")
    waiting.join(5)
    assert not waiting.is_alive() and hook.sent == []


def test_the_wait_ends_with_the_terminal(box, app, hook):
    hook("Stop", clients=[Client(2**22 + 1, 0)])
    assert (hook.sent, names(box.requests)) == ([], [])


def test_queueing_passes_the_words_untouched(tmp_path):
    program = tmp_path / "codex"
    program.write_text(f'#!{sys.executable}\nimport json, sys\njson.dump(sys.argv[1:], open("{tmp_path}/args", "w"))\nsys.exit("bad" in sys.argv[2])\n')
    program.chmod(0o755)
    assert codex_hook.queue_with(str(program))("c1", "-x $(id) '好'\n2")
    assert json.loads((tmp_path / "args").read_text()) == ["queue", "--thread=c1", "--message=-x $(id) '好'\n2"]
    assert not codex_hook.queue_with(str(program))("bad", "a")
    assert not codex_hook.queue_with(str(tmp_path / "missing"))("c1", "a")


@pytest.mark.parametrize("arguments, expected", [
    (["codex"], True), (["codex", "resume", "--last"], True), (["codex", "-m", "x"], True), (["codex", "fix the app"], True),
    (["codex", "exec", "hi"], False), (["codex", "app-server", "--listen"], False),
    (["codex", "-a", "never", "exec", "-"], False), (["codex", "--search", "--model=x", "exec"], False), (["codex", "-m", "exec"], True), ([], True)])
def test_tells_the_terminal_program_from_the_others(arguments, expected):
    assert codex_hook.is_interactive(arguments) is expected


@pytest.mark.parametrize("arguments, expected", [
    (["codex"], False), (["codex", "explain", "app-server"], False),
    (["codex", "app-server", "--listen", "unix://", "--managed-daemon"], False), (["codex", "app-server", "--listen=unix://"], False),
    (["codex", "-c", "features.code_mode_host=true", "app-server", "--analytics-default-enabled"], True),  # the VS Code extension
    (["codex", "app-server", "--listen", "stdio://"], True), (["codex", "-a", "never", "exec", "-"], True)])
def test_says_nothing_where_no_terminal_can_show_the_session(monkeypatch, arguments, expected):
    monkeypatch.setattr(codex_hook, "session_process", lambda pid, lookup: 5)
    monkeypatch.setattr(processes, "arguments", lambda pid: arguments)
    assert codex_hook._headless() is expected


def test_only_a_single_terminal_in_the_folder_is_certain(monkeypatch):
    monkeypatch.setattr(codex_hook, "place", lambda pid, environ: {"tty": pid, "app": ""})
    one, two = Client(4, 0), Client(5, 0)
    assert [codex_hook._message(BASE, clients)["tty"] for clients in ([one], [one, two], [])] == [4, None, None]


@pytest.fixture
def terminal(monkeypatch):
    """Processes in the folder of a session, by pid."""
    there = {}
    monkeypatch.setattr(processes, "named", lambda name: list(there))
    monkeypatch.setattr(processes, "find", lambda pid: processes.Process("codex", 1, pid, "t") if pid in there else None)
    monkeypatch.setattr(processes, "arguments", lambda pid: ["codex"])
    monkeypatch.setattr(processes, "folder", lambda pid: there.get(pid, ""))
    monkeypatch.setattr(codex_hook, "WATCH_EVERY", 0.01)
    return there


def test_the_watcher_reports_the_end(box, app, terminal, tmp_path):
    terminal.update({7: "/w/proj", 8: "/w/other"})
    (box.requests / "reply-c1-0.json").write_text("{}")
    watcher = threading.Thread(target=codex_hook.watch, args=("c1", "/w/proj", box, tmp_path / "locks"), daemon=True)
    watcher.start()
    watcher.join(0.2)
    assert watcher.is_alive() and events(box.root) == []
    del terminal[7]
    watcher.join(5)
    assert (last(box)["kind"], last(box)["session"], names(box.requests), names(tmp_path / "locks")) == ("end", "c1", [], [])


def test_there_is_one_watcher_for_each_session(box, app, terminal, tmp_path):
    terminal[7] = "/w/proj"
    with open(tmp_path / "c1.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        codex_hook.watch("c1", "/w/proj", box, tmp_path)  # leaves at once
    assert events(box.root) == []


def test_the_script_never_disturbs_codex(tmp_path):
    script = Path(codex_hook.__file__)
    env = {"HOME": str(tmp_path), "PATH": "/usr/bin:/bin", "WINAITOOLS_OVERLAY_DIR": str(tmp_path / "overlay")}
    for text in ("", "[]", "{}", json.dumps({**BASE, "hook_event_name": "Stop"})):
        done = subprocess.run([sys.executable, str(script), "hook"], input=text, env=env, capture_output=True, text=True, timeout=20)
        assert (done.returncode, done.stdout, done.stderr) == (0, "", "")
