# WinAiTools

Windows 桌面上配合 AI 编程助手使用的小工具集。

> 状态：会话浮窗第一版可用。[设计文档](docs/superpowers/specs/2026-12-19-session-overlay-design.md) · [小试验结论](docs/spikes.md)

## Claude Code 会话浮窗

Claude Code 跑在 WSL 里，你在浏览器或游戏里。会话一开始等你，屏幕顶部就亮起洋红色横条并响一声；2 分钟没处理再响一次。

- **平时**：顶部一个小胶囊，每个会话一个点。青色在干活，绿色干完了，洋红在等你，灰色表示半小时没动静。
- **悬停 0.3 秒**：展开成列表，每个会话一行。
- **点某一行**：批准或拒绝命令、答选项题、打字回复空闲的会话，或跳到终端。

浮窗弹出时不抢键盘，只有点了输入框才接受输入。Windows Terminal 在最前面时不出声，选项题也直接留在终端里答。超时、出错或浮窗没开，一律交回终端，绝不自动批准。

### 安装和启动

```bash
scripts/deploy.sh                  # 复制到 %LOCALAPPDATA%\WinAiTools 并启动，更新代码后也用它
python3 hooks/install.py install   # 把钩子加进 ~/.claude/settings.json（先备份）
```

需要 Windows 上有 Node。静音、开机自动启动和退出在托盘图标的菜单里；静音在重启后会取消。

### 卸载

```bash
python3 hooks/install.py uninstall  # 只删自己的钩子
scripts/deploy.sh --stop
```

先在托盘菜单里关掉开机自动启动，最后删除 `%LOCALAPPDATA%\WinAiTools`。

### 已知限制

- 独占全屏的游戏会盖住浮窗，只能听到声音。把游戏设成无边框窗口就能看到。
- "跳到终端"只调出 Windows Terminal 窗口，不会切到对应的标签页。
- 在终端里批准一条要跑很久的命令，浮窗的卡片要等命令跑完才消失。
- 浮窗没开时开始等待的会话，要等下一次动静才会出现。
- `claude -p` 之类的非交互会话不显示。

## 运行环境

- Windows 11 + WSL2（Ubuntu 24.04）
- Claude Code 跑在 **WSL** 里，浮窗是**原生 Windows** 程序（这台机器上 WSLg 不可靠）

### 通信方式

WSL 里的钩子脚本（Python）和 Windows 上的浮窗（Electron）通过 `%LOCALAPPDATA%\WinAiTools\overlay\` 里的文件交换事件、请求和答案，不开端口。超时、出错或浮窗没开时，一律交回终端处理，**绝不自动放行**。细节见设计文档。

## 现有开源工具调研（2026-12）

| 项目 | 技术栈 | WSL | 批准 | 选项 / 输入 | 备注 |
|---|---|---|---|---|---|
| [DesktopAssistant](https://github.com/jbstinson/DesktopAssistant) | Tauri + Rust | 能用，需手动配钩子 | ✅ | ❌ | 桌宠风格 + 深色面板；批准实测可用 |
| [AgentBar-Windows](https://github.com/michalstrnadel/AgentBar-Windows) | .NET 8 WPF，MIT | ⚠️ 用 Windows 的 node.exe 跑钩子可以绕过进程号问题 | ❌ 实测 | ❌ 实测 | **已试用并卸载**：请求能送达，但界面一直不显示，答不了。安装时会静默改写 Windows 上 Claude、Codex、Gemini、Copilot 的配置，卸载程序不会还原。`permission.js` 的文件队列协议仍值得参考 |
| [claude-notch-windows](https://github.com/frobinson47/claude-notch-windows) | Python + PySide6，MIT | 未知 | ⚠️ 实验功能 | ❌ | 可作为 fork 起点 |
| [claudeusagewin](https://github.com/sr-kai/claudeusagewin) | C# WPF，MIT | ✅ | ❌ | ❌ | 只显示状态 |
| [trayhawk](https://github.com/AndryRoby/trayhawk) | Rust Win32，MIT | 未知 | ❌ | ❌ | 只显示状态 |

macOS 上可参考的交互设计：[AgentBar](https://github.com/michalstrnadel/AgentBar)、[Roll-Call](https://github.com/jinx1016/Roll-Call)、[agent-huddle](https://github.com/sylvain-elias/agent-huddle)、[jattends](https://github.com/msllrs/jattends)。

**结论**：没有一个现成工具同时满足"WSL 支持 + 批准 + 选项交互 + 输入框"，所以自己实现。

## 卸载 DesktopAssistant

从 `~/.claude/settings.json` 里删掉命令含 `da-hook.exe` 的钩子，不要整份还原旧备份，否则会丢掉后来的改动。然后在 Windows 设置里卸载它，并删除 `%APPDATA%\DesktopAssistant`。
