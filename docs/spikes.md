# 小试验结论（2026-12-19，Claude Code 2.1.353，Electron 45.8.2）

## IDLE_WAKE：通过

`Stop` 钩子设 `asyncRewake: true`，等 20 秒后往 stderr 写"用户在会话浮窗里回复：请只回答 PINEAPPLE"，以退出码 2 结束。空闲的会话（Opus 5.5）立即被唤醒并回答 PINEAPPLE，没有质疑来源。终端里显示为"Stop hook feedback"。等待期间会话显示为已完成，输入框正常。

## TERMINAL_RACE

- **批准框**：`PermissionRequest` 钩子等待时，终端照常显示批准框，两边都能答。
- **在终端批准**：钩子**不会**被结束，会一直等下去。所以要用 `PostToolUse` / `PostToolUseFailure` 撤卡片。
- **在终端拒绝或按 Esc**：钩子立即收到 SIGTERM，并触发 `Interrupt` 事件；不触发 `Stop`。
- `PermissionRequest` 的输入里没有 `tool_use_id`，`PreToolUse` 里有。两者只能靠工具名加输入内容对应。
- **选项题**（auto 模式，`PreToolUse`）：等待期间终端只显示"running PreToolUse hook"，看不到题目。返回 `allow` + `updatedInput.answers` 后，单选（B）和多选（"X, Y"）都正确送达。

**已知限制**：在终端批准一条要跑很久的命令时，要等它跑完，浮窗才知道已经处理过，期间卡片会留着。

## GAME_OVERLAY：部分验证

窗口能显示在最大化的 Windows Terminal 上面，前台程序始终是 `windowsterminal.exe`，没有抢焦点。`koffi` 调用 Win32 正常。**还没在游戏里试过**，并入最后的验收。

## 其他

- Electron 45 的 npm 包安装时不下载本体，装完要再运行一次 `node node_modules/electron/install.js`。
