"""What the hooks need to know about running processes, on Linux and on macOS."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

MAC = sys.platform == "darwin"
PTS_MAJOR = 136


class Process(NamedTuple):
    name: str
    parent: int
    terminal: int | None  # the n of /dev/pts/n, or of /dev/ttys00n on macOS
    started: int | str  # together with the pid this names a process for good; pids are used again


def find(pid: int) -> Process | None:
    """None if it is gone, or dead and only waiting to be collected."""
    return _from_ps(pid) if MAC else _from_proc(pid)


def arguments(pid: int) -> list[str]:
    if MAC:
        return _ps(pid, "args=").split()
    try:
        return Path(f"/proc/{pid}/cmdline").read_text().split("\0")
    except OSError:
        return []


def _from_proc(pid: int) -> Process | None:
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    end = stat.rindex(")")
    fields = stat[end + 2:].split()
    if fields[0] == "Z":
        return None
    device = int(fields[4])
    terminal = os.minor(device) if os.major(device) == PTS_MAJOR else None
    return Process(stat[stat.index("(") + 1:end], int(fields[1]), terminal, int(fields[19]))


def _from_ps(pid: int) -> Process | None:
    # The start time takes five words, and only the name, which comes last, may contain spaces.
    fields = _ps(pid, "ppid=,tty=,state=,lstart=,comm=").split(None, 8)
    if len(fields) < 9 or fields[2].startswith("Z"):
        return None
    terminal = re.fullmatch(r"(?:ttys|pts/)(\d+)", fields[1])
    name = fields[8].strip().rsplit("/", 1)[-1].lstrip("-")  # "/bin/zsh", or "-zsh" for a login shell
    return Process(name, int(fields[0]), int(terminal[1]) if terminal else None, " ".join(fields[3:8]))


def _ps(pid: int, columns: str) -> str:
    try:
        return subprocess.run(["/bin/ps", "-ww", "-o", columns, "-p", str(pid)], capture_output=True, text=True, timeout=5,
                              env={**os.environ, "LC_ALL": "C"}).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
