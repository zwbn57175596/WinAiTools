import json
import os
import time

from conftest import events, names

REAL_TIME = time.time
REQUEST = {"type": "permission", "session": "s1", "cwd": "/w/proj", "tool": "Bash", "detail": "ls"}


def wanted():
    return True


def wait_for_request(box):
    end = time.monotonic() + 2
    while time.monotonic() < end:
        found = list((box.root / "requests").glob("*.json"))
        if found:
            return found[0]
        time.sleep(0.005)
    raise AssertionError("no request appeared")


def test_alive_false_without_app_json(box):
    assert box.alive() is False


def test_alive_true_when_fresh(box, app):
    assert box.alive() is True


def test_alive_false_when_stale(box, app):
    old = REAL_TIME() - 20
    os.utime(box.root / "app.json", (old, old))
    assert box.alive() is False


def test_alive_ignores_wsl_clock(box, app, monkeypatch):
    monkeypatch.setattr(time, "time", lambda: REAL_TIME() + 3600)
    assert box.alive() is True


def test_alive_leaves_no_files(box, app):
    box.alive()
    assert names(box.root) == ["answers", "app.json", "events", "requests"]


def test_post_event_writes_one_complete_file(box):
    box.post_event({"kind": "start", "session": "s1"})
    assert events(box.root) == [{"v": 1, "kind": "start", "session": "s1"}]
    assert all(n.endswith(".json") for n in names(box.root / "events"))


def test_events_sort_in_the_order_they_were_posted(box):
    for i in range(20):
        box.post_event({"kind": "tool", "text": str(i)})
    assert [e["text"] for e in events(box.root)] == [str(i) for i in range(20)]


def test_ask_returns_answer_and_cleans_up(box, app):
    app.answer_next(action="allow")
    answer = box.ask(REQUEST, 2, wanted, poll=0.01)
    assert answer["action"] == "allow"
    assert app.seen[0]["id"].startswith("permission-s1-")
    assert app.seen[0]["detail"] == "ls"
    assert names(box.root / "requests") == [] and names(box.root / "answers") == []


def test_ask_ignores_answer_with_wrong_id(box, app):
    app.answer_next(action="allow", id="permission-s1-deadbeef")
    assert box.ask(REQUEST, 2, wanted, poll=0.01) is None


def test_ask_none_on_timeout(box, app):
    assert box.ask(REQUEST, 0.05, wanted, poll=0.01) is None
    assert names(box.root / "requests") == []


def test_ask_none_when_request_file_removed(box, app):
    app.run(lambda: wait_for_request(box).unlink())
    start = time.monotonic()
    assert box.ask(REQUEST, 5, wanted, poll=0.01) is None
    assert time.monotonic() - start < 2
    assert names(box.root / "requests") == []


def test_ask_none_when_still_wanted_turns_false(box, app):
    start = time.monotonic()
    assert box.ask(REQUEST, 5, lambda: False, poll=0.01) is None
    assert time.monotonic() - start < 2


def test_ask_none_when_app_dies(box, app):
    def die():
        wait_for_request(box)
        (box.root / "app.json").unlink()

    app.run(die)
    start = time.monotonic()
    assert box.ask(REQUEST, 5, wanted, poll=0.01) is None
    assert time.monotonic() - start < 2


def test_ask_keeps_refreshing_the_request(box, app):
    seen = set()

    def watch():
        path = wait_for_request(box)
        try:
            while True:
                seen.add(path.stat().st_mtime_ns)
                time.sleep(0.01)
        except FileNotFoundError:
            pass

    app.run(watch)
    box.ask(REQUEST, 0.5, wanted, poll=0.01)
    assert len(seen) >= 3


def test_half_written_answer_is_retried(box, app):
    def work():
        path = wait_for_request(box)
        target = box.root / "answers" / path.name
        target.write_text('{"v":1,"id"')
        time.sleep(0.05)
        target.write_text(json.dumps({"v": 1, "id": path.stem, "action": "deny"}))

    app.run(work)
    assert box.ask(REQUEST, 2, wanted, poll=0.01)["action"] == "deny"


def test_ask_cleans_up_when_interrupted(box, app):
    def boom():
        raise SystemExit(0)

    try:
        box.ask(REQUEST, 2, boom, poll=0.01)
    except SystemExit:
        pass
    assert names(box.root / "requests") == []


def test_a_locked_probe_file_does_not_end_the_wait(box, app, monkeypatch):
    from pathlib import Path
    real = Path.unlink

    def locked(self, *args, **kwargs):
        if self.name.startswith("probe-"):
            raise PermissionError("antivirus")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", locked)
    assert box.alive() is True


def test_cancel_replies_only_touches_that_session(box):
    for name in ("reply-s1-11111111", "reply-s2-22222222", "permission-s1-33333333"):
        (box.root / "requests" / f"{name}.json").write_text("{}")
    box.cancel_replies("s1")
    assert names(box.root / "requests") == ["permission-s1-33333333.json", "reply-s2-22222222.json"]


def test_refresh_never_brings_back_a_cancelled_request(box, app, monkeypatch):
    real_alive = box.alive

    def cancelled_while_checking():
        box.cancel_replies("s1")
        return real_alive()

    monkeypatch.setattr(box, "alive", cancelled_while_checking)
    start = time.monotonic()
    assert box.ask({**REQUEST, "type": "reply"}, 3, wanted, poll=0.01) is None
    assert time.monotonic() - start < 0.18  # the first refresh, not the second


def test_waiting_survives_a_short_gap_after_the_computer_wakes_up(box, app):
    def sleep_then_wake():
        path = wait_for_request(box)
        old = REAL_TIME() - 3600
        os.utime(box.root / "app.json", (old, old))
        time.sleep(0.25)
        app.online()
        time.sleep(0.2)
        (box.root / "answers" / path.name).write_text(json.dumps({"id": path.stem, "action": "allow"}))

    app.run(sleep_then_wake)
    assert box.ask(REQUEST, 3, wanted, poll=0.01)["action"] == "allow"


def test_waiting_ends_when_the_app_stays_silent(box, app):
    def crash():
        wait_for_request(box)
        old = REAL_TIME() - 3600
        os.utime(box.root / "app.json", (old, old))

    app.run(crash)
    start = time.monotonic()
    assert box.ask(REQUEST, 5, wanted, poll=0.01) is None
    assert 0.4 < time.monotonic() - start < 2
