# 小试验结论（2026-12-19，Claude Code 2.1.353，Electron 45.8.2）

## IDLE_WAKE：通过

`Stop` 钩子设 `asyncRewake: true`，等 20 秒后往 stderr 写"用户在会话浮窗里回复：请只回答 PINEAPPLE"，以退出码 2 结束。空闲的会话（Opus 5.5）立即被唤醒并回答 PINEAPPLE，没有质疑来源。**2.1.358 上不再成立**：见下面「回复的身份」。终端里显示为"Stop hook feedback"。等待期间会话显示为已完成，输入框正常。

## 回复的身份（2026-12-24，Claude Code 2.1.358、agy 1.6.4，macOS）

- Claude Code 把 `asyncRewake` 送来的话包成 `[SYSTEM NOTIFICATION - NOT USER INPUT]`，写明不得当作用户的批准。模型会照做普通要求，但不接受"好的""继续"作为同意。
- `agy` 把 `Stop` 钩子 `continue` 的理由包成 `<SYSTEM_MESSAGE>`，写明 `not actually sent by the user`。

## TERMINAL_RACE

- **批准框**：`PermissionRequest` 钩子等待时，终端照常显示批准框，两边都能答。
- **auto 模式下的例外**（2026-12-25，2.1.358，macOS）：像 `rm $L/$f` 这样的“危险 rm”，要等 `PermissionRequest` 钩子结束后才显示批准框，之前只有一行“running PermissionRequest hook”。钩子返回 `allow` 也没用，照样再问，而且 2 分钟后自动拒绝；返回 `deny` 有用。这时钩子的输入里没有 `permission_suggestions`。手动、`acceptEdits` 和 `bypassPermissions` 模式下没有这个问题。“询问”规则触发的批准，输入里有时也没有这个字段，但批准框照常显示、`allow` 有用。0.8.2 起钩子这时不等待，只提醒“到终端批准”；用户在日常会话里试过：批准框马上出现，批准一次就执行。没试过：安全检查多次拦下之后的批准（假模型通不过那个检查）。
- **在终端批准**：钩子**不会**被结束，会一直等下去。所以要用 `PostToolUse` / `PostToolUseFailure` 撤卡片。
- **在终端拒绝或按 Esc**：钩子立即收到 SIGTERM，并触发 `Interrupt` 事件；不触发 `Stop`。
- `PermissionRequest` 的输入里没有 `tool_use_id`，`PreToolUse` 里有。两者只能靠工具名加输入内容对应。
- **选项题**（auto 模式，`PreToolUse`）：等待期间终端只显示"running PreToolUse hook"，看不到题目。返回 `allow` + `updatedInput.answers` 后，单选（B）和多选（"X, Y"）都正确送达。

**已知限制**：在终端批准一条要跑很久的命令时，要等它跑完，浮窗才知道已经处理过，期间卡片会留着。

## GAME_OVERLAY：部分验证

窗口能显示在最大化的 Windows Terminal 上面，前台程序始终是 `windowsterminal.exe`，没有抢焦点。`koffi` 调用 Win32 正常。**还没在游戏里试过**，并入最后的验收。

## 其他

- Electron 45 的 npm 包安装时不下载本体，装完要再运行一次 `node node_modules/electron/install.js`。

## TAB_JUMP：通过（Windows Terminal 1.25.3131.0）

- Ubuntu 的终端配置（`/usr/share/wsl/terminal-profile.json`）设了 `suppressApplicationTitle: true`，写 OSC 0 标题没有效果，标签页全叫 `Ubuntu-24.04`。
- 进度序列 `OSC 9;4;1;<n>` 不受影响。UI Automation 里对应标签页下会出现 `HeaderProgressRing`，`RangeValue` 就是 `<n>`，约 0.2 秒后可见。
- 从 Windows 上的 Node 对三个真实会话各跳一次，都选中了正确的标签页，每次约 0.75 秒，键盘焦点在 `TermControl`。
- 对已经选中的标签页再调用 `Select()`，焦点会移到标签栏（`ListViewItem`），所以先看 `IsSelected`。
- Windows 上的 `node.exe` 直接运行 `\\wsl.localhost` 里的脚本会卡住，要先复制到本地磁盘。

