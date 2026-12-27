# TODO

动手前先写设计。

- [ ] **0.6.0 在 Windows 上试一次**：点开收起的横条、「干完也响」。打字回复后键盘还给原来的程序：0.7.1 修好，用户试过。
- [x] **Windows 上，浮窗里的回复要算用户说的话**：0.7.1（[设计](docs/superpowers/specs/2026-12-24-reply-as-user-design.md)），2026-12-25 用户试用通过。
- [ ] **macOS 兼容**（[设计和验收记录](docs/superpowers/specs/2026-12-24-macos-design.md)）
  - [x] 打包、日常使用：0.6.0，用户在真机上用假会话试过，脚本用真实的 agent 试过。
  - [ ] 还没试：长时间睡眠后再点击、看着终端时不响铃、拒绝授权时的提示、「终端」和其他终端的跳转、`agy` 的 auto 模式加真实模型、IDE。
- [x] **`doctor` 和 `test` 命令**：已写好（[设计](docs/superpowers/specs/2026-12-24-doctor-design.md)），用户 2026-12-24 在 Windows 上试过 `test`：响了、弹了、点了有回音。
- [ ] **支持其他主流 AI agent（Codex、Antigravity 等）**
  - [x] Antigravity 命令行 `agy`：0.4.0，2026-12-24 用户试用通过（[设计](docs/superpowers/specs/2026-12-24-antigravity-cli-design.md)）。
  - [x] Antigravity IDE：0.5.0（[设计](docs/superpowers/specs/2026-12-24-antigravity-ide-design.md)）。
  - [x] VS Code 里的 Copilot：0.8.1，macOS 上用户试用通过，Windows 还没试（[设计](docs/superpowers/specs/2026-12-25-copilot-design.md)）。
  - [x] Codex：0.9.0，2026-12-27 用户在 Windows 上试用通过，同一天用 0.9.1 在 macOS 上也试用通过（[设计和结果](docs/superpowers/specs/2026-12-24-codex-design.md)）。需要较新的 Codex（测的是 0.180.0，0.130.0 不行）。
  - 2026-12 的调研：
    - **DeepSeek Harness** 0.2.2-rc.1（只看过程序，没有实测）：Windows 上的 Electron 程序，要写插件接 `dsh-user-approval` 和 `dsh-user-questions`。
