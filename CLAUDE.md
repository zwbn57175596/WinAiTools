# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status

The repository has no code yet: there are no build, lint or test commands. Update this file once a stack is chosen and the first code lands.

## Goal

Windows desktop tools for working with AI coding agents. The first planned tool is an always-on, compact overlay for Claude Code sessions:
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
