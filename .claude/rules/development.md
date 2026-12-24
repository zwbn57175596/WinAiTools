# Rules for changes

Each rule comes from something that went wrong or that the user decided. The architecture is in `CLAUDE.md`, observed behaviour in `docs/spikes.md`.

## This repository is public

- Never commit names, email addresses, user names in paths, names of private projects, screenshots, logs, conversation content or secrets. Use placeholders such as `my-project` in tests and docs.
- Before pushing, read the whole diff for these. What was pushed once cannot be taken back.

## What must not break

- When something is unknown or fails, the user may lose an alert, but nothing is ever approved for them and their agent never hangs.
- Never let a hook wait where that blocks what the user types. The Antigravity IDE queues messages while its `Stop` hook runs, so that hook must return at once.
- Do not bother the user with actions the agent would allow by itself.
- Never call `hide()` on the overlay window, and keep `CalculateNativeWinOcclusion` disabled. Otherwise the window looks fine and hovers but no longer takes clicks, for example after the screen was off.
- The overlay must not take keyboard focus, except while the user types a reply; afterwards focus goes back.
- A click that cannot do its job says so in the overlay. A silent failure is very hard to track down.
- A change for one system must not alter the other. Keep differences in `app/src/windows.js`, `app/src/mac.js` and `hooks/processes.py`.

## Testing

- Find the cause before fixing. Write the test first and see it fail.
- Before every commit run the hook tests, on Python 3.9 too, and the overlay tests. The commands are in `CLAUDE.md`.
- Passing tests do not show that clicking, focus, jumping, input methods, full screen or waking from sleep work. Only a try on the real computer does. Say plainly what has not been tried, and record results in the spec.
- Documentation of the agents is often incomplete. Try their behaviour, then write it to `docs/spikes.md` with the version.

## The user's computer

- The installed overlay and the agents' settings are in daily use. Try things in an isolated copy with its own data folder, and agents with their own home folder and a fake model.
- Ask before moving the mouse, typing, or turning off the screen. Prefer asking the user to click, one step at a time, saying what they should see.
- Ask before adding a temporary hook to an agent's settings. Remove it afterwards and check that the file is as it was.
- Stop only processes you started.

## Workflow

- New behaviour starts with a short design in `docs/superpowers/specs/`, approved by the user.
- Work on a `feat/` branch. Merge into `main` only when the user agrees, normally after they tried it. Never force-push. Push only when asked.
- For a release, raise `version` in `app/package.json` and `app/package-lock.json`; without that the installed hooks are not updated.
- Code, comments and commit messages (`feat:`, `fix:`, `docs:`, `chore:`) are in English. The interface, specs and messages to the user are in Chinese.
