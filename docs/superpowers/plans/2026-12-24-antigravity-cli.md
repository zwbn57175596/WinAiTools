# Antigravity CLI (agy) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Interactive `agy` sessions in WSL appear in the overlay, with alerts, replies, question picking and, where it is certain that agy would ask, approve / deny.

**Architecture:** `agy_hook.py` translates agy's hooks and status-line calls into the messages the overlay already understands (`overlay_ipc.Mailbox`). `agy_rules.py` decides whether a call would certainly prompt. The overlay gets two new message fields: `source` and `blocking`.

**Tech Stack:** Python 3 standard library (hooks), Electron and plain Node (overlay), pytest, node:test, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-antigravity-cli-design.md`

## Global Constraints

- Hooks use only the Python standard library and support `/usr/bin/python3` of Ubuntu 24.04 (3.12).
- Any error, timeout or missing overlay ends in `{}` and exit code 0: agy then asks in the terminal. Never turn that into an approval.
- Approve is `{"decision": "auto_approve"}`, never `allow`: `auto_approve` was seen to respect the user's ask and deny rules.
- Without a state file for the agy process (IDE, `agy -p`) every hook does nothing at all.
- Text the user reads is Chinese; code and comments are English.
- Only entries of ours are changed in the user's files, after a backup.
- Release version: 0.4.0.

## Review Focus

1. The user presses Esc or picks "No": agy sends no Stop. The row must not stay "busy" (Task 2).
2. Another session or subagent of the same agy process: a subagent's work must not wipe what the main session waits for, and its Stop must not mark the session done (Task 2).
3. Commands built to look allowed (`git status $(rm x)`, `git status; rm x`, a newline) must not count as allowed (Task 1).
4. Disconnecting Claude Code while agy stays connected, or the other way round, must not delete the shared hook files (Task 4).
5. Broken or half-written agy settings: hooks stay silent, and the installer changes nothing and says why (Tasks 1 and 4).

---

### Task 1: Which calls would agy certainly ask about

**Files:** Create `hooks/agy_rules.py`, `hooks/tests/test_agy_rules.py`

**Interfaces — Produces:**
- `load(gemini: Path, cwd: str) -> Settings`; `Settings(permission: str, allow: list[str], ask: list[str], deny: list[str])`, a dataclass. `permission` is `toolPermission`, default `"request-review"`. Raises `ValueError` on unreadable JSON; a missing file counts as empty.
- `will_ask(tool: str, args: dict, mode: str, settings: Settings) -> bool`; `mode` is the status line's `cycle_mode` or `""`.

- [ ] **Step 1: Failing tests.** `will_ask` for `run_command` with these allow / ask / deny rules:

| rules | command | result |
|---|---|---|
| none | `echo hello` | True |
| none, mode `auto` | `echo hello` | False |
| permission `always-proceed`, `strict`, `proceed-in-sandbox` | `echo hello` | False |
| allow `command(git)` | `git status && git log \| cat` | True |
| allow `command(git)`, `command(cat)` | `git status && git log \| cat` | False |
| allow `command(git)` | `gitk`, `git log $(whoami)`, `` git log `x` ``, `git status\nrm x`, `git status & rm x`, `git log > f`, `(git log)` | True |
| allow `command(git log $(whoami))` | `git log $(whoami)` | False |
| allow `command(regex:npm run (build\|lint))` | `npm run lint` / `npm run lint-x` | False / True |
| allow `command(regex:()` (broken) | `echo` | True |
| allow `command(*)` | `echo $(x)` | False |
| ask or deny `command(rm)` | `ls && rm x` | False |

  MCP: `call_mcp_tool` with `ServerName`/`ToolName`, and `mcp_<server>_<tool>`: True without rules, False with `mcp(s/t)`, `mcp(s/*)` or `mcp(*)` in any list. `read_file`, `write_file`, `edit_file`, `ask_question`, `search_web`: always False.
  `load`: the three places are merged; a project file counts when it is `default-cli-project.json` or its text contains `cwd`; broken JSON raises `ValueError`; rules that are not strings or lists are ignored.
- [ ] **Step 2:** `pytest hooks/tests/test_agy_rules.py -q` → fails (no module).
- [ ] **Step 3: Implement.** Split with `shlex.shlex(posix=True, punctuation_chars=";&|<>()")` and `whitespace_split`. A command containing any of `` ` $( <( >( { newline < > ( ) `` or a single `&` is *opaque*: only an allow rule equal to the whole line, or a `regex:` rule matching the whole line, covers it. Ask and deny rules match generously: as a prefix of any segment, or anywhere in the raw text when opaque.
- [ ] **Step 4:** tests pass. **Step 5:** commit `feat: tell which agy commands would prompt`.

### Task 2: The agy hook

**Files:** Create `hooks/agy_hook.py`, `hooks/tests/test_agy_hook.py`

**Interfaces — Consumes:** Task 1; `Mailbox`, `overlay_root` from `overlay_ipc`; `session_process`, `terminal`, `_proc_entry`, `detail`, `_text` from `overlay_hook`. **Produces:**
- Command line: `agy_hook.py <hook|status|title|watch>`; `hook` and `status` read JSON from stdin.
- `State(folder: Path, pid: int)`: `read() -> dict | None` (None when missing or written for another process with the same pid, compared by start time), `write(dict)`, `busy: bool` property backed by a marker file, `clear()`.
- `on_hook(payload, box, state, gemini) -> dict` (the JSON to print), `on_status(payload, box, state) -> None`.
- Every message: `session` = `rootConversationId`, `agent` = `conversationId` when it differs, `source: "agy"`, `cwd`, `tty`. Questions and permissions also carry `blocking: true`.

- [ ] **Step 1: Failing tests**, using the `box` and `app` fixtures:
  - no state → `{}` and no files, for every event; overlay not alive → `{}`, state still written by `on_status`.
  - `PreInvocation` with `invocationNum` 0 on the main session posts `prompt` and cancels replies; later ones post nothing; subagents post nothing.
  - `PreToolUse run_command` posts `tool` with text `toolSummary` or the command; `write_file` gives `写入 a.txt`.
  - uncertain or allowed calls return `{}` without a request; certain ones ask with tool `命令行` and the full command in `detail`, with `⚠ 不在沙盒里运行` when `BypassSandbox`.
  - allow → `{"decision": "auto_approve"}`; deny → `{"decision": "deny", "reason": "用户在会话浮窗里拒绝了这次操作"}`; release, junk, or unreadable agy settings → `{}`.
  - `ask_question`: options become `{"label": …}`, `is_multi_select` becomes `multiSelect`; the answer becomes a deny whose reason is `这不是拒绝：用户已在会话浮窗里回答了这个问题，请按答案继续。\nWhich database? → SQLite`; an answer that is not among the options → `{}`.
  - `PostToolUse` posts `settled` with the digest of the matching request.
  - `Stop`: text is the last `PLANNER_RESPONSE` content of the transcript; `ERROR` posts `failure` with `error`; `fullyIdle: false` posts `stop` with `background: true`, repeats a pending approval alert and does not wait; a subagent's Stop posts nothing; a reply returns `{"decision": "continue", "reason": "用户在会话浮窗里回复：…"}`; a missing transcript gives empty text.
  - `on_status`: pending appears → `attention` (`reason: "permission_prompt"`, `在等你批准`), once; disappears while working → `tool` with empty text, while idle → `cleared`; `pending_input_count` appears → replies cancelled; idle while busy → `interrupted` once; another `conversation_id` → `end` for the old, `start` for the new one.
  - `watch` posts `end` for the last conversation and clears the state once the process is gone (real child process).
  - the script as a process: broken stdin → prints `{}`, exit 0; SIGTERM while waiting removes the request.
- [ ] **Step 2:** run, fails. **Step 3:** implement. `on_status` starts the watcher with `Popen(start_new_session=True)` and closed standard streams when it first sees a process. State lives in `~/.local/share/winaitools/agy/`.
- [ ] **Step 4:** `pytest hooks/tests -q` passes. **Step 5:** commit `feat: report agy sessions to the overlay`.

### Task 3: The overlay understands agy sessions

**Files:** Modify `app/src/store.js`, `app/renderer/view.js`, `app/renderer/style.css`, `app/main.js`; test `store.test.js`, `view.test.js`, `main.test.js`

**Interfaces — Produces:** rows carry `source` (`""` or `"agy"`); new event kind `cleared` with `background: boolean`.

- [ ] **Step 1: Failing tests**
  - store: `source` reaches the row; `cleared` removes a `permission_prompt` alert and released cards but keeps any other alert, and leaves the row `busy` with `后台任务还在跑` when `background`, else `done`; an agy session whose reply request is dropped is still listed after `ORPHAN_AFTER` (its `end` always comes), a Claude session is not.
  - view: a row with `source: "agy"` shows a `.tag` reading `agy` in the list and in the detail head; others have none.
  - main: a `blocking` permission is released at once when the terminal is in front, and also when the terminal comes to the front later; a permission without `blocking` is not; replies are not.
- [ ] **Step 2:** `npm --prefix app test` → the new ones fail. **Step 3:** implement. **Step 4:** all pass. **Step 5:** commit `feat: show agy sessions and hand waiting prompts back to the terminal`.

### Task 4: Installing the hooks

**Files:** Create `hooks/install_agy.py`, `hooks/tests/test_install_agy.py`; modify `hooks/install.py`, `hooks/tests/test_install.py`

**Interfaces — Produces:** `python3 hooks/install.py <install|uninstall|status> [claude|agy]`, default `claude`. For agy, `status` may also answer `unavailable` (no `~/.local/bin/agy`, `agy` on PATH, or `~/.gemini/antigravity-cli`).
`install_agy.install(gemini, home)`, `uninstall(gemini, home)`, `status(gemini, home)`.

- [ ] **Step 1: Failing tests**
  - install adds the group `winaitools` to `config/hooks.json` with SessionStart, PreInvocation, PostToolUse (5 s), PreToolUse (7230 s), Stop (43230 s), and `statusLine` with `stack_with_default: true`; everything else in both files is unchanged and backed up; a second install changes nothing.
  - an own `statusLine` → `title` is used; both taken → exits with a message and changes neither file; broken JSON → the same.
  - uninstall removes only ours and restores the original content; a `statusLine` the user set afterwards stays.
  - commands start with `test ! -f <script> ||`.
  - uninstalling one agent keeps `hooks/*.py` and `config.json` while the other is connected; uninstalling the last removes them.
- [ ] **Step 2:** fails. **Step 3:** implement; `FILES` gains the two agy files. **Step 4:** `pytest hooks/tests -q` passes. **Step 5:** commit `feat: install the hooks for agy`.

### Task 5: Connecting from the overlay

**Files:** Modify `app/src/connection.js`, `app/main.js`; test `connection.test.js`, `main.test.js`

**Interfaces — Produces:** `new Connection(folder, exec, agent = "claude")`; settings keys `agyAsked`, `agyConnected`, `agyChecked`.

- [ ] **Step 1: Failing tests**
  - `Connection` passes `agy` as the last argument and accepts `unavailable`.
  - first start with agy present asks `要连接 WSL 里的 Antigravity（agy）吗？`; "later" is remembered; `unavailable` asks nothing and is not checked again until the version changes; tray items `连接 Antigravity` / `断开 Antigravity` work and leave Claude Code alone.
  - an update refreshes both; an ordinary start touches WSL for neither; a failing agy check shows no dialog; `--uninstall` disconnects both.
- [ ] **Steps 2–5:** fail, implement, `npm --prefix app test` passes, commit `feat: connect Antigravity from the overlay`.

### Task 6: Try it with the real agy, document, release

- [ ] **Step 1:** In an isolated HOME with the fake model and a separate overlay folder, install with `install.py install agy`, then walk every row of the spec's table: status, stop and reply, question, approve, deny, allow rule, ask rule, Esc, subagent, `/clear`, quit, `agy -p`, overlay closed. Compare what the store shows after each.
- [ ] **Step 2:** Record the findings in `docs/spikes.md`; update `CLAUDE.md` (architecture, commands) and `TODO.md`.
- [ ] **Step 3:** Set the version to 0.4.0, run both suites, `scripts/build-installer.sh`, install, check that the overlay runs and that Claude Code sessions still work.
- [ ] **Step 4:** Commit; the user tries it with a signed-in agy.
