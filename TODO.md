# TODO

动手前先写设计。

- [ ] **0.6.0 在 Windows 上试一次**：点开收起的横条、「干完也响」、打字回复后键盘还给原来的程序。
- [ ] **Windows 上，浮窗里的回复要算用户说的话**：现在由钩子送达，agent 不当作用户的同意（[设计](docs/superpowers/specs/2026-12-24-reply-as-user-design.md)，iTerm2 已做好）。先试：切到标签页、确认输入框、粘贴、再确认、回车、还回焦点。
- [ ] **macOS 兼容**（[设计和验收记录](docs/superpowers/specs/2026-12-24-macos-design.md)）
  - [x] 打包、日常使用：0.6.0，用户在真机上用假会话试过，脚本用真实的 agent 试过。
  - [ ] 还没试：长时间睡眠后再点击、看着终端时不响铃、拒绝授权时的提示、「终端」和其他终端的跳转、`agy` 的 auto 模式加真实模型、IDE。
- [ ] **`doctor` 和 `test` 命令**：已写好（[设计](docs/superpowers/specs/2026-12-24-doctor-design.md)），`test` 还没有人在真实的浮窗上点过。
- [ ] **支持其他主流 AI agent（Codex、Antigravity 等）**
  - [x] Antigravity 命令行 `agy`：0.4.0，2026-12-24 用户试用通过（[设计](docs/superpowers/specs/2026-12-24-antigravity-cli-design.md)）。
  - [x] Antigravity IDE：0.5.0（[设计](docs/superpowers/specs/2026-12-24-antigravity-ide-design.md)）。
  - [ ] Codex。
  - 2026-12 的调研：
    - **Codex**（隔离环境实测 0.130.0 和 0.179.0）：钩子格式和 Claude Code 几乎一样，`PermissionRequest` 可以允许或拒绝，等待时终端看不到批准框。0.179.0 才有 `SessionEnd` 和 `codex queue`（给空闲会话发消息）；它的会话跑在后台进程里，拿不到终端编号，要按工作目录找。钩子要用户先信任。[文档](https://learn.chatgpt.com/docs/hooks.md)
    - **DeepSeek Harness** 0.2.2-rc.1（只看过程序，没有实测）：Windows 上的 Electron 程序，要写插件接 `dsh-user-approval` 和 `dsh-user-questions`。
