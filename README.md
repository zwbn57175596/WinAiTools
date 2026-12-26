# WinAiTools

Windows 桌面上配合 AI 编程助手使用的小工具集。

> 状态：会话浮窗第一版可用。[设计文档](docs/superpowers/specs/2026-12-19-session-overlay-design.md) · [小试验结论](docs/spikes.md)

## Claude Code 会话浮窗

Claude Code 跑在 WSL 里，你在浏览器或游戏里。会话一开始等你，屏幕顶部就亮起洋红色横条并响一声；2 分钟没处理再响一次。

- **平时**：顶部一个小胶囊，每个会话一个点。青色在干活，绿色干完了，洋红在等你，灰色表示半小时没动静。
- **点一下，或悬停 0.3 秒**：展开成列表，每个会话一行。
- **自动隐藏**（托盘菜单里打开，默认关）：平时收进屏幕顶部，只留一条彩色细线。鼠标移到细线上停 0.3 秒滑出列表，移开后收回。有会话等你时，横条照常弹出。
- **干完也响**（托盘菜单里可以关掉，默认开）：每个回合结束响一声，不弹横条。
- **点行尾的「跳转」**：切到终端里对应的标签页。没跳成时浮窗会说明原因。
- **点某一行**：打开详情，可以批准或拒绝命令、答选项题、打字回复空闲的会话。在 Windows Terminal 和 macOS 的 iTerm2 里，回复会直接写进那个终端，等于你自己打的字；在别处只作为提示送达，不能代表你同意；`agy` 在那里等你回复时会一直显示在忙，点「知道了」就结束等待。

VS Code 自带的 Copilot 也能连接：等你批准、问你问题、干完或出错时提醒，点「跳转」切到 VS Code。选择题可以直接在浮窗里答；批准、回复和要打字的问题在 VS Code 里做。连接之前已经打开的对话要新开才有提醒，或者完全退出 VS Code 再打开。

浮窗弹出时不抢键盘，只有点了输入框才接受输入。Windows Terminal 在最前面时不出声，选项题也直接留在终端里答。超时、出错或浮窗没开，一律交回终端，绝不自动批准。

### 安装

双击 `WinAiTools-Overlay-Setup-<版本>.exe`。没有代码签名，Windows 弹出"已保护你的电脑"时，点"更多信息 → 仍要运行"。

首次启动会问要不要连接 WSL 里的 Claude Code，点"连接"后才会在 `~/.claude/settings.json`（有多个账号时还有各个 `~/.claude-*`）里加钩子，改动前先备份。之后可以在托盘图标的菜单里连接、断开、静音、自动隐藏、设置开机自动启动和退出。静音在重启浮窗后会取消。

需要 WSL，并且默认的发行版里装有 Claude Code 和 Python 3。

### 卸载

在 Windows 设置 › 应用里卸载"会话浮窗"。它会先断开 Claude Code 的钩子，再删除程序和自己的数据。

### 没有提醒时

在 WSL（Mac 上是终端）里的仓库文件夹运行：

```bash
python3 hooks/install.py doctor   # 逐项检查浮窗、钩子和每个账号，只读
python3 hooks/install.py test     # 发一条假的批准请求，试声音、显示和点击
```

### 打包

```bash
scripts/build-installer.sh   # 结果在 dist/，需要 Windows 上有 Node
```

升级时先改 `app/package.json` 里的版本号：浮窗靠它判断要不要更新 WSL 里的钩子。

### 已知限制

- 独占全屏的游戏会盖住浮窗，只能听到声音。把游戏设成无边框窗口就能看到。
- 跳到终端时，目标标签页上会闪一下进度圈，浮窗靠它认出标签页。会话在 tmux 或 VS Code 里时只调出终端窗口；一个标签页分了多个窗格时不选窗格。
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
| [DesktopAssistant](https://github.com/jbstinson/DesktopAssistant) | Tauri + Rust | 能用，需手动配钩子 | ✅ | ❌ | **已试用并卸载**：批准实测可用，但没有选项交互和输入框 |
| [AgentBar-Windows](https://github.com/michalstrnadel/AgentBar-Windows) | .NET 8 WPF，MIT | ⚠️ 用 Windows 的 node.exe 跑钩子可以绕过进程号问题 | ❌ 实测 | ❌ 实测 | **已试用并卸载**：请求能送达，但界面一直不显示，答不了。安装时会静默改写 Windows 上 Claude、Codex、Gemini、Copilot 的配置，卸载程序不会还原。`permission.js` 的文件队列协议仍值得参考 |
| [claude-notch-windows](https://github.com/frobinson47/claude-notch-windows) | Python + PySide6，MIT | 未知 | ⚠️ 实验功能 | ❌ | 可作为 fork 起点 |
| [claudeusagewin](https://github.com/sr-kai/claudeusagewin) | C# WPF，MIT | ✅ | ❌ | ❌ | 只显示状态 |
| [trayhawk](https://github.com/AndryRoby/trayhawk) | Rust Win32，MIT | 未知 | ❌ | ❌ | 只显示状态 |

macOS 上可参考的交互设计：[AgentBar](https://github.com/michalstrnadel/AgentBar)、[Roll-Call](https://github.com/jinx1016/Roll-Call)、[agent-huddle](https://github.com/sylvain-elias/agent-huddle)、[jattends](https://github.com/msllrs/jattends)。

**结论**：没有一个现成工具同时满足"WSL 支持 + 批准 + 选项交互 + 输入框"，所以自己实现。