## 隐藏过的浮窗点不动（2026-12-20，Electron 45.8.2）

- 窗口（`focusable: false`、透明、鼠标穿透加转发）只要调用过 `hide()`，再 `showInactive()` 后，网页就收不到点击了，首次显示前调用也一样。悬停照常，因为移动事件是单独转发的，所以看起来只是"点了没反应"。
- UI Automation 在按钮位置取到的是外层的 `View`，不是按钮，可以用来判断。
- 用真实鼠标对比过：从不 `hide()` 时，"启动后才有会话"和"会话全部结束后又有新会话"都能点；只避免启动时的 `hide()`，后一种仍点不动。
- 结论：窗口显示后不再隐藏。没有会话时页面是空的，全透明，鼠标直接穿过。
- 关屏或待机也会触发（用户在 0.3.2 上遇到）：Chromium 的窗口遮挡检测在关屏时把接收点击的子窗口 `Chrome_RenderWidgetHostHWND` 藏起来，而 `backgroundThrottling: false` 时亮屏后不再显示它，和 `hide()` 是同一个原因。用 `IsWindowVisible` 看这个子窗口就能判断，不用动鼠标。
- 给自己的窗口发 `WM_POWERBROADCAST`（`GUID_SESSION_DISPLAY_STATUS`，先 0 后 1）可以模拟关屏再亮屏。加上 `--disable-features=CalculateNativeWinOcclusion` 后，子窗口一直可见。

## 会话怎么结束（2026-12-28，Claude Code 2.1.358，macOS，隔离环境加假模型）

- `/clear`：同一个进程里先 `SessionEnd`（旧编号，`clear`），再 `SessionStart`（新编号，`clear`）。
- `/exit` 有 `SessionEnd`。终端没了时，进程自己退出前也会报 `SessionEnd`（`other`）。`kill -9` 什么都不报。
- 后台会话：没用上的备用进程（`bg-spare`）不触发任何钩子，被用上后才有 `SessionStart`，钩子的上级就是这个进程。
- 没试 `/resume`。

## Antigravity 命令行（2026-12-23 和 24，agy 1.6.2，隔离环境加假模型）

- 设 `modelProvider: "gemini"`、`GEMINI_API_KEY` 和 `GOOGLE_GEMINI_BASE_URL` 就能让 `agy` 连本机的假模型，不用登录。但这样没有 `auto` 模式，会退回默认审批模式，所以 **`auto` 还没测过**。
- `PreToolUse` 在每次调用前都会触发，不说明会不会问用户。等待期间终端只显示"Running"。`auto_approve` 会直接放行，但遇到用户的"询问"规则仍会问，遇到"禁止"规则仍会拦。
- 选择题只能用 `deny` 的理由把答案带给模型，终端显示成报错。真实模型会不会照做还没测。
- `Stop` 钩子可以一直等（测过 36 秒，默认上限 30 秒要自己调大），返回 `{"decision": "continue", "reason": …}` 就继续。等待时用户在终端发的消息会排队，状态里出现 `pending_input_count`。
- `Stop` 时主会话停了但子代理还在跑，`fullyIdle` 是假。这时不能等，否则子代理的汇报会被挡住。
- 1.6.4 上对比过：`Stop` 钩子不返回，终端就一直显示 `Generating...` 和 `esc to cancel`，状态不是 `idle`，新消息约 3 秒后才开始处理；钩子一返回就回到空闲，新消息约 1 秒。
- 按 Esc、或在批准框选"否"：**没有 `Stop`**，等待中的钩子被直接杀掉（不是 SIGTERM，来不及删请求文件），状态变回 `idle`。所以由状态脚本来判断"已中断"并撤掉请求。
- 没有结束事件。`/clear` 会在同一个进程里换会话编号。
- `statusLine` 命令只在交互界面运行，每次状态变化都会跑，最多 0.3 秒一次。设 `stack_with_default: true` 并且什么都不输出，自带的状态栏不变。
- 钩子和状态脚本的上级都是 `sh` → `agy`，终端编号能照常取到。上报一次约 0.1 秒。
- 运行 `agy` 会触发它自动更新。
- 1.6.4（macOS）：配置里没有 `agentMode` 时默认是 `auto`，用 API 密钥也一样，简单的命令直接执行；写成空字符串才是默认审批模式。

