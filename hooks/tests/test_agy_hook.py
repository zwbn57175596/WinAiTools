import json
import os
import shlex
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from conftest import events, names

import agy_hook
import processes
from agy_hook import State, on_hook, on_status

HOOK = Path(__file__).resolve().parents[1] / "agy_hook.py"
MAIN = {"conversationId": "m1", "rootConversationId": "m1", "workspacePaths": ["/w/proj"]}
SUB = {**MAIN, "conversationId": "sub1"}
QUESTION = {"question": "Which database?", "options": ["Postgres", "SQLite"], "is_multi_select": False}


def call(name, args, base=MAIN, event="PreToolUse"):
    return {**base, "hookEventName": event, "toolCall": {"id": "c1", "name": name, "args": args}}


def status(**fields):
    return {"conversation_id": "m1", "cwd": "/w/proj", "agent_state": "working", **fields}


RUN = call("run_command", {"CommandLine": "touch a\ntouch b", "toolSummary": "Touch files"})
ASK = call("ask_question", {"questions": [QUESTION]})


@pytest.fixture
def state(tmp_path):
    return State(tmp_path / "agy", os.getpid())


@pytest.fixture
def seen(state):
    """A session whose status line has run."""
    state.write({"conversation": "m1", "mode": "", "pending": False, "queued": False})
    return state


@pytest.fixture
def gemini(tmp_path):
    return tmp_path / "gemini"


@pytest.fixture
def hook(box, seen, gemini):
    return lambda payload: on_hook(payload, box, seen, gemini)


def kinds(box):
    return [event["kind"] for event in events(box.root)]


def waiting(box, kind):
    """Blocks until a request of that kind is there."""
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        found = list(box.requests.glob(f"{kind}-*.json"))
        if found:
            return found[0]
        time.sleep(0.005)
    raise AssertionError(f"no {kind} request")


# --- sessions that must be left alone

@pytest.mark.parametrize("payload", [
    RUN, ASK, {**MAIN, "hookEventName": "Stop", "fullyIdle": True}, {**MAIN, "hookEventName": "PreInvocation", "invocationNum": 0}])
def test_without_a_status_line_nothing_happens(box, app, state, gemini, payload):
    assert on_hook(payload, box, state, gemini) == {}
    assert names(box.events) == names(box.requests) == []


def test_a_state_left_by_another_process_does_not_count(box, app, seen, gemini):
    data = json.loads(seen.path.read_text())
    seen.path.write_text(json.dumps({**data, "started": 1}))
    assert seen.read() is None
    assert on_hook(RUN, box, seen, gemini) == {}


@pytest.mark.parametrize("payload", [RUN, ASK, {**MAIN, "hookEventName": "Stop", "fullyIdle": True}])
def test_overlay_not_running(box, hook, payload):
    assert hook(payload) == {}
    assert names(box.events) == names(box.requests) == []


# --- what it is doing

def test_a_prompt_ends_the_wait_for_a_reply(box, app, hook, seen):
    (box.requests / "reply-m1-0.json").write_text("{}")
    assert hook({**MAIN, "hookEventName": "PreInvocation", "invocationNum": 0}) == {}
    assert names(box.requests) == []
    [event] = events(box.root)
    assert (event["kind"], event["session"], event["cwd"], event["source"], event["agent"]) == ("prompt", "m1", "/w/proj", "agy", "")
    assert seen.busy


def test_later_model_calls_and_subagents_are_not_prompts(box, app, hook, seen):
    hook({**MAIN, "hookEventName": "PreInvocation", "invocationNum": 1})
    assert seen.busy
    seen.busy = False
    hook({**SUB, "hookEventName": "PreInvocation", "invocationNum": 0})
    assert not seen.busy
    assert kinds(box) == []


@pytest.mark.parametrize("name, args, text", [
    ("run_command", {"CommandLine": "ls -la", "toolSummary": "List files"}, "List files"),
    ("run_command", {"CommandLine": "ls -la\npwd"}, "ls -la"),
    ("write_file", {"Path": "/w/a.txt"}, "写入 a.txt"),
    ("edit_file", {"Path": "/w/a.txt"}, "编辑 a.txt"),
    ("read_file", {"Path": "/w/a.txt"}, "读取 a.txt"),
    ("search_web", {"query": "x"}, "search_web"),
])
def test_tool_calls_say_what_they_do(box, app, hook, seen, name, args, text):
    seen.write({**seen.read(), "mode": "auto"})
    assert hook(call(name, args)) == {}
    [event] = events(box.root)
    assert (event["kind"], event["text"]) == ("tool", text)


