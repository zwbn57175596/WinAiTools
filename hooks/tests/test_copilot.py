import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import events, names

import copilot_hook
from copilot_hook import Turns, Watcher, on_hook, on_question
from copilot_log import Log

HOOK = Path(__file__).resolve().parents[1] / "copilot_hook.py"
T0, T1, T2 = (f"2026-12-25T09:00:0{second}.000Z" for second in range(3))


@pytest.fixture
def log(tmp_path):
    return tmp_path / "copilot/session-state/s1/events.jsonl"


@pytest.fixture
def turns(tmp_path):
    return Turns(tmp_path / "state", os.getpid())


@pytest.fixture
def hook(box, turns, tmp_path):
    def call(event, session="s1", **fields):
        payload = {"hook_event_name": event, "session_id": session, "cwd": "/w/proj", "timestamp": T0, **fields}
        on_hook(payload, box, turns, tmp_path / "copilot", os.getpid())
    return call


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def watcher(turns, box, clock):
    return Watcher(turns, box, clock)


def write(log, *records, at=T1, agent=None):
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "a", encoding="utf-8") as file:
        for kind, data in records:
            file.write(json.dumps({"type": kind, "data": data, "timestamp": at, **({"agentId": agent} if agent else {})}, ensure_ascii=False) + "\n")


def says(text):
    return "assistant.message", {"content": text}


def runs(tool, call="c1", **arguments):
    return "tool.execution_start", {"toolName": tool, "toolCallId": call, "arguments": arguments}


def asks(request="r1", **fields):
    return "permission.requested", {"requestId": request, "permissionRequest": {"kind": "shell", "fullCommandText": "git push", **fields}}


def settles(request="r1"):
    return "permission.completed", {"requestId": request}


def fresh(box):
    """The events since the last call, as (kind, text)."""
    seen = [(event["kind"], event.get("text")) for event in events(box.root)]
    for path in box.events.glob("*.json"):
        path.unlink()
    return seen


def test_a_turn_is_reported_by_the_hooks_alone(box, app, hook, log):
    hook("UserPromptSubmit", prompt="你好")
    write(log, says("改好了。要提交吗？"))
    hook("Stop")
    seen = events(box.root)
    assert [event["kind"] for event in seen] == ["prompt", "stop"]
    assert {(event["source"], event["session"], event["cwd"], event["tty"]) for event in seen} == {("Copilot", "s1", "/w/proj", None)}
    assert (seen[1]["text"], seen[1]["background"]) == ("改好了。要提交吗？", False)
    assert names(box.requests) == []


def test_the_last_words_are_not_those_from_before_the_last_tool(box, app, hook, log, monkeypatch):
    monkeypatch.setattr(copilot_hook, "PATIENCE", 0.1)
    hook("UserPromptSubmit")
    write(log, says("我先看看？"), runs("bash", command="ls"))
    hook("Stop")
    assert fresh(box)[-1] == ("stop", "")


def test_the_last_words_may_be_written_a_moment_later(box, app, hook, log):
    hook("UserPromptSubmit")
    write(log, ("assistant.turn_start", {}))

    def later():
        time.sleep(0.15)
        write(log, says("好了"))

    app.run(later)
    hook("Stop")
    assert fresh(box)[-1] == ("stop", "好了")


def test_hooks_of_subagents_are_ignored(box, app, hook, turns):
    hook("UserPromptSubmit", session="sub", agent_id="sub")
    hook("Stop", session="sub", agent_id="sub")
    assert fresh(box) == [] and turns.all() == {}


def test_work_is_shown_but_not_that_of_subagents(box, app, hook, log, watcher):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, runs("bash", command="ls -la", description="列出文件"))
    write(log, runs("bash", command="pwd"), agent="sub")
    assert watcher.look() is True
    assert fresh(box) == [("tool", "列出文件")]
    watcher.look()
    assert fresh(box) == []


@pytest.mark.parametrize("tool, arguments, line", [
    ("bash", {"command": "ls\npwd"}, "ls"),
    ("view", {"path": "/w/proj/main.py"}, "读取 main.py"),
    ("create", {"path": "/w/proj/main.py"}, "写入 main.py"),
    ("edit", {"path": "/w/proj/main.py"}, "编辑 main.py"),
    ("rg", {"pattern": "x"}, "rg"),
    ("bash", "nonsense", "bash"),
])
def test_descriptions(box, app, hook, log, watcher, tool, arguments, line):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, ("tool.execution_start", {"toolName": tool, "toolCallId": "c", "arguments": arguments}))
    watcher.look()
    assert fresh(box) == [("tool", line)]