## Antigravity IDE（2026-12-24，IDE 2.10.0，用户在真实 IDE 里操作）

- 后台是 WSL 里的 `agy --hub`，读同一份 `~/.gemini/config/hooks.json`，格式和命令行一样。没有状态脚本。
- `~/.gemini/antigravity/conversations/<编号>.db` 的 `steps` 表：`status` 2 是执行中，3 是完成，9 是在等用户（批准和选择题都是）。只读查一次约 1 毫秒。
- `conversation_summaries.db` 的 `status`：`CASCADE_RUN_STATUS_RUNNING` / `CASCADE_RUN_STATUS_IDLE`。`Stop` 钩子还没返回时仍是 RUNNING。
- `Stop` 钩子等待时，用户在 IDE 里发的消息会一直排队到钩子结束，两个数据库里都看不出来。所以不能在浮窗里回复 IDE。
- 没找到能可靠读出当前权限模式的地方，所以不在浮窗里批准。
- 窗口标题形如 `crypto-quant-trading [WSL: ubuntu-24.04] - Antigravity IDE - 文件名`，程序是 `Antigravity IDE.exe`。

## VS Code 里的 Copilot（2026-12-25，VS Code 1.151.1，Copilot 运行时 1.0.125，macOS，隔离环境加假模型）

- VS Code 启动 `copilot-runtime --headless`，读 `~/.copilot/hooks/*.json`，不读 `~/.claude/settings.json`。`COPILOT_HOME` 和 `__CFBundleIdentifier` 钩子都能拿到。不登录也能连本机的假模型：用 VS Code 自带的 SDK，`github.capi.enabled` 设成 false，再给一个 `openai` 类型的 provider。
- 事件名用大写开头（`UserPromptSubmit`、`Stop`）时，字段是下划线格式，和 Claude Code 差不多。子代理的事件多一个 `agent_id`。
- 每个操作都会触发 `PermissionRequest` 钩子和 `permission_prompt` 通知，VS Code 自动放行的也一样，所以不能用来提醒。
- `~/.copilot/session-state/<编号>/events.jsonl` 约 0.2 秒内写入。用户最近 12 个会话的 1363 次批准里，自动放行的都不到 0.3 秒，用户点的几乎都更久。
- `ErrorOccurred` 钩子每次重试都触发。真正失败时才有一条 `session.error`。
- 按停止没有 `Stop` 钩子，记录里有 `abort`。
- `Stop` 钩子运行时，最后一句话可能还没写进记录，要等一下。
- 后台子代理做完后，主会话自己开新一轮，会触发 `UserPromptSubmit`。
- VS Code 经常自己重启这个运行时，也会回收空闲会话，都会触发 `SessionEnd`，原因都写 `user_exit`。
- `PreToolUse` 钩子非 0 退出时，操作会被拒绝；超时或没有输出就照常执行。返回 `deny` 时，模型看到 `Denied by preToolUse hook: <理由>`。`matcher` 写 `ask_user`，钩子收到的 `tool_name` 却是 `AskUserQuestion`。钩子等着的时候，VS Code 还不显示这道题。
- 每个会话在新建或恢复时读一次钩子文件，之后不再看。换了钩子，已经打开的会话还用旧的，同一个运行时里新建的会话就用新的。重新加载 VS Code 窗口不会重启运行时，旧会话照样用旧钩子（真实 VS Code 里发生过）。

## Codex 命令行（2026-12-23 和 24，0.130.0、0.179.0、0.180.0，隔离环境加假模型，Linux）