def test_a_finished_call_settles_its_request(box, app, hook):
    app.answer_next(action="release")
    hook(RUN)
    hook({**RUN, "hookEventName": "PostToolUse", "result": "ok"})
    assert events(box.root)[-1]["kind"] == "settled"
    assert events(box.root)[-1]["digest"] == app.seen[0]["digest"] != ""


# --- approving

def test_the_request_shows_everything(box, app, hook):
    app.answer_next(action="release")
    hook(call("run_command", {"CommandLine": "rm a\nrm b", "BypassSandbox": True, "toolSummary": "x"}, SUB))
    [request] = app.seen
    assert (request["type"], request["tool"], request["blocking"], request["source"]) == ("permission", "命令行", True, "agy")
    assert (request["session"], request["agent"]) == ("m1", "sub1")
    assert request["detail"].startswith("⚠ 不在沙盒里运行\nrm a\nrm b")


@pytest.mark.parametrize("action, output", [
    ("allow", {"decision": "auto_approve"}),
    ("deny", {"decision": "deny", "reason": "用户在会话浮窗里拒绝了这次操作"}),
    ("release", {}), ("reply", {}), (None, {}),
])
def test_decisions(box, app, hook, action, output):
    app.answer_next(action=action)
    assert hook(RUN) == output


@pytest.mark.parametrize("mode, settings", [
    ("auto", {}), ("", {"permissions": {"allow": ["command(touch)", "command(*)"]}}), ("", {"toolPermission": "always-proceed"}), ("", "{oops")])
def test_no_card_unless_agy_is_certain_to_ask(box, app, hook, seen, gemini, mode, settings):
    seen.write({**seen.read(), "mode": mode})
    (gemini / "antigravity-cli").mkdir(parents=True)
    (gemini / "antigravity-cli/settings.json").write_text(settings if isinstance(settings, str) else json.dumps(settings))
    assert hook(RUN) == {}
    assert names(box.requests) == []
    assert kinds(box) == ["tool"]


# --- questions

def test_a_question_is_answered_through_a_refusal(box, app, hook):
    app.answer_next(action="answer", answers={"Which database?": ["SQLite"]})
    assert hook(ASK) == {"decision": "deny", "reason": "这不是拒绝：用户已在会话浮窗里回答了这个问题，请按答案继续。\nWhich database? → SQLite"}
    assert app.seen[0]["questions"] == [{"question": "Which database?", "multiSelect": False, "options": [{"label": "Postgres"}, {"label": "SQLite"}]}]
    assert app.seen[0]["blocking"] is True


@pytest.mark.parametrize("answer", [
    {"action": "answer", "answers": {"Which database?": ["MySQL"]}}, {"action": "answer", "answers": {}}, {"action": "release"}, {"action": "allow"}])
def test_a_bad_answer_goes_back_to_the_terminal(box, app, hook, answer):
    app.answer_next(**answer)
    assert hook(ASK) == {}


@pytest.mark.parametrize("questions", [None, [], ["x"], [{"question": "a", "options": []}], [{"question": "a", "options": [1]}]])
def test_a_question_it_cannot_show_stays_in_the_terminal(box, app, hook, questions):
    assert hook(call("ask_question", {"questions": questions})) == {}
    assert names(box.requests) == []


# --- stopping

@pytest.fixture
def transcript(tmp_path):
    path = tmp_path / "transcript.jsonl"
    lines = [{"type": "PLANNER_RESPONSE", "content": "先看看"}, {"type": "USER_INPUT", "content": "x"},
             {"type": "PLANNER_RESPONSE", "content": "做完了。\n\n要提交吗？"}, {"type": "PLANNER_RESPONSE", "tool_calls": []}, {"type": "GENERIC", "content": "y"}]
    path.write_text("\n".join(json.dumps(line, ensure_ascii=False) for line in lines) + "\n{half")
    return path


