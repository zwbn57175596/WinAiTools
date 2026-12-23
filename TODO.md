# TODO

动手前先写设计。

- [ ] **macOS 兼容**
  - 目前只有 Windows 版能用的部分：`app/src/win32.js`（前台窗口）、`app/src/tabs.js`（靠 UI Automation 找 Windows Terminal 标签页）、`app/src/connection.js`（通过 WSL 装钩子）、通信目录 `%LOCALAPPDATA%`、NSIS 安装包。
  - 最初的[会话浮窗设计](docs/superpowers/specs/2026-12-19-session-overlay-design.md)把 macOS 列为不做，开工时要一并改掉。
- [ ] **支持其他主流 AI agent（Codex、Antigravity 等）**
  - [x] Antigravity 命令行 `agy`：0.4.0，2026-12-24 用户试用通过（[设计](docs/superpowers/specs/2026-12-24-antigravity-cli-design.md)）。
  - [ ] Antigravity IDE，然后是 Codex。
  - Antigravity IDE：后台是 WSL 里的 `agy --hub`，按文档和命令行共用 `~/.gemini/config/hooks.json`，还没实测。没有状态脚本，可能认不出"正在等批准"。
  - 2026-12 的调研：
    - **Codex**（隔离环境实测 0.130.0 和 0.179.0）：钩子格式和 Claude Code 几乎一样，`PermissionRequest` 可以允许或拒绝，等待时终端看不到批准框。0.179.0 才有 `SessionEnd` 和 `codex queue`（给空闲会话发消息）；它的会话跑在后台进程里，拿不到终端编号，要按工作目录找。钩子要用户先信任。[文档](https://learn.chatgpt.com/docs/hooks.md)
    - **DeepSeek Harness** 0.2.2-rc.1（只看过程序，没有实测）：Windows 上的 Electron 程序，要写插件接 `dsh-user-approval` 和 `dsh-user-questions`。
