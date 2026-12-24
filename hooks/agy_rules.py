"""Tells whether Antigravity's CLI would certainly ask the user before a tool call.

Being wrong is harmless in both directions: a card too many costs a click, and without a card agy
asks in the terminal. The rules are at https://antigravity.google/docs/permissions.
"""

from __future__ import annotations  # macOS comes with Python 3.9

import json
import re
import shlex
from dataclasses import dataclass
from pathlib import Path

KINDS = ("allow", "ask", "deny")
SEPARATORS = {"&&", "||", ";", "|"}
OPAQUE = re.compile(r"[`\n<>(){}]|(?<!&)&(?!&)")  # may run or write more than its first words say
DEFAULT_PERMISSION = "request-review"
OUR_GROUP = "winaitools"  # the name of our hooks in hooks.json


@dataclass
class Settings:
    permission: str
    allow: list[str]
    ask: list[str]
    deny: list[str]
    others_decide: bool = False  # somebody else's hook looks at tool calls too and may allow them


def load(gemini: Path, cwd: str) -> Settings:
    """The rules that apply in this folder. Raises ValueError if a file cannot be understood."""
    cli = _read(gemini / "antigravity-cli" / "settings.json")
    permission = cli.get("toolPermission") or DEFAULT_PERMISSION
    grants = [cli.get("permissions"), _dig(_read(gemini / "config" / "config.json"), "userSettings", "globalPermissionGrants")]
    for path in sorted((gemini / "config" / "projects").glob("*.json")):
        if path.name == "default-cli-project.json" or cwd in path.read_text(encoding="utf-8"):
            grants.append(_dig(_read(path), "permissionGrants", "permissionGrants"))
    rules = {kind: [] for kind in KINDS}
    for grant in grants:
        for kind in KINDS:
            listed = grant.get(kind) if isinstance(grant, dict) else None
            rules[kind] += [rule for rule in listed if isinstance(rule, str)] if isinstance(listed, list) else []
    return Settings(permission, **rules, others_decide=_others_decide(_read(gemini / "config" / "hooks.json")))


def _others_decide(hooks: dict) -> bool:
    return any(group.get("PreToolUse") and group.get("enabled", True)
               for name, group in hooks.items() if name != OUR_GROUP and isinstance(group, dict))


def will_ask(tool: str, args: dict, mode: str, settings: Settings) -> bool:
    if settings.others_decide or mode == "auto" or settings.permission != DEFAULT_PERMISSION:
        return False
    if tool == "run_command":
        line = args.get("CommandLine")
        return isinstance(line, str) and _command_asks(line, settings)
    if tool == "call_mcp_tool" or tool.startswith("mcp_"):
        return not any(_mcp_matches(target, tool, args) for kind in KINDS for target in _targets(getattr(settings, kind), "mcp"))
    return False


def _command_asks(line: str, settings: Settings) -> bool:
    segments = None if OPAQUE.search(line) else _segments(line)
    for target in _targets(settings.ask + settings.deny, "command"):
        if target == "*" or any(_prefix(target, words) for words in segments or []):
            return False
        if segments is None and target in line:
            return False
    allowed = _targets(settings.allow, "command")
    if any(target == "*" or _whole(target, line) for target in allowed):
        return False
    return not segments or not all(any(_prefix(target, words) for target in allowed) for words in segments)


def _segments(line: str) -> list[list[str]] | None:
    """The words of each command in a chain, or None if the line cannot be split cleanly."""
    lexer = shlex.shlex(line, posix=True, punctuation_chars=";&|")
    lexer.whitespace_split = True
    lexer.commenters = ""
    segments = [[]]
    try:
        for word in lexer:
            if word in SEPARATORS:
                segments.append([])
            else:
                segments[-1].append(word)
    except ValueError:
        return None
    return segments if all(segments) else None


def _targets(rules: list[str], action: str) -> list[str]:
    start = f"{action}("
    return [rule[len(start):-1] for rule in rules if rule.startswith(start) and rule.endswith(")") and len(rule) > len(start) + 1]


def _prefix(target: str, words: list[str]) -> bool:
    if target.startswith("regex:"):
        patterns = target.removeprefix("regex:").split()
        return len(patterns) <= len(words) and all(_full(pattern, word) for pattern, word in zip(patterns, words))
    wanted = target.split()
    return words[:len(wanted)] == wanted


def _whole(target: str, line: str) -> bool:
    return _full(target.removeprefix("regex:"), line) if target.startswith("regex:") else target == line


def _full(pattern: str, text: str) -> bool:
    try:
        return re.fullmatch(pattern, text) is not None
    except re.error:
        return False


def _mcp_matches(target: str, tool: str, args: dict) -> bool:
    if target == "*":
        return True
    server, _, name = target.partition("/")
    if tool == "call_mcp_tool":
        return server == args.get("ServerName") and name in ("*", args.get("ToolName"))
    return tool.startswith(f"mcp_{server}_") if name == "*" else tool == f"mcp_{server}_{name}"


def _dig(data, *keys):
    for key in keys:
        data = data.get(key) if isinstance(data, dict) else None
    return data


def _read(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError(f"{path} does not hold an object")
    return data
