import json
import os
import shutil
import sys
import time

import pytest

import doctor
import install
import install_agy
import install_copilot

PERMISSION_HOOK = {"matcher": "*", "hooks": [{"type": "command", "command": "other-tool"}]}


@pytest.fixture
def user(tmp_path):
    """A user with one connected Claude Code account. The overlay's folder is tmp_path itself, as in `box`."""
    place = doctor.Place(user_home=tmp_path / "user", home=tmp_path / "share" / "winaitools", overlay_dir=tmp_path, environ={})
    (place.user_home / ".claude").mkdir(parents=True)
    install.install(place.user_home / ".claude" / "settings.json", place.home, place.overlay_dir)
    return place


@pytest.fixture(autouse=True)
def no_agy_program(monkeypatch, tmp_path):
    monkeypatch.setattr(install_agy, "PROGRAM", tmp_path / "missing")
    monkeypatch.setattr(shutil, "which", lambda name: None)


def found(user, level):
    return [text for kind, text in doctor.check(user) if kind == level]


def change(path, **values):
    path.write_text(json.dumps({**json.loads(path.read_text()), **values}))


def test_everything_in_order(user, app):
    (app.root / "app.json").write_text('{"v":1,"version":"9.8.7"}')
    assert found(user, "bad") == []
    assert any("9.8.7" in text for text in found(user, "ok"))


def test_an_overlay_that_does_not_run(user, box):
    assert any("没有运行" in text for text in found(user, "bad"))


def test_an_overlay_that_hangs(user, app):
    old = time.time() - 60
    os.utime(app.root / "app.json", (old, old))
    assert any("没有反应" in text for text in found(user, "bad"))


def test_checking_creates_no_folders(tmp_path):
    place = doctor.Place(tmp_path / "user", tmp_path / "share", tmp_path / "nowhere", {})
    doctor.check(place)
    assert list(tmp_path.iterdir()) == []


def test_messages_that_nobody_collects(user, app, box):
    box.post_event({"kind": "tool", "session": "s"})
    assert found(user, "bad") == []  # it has just been written
    [event] = (app.root / "events").iterdir()
    old = time.time() - 60
    os.utime(event, (old, old))
    assert any("1 条消息" in text for text in found(user, "bad"))


def test_every_account_is_checked(user, app):
    other = user.user_home / ".claude-work"
    other.mkdir()
    (other / "settings.json").write_text("{}")
    assert any(".claude-work" in text and "没有连接" in text for text in found(user, "note"))
    (other / "settings.json").write_text("not json")
    assert any(".claude-work" in text and "看不懂" in text for text in found(user, "bad"))
    assert any("/.claude：" in text for text in found(user, "ok"))


def test_outdated_hooks(user, app):
    (user.home / "hooks" / "overlay_hook.py").write_text("old")
    assert any("不一致" in text for text in found(user, "bad"))


def test_hooks_switched_off(user, app):
    change(user.user_home / ".claude" / "settings.json", disableAllHooks=True)
    assert any("disableAllHooks" in text for text in found(user, "bad"))


def test_somebody_elses_permission_hook(user, app):
    settings = user.user_home / ".claude" / "settings.json"
    hooks = json.loads(settings.read_text())["hooks"]
    assert not any("审批钩子" in text for text in found(user, "note"))
    change(settings, hooks={**hooks, "PermissionRequest": [*hooks["PermissionRequest"], PERMISSION_HOOK]})
    assert any("审批钩子" in text for text in found(user, "note"))


def test_nothing_connected(user, app):
    install.uninstall(user.user_home / ".claude" / "settings.json", user.home)
    assert any("一个 agent 都没有连接" in text for text in found(user, "bad"))


def test_agy(user, app):
    gemini = user.user_home / ".gemini"
    assert any("没有装" in text for text in found(user, "note"))
    (gemini / "antigravity-cli").mkdir(parents=True)
    assert any("agy" in text and "没有连接" in text for text in found(user, "note"))
    install_agy.install(gemini, user.home, user.overlay_dir)
    assert any("agy" in text for text in found(user, "ok"))
    change(gemini / "config" / "hooks.json", other={"PreToolUse": [PERMISSION_HOOK]})
    assert any("agy" in text and "别的" in text for text in found(user, "note"))


def test_copilot(user, app):
    assert any("Copilot" in text and "没有装" in text for text in found(user, "note"))
    (user.user_home / ".copilot").mkdir()
    assert any("Copilot" in text and "没有连接" in text for text in found(user, "note"))
    install_copilot.install(user.user_home / ".copilot", user.home, user.overlay_dir)
    assert any("Copilot" in text for text in found(user, "ok"))


def test_the_last_error_of_the_overlay(user, tmp_path):
    user = user._replace(overlay_dir=tmp_path / "data" / "overlay")
    user.overlay_dir.mkdir(parents=True)
    assert not any("overlay.log" in text for text in found(user, "note"))
    (user.overlay_dir.parent / "overlay.log").write_text(
        "2026-12-20T01:02:03.000Z Error EBUSY\n    at x\n2026-12-21T04:05:06.000Z Error TAB_NOT_FOUND\n\n")
    [note] = [text for text in found(user, "note") if "overlay.log" in text]
    assert "2026-12-21T04:05:06" in note and "TAB_NOT_FOUND" in note and "EBUSY" not in note


@pytest.mark.parametrize("action, word", [("allow", "允许"), ("deny", "拒绝")])
def test_a_try_goes_through_the_installed_hook(user, app, capsys, action, word):
    app.answer_next("permission", action=action)
    assert doctor.try_out(user, delay=0, patience=20) == 0
    assert word in capsys.readouterr().out
    [request] = app.seen
    assert "不会" in request["detail"]
    kinds = [json.loads(path.read_text())["kind"] for path in sorted((app.root / "events").iterdir())]
    assert [kind for kind in kinds if kind != "alive"] == ["start", "end"]


def test_a_try_that_nobody_answers_leaves_nothing_behind(user, app, capsys):
    assert doctor.try_out(user, delay=0, patience=1) == 1
    assert "没有点" in capsys.readouterr().out
    assert list((app.root / "requests").iterdir()) == []


def test_a_try_without_the_overlay_or_the_hooks(user, box, capsys):
    assert doctor.try_out(user, delay=0, patience=1) == 1
    assert "浮窗没有运行" in capsys.readouterr().out
    (box.root / "app.json").write_text("{}")
    shutil.rmtree(user.home)
    assert doctor.try_out(user, delay=0, patience=1) == 1
    assert "钩子还没有装" in capsys.readouterr().out


def test_a_try_from_inside_a_headless_agent(user, app, monkeypatch):
    monkeypatch.setenv("CLAUDE_CODE_ENTRYPOINT", "sdk-cli")
    app.answer_next("permission", action="allow")
    assert doctor.try_out(user, delay=0, patience=20) == 0


@pytest.mark.parametrize("found, code", [([("ok", "x"), ("note", "y")], 0), ([("bad", "x")], 1)])
def test_the_exit_code(user, monkeypatch, capsys, found, code):
    monkeypatch.setattr(doctor, "check", lambda place: found)
    assert doctor.report(user) == code
    assert "x" in capsys.readouterr().out


def test_the_installer_offers_both(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("WINAITOOLS_OVERLAY_DIR", str(tmp_path))
    monkeypatch.setattr(doctor, "report", lambda place: 7 if place.overlay_dir == tmp_path else 0)
    monkeypatch.setattr(sys, "argv", ["install.py", "doctor"])
    with pytest.raises(SystemExit) as end:
        install.main()
    assert end.value.code == 7
