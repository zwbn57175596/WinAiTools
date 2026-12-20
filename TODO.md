# TODO

还没开始做，动手前先写设计。

- [ ] **macOS 兼容**
  - 目前只有 Windows 版能用的部分：`app/src/win32.js`（前台窗口）、`app/src/tabs.js`（靠 UI Automation 找 Windows Terminal 标签页）、`app/src/connection.js`（通过 WSL 装钩子）、通信目录 `%LOCALAPPDATA%`、NSIS 安装包。
  - 最初的[会话浮窗设计](docs/superpowers/specs/2026-12-19-session-overlay-design.md)把 macOS 列为不做，开工时要一并改掉。
- [ ] **支持其他主流 AI agent（Codex、Antigravity 等）**
  - 2026-12 的初步调研，只看了文档和本机程序，没有实测：
    - **Codex** 0.130.0：有稳定的钩子，`PermissionRequest` 可以允许或拒绝，`Stop` 可以拦住；要先在 `/hooks` 里信任。[文档](https://learn.chatgpt.com/docs/hooks.md)
    - **Antigravity**（`agy` 1.5.25）：`PreToolUse` 可以 allow / deny / ask / force_ask，默认 30 秒超时；批准提示本身没有钩子。
    - **DeepSeek Harness** 0.2.2-rc.1：Windows 上的 Electron 程序，要写插件接 `dsh-user-approval` 和 `dsh-user-questions`。
  - 待定：平时怎么搭配使用这几个 agent，先支持哪一个。