def stopped(transcript="", **fields):
    return {**MAIN, "hookEventName": "Stop", "fullyIdle": True, "terminationReason": "NO_TOOL_CALL", "transcriptPath": str(transcript), **fields}


def test_a_reply_continues_the_session(box, app, hook, seen, transcript):
    seen.busy = True
    app.answer_next(action="reply", text=" 提交 ")
    assert hook(stopped(transcript)) == {"decision": "continue", "reason": "用户在会话浮窗里回复：提交"}
    [event] = events(box.root)
    assert (event["kind"], event["text"], event["background"]) == ("stop", "做完了。\n\n要提交吗？", False)
    assert "blocking" not in app.seen[0]
    assert seen.busy  # it goes on, so an Esc from here on is an interruption


@pytest.mark.parametrize("answer", [{"action": "reply", "text": " "}, {"action": "reply"}, {"action": "release"}])
def test_no_reply_lets_it_stop(box, app, hook, seen, answer):
    seen.busy = True
    app.answer_next(**answer)
    assert hook(stopped()) == {}
    assert not seen.busy
    assert events(box.root)[0]["text"] == ""


def test_an_error_is_reported(box, app, hook):
    app.answer_next(action="release")
    hook(stopped(terminationReason="ERROR", error="Error 400"))
    [event] = events(box.root)
    assert (event["kind"], event["text"]) == ("failure", "Error 400")


def test_it_does_not_wait_while_subagents_run(box, app, hook, seen, transcript):
    # Waiting here would hold up what the subagents report back.
    assert hook(stopped(transcript, fullyIdle=False)) == {}
    [event] = events(box.root)
    assert (event["kind"], event["background"]) == ("stop", True)


def test_a_subagents_approval_survives_the_stop(box, app, hook, seen):
    seen.write({**seen.read(), "pending": True})
    hook(stopped(fullyIdle=False))
    assert kinds(box) == ["stop", "attention"]


def test_a_subagent_that_stops_says_nothing(box, app, hook, seen):
    seen.busy = True
    assert hook({**stopped(), **SUB}) == {}
    assert kinds(box) == [] and seen.busy


# --- the status line

@pytest.fixture
def update(box, seen):
    return lambda **fields: on_status(status(**fields), box, seen)


def test_the_first_status_announces_the_session(box, app, state):
    on_status(status(conversation_id="", agent_state="initializing"), box, state)
    assert kinds(box) == []
    on_status(status(conversation_title="修 bug", cycle_mode="auto"), box, state)
    [event] = events(box.root)
    assert (event["kind"], event["session"], event["title"], event["source"]) == ("start", "m1", "修 bug", "agy")
    assert state.read()["mode"] == "auto"


def test_the_state_is_kept_without_the_overlay(box, state):
    on_status(status(cycle_mode="auto"), box, state)
    assert state.read()["mode"] == "auto"
    assert names(box.events) == []


def test_an_approval_prompt_alerts_once_and_is_taken_back(box, app, update):
    update(agent_state="tool_use", tool_confirmation_pending=True)
    update(agent_state="tool_use", tool_confirmation_pending=True)
    [event] = events(box.root)
    assert (event["kind"], event["reason"], event["text"]) == ("attention", "permission_prompt", "在等你批准")
    update()
    assert kinds(box) == ["attention", "tool"]


def test_a_subagents_prompt_leaves_the_idle_session_idle(box, app, update):
    update(agent_state="idle", tool_confirmation_pending=True)
    update(agent_state="idle", subagents=[{"name": "a", "status": "running"}])
    assert kinds(box) == ["attention", "cleared"]
    assert events(box.root)[-1]["background"] is True


def test_typing_in_the_terminal_ends_the_wait(box, app, hook, update):
    result = []
    thread = threading.Thread(target=lambda: result.append(hook(stopped())))
    thread.start()
    waiting(box, "reply")
    update(pending_input_count=1)
    thread.join(5)
    assert result == [{}]


def test_an_interruption_is_noticed_once(box, app, update, seen):
    seen.busy = True
    update(agent_state="idle")
    update(agent_state="idle")
    assert kinds(box) == ["interrupted"]