def test_an_approval_alerts_only_when_nobody_settles_it_at_once(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, asks())
    watcher.look()
    clock.now = 0.9
    watcher.look()
    assert fresh(box) == []
    clock.now = 1.1
    watcher.look()
    watcher.look()
    [event] = events(box.root)
    assert (event["kind"], event["text"], event["reason"]) == ("attention", "等你批准：git push", "permission_prompt")
    fresh(box)
    write(log, settles())
    watcher.look()
    assert fresh(box) == [("tool", "")]


def test_what_vs_code_approves_by_itself_stays_quiet(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, asks())
    watcher.look()
    write(log, settles())
    clock.now = 5
    watcher.look()
    assert fresh(box) == []


def test_other_tools_do_not_wipe_an_alert(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    write(log, asks())
    watcher.look()
    clock.now = 2
    watcher.look()
    fresh(box)
    write(log, runs("bash", call="c2", command="ls"))
    watcher.look()
    assert fresh(box) == []


def test_a_question_alerts_unless_it_is_answered_at_once(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, runs("ask_user", call="q", message="选哪个？"))
    watcher.look()
    assert fresh(box) == []  # the question hook may show it with its options
    clock.now = 2
    watcher.look()
    assert fresh(box) == [("attention", "选哪个？")]
    write(log, ("tool.execution_complete", {"toolCallId": "q"}))
    watcher.look()
    assert fresh(box) == [("tool", "")]


def test_an_alert_waits_for_the_overlay(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    fresh(box)
    (box.root / "app.json").unlink()
    write(log, runs("ask_user", message="选哪个？"))
    watcher.look()
    clock.now = 2
    watcher.look()
    app.online()
    watcher.look()
    assert fresh(box) == [("attention", "选哪个？")]


def test_a_new_message_does_not_lose_the_alert(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    write(log, runs("ask_user", message="选哪个？"))
    watcher.look()
    clock.now = 2
    watcher.look()
    fresh(box)
    hook("UserPromptSubmit", timestamp=T2)
    watcher.look()
    assert fresh(box) == [("prompt", None), ("attention", "选哪个？")]


ONE_OF = {"type": "string", "title": "方案", "description": "影响范围不同", "default": "b",
          "oneOf": [{"const": "a", "title": "甲"}, {"const": "b", "title": "乙"}]}
ENUM = {"type": "string", "title": "颜色", "enum": ["红", "蓝"]}


def question(message="选哪个？", agent=None, **fields):
    return {"hook_event_name": "PreToolUse", "session_id": "s1", "cwd": "/w/proj", "timestamp": T1, "tool_name": "AskUserQuestion",
            "tool_input": {"message": message, "requestedSchema": {"type": "object", "properties": fields}},
            **({"agent_id": agent} if agent else {})}


def test_a_question_is_answered_in_the_overlay(box, app, hook, turns):
    hook("UserPromptSubmit")
    app.answer_next(action="answer", answers={"选哪个？\n影响范围不同": ["乙"]})
    output = on_question(question(plan=ONE_OF), box, turns)["hookSpecificOutput"]
    assert (output["hookEventName"], output["permissionDecision"]) == ("PreToolUse", "deny")
    assert output["permissionDecisionReason"].endswith('\nplan = "b"（乙）')
    [request] = app.seen
    assert (request["type"], request["source"], request["session"], request["blocking"]) == ("question", "Copilot", "s1", True)
    assert request["questions"] == [{"question": "选哪个？\n影响范围不同", "multiSelect": False,
                                     "options": [{"label": "甲"}, {"label": "乙", "description": "默认"}]}]
    assert names(box.requests) == []


def test_several_fields_are_several_questions(box, app, hook, turns):
    hook("UserPromptSubmit")
    fields = {"color": ENUM, "sizes": {"type": "array", "title": "大小", "items": {"type": "string", "enum": ["S", "M", "L"]}},
              "push": {"type": "boolean", "title": "推送吗", "default": False},
              "named": {"type": "string", "enum": ["x", "y"], "enumNames": ["名字一", "名字二"]}}
    app.answer_next(action="answer", answers={"几个问题\n颜色": ["蓝"], "大小": ["S", "L"], "推送吗": ["是"], "named": ["名字二"]})
    output = on_question(question("几个问题", **fields), box, turns)["hookSpecificOutput"]
    assert output["permissionDecisionReason"].split("\n")[1:] == ['color = "蓝"', 'sizes = ["S", "L"]', "push = true（是）", 'named = "y"（名字二）']
    asked = app.seen[0]["questions"]
    assert [entry["multiSelect"] for entry in asked] == [False, True, False, False]
    assert asked[2]["options"] == [{"label": "是"}, {"label": "否", "description": "默认"}]


@pytest.mark.parametrize("fields", [
    {},
    {"note": {"type": "string", "title": "说明"}},
    {"color": ENUM, "note": {"type": "string"}},
    {"color": {"type": "string", "enum": []}},
    {"color": {"type": "string", "enum": ["红", "红"]}},
    {"color": {"type": "string", "enum": ["红", 1]}},
    {"color": {"type": "string", "enum": ["a", "b"], "enumNames": ["甲"]}},
    {"one": ENUM, "two": ENUM, "three": ENUM},  # nothing tells the last two apart
    {"color": "nonsense"},
])
def test_what_needs_more_than_a_choice_is_left_to_vs_code(box, app, hook, turns, fields):
    hook("UserPromptSubmit")
    assert on_question(question(**fields), box, turns) is None
    assert app.seen == [] and names(box.requests) == []


@pytest.mark.parametrize("answer", [
    {"action": "release"},
    {"action": "answer", "answers": {}},
    {"action": "answer", "answers": {"选哪个？": ["绿"]}},
    {"action": "answer", "answers": {"选哪个？": ["红", "蓝"]}},
    {"action": "answer", "answers": {"选哪个？": ["红"]}, "id": "another"},
])
def test_without_a_valid_answer_vs_code_asks(box, app, hook, turns, answer):
    hook("UserPromptSubmit")
    app.answer_next(**answer)
    assert on_question(question(color=ENUM), box, turns) is None


def test_no_question_waits_for_nobody(box, hook, turns, app):
    assert on_question(question(color=ENUM), box, turns) is None  # no turn: nobody would notice that it is over
    hook("UserPromptSubmit")
    assert on_question(question(color=ENUM, agent="sub"), box, turns) is None
    assert on_question({**question(color=ENUM), "tool_name": "Bash"}, box, turns) is None
    (box.root / "app.json").unlink()
    assert on_question(question(color=ENUM), box, turns) is None
    assert names(box.requests) == []


@pytest.mark.parametrize("over", ["stopped", "runtime gone"])
def test_a_question_stops_waiting_with_its_turn(box, app, hook, turns, monkeypatch, over):
    hook("UserPromptSubmit")

    def later():
        time.sleep(0.2)
        if over == "stopped":
            turns.stop("s1")
        else:
            monkeypatch.setattr(copilot_hook, "_started", lambda pid: None)

    app.run(later)
    began = time.monotonic()
    assert on_question(question(color=ENUM), box, turns) is None
    assert 0.15 < time.monotonic() - began < 5 and names(box.requests) == []


def test_stopping_is_reported(box, app, hook, log, watcher, turns):
    hook("UserPromptSubmit")
    write(log, asks())
    watcher.look()
    fresh(box)
    write(log, ("abort", {"reason": "user_initiated"}))
    watcher.look()
    assert fresh(box) == [("interrupted", None)]
    assert watcher.look() is False


def test_an_old_abort_does_not_end_the_next_turn(box, app, hook, log, watcher):
    hook("UserPromptSubmit")
    write(log, ("abort", {}))
    hook("UserPromptSubmit", timestamp=T2)
    fresh(box)
    assert watcher.look() is True
    assert fresh(box) == []


def test_only_an_error_that_ends_the_turn_alerts(box, app, hook, log, watcher):
    hook("UserPromptSubmit")
    fresh(box)
    write(log, ("hook.start", {"hookType": "errorOccurred"}), ("model.model_call_failure", {}))
    watcher.look()
    assert fresh(box) == []
    write(log, ("session.error", {"message": "400 坏了"}))
    watcher.look()
    assert fresh(box) == [("failure", "400 坏了")]


def test_nothing_is_reported_after_the_turn_is_over(box, app, hook, log, watcher):
    hook("UserPromptSubmit")
    write(log, runs("bash", command="ls"), says("好了"))
    hook("Stop")
    fresh(box)
    assert watcher.look() is False
    assert fresh(box) == []


def test_a_subagent_in_the_background_can_still_ask(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    write(log, ("subagent.started", {}), agent="sub")
    write(log, says("先这样"))
    hook("Stop")
    assert events(box.root)[-1]["background"] is True
    fresh(box)
    write(log, asks(), agent="sub")
    assert watcher.look() is True
    clock.now = 2
    watcher.look()
    assert fresh(box) == [("attention", "等你批准：git push")]
    write(log, settles(), agent="sub")
    watcher.look()
    assert [(event["kind"], event["background"]) for event in events(box.root)] == [("cleared", True)]
    fresh(box)
    write(log, ("subagent.completed", {}), agent="sub")
    watcher.look()
    assert fresh(box) == [("stop", "")]
    assert watcher.look() is False


def test_an_alert_survives_the_end_of_the_main_turn(box, app, hook, log, watcher, clock):
    hook("UserPromptSubmit")
    write(log, ("subagent.started", {}), asks(), agent="sub")
    watcher.look()
    clock.now = 2
    watcher.look()
    write(log, says("先这样"))
    hook("Stop")
    fresh(box)
    watcher.look()
    assert fresh(box) == [("attention", "等你批准：git push")]


def test_only_the_new_part_of_the_log_counts(box, app, hook, log, watcher):
    write(log, runs("ask_user", message="旧的"), at=T0)
    hook("UserPromptSubmit")
    fresh(box)
    watcher.look()
    assert fresh(box) == []


def test_a_log_that_cannot_be_read_costs_nothing_else(box, app, hook, log, watcher):
    hook("UserPromptSubmit")
    fresh(box)
    assert watcher.look() is True  # there is none yet
    log.parent.mkdir(parents=True)
    log.write_bytes(b'\xff\xfe\n[]\n{"type": 3, "data": []}\n{"type": "abort"}\n{"type": "permission.requested", "data": {"permissionRequest": 1}}\n{"type": "tool.exec')
    watcher.look()
    fresh(box)
    with open(log, "a") as file:
        file.write('ution_start", "data": {"toolName": "rg"}, "timestamp": "%s"}\n' % T1)
    watcher.look()
    assert Log(log).follow("").activity == "rg"  # a line written in two parts is still read


def test_a_runtime_that_dies_in_a_turn_interrupts_it(box, app, hook, turns, watcher, monkeypatch):
    hook("UserPromptSubmit")
    fresh(box)
    monkeypatch.setattr(copilot_hook, "_started", lambda pid: None)
    watcher.look()
    assert fresh(box) == [("interrupted", None)]


def test_closing_vs_code_ends_all_sessions(box, app, hook, log, turns, watcher, monkeypatch):
    monkeypatch.setattr(copilot_hook, "PATIENCE", 0)
    hook("UserPromptSubmit")
    hook("Stop")
    hook("UserPromptSubmit", session="s2")
    fresh(box)
    watcher.end()
    assert [(event["kind"], event["session"]) for event in events(box.root)] == [("end", "s1"), ("end", "s2")]
    assert turns.all() == {} and not turns.folder.exists()


def test_nothing_is_said_without_the_overlay(box, hook, turns):
    hook("UserPromptSubmit")
    assert names(box.events) == []
    assert turns.all()["s1"]["running"] is True  # it may be opened in the middle of a turn


@pytest.mark.parametrize("payload", ["", "[]", "{}", '{"hook_event_name": "Stop"}', '{"hook_event_name": "UserPromptSubmit", "session_id": "../x"}'])
@pytest.mark.parametrize("mode", ["hook", "question"])
def test_the_script_never_fails_and_prints_nothing(tmp_path, payload, mode):
    env = {**os.environ, "HOME": str(tmp_path), "WINAITOOLS_OVERLAY_DIR": str(tmp_path / "overlay")}
    done = subprocess.run([sys.executable, str(HOOK), mode], input=payload, env=env, capture_output=True, text=True, timeout=20)
    assert (done.returncode, done.stdout, done.stderr) == (0, "", "")
    assert not (tmp_path / ".local").exists()
