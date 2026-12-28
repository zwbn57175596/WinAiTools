# 会话浮窗 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一个 Windows 浮窗：WSL 里的 Claude Code 会话一开始等用户，几秒内用画面加声音提醒，并能直接在浮窗里批准、选选项、打字回复。

**Architecture:** WSL 里的 Python 钩子和 Windows 上的 Electron 浮窗通过 `%LOCALAPPDATA%\WinAiTools\overlay\` 里的 JSON 文件通信。状态、提问判断、响铃时机都是不依赖 Electron 的纯 JS 模块，在 WSL 里用 Node 测；Electron 主进程只负责窗口、文件轮询和 Win32 调用。

**Tech Stack:** Python 3.12（钩子只用标准库，pytest 测试）；Electron 45、koffi 3（调用 Win32）；测试用 `node --test`。

**Spec:** `docs/superpowers/specs/2026-12-19-session-overlay-design.md`

## Global Constraints

- 绝不自动批准。超时、出错、编号不符、浮窗没开：钩子不输出任何内容，退出码 0，交回终端。
- 弹出时不抢键盘焦点，只有用户点了输入框才接受焦点。
- 不用 WSL 进程号在 Windows 上判断死活。
- 所有 JSON 先写 `.tmp` 再改名。日志不记录命令内容和对话文字。
- 心跳：`app.json` 每 5 秒更新，超过 15 秒算没开。等待中的请求每 2 秒刷新，超过 10 秒没刷新就撤卡片。
- 等待上限：选项题和批准 7200 秒，空闲回复 43200 秒。
- 强提醒：首次响一声，120 秒后仍没处理再响一次，之后不响；10 秒内多个提醒只响一声；Windows Terminal 在最前时不出声。
- 配色含义：洋红=在等你，青色=在干活，绿色=干完了。样稿 `.superpowers/brainstorm/2242-1797671042/content/visual-style.html` 的 `.a` 样式。
- 必须保留用户已有的钩子，包括 `rtk hook claude`。
- 钩子用 `/usr/bin/python3` 运行，不走 pyenv 的转接脚本。

## Review Focus

1. **WSL 和 Windows 的时钟不一致**（电脑睡眠后常见）：浮窗仍应被认为在线。→ Task 2 `test_alive_ignores_wsl_clock`
2. **提问后面还跟着列表或代码**（"选哪个？\n\n- A\n- B"），以及网址里的问号：前者要提醒，后者不要。→ Task 4
3. **子代理的工具事件**不能让主会话"在等你"的提醒消失。→ Task 5 `subagent activity keeps the alert`
4. **`settings.json` 格式损坏或是软链接**：前者原样不动并报错，后者写到真实文件、保留链接。→ Task 3
5. **命令或问题里带 HTML、超长单行、换行**：按纯文本显示，能滚动看到完整命令，不撑破窗口。→ Task 7

## File Structure

```
hooks/overlay_ipc.py      文件协议：写事件、发请求、等答案、判断浮窗是否在线
hooks/overlay_hook.py     钩子入口，按模式分发
hooks/install.py          安装和卸载
hooks/tests/              pytest
app/src/question.js       判断最后一段是不是在问用户
app/src/store.js          会话状态，输出界面数据
app/src/chime.js          什么时候响
app/src/mailbox.js        读写 events/requests/answers/app.json
app/src/win32.js          前台窗口是谁、切回终端、归还焦点
app/main.js  app/preload.js  app/renderer/{index.html,style.css,view.js}
app/test/                 node --test
scripts/deploy.sh         复制到 Windows、装依赖、启动
docs/spikes.md            小试验的结论
```

## 文件协议（各任务共用）

```jsonc
// events/<毫秒时间戳>-<8位随机hex>.json
{"v":1,"kind":"start|end|alive|prompt|tool|stop|failure|attention","session":"<session_id>","cwd":"/…",
 "title":"", "agent":"", "text":"", "background":false}
// agent：子代理事件才有值。text：tool=当前动作，stop=最后一段回复（末尾 4000 字），failure=报错，attention=事由
// background：stop 时仍有后台任务

