import json

import pytest

import install as claude
import install_codex as codex

MINE = {"hooks": [{"type": "command", "command": "~/mine.sh"}]}
NEW = "Commands:\n  exec   Run\n  queue  Queue a message\n"


@pytest.fixture(autouse=True)
def program(monkeypatch):
    monkeypatch.setattr(codex, "_help", lambda: NEW)


@pytest.fixture
def place(tmp_path):
    folder = tmp_path / "codex"
    folder.mkdir()
    (folder / "hooks.json").write_text(json.dumps({"hooks": {"Stop": [MINE]}, "note": "我的"}))
    return folder, tmp_path / "share/winaitools", tmp_path / "overlay"


def read(folder):
    return json.loads((folder / "hooks.json").read_text())


def test_ours_come_last_and_can_be_removed_without_a_trace(place):
    before = read(place[0])
    assert codex.status(*place) == "absent"
    assert codex.install(*place)
    data = read(place[0])
    assert data["hooks"]["Stop"][0] == MINE and data["note"] == "我的"
    assert data["hooks"]["Stop"][1]["hooks"][0]["async"] is True
    assert set(data["hooks"]) == {event for event, *_ in codex.ENTRIES}
    assert codex.status(*place) == "connected"
    codex.uninstall(*place[:2])
    assert read(place[0]) == before


def test_connecting_again_changes_nothing(place):
    codex.install(*place)
    data = read(place[0])
    assert codex.install(*place) is None
    assert read(place[0]) == data


def test_hooks_added_after_ours_keep_their_place(place):
    codex.install(*place)
    data = read(place[0])
    data["hooks"]["Stop"].append(MINE)
    data["hooks"]["Stop"][1]["hooks"][0]["timeout"] = 1  # an older version of ours
    (place[0] / "hooks.json").write_text(json.dumps(data))
    assert codex.status(*place) == "outdated"
    codex.install(*place)
    assert [codex.MARKER in str(group) for group in read(place[0])["hooks"]["Stop"]] == [False, True, False]
    codex.uninstall(*place[:2])
    assert read(place[0])["hooks"] == {"Stop": [MINE, {"hooks": []}, MINE]}


@pytest.mark.parametrize("program_help, message", [("Commands:\n  exec  Run\n", "太旧"), ("", "没有找到")])
def test_an_old_or_missing_codex_is_not_connected(place, monkeypatch, program_help, message):
    monkeypatch.setattr(codex, "_help", lambda: program_help)
    before = read(place[0])
    assert codex.status(*place) == "unavailable"
    with pytest.raises(SystemExit, match=message):
        codex.install(*place)
    assert read(place[0]) == before and not place[1].exists()


def test_what_cannot_be_read_is_left_alone(place):
    (place[0] / "hooks.json").write_text('{"hooks": {"Stop": 3}}')
    with pytest.raises(SystemExit, match="看不懂"):
        codex.install(*place)
    assert not place[1].exists()


def test_tells_whether_the_user_trusts_all_of_our_hooks(place):
    codex.install(*place)
    assert codex.untrusted(place[0])
    records = [f'[hooks.state."{place[0]}/hooks.json:{name}:0:0"]\ntrusted_hash = "x"\n' for name in
               ("session_start", "session_end", "user_prompt_submit", "interrupt", "pre_tool_use", "post_tool_use", "permission_request")]
    (place[0] / "config.toml").write_text("".join(records))
    assert codex.untrusted(place[0])
    (place[0] / "config.toml").write_text("".join(records) + f'[hooks.state."{place[0]}/hooks.json:stop:1:0"]\n')
    assert not codex.untrusted(place[0])


def test_the_scripts_are_shared_with_the_other_agents():
    assert "codex_hook.py" in claude.FILES
