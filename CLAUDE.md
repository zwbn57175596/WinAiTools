# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
pytest hooks/tests -q                                  # WSL hooks and installer
pytest hooks/tests/test_hook.py -k sigterm -q          # one hook test
npm --prefix app test                                  # overlay (view tests need: cd app && npx playwright install chromium)
node --test --test-name-pattern "subagent" app/test/store.test.js   # one overlay test
scripts/deploy.sh                                      # development copy: sync to Windows and restart; --stop only stops it
scripts/build-installer.sh                             # NSIS installer into dist/
scripts/build-mac.sh                                   # macOS app into dist/; runs on a Mac only
uv run --no-project --python 3.9 --with pytest python -m pytest hooks/tests -q   # macOS comes with Python 3.9
python3 hooks/install.py install                       # copies hooks to ~/.local/share/winaitools and edits settings.json in ~/.claude and every ~/.claude-*
python3 hooks/install.py doctor                        # why do alerts not arrive? only looks
python3 hooks/install.py test                          # sends a made-up approval through the installed hook
python3 hooks/install.py install agy                   # the same for Antigravity's CLI, in ~/.gemini; also uninstall and status
python3 hooks/install.py install codex                 # the same for Codex, in ~/.codex; the user then has to trust the hooks in Codex
python3 hooks/install.py install copilot               # the same for Copilot in VS Code: a file of our own in ~/.copilot/hooks
```

Hook changes take effect only after running the installer script again. The installed overlay does that itself when `version` in `app/package.json` differs from the one it last connected, so bump the version for every release.

The installed overlay and the development copy share `%LOCALAPPDATA%\WinAiTools` and a single-instance lock: quit one before starting the other.

## Architecture

Hooks (`hooks/`, Python stdlib only, run in WSL) and the overlay (`app/`, Electron, runs on Windows) share a folder of JSON files. The file formats are in `docs/superpowers/plans/2026-12-19-session-overlay.md`.

- `overlay_hook.py` has four modes. `event` reports and exits. `question` (PreToolUse on AskUserQuestion) and `permission` block until the overlay answers. `stop` uses `asyncRewake`: it waits in the background and exits 2 with the user's reply on stderr, which wakes the idle session. Claude Code marks that text as not being user input, so it does not count as the user's consent (`agy` does the same). Where it can, the overlay therefore types the reply into the session's terminal instead (`app/src/typing.js`, with `iterm.js` for iTerm2 and `wt.js` for Windows Terminal); it presses Enter only after it has seen the reply, and nothing else, in the input box.
- `session_watch.py` tells which Claude Code sessions still exist. Every hook registers its Claude process in `~/.local/share/winaitools/claude/<pid>.json` and starts the one detached `overlay_hook.py watch` if it is not running. That reports `end` for a process that died and an `alive` event per session every minute. `store.js` removes a session once heard of when it hears nothing for 5 minutes; an `alive` event never changes what a session shows. Tests must use a home folder of their own, or they register in the real one.
- `agy_hook.py` does the same for Antigravity's CLI (`agy`). agy looks busy for as long as its `Stop` hook waits, so the overlay lets that hook go at once where it can type the reply, and keeps the reply box itself (`keep` in `store.js`); elsewhere the hook waits until the user replies or dismisses. Its `status` mode runs as agy's status line command and keeps a state file per agy process; without that file (`agy -p`) its hooks do nothing. `agy_rules.py` tells whether agy would certainly prompt; only then does the overlay show approve / deny. If somebody else's `PreToolUse` hook is there, it never is certain: that hook may allow the call. A detached `watch` process reports when agy quits.
- `codex_hook.py` does the same for Codex. All its sessions run in one background service, so the hook finds the terminal's own `codex` process by the working directory; with several in one folder the tab stays unknown. A reply goes through `codex queue`, which Codex takes for the user's own words, so nothing is typed into its terminal. An IDE runs an app server of its own and reads the same hooks; there, and below `codex exec`, the hook stays silent. A detached `watch` process per session reports when the terminal program is gone. Codex remembers the user's trust by a hook's position in `~/.codex/hooks.json` and by its text: `install_codex.py` must never move other hooks, and changing our command or timeout makes every user trust it again.
- The Antigravity IDE runs `agy --hub` in WSL and reads the same hooks. `agy_hook.py` recognises it by its command line, never waits there except for a question, and starts one `watch-ide` process per IDE (`agy_ide.py`), which reads Antigravity's databases read-only to notice waiting approvals and interrupts. Their format is internal: whatever cannot be read may only cost the alert.
- `copilot_hook.py` does it for Copilot in VS Code, with alerts, jumping and questions that only take choosing. Its hooks for the beginning and the end of a turn never wait. The one before `ask_user` waits for the overlay, passes the answer on as the reason of a refusal, and must always exit 0, because Copilot refuses the call when a `PreToolUse` hook fails. One `watch` process per VS Code follows `~/.copilot/session-state/*/events.jsonl` (`copilot_log.py`). An approval that is not settled within a second is waiting for the user: every tool call asks, and VS Code answers most by itself. `SessionEnd` is ignored, because VS Code restarts the runtime by itself. The format is internal: whatever cannot be read may only cost the alert.
- Requests with `blocking: true` are not visible in the terminal while the hook waits, so `main.js` releases them as soon as the program they came from (terminal or IDE) is in front.
- In auto mode Claude Code shows some approvals only after the `PermissionRequest` hook, and ignores its `allow`. That hook then only reports an alert with the call's `digest` and returns at once, so that the prompt appears (`docs/spikes.md`).
- A hook that gets no valid answer prints nothing and exits 0, so the terminal takes over. Never turn that into an approval.
- `app/main.js` polls `mailbox.js`, feeds `store.js` (session states, what to show) and `chime.js` (when to ring), and sends the view to `renderer/view.js`. `store`, `chime`, `question` and `mailbox` do not use Electron, so they are tested with plain Node.
- What differs between Windows and macOS is in `app/src/windows.js` and `app/src/mac.js` (same exports, chosen by `desktop.js`) and in `hooks/processes.py`. On a Mac, real sessions were driven by a script and a person tried it with fake ones; what is still untried, the checklist and results are in `docs/superpowers/specs/2026-12-24-macos-design.md`. Hooks must keep working on Python 3.9.
- `inFront` may answer `null` on macOS: the terminal has not said yet which tab is in front. Decide on a later tick; never treat it as yes or no.
- On macOS messages also carry `app`, the identifier of the program a session runs in, from the inherited `__CFBundleIdentifier`.
- `app/src/tabs.js` switches to a session's Windows Terminal tab: hooks report the session's `/dev/pts` number, the script shows a unique progress value there and finds the tab with it through UI Automation. Tab titles are useless, because Ubuntu's profile suppresses them.
- `app/src/wt.js` finds a session's tab by giving its `/dev/pts` a unique title and looking for the console with it. Only `console-child.js`, a process of its own, attaches to these consoles: Windows ends every attached program when a console closes.
- `app/src/connection.js` runs `hooks/install.py` inside the default WSL distribution. `main.js` does this only on the first start, after an update, or from the tray menu, so that logging in does not start WSL.
- `app/build/installer.nsh` runs the overlay with `--uninstall` to remove the hooks, except when an update runs the old uninstaller. It waits until the program file can be deleted, because Electron's helper processes hold files for a moment.
- The WSL and Windows clocks drift apart. Liveness compares file times with each other (`Mailbox.alive`) or watches for changes (`mailbox.js`), never with the local clock.
- Observed Claude Code behaviour the design relies on is in `docs/spikes.md`.

## Goal

Windows desktop tools for working with AI coding agents. The first tool is an always-on, compact overlay for Claude Code sessions, since 0.4.0 for Antigravity's CLI, since 0.5.0 for its IDE (`docs/superpowers/specs/2026-12-24-antigravity-*-design.md`), since 0.8.0 for Copilot in VS Code (`docs/superpowers/specs/2026-12-25-copilot-design.md`) and since 0.9.0 for Codex (`docs/superpowers/specs/2026-12-24-codex-design.md`):
- a one-line summary per running session, shown on hover;
- alerts when a session is waiting for confirmation or approval;
- approve / deny, simple option picking (AskUserQuestion), and a small text input.

The approved design is `docs/superpowers/specs/2026-12-19-session-overlay-design.md` (Electron, style A). Read it before changing behaviour.

## Environment constraints

- Claude Code runs inside **WSL2** (Ubuntu 24.04), while the overlay is a **native Windows** app. WSLg GUI windows have been unreliable on this machine, so do not build the UI as a Linux GUI app.
- Bridge: Python hooks in WSL and the Windows app exchange files under `%LOCALAPPDATA%\WinAiTools\overlay\` (`events/`, `requests/`, `answers/`, `app.json` heartbeat). No ports, no per-event Windows process.
- Do not have the Windows app check session liveness by pid: pids from WSL do not exist on Windows. Use file heartbeats instead.

## Prior art evaluated (2026-12)

- **DesktopAssistant** (jbstinson, Tauri/Rust): its `da-hook.exe` works through interop. It supports approve/deny, but has no option picking or text input.
- **AgentBar-Windows** (michalstrnadel, .NET WPF, MIT): does not support WSL; tried with a workaround and removed, because no approval card was ever seen on this machine. Its file-queue protocol (`scripts/hooks/claude/permission.js`: `requests.d/` / `answers.d/`) is the reference design for answering AskUserQuestion.
- **claude-notch-windows** (Python/PySide6, MIT): HTTP hooks on `localhost:27182`; a candidate to fork.