// requests/<id>.json    id = "<type>-<session_id>-<8位随机hex>"
{"v":1,"id":"…","type":"permission|question|reply","session":"…","cwd":"/…",
 "tool":"Bash","detail":"完整命令或路径加内容","questions":[]}

// answers/<id>.json
{"v":1,"id":"…","action":"allow|deny|answer|reply|release","answers":{"问题原文":["选项"]},"text":""}

// app.json
{"v":1}
```

---

### Task 1: 三个小试验（用完就扔）

试验代码放会话的临时目录，不进仓库。仓库里只提交结论。

**Files:** Create: `docs/spikes.md`

**Produces:** 三个结论，各写"通过／不通过／证据"：`GAME_OVERLAY`、`IDLE_WAKE`、`TERMINAL_RACE`。

- [ ] **Step 1: IDLE_WAKE。** 在临时目录用 `tmux` 启动 `claude --settings <临时文件>`，其中只有一个 `Stop` 钩子，带 `asyncRewake: true`：睡 20 秒，往 stderr 写 `用户在会话浮窗里回复：请只回答 PINEAPPLE`，退出码 2；第二次触发时直接退出 0。发一句"你好"，等会话空闲。用 `tmux capture-pane` 看结果。
  通过：会话被唤醒并回答 PINEAPPLE，没有拒绝或质疑来源。同时记下等待期间终端能不能正常输入。
- [ ] **Step 2: TERMINAL_RACE。** 同样方法，`default` 模式，`PermissionRequest` 钩子睡 60 秒，每秒往日志写一行。让 Claude 运行 `touch` 一个临时文件。记录：
  (a) 等待期间终端有没有显示批准框；(b) 在终端批准后，钩子进程是否被结束（日志停在哪一秒）。
  再对匹配 `AskUserQuestion` 的 `PreToolUse` 钩子做一遍，记录题目何时显示，以及返回 `allow` + `updatedInput` 后 Claude 收到的答案，单选和多选各一次。
- [ ] **Step 3: GAME_OVERLAY。** 在 Windows 临时目录装 Electron，开一个透明、`focusable:false`、`setAlwaysOnTop(true,'screen-saver')`、鼠标穿透的窗口，每 5 秒变色并响一声。请用户打开常玩的游戏，反馈：看得见吗，听得见吗，按键有没有受影响。
- [ ] **Step 4: 写 `docs/spikes.md`，按下表定后续，然后提交** `docs: record overlay spike results`

| 结果 | 后续改动 |
|---|---|
| IDLE_WAKE 不通过 | Task 2 的 `stop` 模式只发事件、不等待；Task 7 不做输入框，改为"跳到终端" |
| 终端批准后钩子没被结束 | Task 3 增加异步的 `PostToolUse`，Task 5 收到后撤掉该会话的批准卡片 |
| GAME_OVERLAY 看不见 | 不改代码，在 README 写明要用无边框窗口，独占全屏时只有声音 |
| `updatedInput` 的答案没被采用 | 停下来告诉用户，重新商量选项题怎么做 |

---

### Task 2: WSL 钩子

**Files:**
- Create: `hooks/overlay_ipc.py`, `hooks/overlay_hook.py`
- Test: `hooks/tests/test_ipc.py`, `hooks/tests/test_hook.py`

**Interfaces（Produces）:**
```python
# overlay_ipc.py
class Mailbox:
    def __init__(self, root: Path): ...            # 缺的子目录自动创建
    def alive(self) -> bool                        # app.json 是否在 15 秒内更新过
    def post_event(self, event: dict) -> None
    def ask(self, request: dict, timeout: float, still_wanted: Callable[[], bool],
            poll: float = 0.1) -> dict | None      # 返回答案；None 表示交回终端
    def cancel_replies(self, session: str) -> None # 删除该会话的 reply-* 请求
