import json
import os
import pty
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import events, names

import overlay_hook
import processes
from overlay_hook import describe, detail, run

HOOK = Path(__file__).resolve().parents[1] / "overlay_hook.py"
NOTHING = (0, "", "")
BASE = {"session_id": "s1", "cwd": "/w/proj"}
QS = [
    {"question": "选哪个？", "header": "单选", "multiSelect": False,
     "options": [{"label": "A", "description": "a"}, {"label": "B", "description": "b"}]},
    {"question": "要哪些？", "header": "多选", "multiSelect": True,
     "options": [{"label": "X"}, {"label": "Y"}, {"label": "Z"}]},
]
ASK = {**BASE, "hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_input": {"questions": QS}}
PERM = {**BASE, "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "rm a\nrm b"}}
STOP = {**BASE, "hook_event_name": "Stop", "last_assistant_message": "做完了", "background_tasks": []}


def ok(result):
    code, out, err = result
    assert (code, err) == (0, "")
    return json.loads(out)


# --- question

def test_question_answers_single_and_multi(box, app):
    app.answer_next(action="answer", answers={"选哪个？": ["A"], "要哪些？": ["X", "Y"]})
    assert ok(run("question", ASK, box)) == {"hookSpecificOutput": {
        "hookEventName": "PreToolUse", "permissionDecision": "allow",
        "updatedInput": {"questions": QS, "answers": {"选哪个？": "A", "要哪些？": "X, Y"}}}}
    assert app.seen[0]["type"] == "question" and app.seen[0]["questions"] == QS


@pytest.mark.parametrize("answer", [
    {"action": "answer", "answers": {"选哪个？": ["不存在"], "要哪些？": ["X"]}},
    {"action": "answer", "answers": {"选哪个？": ["A"]}},
    {"action": "answer", "answers": {"选哪个？": ["A", "B"], "要哪些？": ["X"]}},
    {"action": "answer", "answers": {"选哪个？": ["A"], "要哪些？": []}},
    {"action": "answer", "answers": "乱写"},
    {"action": "answer"},
    {"action": "allow"},
    {"action": "release"},
])
def test_bad_question_answer_goes_back_to_terminal(box, app, answer):
    app.answer_next(**answer)
    assert run("question", ASK, box) == NOTHING


# --- permission

def test_permission_allow(box, app):
    app.answer_next(action="allow")
    assert ok(run("permission", PERM, box)) == {"hookSpecificOutput": {
        "hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}
    assert app.seen[0]["tool"] == "Bash"
    assert app.seen[0]["detail"] == "rm a\nrm b"


def test_permission_deny(box, app):
    app.answer_next(action="deny")
    assert ok(run("permission", PERM, box)) == {"hookSpecificOutput": {
        "hookEventName": "PermissionRequest",
        "decision": {"behavior": "deny", "message": "用户在会话浮窗里拒绝了这次操作"}}}


@pytest.mark.parametrize("action", ["release", "answer", "ALLOW", "", None, ["allow"]])
def test_permission_anything_else_is_not_a_decision(box, app, action):
    app.answer_next(action=action)
    assert run("permission", PERM, box) == NOTHING


def test_an_approval_that_only_the_terminal_can_give_does_not_wait(box, app):
    """In auto mode Claude Code shows its prompt only after such a hook, and asks again even if the hook allows it."""
    began = time.monotonic()
    call = {**PERM, "permission_mode": "auto", "agent_id": "a1"}
    assert run("permission", call, box) == NOTHING
    assert time.monotonic() - began < 1 and names(box.requests) == []
    [event] = events(box.root)
    assert (event["kind"], event["reason"], event["agent"]) == ("attention", "permission_prompt", "a1")
    assert event["text"] == "到终端批准：" + PERM["tool_input"]["command"]
    run("event", {**call, "hook_event_name": "PostToolUse"}, box)
    assert events(box.root)[1]["digest"] == event["digest"]


@pytest.mark.parametrize("fields", [{"permission_mode": "auto", "permission_suggestions": []}, {"permission_mode": "default"}, {"permission_mode": "bypassPermissions"}])
def test_other_approvals_can_be_given_in_the_overlay(box, app, fields):
    app.answer_next(action="allow")
    assert json.loads(run("permission", {**PERM, **fields}, box)[1])["hookSpecificOutput"]["decision"] == {"behavior": "allow"}


def test_permission_skips_question_tool(box, app):
    assert run("permission", {**PERM, "tool_name": "AskUserQuestion"}, box) == NOTHING
    assert events(box.root) == []


def test_permission_for_plan_only_alerts(box, app):
    assert run("permission", {**PERM, "tool_name": "ExitPlanMode"}, box) == NOTHING
    [event] = events(box.root)
    assert (event["kind"], event["text"]) == ("attention", "计划写好了，等你确认")


def test_permission_and_settled_share_a_digest(box, app):
    app.answer_next(action="release")
    run("permission", PERM, box)
    run("event", {**PERM, "hook_event_name": "PostToolUse", "tool_use_id": "t1"}, box)
    run("event", {**PERM, "hook_event_name": "PostToolUseFailure", "tool_input": {"command": "other"}}, box)
    same, other = events(box.root)
    assert same["kind"] == other["kind"] == "settled"
    assert same["digest"] == app.seen[0]["digest"] != other["digest"]


# --- stop

def test_stop_reports_then_wakes_with_reply(box, app):
    app.answer_next(action="reply", text="  继续\n")
    assert run("stop", STOP, box) == (2, "", "用户在会话浮窗里回复：继续")
    [event] = events(box.root)
    assert (event["kind"], event["text"], event["background"]) == ("stop", "做完了", False)
    assert app.seen[0]["type"] == "reply"


def test_stop_sends_long_messages_whole_and_reports_background(box, app):
    app.answer_next(action="reply", text=" ")
    long = "选哪个？" + "x" * 50_000
    assert run("stop", {**STOP, "last_assistant_message": long, "background_tasks": [{"id": 1}]}, box) == NOTHING
    [event] = events(box.root)
    assert event["text"] == long and event["background"] is True


def test_new_stop_replaces_the_waiting_reply(box, app):
    old = box.root / "requests" / "reply-s1-00000000.json"
    old.write_text("{}")
    gone_when_new_arrived = []

    def drop_the_new_one():
        while True:
            for path in (box.root / "requests").glob("reply-s1-*.json"):
                if path != old:
                    gone_when_new_arrived.append(not old.exists())
                    path.unlink()
                    return
            time.sleep(0.005)

    app.run(drop_the_new_one)
    assert run("stop", STOP, box) == NOTHING
    assert gone_when_new_arrived == [True]


def waiting(box, name, **fields):
    path = box.root / "requests" / f"{name}.json"
    path.write_text(json.dumps({"id": name, "type": name.split("-")[0], "session": "s1", **fields}))
    return path


def test_settling_in_the_terminal_ends_the_waiting_hook(box, app):
    digest = overlay_hook._digest(PERM)
    same = waiting(box, "permission-s1-1", digest=digest)
    other = waiting(box, "permission-s1-2", digest="other")
    elsewhere = waiting(box, "permission-s2-1", digest=digest, session="s2")
    run("event", {**PERM, "hook_event_name": "PostToolUse"}, box)
    assert [p.exists() for p in (same, other, elsewhere)] == [False, True, True]


def test_stop_ends_decisions_of_the_main_session_only(box, app):
    main = waiting(box, "permission-s1-1", agent="")
    helper = waiting(box, "permission-s1-2", agent="a1")
    app.answer_next("reply", action="reply", text="x")
    run("stop", STOP, box)
    assert [main.exists(), helper.exists()] == [False, True]


def test_requests_name_the_subagent(box, app):
    app.answer_next(action="deny")
    run("permission", {**PERM, "agent_id": "a1"}, box)
    assert app.seen[0]["agent"] == "a1"


def test_the_question_call_itself_is_not_reported_as_work(box, app):
    run("event", ASK, box)
    assert events(box.root) == []


# --- event

@pytest.mark.parametrize("name,kind", [
    ("SessionStart", "start"), ("SessionEnd", "end"), ("UserPromptSubmit", "prompt"),
    ("PreToolUse", "tool"), ("StopFailure", "failure"), ("Interrupt", "interrupted"),
])
def test_event_kinds(box, app, name, kind):
    assert run("event", {**BASE, "hook_event_name": name, "session_title": "标题"}, box) == NOTHING
    [event] = events(box.root)
    assert (event["kind"], event["session"], event["cwd"], event["title"]) == (kind, "s1", "/w/proj", "标题")


def test_prompt_text_is_not_sent(box, app):
    run("event", {**BASE, "hook_event_name": "UserPromptSubmit", "prompt": "秘密"}, box)
    assert "秘密" not in json.dumps(events(box.root), ensure_ascii=False)


def test_tool_event_has_action_and_agent(box, app):
    run("event", {**BASE, "hook_event_name": "PreToolUse", "tool_name": "Bash", "agent_id": "a9",
                  "tool_input": {"command": "pytest -q", "description": "Run tests"}}, box)
    [event] = events(box.root)
    assert (event["text"], event["agent"]) == ("Run tests", "a9")


def test_failure_carries_the_error(box, app):
    run("event", {**BASE, "hook_event_name": "StopFailure", "last_assistant_message": "Rate limited"}, box)
    assert events(box.root)[0]["text"] == "Rate limited"


@pytest.mark.parametrize("name", ["UserPromptSubmit", "SessionEnd", "Interrupt"])
def test_prompt_and_end_cancel_waiting_reply(box, app, name):
    (box.root / "requests" / "reply-s1-00000000.json").write_text("{}")
    run("event", {**BASE, "hook_event_name": name}, box)
    assert names(box.root / "requests") == []


@pytest.mark.parametrize("kind", ["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"])
def test_notifications_that_need_the_user(box, app, kind):
    run("event", {**BASE, "hook_event_name": "Notification", "notification_type": kind, "message": "看一下"}, box)
    [event] = events(box.root)
    assert (event["kind"], event["text"], event["reason"]) == ("attention", "看一下", kind)


@pytest.mark.parametrize("kind", ["idle_prompt", "auth_success", "agent_completed", "something_new"])
def test_other_notifications_are_ignored(box, app, kind):
    run("event", {**BASE, "hook_event_name": "Notification", "notification_type": kind}, box)
    assert events(box.root) == []


# --- text helpers

@pytest.mark.parametrize("tool,tool_input,want", [
    ("Bash", {"command": "ls", "description": "List files"}, "List files"),
    ("Bash", {"command": "echo a\necho b"}, "echo a"),
    ("Edit", {"file_path": "/a/b.py"}, "编辑 b.py"),
    ("Write", {"file_path": "/a/b.py"}, "写入 b.py"),
    ("Read", {"file_path": "/a/b.py"}, "读取 b.py"),
    ("WebSearch", {"query": "x"}, "WebSearch"),
    ("Bash", {"command": "y" * 200}, "y" * 79 + "…"),
    ("Bash", None, "Bash"),
    ("Edit", {"file_path": 7}, "编辑"),
])
def test_describe(tool, tool_input, want):
    assert describe(tool, tool_input) == want


def test_detail_shows_everything():
    assert detail("Bash", {"command": "z" * 9000}) == "z" * 9000
    risky = detail("Bash", {"command": "make deploy", "dangerouslyDisableSandbox": True, "run_in_background": True})
    assert risky.startswith("⚠ 不在沙盒里运行\n") and "make deploy" in risky and "run_in_background: true" in risky
    edit = detail("Edit", {"file_path": "/a/b.py", "old_string": "旧", "new_string": "新"})
    assert "/a/b.py" in edit and "旧" in edit and "新" in edit
    assert "正文" in detail("Write", {"file_path": "/a", "content": "正文"})
    assert "example.com" in detail("WebFetch", {"url": "https://example.com"})


# --- staying out of the way

@pytest.mark.parametrize("mode,payload", [
    ("event", {**BASE, "hook_event_name": "SessionStart"}), ("question", ASK), ("permission", PERM), ("stop", STOP)])
def test_overlay_not_running(box, mode, payload):
    start = time.monotonic()
    assert run(mode, payload, box) == NOTHING
    assert time.monotonic() - start < 1
    assert all(names(box.root / d) == [] for d in ("events", "requests", "answers"))


def call(stdin, mode="permission", **env):
    full = {**os.environ, "CLAUDE_CODE_ENTRYPOINT": "cli", **env}
    return subprocess.run([sys.executable, str(HOOK), mode], input=stdin, capture_output=True, text=True, env=full, timeout=10)


@pytest.mark.parametrize("stdin", ["", "not json", "[1]", "{}"])
def test_command_line_survives_bad_input(box, app, stdin):
    done = call(stdin, WINAITOOLS_OVERLAY_DIR=str(box.root))
    assert (done.returncode, done.stdout, done.stderr) == NOTHING


def test_command_line_without_configuration(tmp_path):
    done = call(json.dumps(PERM), HOME=str(tmp_path), WINAITOOLS_OVERLAY_DIR="")
    assert (done.returncode, done.stdout, done.stderr) == NOTHING


def test_headless_sessions_are_ignored(box, app):
    call(json.dumps({**BASE, "hook_event_name": "SessionStart"}), "event",
         WINAITOOLS_OVERLAY_DIR=str(box.root), CLAUDE_CODE_ENTRYPOINT="sdk-cli")
    assert events(box.root) == []


def test_command_line_end_to_end_unicode(box, app):
    app.answer_next(action="reply", text="好的，继续")
    done = call(json.dumps(STOP), "stop", WINAITOOLS_OVERLAY_DIR=str(box.root), LC_ALL="C")
    assert (done.returncode, done.stdout, done.stderr) == (2, "", "用户在会话浮窗里回复：好的，继续")


def test_sigterm_removes_the_request(box, app):
    env = {**os.environ, "WINAITOOLS_OVERLAY_DIR": str(box.root), "CLAUDE_CODE_ENTRYPOINT": "cli"}
    proc = subprocess.Popen([sys.executable, str(HOOK), "permission"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
    proc.stdin.write(json.dumps(PERM).encode())
    proc.stdin.close()
    end = time.monotonic() + 5
    while not names(box.root / "requests") and time.monotonic() < end:
        time.sleep(0.01)
    assert names(box.root / "requests")
    proc.terminate()
    assert proc.wait(5) == 0 and proc.stdout.read() == b""
    assert names(box.root / "requests") == []


def test_session_process_skips_shells():
    tree = {10: ("python3", 9), 9: ("sh", 8), 8: ("bash", 7), 7: ("claude", 1)}
    assert overlay_hook.session_process(10, tree.get) == 7
    assert overlay_hook.session_process(10, {10: ("python3", 9)}.get) is None


# --- which terminal the session is in

@pytest.fixture
def at_terminal():
    """A process with its own terminal, as (pid, number of that terminal)."""
    pid, master = pty.fork()
    if pid == 0:
        os.execvp("sh", ["sh", "-c", "tty; exec sleep 30"])
    line = b""
    while not line.endswith(b"\n"):
        line += os.read(master, 100)
    yield pid, int(re.search(r"\d+$", line.decode().strip())[0])  # /dev/pts/3 or /dev/ttys003
    os.kill(pid, 9)
    os.waitpid(pid, 0)
    os.close(master)


def test_terminal_number(at_terminal):
    pid, number = at_terminal
    assert overlay_hook.terminal(pid, {"WT_SESSION": "x"}) == number


def test_no_terminal_number_where_windows_terminal_would_not_see_it(at_terminal):
    pid, _ = at_terminal
    assert processes.MAC or overlay_hook.terminal(pid, {}) is None
    assert overlay_hook.terminal(pid, {"WT_SESSION": "x", "TMUX": "y"}) is None
    assert overlay_hook.terminal(None, {"WT_SESSION": "x"}) is None
    assert overlay_hook.terminal(2**22 + 1, {"WT_SESSION": "x"}) is None


def test_no_terminal_number_without_a_terminal():
    proc = subprocess.Popen(["sleep", "30"], start_new_session=True)
    try:
        assert overlay_hook.terminal(proc.pid, {"WT_SESSION": "x"}) is None
    finally:
        proc.kill()
        proc.wait()


def test_events_and_requests_say_which_terminal(box, app, monkeypatch):
    monkeypatch.setattr(overlay_hook, "terminal", lambda pid, environ: 7)
    run("event", {**BASE, "hook_event_name": "SessionStart"}, box)
    app.answer_next(action="allow")
    run("permission", PERM, box)
    assert (events(box.root)[0]["tty"], app.seen[0]["tty"]) == (7, 7)
