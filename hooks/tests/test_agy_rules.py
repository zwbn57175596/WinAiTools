import json

import pytest

from agy_rules import Settings, load, will_ask


def asks(command, allow=(), ask=(), deny=(), mode="", permission="request-review"):
    settings = Settings(permission, list(allow), list(ask), list(deny))
    return will_ask("run_command", {"CommandLine": command}, mode, settings)


def test_a_command_without_rules_prompts():
    assert asks("echo hello")


def test_auto_mode_is_never_certain():
    assert not asks("echo hello", mode="auto")
    assert asks("echo hello", mode="plan")


@pytest.mark.parametrize("permission", ["always-proceed", "strict", "proceed-in-sandbox", "something-new"])
def test_other_permission_settings_are_left_to_agy(permission):
    assert not asks("echo hello", permission=permission)


@pytest.mark.parametrize("command", [
    "git", "git status", "git status && git log", "git log | git cat-file; git diff || git show", "git commit -m 'a; b'", "git log $HOME"])
def test_allowed_commands_do_not_prompt(command):
    assert not asks(command, allow=["command(git)"])


@pytest.mark.parametrize("command", [
    "gitk", "git log | cat", "git status; rm x", "git log $(whoami)", "git log `whoami`", "git status\nrm x",
    "git status & rm x", "git diff <(ls)", "git log > f", "(git log)", "git add {a,b}", "git log 'open", "", "| git"])
def test_commands_that_only_look_allowed_prompt(command):
    assert asks(command, allow=["command(git)"])


def test_a_longer_rule_needs_every_word():
    assert asks("git push", allow=["command(git status)"])
    assert not asks("git status -s", allow=["command(git status)"])


def test_an_unusual_command_can_be_allowed_as_a_whole():
    line = "git log $(whoami)"
    assert not asks(line, allow=[f"command({line})"])
    assert not asks(line, allow=["command(regex:git( .*)?)"])
    assert not asks("echo $(x)", allow=["command(*)"])


def test_regex_rules_match_word_by_word():
    allow = ["command(regex:npm run (build|lint))"]
    assert not asks("npm run lint", allow=allow)
    assert not asks("npm run lint --fix", allow=allow)
    assert asks("npm run lint-x", allow=allow)
    assert asks("echo", allow=["command(regex:()"])


@pytest.mark.parametrize("command", ["rm x", "ls && rm x", "echo $(rm x)"])
def test_ask_and_deny_rules_are_left_to_the_terminal(command):
    # Approving in the overlay does not get past these, so a card would only mean asking twice.
    assert not asks(command, ask=["command(rm)"])
    assert not asks(command, deny=["command(rm)"])


def test_unreadable_rules_are_ignored():
    assert asks("echo", allow=["", "command", "command(", "read_file(*)", "command()"])


@pytest.mark.parametrize("tool, args", [
    ("call_mcp_tool", {"ServerName": "s", "ToolName": "t"}),
    ("mcp_s_t", {}),
])
def test_mcp_tools(tool, args):
    settings = lambda **lists: Settings("request-review", **{"allow": [], "ask": [], "deny": [], **lists})
    assert will_ask(tool, args, "", settings())
    assert will_ask(tool, args, "", settings(allow=["mcp(s/other)", "command(*)"]))
    for rule in ("mcp(s/t)", "mcp(s/*)", "mcp(*)"):
        for kind in ("allow", "ask", "deny"):
            assert not will_ask(tool, args, "", settings(**{kind: [rule]}))


@pytest.mark.parametrize("tool", ["read_file", "write_file", "edit_file", "ask_question", "search_web", "invoke_subagent", ""])
def test_everything_else_is_left_to_agy(tool):
    assert not will_ask(tool, {}, "", Settings("request-review", [], [], []))


def test_a_command_that_is_not_text_is_left_to_agy():
    assert not will_ask("run_command", {"CommandLine": 5}, "", Settings("request-review", [], [], []))


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data))


def test_load_merges_every_place(tmp_path):
    put(tmp_path / "antigravity-cli/settings.json", {"toolPermission": "strict", "permissions": {"allow": ["command(a)"], "deny": ["command(d)"]}})
    put(tmp_path / "config/config.json", {"userSettings": {"globalPermissionGrants": {"allow": ["command(b)"], "ask": ["command(e)"]}}})
    grants = lambda rule: {"permissionGrants": {"permissionGrants": {"allow": [rule]}}}
    put(tmp_path / "config/projects/default-cli-project.json", grants("command(c)"))
    put(tmp_path / "config/projects/one.json", {**grants("command(here)"), "projectResources": {"folder": "file:///w/proj"}})
    put(tmp_path / "config/projects/two.json", {**grants("command(elsewhere)"), "projectResources": {"folder": "file:///w/other"}})
    settings = load(tmp_path, "/w/proj")
    assert settings.permission == "strict"
    assert sorted(settings.allow) == ["command(a)", "command(b)", "command(c)", "command(here)"]
    assert (settings.ask, settings.deny) == (["command(e)"], ["command(d)"])


def test_load_without_any_settings(tmp_path):
    assert load(tmp_path, "/w") == Settings("request-review", [], [], [])


def test_load_ignores_what_it_does_not_understand(tmp_path):
    put(tmp_path / "antigravity-cli/settings.json", {"permissions": {"allow": "command(a)", "ask": [1, "command(b)"], "deny": None}})
    put(tmp_path / "config/config.json", {"userSettings": {"globalPermissionGrants": []}})
    put(tmp_path / "config/projects/default-cli-project.json", {"permissionGrants": {"v2Migrated": True}})
    assert load(tmp_path, "/w") == Settings("request-review", [], ["command(b)"], [])


@pytest.mark.parametrize("name", ["antigravity-cli/settings.json", "config/config.json", "config/projects/default-cli-project.json"])
@pytest.mark.parametrize("content", ["{oops", "[]"])
def test_load_refuses_broken_files(tmp_path, name, content):
    put(tmp_path / name, content)
    with pytest.raises(ValueError):
        load(tmp_path, "/w")


RUN = [{"matcher": "run_command", "hooks": [{"type": "command", "command": "~/judge.py"}]}]


@pytest.mark.parametrize("groups, certain", [
    ({}, True),
    ({"winaitools": {"PreToolUse": RUN}}, True),
    ({"notes": {"Stop": [{"type": "command", "command": "x"}], "PreToolUse": []}}, True),
    ({"judge": {"PreToolUse": RUN, "enabled": False}}, True),
    ({"judge": {"PreToolUse": RUN}}, False),
    ({"winaitools": {"PreToolUse": RUN}, "judge": {"PreToolUse": RUN}}, False),
])
def test_a_prompt_is_not_certain_when_another_hook_may_decide(tmp_path, groups, certain):
    (tmp_path / "config").mkdir()
    (tmp_path / "config/hooks.json").write_text(json.dumps(groups))
    settings = load(tmp_path, "/w/proj")
    assert will_ask("run_command", {"CommandLine": "echo hello"}, "", settings) is certain
    assert will_ask("mcp_db_query", {}, "", settings) is certain