def overlay_root() -> Path | None                  # 环境变量 WINAITOOLS_OVERLAY_DIR 优先，其次 ~/.local/share/winaitools/config.json 的 overlay_dir
# overlay_hook.py
def run(mode: str, payload: dict, box: Mailbox) -> tuple[int, str, str]   # 退出码, stdout, stderr
def describe(tool: str, tool_input: dict) -> str   # 一行动作，最多 80 字
def detail(tool: str, tool_input: dict) -> str     # 给用户审批看的完整内容，不截断
```
命令行：`/usr/bin/python3 overlay_hook.py <event|question|permission|stop>`，从 stdin 读 JSON。

- [ ] **Step 1: 写 `test_ipc.py`**（用 `tmp_path`，线程模拟浮窗）

```python
def test_alive_false_without_app_json(box): assert box.alive() is False
def test_alive_false_when_stale(box):        # app.json 的 mtime 设为 20 秒前
def test_alive_ignores_wsl_clock(box, monkeypatch):
    touch(box.root/"app.json"); monkeypatch.setattr(time, "time", lambda: REAL()+3600)
    assert box.alive() is True
def test_ask_returns_answer_and_cleans_up(box): # 答案返回后 requests/ 和 answers/ 都为空
def test_ask_ignores_answer_with_wrong_id(box): # 内容里的 id 不符 → None
def test_ask_none_on_timeout(box)
def test_ask_none_when_request_file_removed(box)   # 被新的等待取代
def test_ask_none_when_still_wanted_turns_false(box)
def test_ask_none_when_app_dies(box)
def test_ask_refreshes_mtime_every_2s(box)
def test_half_written_json_is_retried(box)         # 先坏后好 → 返回好的答案
```
`alive()` 的做法：写一个探针文件，拿它的 mtime 和 `app.json` 的比，两个时间都来自 Windows 文件系统。

- [ ] **Step 2: 写 `test_hook.py`**

```python
QUESTION_OUT = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow",
  "updatedInput": {"questions": QS, "answers": {"选哪个？": "A", "要哪些？": "X, Y"}}}}
ALLOW = {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}

# question：答案齐全 → QUESTION_OUT；选项不在原题里、少答一题、单选给了两个、release → (0,"","")
# permission：allow → ALLOW；deny → behavior "deny"，message "用户在会话浮窗里拒绝了这次操作"；其他 → (0,"","")
# permission 遇到 AskUserQuestion：立即 (0,"","")，不发请求
# permission 遇到 ExitPlanMode：只发 attention 事件，text "计划写好了，等你确认"
# stop：发 stop 事件，再发 reply 请求；收到 "继续" → (2, "", "用户在会话浮窗里回复：继续")
# stop：text 取 last_assistant_message 末尾 4000 字；background_tasks 非空 → background True
# stop：空白回复 → (0,"","")
# event：SessionStart→start，SessionEnd→end，UserPromptSubmit→prompt，PreToolUse→tool，StopFailure→failure
# event：prompt 和 end 会删掉该会话的 reply 请求；PreToolUse 带 agent_id 时 agent 有值
# event：Notification 只有 permission_prompt、elicitation_dialog、elicitation_url_dialog、agent_needs_input 变成 attention
# describe：Bash 用 description，没有就用命令第一行；Edit/Write/Read → "编辑/写入/读取 文件名"；其他 → 工具名
# 浮窗没开：四种模式都返回 (0,"","")，不留任何文件，1 秒内结束
# stdin 不是 JSON、找不到 overlay_root：退出码 0，无输出
```

- [ ] **Step 3: 运行，确认失败。** `pytest hooks/tests -q`
- [ ] **Step 4: 实现两个文件。** `still_wanted` 在 WSL 里检查会话进程还在不在：启动时沿 `/proc` 向上找第一个不是 `sh/bash/dash/zsh` 的祖先进程，之后看 `/proc/<pid>` 是否存在。这是在 WSL 内部查，不违反限制。
- [ ] **Step 5: 运行，确认通过。** `pytest hooks/tests -q`
- [ ] **Step 6: 提交** `feat: add WSL hooks and file mailbox`

---

### Task 3: 安装和卸载钩子

**Files:** Create: `hooks/install.py`；Test: `hooks/tests/test_install.py`

**Interfaces（Produces）:**
```python
def install(settings: Path, home: Path, overlay_dir: Path) -> Path | None   # 返回备份路径；没有改动时返回 None
def uninstall(settings: Path, home: Path) -> Path | None
```
`home` 默认 `~/.local/share/winaitools`。安装时把两个钩子文件复制到 `home/hooks/`，并写 `home/config.json`。命令行：`python3 hooks/install.py install|uninstall`。自己的条目靠命令里含 `winaitools/hooks/overlay_hook.py` 来识别。备份名为 `settings.json.bak-winaitools-<YYYYMMDD-HHMMSS>`。

写入的条目：

| 事件 | matcher | 模式 | 其他 |
|---|---|---|---|
| SessionStart、SessionEnd、UserPromptSubmit、Notification、StopFailure | — | event | timeout 5 |
| PreToolUse | `*` | event | async true，timeout 5 |
| PreToolUse | `AskUserQuestion` | question | timeout 7230 |
| PermissionRequest | `*` | permission | timeout 7230 |
| Stop | — | stop | asyncRewake true，timeout 43230 |

- [ ] **Step 1: 写测试**

```python
def test_install_keeps_existing_hooks()       # rtk 和 da-hook 的条目仍在，顺序不变
def test_install_twice_is_identical()         # 第二次返回 None，文件内容不变
def test_reinstall_updates_old_entry()        # 旧 timeout 被更新，条目不重复
def test_uninstall_restores_original()        # 安装再卸载后，解析出的 JSON 与原来相等
def test_uninstall_keeps_later_user_changes() # 安装后用户新加的键还在
def test_broken_json_is_left_untouched()      # 抛 SystemExit，文件字节不变
def test_symlink_is_preserved()               # 链接还是链接，真实文件被更新
def test_missing_settings_file_is_created()
```
- [ ] **Step 2: 运行，确认失败。** `pytest hooks/tests/test_install.py -q`
- [ ] **Step 3: 实现。** 输出用 `indent=2, ensure_ascii=False`。
- [ ] **Step 4: 运行，确认通过。** 这一步不碰真实的 `~/.claude/settings.json`。
- [ ] **Step 5: 提交** `feat: add hook installer`

---

### Task 4: 判断是不是在问用户

**Files:** Create: `app/package.json`（`"test": "node --test"`，CommonJS）, `app/src/question.js`；Test: `app/test/question.test.js`

**Interfaces（Produces）:** `isQuestion(text: string): boolean`；`lastParagraph(text: string): string`（去掉 Markdown 标记，给界面显示用）

- [ ] **Step 1: 写测试**

```js
const yes = ["做完了。\n\n你选 1、2 还是 3？", "Should I run the migration", "请确认后我再继续。",
  "选哪个方案？\n\n- A 快\n- B 稳", "要我现在提交吗", "Let me know which one you prefer.",
  "**要先跑回测还是先改参数？**", "选哪个？\n\n```\nnpm test\n```"];
