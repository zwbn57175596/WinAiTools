# Antigravity IDE Implementation Plan

**Goal:** Conversations of the Antigravity IDE appear in the overlay, with alerts, question picking and a jump to the right window.

**Spec:** `docs/superpowers/specs/2026-12-24-antigravity-ide-design.md`. Executed inline, test first, one commit per task.

**Constraints:** no hook but the question hook ever waits; Antigravity's databases are opened read-only; anything unreadable only costs the approval alert.

### Task 1: Hooks (`hooks/agy_ide.py`, `hooks/agy_hook.py`, tests)

- `agy_ide.is_ide(pid) -> bool`: the process was started with `--hub`.
- `Turns(folder, pid)`: one file per conversation of that IDE with `session`, `db`, `first` (first step of this turn), `running`; `begin`, `finish`, `all`, `clear`, and `lock()`, so that only one watcher runs.
- `waiting(db, first) -> bool`: a step from `first` on has status 9; False for anything unreadable. `run_status(db) -> str` from `conversation_summaries.db`.
- `Watcher(turns, box).look()`: posts `attention` / `tool` / `cleared` when waiting changes, `interrupted` when a turn went from running to idle without a Stop hook; `end` for every session once the IDE is gone.
- Messages carry `source: "IDE"` and `tty: null`.
- Tests: each hook event, Stop returns at once, question answered and released, subagents, old waiting steps are ignored, broken database, two watchers, IDE gone.

### Task 2: Overlay (`store.js`, `main.js`, `win32.js`, `src/ide.js`, `view.js`, tests)

- `store.about(session) -> { source, tty, folder }`; `needs` entries carry `source`; an IDE row that is done disappears after 30 minutes, one that needs the user does not.
- `ide.pick(windows, folder)`: the window whose title names the folder, else any, else null. `win32.focusIde(folder) -> true | false | null` (null: no window).
- Blocking requests are released, and the chime stays quiet, when the program the session runs in is in front: terminal or `antigravity ide.exe`.
- Buttons read `跳到 IDE` and `去 IDE 处理`.

### Task 3: Release 0.5.0: docs, installer, install, the user tries every row of the spec's table.
