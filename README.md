# WinAiTools

Windows 桌面上配合 AI 编程助手使用的小工具集。

> 状态：设计已批准，还没有代码。见[设计文档](docs/superpowers/specs/2026-12-19-session-overlay-design.md)。

## 第一个工具：Claude Code 会话浮窗（规划中）

常驻屏幕的小浮窗，平时缩在屏幕边缘，鼠标悬停时展开：

- **会话简报**：每个正在运行的 Claude Code 会话只占一行，例如 `crypto_backtest · Bash: pytest… · 2m`
- **中断提示**：会话等你确认或批准时变色、弹出提示
- **批准 / 拒绝**：不用切回终端，直接在浮窗里处理工具调用请求
- **选项交互**：Claude 提问（AskUserQuestion）时，把选项显示成可点的卡片
- **输入框**：需要时直接在浮窗里输入回复

风格方向：现代、赛博朋克（霓虹色、等宽字体、扫描线），交互参考"灵动岛"式的顶部胶囊。

## 运行环境

- Windows 11 + WSL2（Ubuntu 24.04）
- Claude Code 跑在 **WSL** 里，浮窗是**原生 Windows** 程序（这台机器上 WSLg 不可靠）

### 通信方式

WSL 里的钩子脚本（Python）和 Windows 上的浮窗（Electron）通过 `%LOCALAPPDATA%\WinAiTools\overlay\` 里的文件交换事件、请求和答案，不开端口。超时、出错或浮窗没开时，一律交回终端处理，**绝不自动放行**。细节见设计文档。

## 现有开源工具调研（2026-12）

| 项目 | 技术栈 | WSL | 批准 | 选项 / 输入 | 备注 |
|---|---|---|---|---|---|
| [DesktopAssistant](https://github.com/jbstinson/DesktopAssistant) | Tauri + Rust | 能用，需手动配钩子 | ✅ | ❌ | 桌宠风格（3D 骷髅）+ 深色面板；**正在试用** |
| [AgentBar-Windows](https://github.com/michalstrnadel/AgentBar-Windows) | .NET 8 WPF，MIT | ⚠️ 用 Windows 的 node.exe 跑钩子可以绕过进程号问题 | ❌ 实测 | ❌ 实测 | **已试用并卸载**：请求能送达，但界面一直不显示，答不了。安装时会静默改写 Windows 上 Claude、Codex、Gemini、Copilot 的配置，卸载程序不会还原。`permission.js` 的文件队列协议仍值得参考 |
| [claude-notch-windows](https://github.com/frobinson47/claude-notch-windows) | Python + PySide6，MIT | 未知 | ⚠️ 实验功能 | ❌ | 可作为 fork 起点 |
| [claudeusagewin](https://github.com/sr-kai/claudeusagewin) | C# WPF，MIT | ✅ | ❌ | ❌ | 只显示状态 |
| [trayhawk](https://github.com/AndryRoby/trayhawk) | Rust Win32，MIT | 未知 | ❌ | ❌ | 只显示状态 |

macOS 上可参考的交互设计：[AgentBar](https://github.com/michalstrnadel/AgentBar)、[Roll-Call](https://github.com/jinx1016/Roll-Call)、[agent-huddle](https://github.com/sylvain-elias/agent-huddle)、[jattends](https://github.com/msllrs/jattends)。

**结论**：没有一个现成工具同时满足"WSL 支持 + 批准 + 选项交互 + 输入框"。如果 DesktopAssistant 试用不理想，就自己实现。

## 路线

1. [x] 调研开源工具
2. [x] 试用 DesktopAssistant：WSL 下批准可用，暂时保留
3. [x] 试用 AgentBar-Windows：界面不显示，已卸载
4. [x] 选定技术栈：Electron
5. [ ] 做出浮窗原型：会话列表 + 批准
6. [ ] 选项交互（AskUserQuestion）
7. [ ] 输入框

## 试用 DesktopAssistant 的回滚方法

- 还原 WSL 配置：`cp ~/.claude/settings.json.bak-desktopassistant ~/.claude/settings.json`
- 卸载：Windows 设置 › 应用 › DesktopAssistant › 卸载，然后删除 `%APPDATA%\DesktopAssistant`