const no = ["已完成，测试全部通过。", "页面在 http://localhost:1/?key=abc", "你问过为什么慢？原因如下。\n\n已经修好了。",
  "用法是 `a ? b : c`。", "", "改好了：\n\n- 修了登录\n- 加了测试"];
```
- [ ] **Step 2: 运行，确认失败。** `cd app && npm test`
- [ ] **Step 3: 实现。** 先去掉代码块、行内代码和网址，再按空行分段取最后一段；最后一段全是列表时，把它前面一段也算进来。词表至少包括：请确认、请选择、你选、你定、告诉我、要我…吗、需要我…吗、可以…吗、`should I`、`let me know`、`would you like`、`do you want`、`which one`。
- [ ] **Step 4: 运行，确认通过，提交** `feat: detect when Claude is asking the user`

---

### Task 5: 会话状态和响铃时机

**Files:** Create: `app/src/store.js`, `app/src/chime.js`；Test: `app/test/store.test.js`, `app/test/chime.test.js`

**Interfaces:**
- Consumes: `isQuestion`、`lastParagraph`（Task 4）；上面的文件协议
- Produces:
```js
class Store {
  event(e, now); request(r, now); dropRequest(id, now); dismiss(session, now);
  view(now) // → {pill:[level], banner:null|{session,project,text,since,more}, rows:[Row]}
}
// level: "need" | "busy" | "done" | "stale"
// Row: {session, project, label, level, text, since, card: null | {type, id, tool, detail, questions, text}}
// label：项目名；同一项目有多个会话时，加 " · " 和标题，没有标题就用会话编号前 4 位
class Chime { tick({needs: [{key, since}], quiet: boolean}, now) /* → boolean，是否响 */ }
// quiet = 已静音，或 Windows Terminal 在最前。now 都是毫秒
```

- [ ] **Step 1: 写 `store.test.js`**，每条一个测试
  - stop 的文字在提问 → `need`，文字是问题本身；没提问 → `done`；`background:true` 且没提问 → `busy`
  - failure、attention → `need`；permission 和 question 请求 → `need`；单独的 reply 请求不改变级别，只提供输入框
  - 主会话的 prompt 或 tool 事件 → `busy`，提醒消失；但有未答的批准请求时，tool 事件不撤它
  - `subagent activity keeps the alert`：带 `agent` 的 tool 事件不改变 `need`
  - `dropRequest` 后没有其他等待原因 → 回到 `busy`
  - `dismiss` 后变成 `done`，同一原因不再提醒；新的原因会再次提醒
  - 同一会话有批准请求时，attention（permission_prompt）不重复计数
  - 没见过的会话收到任何事件都会建行；end 会移除它
  - `busy` 30 分钟没动静 → `stale`；任何会话 24 小时没动静 → 移除
  - 空闲会话的 reply 请求因停止刷新而消失、且没有后续事件 → 60 秒后移除该会话
  - 横条选等得最久的，`more` 是其余在等的数量；列表里 `need` 在最前
  - 同一会话多张卡片时，按到达顺序一次显示一张
- [ ] **Step 2: 写 `chime.test.js`**
  - 新提醒立即响；到 120 秒再响一次；到 600 秒不再响
  - 10 秒内出现三个提醒 → 只响一声；它们的第二次提醒也合并
  - 出现时 `quiet` → 不响；120 秒时不再 `quiet` → 响
  - 处理掉后又出现新的 key → 重新响
- [ ] **Step 3: 运行，确认失败。** `cd app && npm test`
- [ ] **Step 4: 实现，运行，确认通过，提交** `feat: add session store and chime timing`

---

### Task 6: 浮窗端的文件收发

**Files:** Create: `app/src/mailbox.js`；Test: `app/test/mailbox.test.js`

**Interfaces（Produces）:**
```js
class Mailbox {
  constructor(root, {onEvent, onRequest, onDrop});  // 启动时清掉 answers/ 里的旧文件
  poll(now);                    // 主进程每 250 毫秒调一次
  beat();                       // 写 app.json，每 5 秒调一次
  answer(id, action, extra);    // 原子写入 answers/<id>.json；请求已不在时返回 false
  close();                      // 删除 app.json，让钩子立刻知道浮窗关了
}
```

- [ ] **Step 1: 写测试**：事件按文件名顺序送出并删除；`.tmp` 和坏 JSON 不会让它崩溃，坏文件满 10 秒后删除；新请求只通知一次；mtime 连续 10 秒没变 → `onDrop`，并删除文件（用传入的 `now` 计时，不和 mtime 比绝对时间）；请求文件消失 → `onDrop`；对不存在的 id 调 `answer` → `false`；内容里的 `id` 和文件名不符 → 忽略。
- [ ] **Step 2: 写跨语言测试** `python hook gets the answer`：Node 启动真正的 `overlay_hook.py permission`，`Mailbox` 收到请求后答 `allow`，断言钩子的 stdout 等于 Task 2 的 `ALLOW`。
- [ ] **Step 3: 运行，确认失败；实现；`npm test` 通过；提交** `feat: add overlay mailbox`

---

### Task 7: 窗口和界面

**Files:** Create: `app/main.js`, `app/preload.js`, `app/src/win32.js`, `app/renderer/index.html`, `app/renderer/style.css`, `app/renderer/view.js`, `scripts/deploy.sh`；Test: `app/test/view.test.js`（用 Playwright 或 jsdom 加载页面，注入假的 `window.overlay`）

**Interfaces:**
- Consumes: `Store`、`Chime`、`Mailbox`
- Produces:
```js
// preload 暴露 window.overlay
onView(cb), onChime(cb), answer(id, action, extra), dismiss(session),
jump(), setInteractive(bool), setTyping(bool)
// win32.js
foregroundExe(): string        // 小写文件名，如 "windowsterminal.exe"
rememberForeground(): void; restoreForeground(): void; focusTerminal(): boolean
```

窗口：宽 440、高 600 逻辑像素，主显示器顶部正中，透明、无边框、不进任务栏、`focusable:false`、`alwaysOnTop "screen-saver"`。显示器变化时重新定位，每次强提醒重新置顶。只允许一个实例运行。

- [ ] **Step 1: 写 `view.test.js`**
  - 四种状态各显示正确的内容；没有会话时什么都不显示
  - `detail` 为 `<img src=x onerror=alert(1)>` 时按原文显示，DOM 里没有 `img`
  - 5000 字的单行命令：面板宽度不变，滚动后能看到结尾
  - 多道题没答完时提交按钮不可用；多选能选多个；提交的 `answers` 结构正确
  - 输入框：Enter 发送，Shift+Enter 换行，中文输入法选字时的 Enter 不发送，Esc 取消
  - 提醒刷新时，正在输入的文字不丢，正在看的卡片不被换掉
- [ ] **Step 2: 运行，确认失败。**
- [ ] **Step 3: 写界面。** 一律用 `textContent`，`contextIsolation` 开，CSP 只允许本地文件。按钮文字照抄设计文档："允许一次""拒绝""去终端处理""知道了""跳到终端"。"去终端处理"发 `release` 并调用 `jump()`。批准按钮在卡片出现 0.5 秒后才可点，防止误点。空闲时 `document.getAnimations()` 为空；`prefers-reduced-motion` 时只变颜色。提示音用 WebAudio 合成，不超过 0.6 秒。
- [ ] **Step 4: 写主进程。**
  - 平时 `setIgnoreMouseEvents(true, {forward:true})`；鼠标在胶囊或横条上停留 300 毫秒才展开并接收点击，离开 400 毫秒后收起，正在输入时不收起。
  - `setTyping(true)`：记住当前前台窗口，设为可聚焦并聚焦；`false`：恢复不可聚焦，把焦点还给原来的窗口。
  - 收到 question 请求时，如果 `foregroundExe()` 是 `windowsterminal.exe`，立即答 `release`，并作为 attention 提醒。
  - 托盘菜单：静音、开机自动启动（默认关）、退出。退出时调 `Mailbox.close()`。
- [ ] **Step 5: 写 `scripts/deploy.sh`。** 用 `cmd.exe /c echo %LOCALAPPDATA%` 找目录，把 `app/` 同步到 `…\WinAiTools\app`，`package-lock.json` 有变化时才用 Windows 的 `npm.cmd ci`，然后独立启动 `node_modules\electron\dist\electron.exe`。加 `--stop` 时通过浮窗自己的单实例通道让它退出，不按进程名强杀，免得误关其他 Electron 程序。
- [ ] **Step 6: 测试通过后部署**，把模拟的事件和请求写进真实目录，四种状态各截一张图，和样稿对比。确认弹出提醒前后 `foregroundExe()` 不变。
- [ ] **Step 7: 提交** `feat: add overlay window and UI`

---

### Task 8: 接上真实会话并验收

**Files:** Modify: `README.md`, `CLAUDE.md`

- [ ] **Step 1:** 运行 `pytest hooks/tests -q` 和 `cd app && npm test`，全部通过。
- [ ] **Step 2:** 从 `~/.claude/settings.json` 里移走 DesktopAssistant 的 PermissionRequest 条目，记下原文以便恢复；然后运行 `python3 hooks/install.py install`。确认 rtk 的钩子还在。
- [ ] **Step 3:** 用 `tmux` 里的临时会话自查设计文档"验收"的第 3、4、5、6 条，记录每条的实际结果。
- [ ] **Step 4:** 请用户亲自验收第 1、2 条（浏览器里、游戏里）。
- [ ] **Step 5:** 在 `settings.json` 的副本上验证第 7 条：卸载后只少了我们的条目。
- [ ] **Step 6:** 更新 README（怎么启动、安装、卸载、已知限制）和 CLAUDE.md（测试命令、单个测试的跑法、架构），提交 `docs: document overlay usage`。
- [ ] **Step 7:** 验收通过后，**先问用户**，同意了再卸载 DesktopAssistant。没通过就恢复它的批准钩子。