def test_esc_takes_back_what_the_killed_hooks_were_waiting_for(box, app, update, seen):
    # agy kills a waiting hook outright, so nobody else would remove its request.
    for kind, agent in (("reply", ""), ("permission", ""), ("question", ""), ("permission", "sub1")):
        (box.requests / f"{kind}-m1-{agent}0.json").write_text(json.dumps({"agent": agent}))
    update(agent_state="idle")
    assert names(box.requests) == ["permission-m1-sub10.json"]


def test_an_idle_session_that_stopped_properly_was_not_interrupted(box, app, update):
    update(agent_state="idle")
    assert kinds(box) == []


def test_another_conversation_replaces_the_old_one(box, app, update):
    (box.requests / "reply-m1-0.json").write_text("{}")
    update(conversation_id="m2", agent_state="idle")
    assert [(e["kind"], e["session"]) for e in events(box.root)] == [("end", "m1"), ("start", "m2")]
    assert names(box.requests) == []


# --- as a process

def run_hook(mode, box, home, stdin, **extra):
    env = {**os.environ, "WINAITOOLS_OVERLAY_DIR": str(box.root), "HOME": str(home), **extra}
    return subprocess.run([sys.executable, str(HOOK), mode], input=stdin, capture_output=True, env=env, timeout=10)


@pytest.mark.parametrize("stdin", [b"", b"nonsense", b"[]", b'{"hookEventName": "PreToolUse"}'])
def test_bad_input_leaves_everything_to_agy(box, app, tmp_path, stdin):
    done = run_hook("hook", box, tmp_path, stdin)
    assert (done.returncode, json.loads(done.stdout), done.stderr) == (0, {}, b"")


def test_the_status_line_stays_empty_and_the_title_does_not(box, app, tmp_path):
    payload = json.dumps(status(conversation_id="")).encode()
    assert run_hook("status", box, tmp_path, payload).stdout == b""
    assert run_hook("title", box, tmp_path, payload).stdout == b"proj"
    assert run_hook("status", box, tmp_path, b"nonsense").returncode == 0


# Stands in for agy: runs the commands it is given through sh, the way agy does.
AGY = "import subprocess, sys\nfor line in sys.stdin: subprocess.run(['sh', '-c', line]); print('done', flush=True)"


@pytest.fixture
def agy(box, app, tmp_path):
    env = {**os.environ, "WINAITOOLS_OVERLAY_DIR": str(box.root), "HOME": str(tmp_path)}
    process = subprocess.Popen([sys.executable, "-c", AGY], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
    yield process
    process.kill()
    process.wait()


def do(agy, mode, payload, wait=True):
    agy.stdin.write(f"printf %s {shlex.quote(json.dumps(payload))} | {sys.executable} {HOOK} {mode}\n")
    agy.stdin.flush()
    if wait:
        while agy.stdout.readline() != "done\n":
            pass


def test_leaving_agy_ends_its_session(box, agy, tmp_path):
    do(agy, "status", status())
    assert kinds(box) == ["start"]
    agy.stdin.close()
    agy.wait(5)
    deadline = time.monotonic() + 8
    while kinds(box) != ["start", "end"] and time.monotonic() < deadline:
        time.sleep(0.05)
    assert kinds(box) == ["start", "end"]
    time.sleep(0.2)
    assert names(tmp_path / ".local/share/winaitools/agy") == []


def _within(pid, ancestor):
    """Another run of these tests may have the same hook running."""
    while pid > 1 and pid != ancestor:
        process = processes.find(pid)
        pid = process.parent if process else 0
    return pid == ancestor


def test_a_cancelled_hook_takes_its_request_back(box, agy):
    do(agy, "status", status())
    do(agy, "hook", RUN, wait=False)
    waiting(box, "permission")
    [pid] = [int(p) for p in subprocess.run(["pgrep", "-f", f"{HOOK} hook"], capture_output=True, text=True).stdout.split()
             if _within(int(p), agy.pid) and processes.find(int(p)).name.lower().startswith("python")]
    os.kill(pid, signal.SIGTERM)
    while agy.stdout.readline() != "done\n":
        pass
    assert names(box.requests) == []
