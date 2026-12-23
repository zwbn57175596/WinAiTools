# TODO

动手前先写设计。

- [ ] **macOS 兼容**
  - [x] 代码和打包脚本已写好（[设计](docs/superpowers/specs/2026-12-24-macos-design.md)），但从没在 Mac 上运行过。
  - [ ] 在 Mac 上打包（`scripts/build-mac.sh`），按设计里的真机验收清单逐项试。
- [ ] **支持其他主流 AI agent（Codex、Antigravity 等）**
  - [x] Antigravity 命令行 `agy`：0.4.0，2026-12-24 用户试用通过（[设计](docs/superpowers/specs/2026-12-24-antigravity-cli-design.md)）。
  - [x] Antigravity IDE：0.5.0（[设计](docs/superpowers/specs/2026-12-24-antigravity-ide-design.md)）。
  - [ ] Codex。
  - 2026-12 的调研：
    - **Codex**（隔离环境实测 0.130.0 和 0.179.0）：钩子格式和 Claude Code 几乎一样，`PermissionRequest` 可以允许或拒绝，等待时终端看不到批准框。0.179.0 才有 `SessionEnd` 和 `codex queue`（给空闲会话发消息）；它的会话跑在后台进程里，拿不到终端编号，要按工作目录找。钩子要用户先信任。[文档](https://learn.chatgpt.com/docs/hooks.md)
    - **DeepSeek Harness** 0.2.2-rc.1（只看过程序，没有实测）：Windows 上的 Electron 程序，要写插件接 `dsh-user-approval` 和 `dsh-user-questions`。