- 钩子格式和 Claude Code 几乎一样，放在 `$CODEX_HOME/hooks.json`。新增或改过的钩子要用户在启动时选「Trust all」才会运行。
- **信任按位置记**：`config.toml` 里的键是"文件:事件:第几组:第几个"加定义的哈希。所以我们的钩子只能加在每个事件的最后，不能挪动用户已有的；命令行文字不变时，更新脚本不用重新信任。
- `PermissionRequest` 只在 Codex 真的要问用户时触发，可以允许或拒绝。等待时终端只显示"Running hook"，看不到批准框；钩子不回答，终端就照常问。它的 `tool_input` 比 `PostToolUse` 多 `description` 和 `sandbox_permissions`，两者只能靠工具名加 `command` 对应。
- 等待时按 Esc：钩子被直接杀掉（来不及删请求文件），随后有 `Interrupt` 事件。
- **回复算用户说的话**：`codex queue --thread <会话编号> --message <文字>` 送达的是普通的用户消息（记录里是 `role: user`、`user.text`），空闲会话约 0.13 秒后开始处理，终端里也显示成用户输入。和 Claude Code、`agy` 的钩子送法不同，没有"不是用户输入"的标记。
- 钩子设 `async: true` 可以在回合结束后继续等，不影响用户打字。每个会话最多同时 8 个，会话结束时被取消。
- 新版的会话跑在共用的后台进程 `codex app-server` 里，**钩子的上级进程不可信**：所有会话的上级都是第一个启动它的那个终端。终端界面是另一个叫 `codex` 的进程，有终端编号，工作目录和会话的 `cwd` 相同。
- 退出后约 60 秒才有 `SessionEnd`；后台进程被杀掉时没有。
- 选择题 `request_user_input` 只在 Plan 模式可用，但默认模式下 `PreToolUse` 也会触发，不能据此弹出选择题。
- 0.130.0 没有 `queue`、`SessionEnd`、`Interrupt` 和 `async`。
- 钩子收到的 `permission_mode` 在 Plan 模式里仍是 `default`（0.180.0，和文档不同）。模式只在会话记录里：最后一个 `collaboration_mode_kind`。
- macOS（2026-12-27，0.179.0）上和 Linux 一样：共用后台进程 `codex app-server --listen unix://`，终端编号、工作目录和 `__CFBundleIdentifier` 都能从终端里的 `codex` 进程读到。
- IDE 插件自己启动 `codex … app-server`（没有 `--listen unix://`），读同一份 `hooks.json`。`PermissionRequest` 钩子等待时，它不会向 IDE 请求批准，所以钩子在那里必须马上返回。
- 空的组 `{"hooks": []}` 会被接受，可以占住位置，后面的钩子不用重新信任。断开再连接时，位置和文字没变的钩子也不用重新信任。

## 往 Windows Terminal 的会话里写字（2026-12-24，Windows Terminal 1.25.3131.0，WSL 2.7.3）

- `AttachConsole(<wsl.exe 的进程号>)` 后，用 `WriteConsoleInputW` 写按键事件（只填字符，按下和松开各一次），WSL 里的程序就能收到；带上 `ESC[200~ … ESC[201~` 就是粘贴。`ReadConsoleOutputCharacterW` 能读屏幕，包括中文。标签页不用在最前面，焦点不变。
- WSL 里写 OSC 0 设的标题，用 `GetConsoleTitleW` 读得到，即使 Windows Terminal 不显示它。可以用来对应 `/dev/pts/<n>` 和 `wsl.exe`。
- 每个标签页有两个 `wsl.exe`，一个是另一个的子进程，接在同一个控制台上。
- WSL 里的 `TIOCSTI` 是关掉的（`dev.tty.legacy_tiocsti = 0`），不能从里面写。
- Windows 上文件不能叫 `con.ps1`：`con` 是保留的设备名。

## 打字后键盘跑到任务栏（2026-12-24，Electron 45.8.2，Windows 11）

- `setFocusable(false)` 在 Windows 上不只改样式：它还会调用 `Deactivate()`，把键盘交给 Z 序里排在下面的第一个可见窗口，不管当时谁在最前面。浮窗一直置顶，下面那个就是同样置顶的任务栏。
- 所以要先 `setFocusable(false)`，再 `SetForegroundWindow` 到原来的窗口；用户已经切到别处时，也要把键盘还给他现在的窗口。
- 用只读记录看到的：点「发送」时，最前面从浮窗直接变成 `Shell_TrayWnd`，记事本一次都没拿到键盘。
