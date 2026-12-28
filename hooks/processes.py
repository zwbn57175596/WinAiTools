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


def started(pids: list[int]) -> dict[int, int | str] | None:
    """When each of these processes was started, without those that are gone. None if it cannot be told."""
    if not MAC:
        found = {pid: find(pid) for pid in pids}
        return {pid: process.started for pid, process in found.items() if process}
    me = os.getpid()
    lines = [line.split() for line in _run_ps("-o", "pid=,state=,lstart=", "-p", ",".join(map(str, [me, *pids]))).splitlines()]
    known = {int(line[0]): " ".join(line[2:]) for line in lines if len(line) == 7 and not line[1].startswith("Z")}
    if me not in known:
        return None  # ps itself failed
    return {pid: known[pid] for pid in pids if pid in known}


def arguments(pid: int) -> list[str]:
    if MAC:
        return _ps(pid, "args=").split()
    try:
        return Path(f"/proc/{pid}/cmdline").read_text().split("\0")
    except OSError:
        return []


def program(pid: int) -> str:
    """The path of the program on macOS, where /proc cannot tell."""
    return _ps(pid, "comm=").strip()


def named(name: str) -> list[int]:
    """All running programs with this name that have a terminal."""
    if MAC:
        lines = _run_ps("-axo", "pid=,comm=").splitlines()
        found = [int(pid) for pid, program in (line.split(None, 1) for line in lines if len(line.split(None, 1)) == 2)
                 if program.strip().rsplit("/", 1)[-1] == name]
    else:
        found = [int(folder.name) for folder in Path("/proc").iterdir() if folder.name.isdigit()]
    known = ((pid, find(pid)) for pid in found)
    return [pid for pid, process in known if process and process.name == name and process.terminal is not None]


def folder(pid: int) -> str:
    """The working directory of a process, or "" if it cannot be told."""
    try:
        if not MAC:
            return os.readlink(f"/proc/{pid}/cwd")
        out = subprocess.run(["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
    return next((line[1:] for line in out.splitlines() if line.startswith("n")), "")


def environment(pid: int) -> dict[str, str]:
    """The variables a process was started with. On macOS only those without blanks can be trusted."""
    if MAC:
        words = _run_ps("-Eww", "-o", "command=", "-p", str(pid)).split()
    else:
        try:
            words = Path(f"/proc/{pid}/environ").read_text(errors="replace").split("\0")
        except OSError:
            return {}
    return dict(word.split("=", 1) for word in words if "=" in word)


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
    return _run_ps("-ww", "-o", columns, "-p", str(pid))


def _run_ps(*options: str) -> str:
    try:
        return subprocess.run(["/bin/ps", *options], capture_output=True, text=True, timeout=5, env={**os.environ, "LC_ALL": "C"}).stdout
    except (OSError, subprocess.SubprocessError):
        return ""
