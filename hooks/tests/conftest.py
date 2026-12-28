import json
import os
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from overlay_ipc import Mailbox  # noqa: E402
from session_watch import STATES  # noqa: E402


class FakeApp:
    """Plays the overlay: keeps app.json fresh and answers requests."""

    def __init__(self, root: Path):
        self.root = root
        self.seen = []
        self._stop = threading.Event()
        self._threads = []

    def online(self):
        (self.root / "app.json").write_text('{"v":1}')

    def answer_next(self, kind="", **answer):
        """Answer the first request (of that kind) that shows up. `id` is filled in unless given."""

        def work():
            while not self._stop.is_set():
                for path in (self.root / "requests").glob(f"{kind}*.json"):
                    request = json.loads(path.read_text())
                    self.seen.append(request)
                    body = {"v": 1, "id": request["id"], **answer}
                    tmp = self.root / "answers" / "x.tmp"
                    tmp.write_text(json.dumps(body))
                    os.replace(tmp, self.root / "answers" / path.name)
                    return
                time.sleep(0.005)

        self.run(work)

    def run(self, work):
        thread = threading.Thread(target=work, daemon=True)
        self._threads.append(thread)
        thread.start()

    def close(self):
        self._stop.set()
        for thread in self._threads:
            thread.join(2)


@pytest.fixture(autouse=True)
def own_home(tmp_path_factory, monkeypatch):
    """The hooks register sessions in the home folder, and what they start there must not outlive the test for long."""
    home = tmp_path_factory.mktemp("home")
    monkeypatch.setenv("HOME", str(home))
    yield
    for path in (home / STATES).glob("*.json"):
        path.unlink()


@pytest.fixture
def box(tmp_path):
    return Mailbox(tmp_path, refresh=0.1)


@pytest.fixture
def app(box):
    fake = FakeApp(box.root)
    fake.online()
    yield fake
    fake.close()


def names(folder: Path):
    return sorted(p.name for p in folder.iterdir())


def events(root: Path):
    return [json.loads(p.read_text()) for p in sorted((root / "events").glob("*.json"))]
