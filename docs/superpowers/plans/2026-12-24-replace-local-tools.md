# Replace the Local Alert Tools: Plan for Phases 1 and 2

> **For agentic workers:** use superpowers:executing-plans task by task.

**Goal:** the overlay runs on a Mac and can take over from separate alert tools for Claude Code and `agy`.

**Architecture:** hooks and overlay keep their file protocol. `inFront(about)` may now also answer `null`, "not known yet, ask again on the next tick"; only macOS does. The end of a turn is reported by `store.finishes()`, which only `chime.js` uses.

**Tech Stack:** Python 3.9+ standard library, Electron 45, Node's test runner.

**Spec:** `docs/superpowers/specs/2026-12-24-replace-local-tools-design.md`

## Global Constraints

- Hooks run on Python 3.9. A failure may cost an alert, never an approval, and never hangs an agent.
- Windows behaviour changes only where the spec says so. No `process.platform` outside `desktop.js` and `connection.js`.
- Nothing touches the user's real agent settings; tries use their own `HOME`.

## Review Focus

- One Claude account's settings cannot be read → no account is changed (Task 2).
- One account connected, a new one added later → reported as `outdated`, so the overlay connects it (Task 2).
- macOS shows its permission dialog while an alert is due → treated as "looking at the program" after a second, not held back (Task 4).
- A question arrives while the front tab is still unknown → decided on a later tick, not lost (Task 4).
- Turning "干完也响" on does not ring for turns that ended before (Task 3).

### Task 1: Tests pass on a Mac

**Files:** `app/test/connection.test.js`, `hooks/tests/test_processes.py`, `test_hook.py`, `test_agy_hook.py`

- [x] Windows cases of `Connection` pass `mac = false` explicitly.
- [x] The `/proc` variants are skipped on macOS; dead processes are detected without `os.waitid`; terminal names of both systems are understood; `agy` test finds its process through `processes.find`.
- [x] All suites pass on this Mac, hooks also on 3.9. Commit.

### Task 2: All Claude Code accounts

**Files:** `hooks/install.py`, `hooks/tests/test_install.py`, `app/main.js` (wording)

**Produces:** `settings_files(user_home: Path, environ: Mapping) -> list[Path]`, `combined(states: list[str]) -> str`

- [x] Tests: `~/.claude` always; `~/.claude-*` only with `settings.json` or `.claude.json`; `CLAUDE_CONFIG_DIR` added once; mixed states are `outdated`; one broken file leaves all untouched; uninstall cleans all.
- [x] Implement, run, commit.

### Task 3: Ring when a turn ends

**Files:** `app/src/store.js`, `app/src/chime.js`, `app/main.js` and their tests

**Produces:** `Store.finishes(): string[]`, one key per finished turn; `Chime.tick({ needs, finishes = [], quiet }, now)` where a finish is `{ key, quiet }`; setting `finishSound`, on unless `false`.

- [x] Tests: one ring per finished turn, no reminder; none for background work or an interrupt; a closing question counts too; seen while quiet never rings later; tray switch.
- [x] Implement, run, commit.

### Task 4: The exact tab on macOS

**Files:** `app/src/mac.js`, `app/src/chime.js`, `app/main.js` and their tests

**Produces:** `inFront(about) -> true | false | null`, `about` now with `tty`.

- [x] Tests: other tab → `false`, own tab → `true`, first look → `null`, errors and a slow answer → `true`, answer reused for a second; chime leaves a need with `quiet: null` for later; a question is handed back once known.
- [x] Implement, run, commit.

### Task 5: Other approval hooks of `agy`

**Files:** `hooks/agy_rules.py`, `hooks/install_agy.py`, `hooks/tests/test_agy_rules.py`, `test_agy_hook.py`

**Produces:** `Settings.others_decide: bool = False`, `agy_rules.OUR_GROUP`

- [x] Tests: another group with `PreToolUse` → `will_ask` is `False`; our own group, other events and `"enabled": false` do not count.
- [x] Implement, run, commit.

### Task 6: Build and try

- [ ] `scripts/build-mac.sh` succeeds; the app starts with its own `HOME`; go through the checklist with the user and record results in the macOS spec.
