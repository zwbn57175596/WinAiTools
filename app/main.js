const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, powerMonitor, screen } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Chime } = require("./src/chime");
const { Connection } = require("./src/connection");
const desktop = require("./src/desktop");
const { Mailbox } = require("./src/mailbox");
const { Store } = require("./src/store");

const HOME = desktop.folder();
const SIZE = { width: 440, height: 600 };
const POLL_EVERY = 250;
const FOLLOW_AFTER = 500;
const BEAT_EVERY = 5000;
const LOG_AGAIN_AFTER = 10 * 60_000;
const ACTIONS = new Set(["allow", "deny", "answer", "reply", "release"]);
const LOGIN_ITEM = { path: process.execPath, args: app.isPackaged ? [] : [`"${app.getAppPath()}"`] };
const SETTINGS = path.join(HOME, "settings.json");
const HOOKS = path.join(app.isPackaged ? process.resourcesPath ?? "" : app.getAppPath(), "hooks");

const uninstalling = process.argv.includes("--uninstall"); // run by the uninstaller
const stopping = uninstalling || process.argv.includes("--stop");
app.setPath("userData", path.join(HOME, "profile"));
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
// When the screen goes off, Chromium hides the inner window that receives clicks. Because backgroundThrottling
// is off, it never shows that one again, and the overlay would ignore every click from then on.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const store = new Store();
const chime = new Chime();
const claude = {
  name: "Claude Code", asked: "asked", connected: "connected", connection: new Connection(HOOKS),
  question: `要连接 ${desktop.where}Claude Code 吗？`, file: "~/.claude 和其他账号（~/.claude-*）的 settings.json 里加上浮窗的钩子",
};
const antigravity = {
  name: "Antigravity", asked: "agyAsked", connected: "agyConnected", connection: new Connection(HOOKS, undefined, "agy"),
  question: `要连接 ${desktop.where}Antigravity（agy）吗？`, file: "~/.gemini 里加上浮窗的钩子和一个不显示内容的状态栏命令",
  checked: "agyChecked",
};
const codex = {
  name: "Codex", asked: "codexAsked", connected: "codexConnected", connection: new Connection(HOOKS, undefined, "codex"),
  question: `要连接 ${desktop.where}Codex 吗？`, file: "~/.codex/hooks.json 里加上浮窗的钩子",
  then: "还差一步：重新启动 Codex，它会说有新的钩子要检查，请选「Trust all」。在那之前，Codex 不会有任何提醒。",
  checked: "codexChecked",
};
const copilot = {
  name: "Copilot", asked: "copilotAsked", connected: "copilotConnected", connection: new Connection(HOOKS, undefined, "copilot"),
  question: `要连接 ${desktop.where}Copilot（VS Code）吗？`, file: "~/.copilot/hooks 里加一个浮窗自己的钩子文件",
  note: "已经打开的对话要新开才有提醒，或者完全退出 VS Code 再打开。",
  checked: "copilotChecked",
};
const agents = [claude, antigravity, codex, copilot];
let mailbox = null;
let window = null;
let shownAt = ""; // the display and the height there
let moving = null; // { to, since }: another place it may have to go to
let interactive = false;
let typing = false;
let tray = null;
let muted = false;
// { asked, connected: the version whose hooks are installed, the same for the other agents, agyChecked, codexChecked and
// copilotChecked: the version that did not find them, autoHide, finishSound: false if switched off }
let settings = {};
let sent = "";
let awake = 0; // like a clock, but stands still while the computer sleeps
let lastPoll = Date.now();
let quitting = false;
let healthy = true; // whether the last tick got all the way to the window
const toRelease = new Set(); // requests that belong in the terminal
const arrived = new Map(); // questions, until it is known whether the user was right there → where the session runs
const blocking = new Map(); // requests that cannot be seen where they came from until we let go of them → where the session runs
const typed = new Set(); // replies on their way into a terminal
const logged = new Map(); // error → when it was last written

/** Where something went wrong, never what the sessions were saying. */
function log(error) {
  const where = String(error?.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 6).join("\n");
  const entry = `${error?.name} ${error?.code ?? ""}\n${where}\n`;
  if (Date.now() - (logged.get(entry) ?? -Infinity) < LOG_AGAIN_AFTER) return;
  logged.set(entry, Date.now());
  try {
    fs.appendFileSync(path.join(HOME, "overlay.log"), `${new Date().toISOString()} ${entry}`);
  } catch {
    // Nowhere left to report it.
  }
}

const failure = (code) => Object.assign(new Error(), { code });

function createWindow() {
  window = new BrowserWindow({
    ...SIZE, show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, fullscreenable: false, maximizable: false, minimizable: false, closable: false, title: "会话浮窗",
    ...desktop.windowOptions,
    webPreferences: { preload: path.join(__dirname, "preload.js"), backgroundThrottling: false },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  desktop.prepareWindow(window);
  window.setIgnoreMouseEvents(true, { forward: true });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("did-finish-load", () => { sent = ""; });
  window.webContents.on("render-process-gone", () => {
    window.setIgnoreMouseEvents(true, { forward: true }); // the new page starts out closed
    window.setFocusable(false);
    typing = false;
    interactive = false;
    window.reload();
  });
  window.on("closed", () => { if (!quitting) createWindow(); });
  window.loadFile(path.join(__dirname, "renderer", "index.html"));
  place();
}

function target() {
  const display = desktop.display(screen);
  return { display, y: desktop.top(display) };
}

const nameOf = ({ display, y }) => `${display.id} ${y}`;

function place(to = target()) {
  const { bounds } = to.display;
  shownAt = nameOf(to);
  moving = null;
  window.setBounds({ x: bounds.x + Math.round((bounds.width - SIZE.width) / 2), y: to.y, ...SIZE });
}

/** Moves to where the user works, unless that would take the overlay away from under their hands. */
function follow(now) {
  const to = target(), name = nameOf(to);
  if (name === shownAt || typing || interactive) moving = null;
  else if (moving?.to !== name) moving = { to: name, since: now };
  else if (now - moving.since >= FOLLOW_AFTER) place(to);
}

function onRequest(request) {
  const now = Date.now();
  store.request(request, now);
  // While our hook waits the terminal does not show the question, so give it back to a user who is right there.
  const about = store.about(request.session);
  if (request.type === "question") arrived.set(request.id, about);
  if (request.blocking) blocking.set(request.id, about);
  // While agy's Stop hook waits, agy looks busy and holds back what the user types. A reply that we can type into the
  // terminal does not need the hook. Claude Code's hook waits in the background and bothers nobody.
  if (request.type === "reply" && request.source === "agy" && desktop.canType(about)) {
    store.keep(request.id);
    toRelease.add(request.id);
  }
}

function onDrop(id) {
  arrived.delete(id);
  toRelease.delete(id);
  blocking.delete(id);
  store.dropRequest(id, Date.now());
}

function tick() {
  if (quitting) return;
  const now = Date.now();
  awake += Math.min(Math.max(now - lastPoll, 0), 1000);
  lastPoll = now;
  try {
    mailbox.poll(awake);
    for (const [id, about] of arrived) {
      const inFront = desktop.inFront(about);
      if (inFront === null) continue;
      arrived.delete(id);
      if (inFront) toRelease.add(id);
    }
    for (const [id, about] of blocking) if (desktop.inFront(about)) toRelease.add(id);
    for (const id of toRelease) {
      if (!mailbox.answer(id, "release")) continue; // tried again on the next tick
      toRelease.delete(id);
      blocking.delete(id);
      store.answered(id, "release", now);
    }
    update(now);
    follow(now);
    healthy = true;
  } catch (error) {
    healthy = false;
    log(error);
  }
}

/** Hooks wait for as long as this keeps coming, so it must stop when nothing can be shown. */
function beat() {
  if (healthy && !quitting) mailbox.beat();
}

function update(now = Date.now()) {
  if (window.isDestroyed()) throw new Error("the window is gone");
  const view = { ...store.view(now, awake), autoHide: Boolean(settings.autoHide) };
  for (const { session, source, card } of view.rows) if (card?.type === "reply") card.asUser = source === "Codex" || desktop.canType(store.about(session));
  const { needs } = view;
  const ring = chime.tick({
    needs: needs.map(({ key, session }) => ({ key, quiet: desktop.inFront(store.about(session)) })),
    finishes: store.finishes().map((key) => ({ key, quiet: settings.finishSound === false })),
    quiet: muted,
  }, now);
  const json = JSON.stringify(view);
  if (json !== sent && !window.webContents.isLoading()) {
    const alerted = JSON.parse(sent || '{"needs":[]}').needs.map((need) => need.key);
    window.webContents.send("view", view);
    sent = json;
    // Never hidden again, not even without sessions: after hide() Electron no longer passes clicks to the page.
    // An empty page is transparent and lets the mouse through.
    if (!window.isVisible()) window.showInactive();
    if (needs.some((need) => !alerted.includes(need.key))) window.moveTop();
  }
  if (ring) window.webContents.send("chime");
}

const report = (error) => log(typeof error === "string" ? failure(error) : error);

/** A hook that still waits for the reply ends by itself, as when the user types in the terminal. */
async function typeReply(id, about, text) {
  if (!store.keeps(id) && !mailbox.waits(id)) return false;
  if (typed.has(id)) return "正在发送，请稍等。";
  typed.add(id);
  try {
    const problem = await desktop.type(about, text, report);
    if (problem) return problem;
    store.answered(id, "reply", Date.now());
    update();
    return true;
  } finally {
    typed.delete(id);
  }
}

const handlers = {
  /** true: done, false: nobody waits for it any more, or the reason why it did not work, for the user to read. */
  answer(id, action, extra) {
    const about = action === "reply" ? store.about(store.replyTo(id)) : null;
    if (about && desktop.canType(about)) return typeReply(id, about, String(extra?.text ?? ""));
    if (!ACTIONS.has(action) || !mailbox.answer(id, action, extra)) return false;
    arrived.delete(id);
    blocking.delete(id);
    store.answered(id, action, Date.now());
    update();
    return true;
  },
  dismiss(session) {
    for (const id of store.dismiss(session, Date.now())) toRelease.add(id);
    update();
  },
  /** Resolves to what went wrong, for the user to read, or "". */
  jump: (session) => desktop.jump(store.about(session), report),
  setInteractive(value) {
    interactive = value;
    window.setIgnoreMouseEvents(!value, { forward: true });
  },
  setTyping(value) {
    typing = value;
    if (value) {
      desktop.rememberForeground();
      window.setFocusable(true);
      window.setSkipTaskbar(true);
      window.focus();
    } else {
      desktop.restoreForeground(window); // and takes the keyboard no more
    }
  },
};

function createTray() {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 4; y < 12; y++) {
    for (let x = 1; x < 15; x++) {
      const color = [[0xd6, 0x2b, 0xff], [0xff, 0xe9, 0x17], [0xb0, 0xff, 0x8a]][Math.floor((x - 1) / 5)]; // BGR
      if ((x - 1) % 5 < 4) pixels.set([...color, 255], (y * size + x) * 4);
    }
  }
  tray = new Tray(nativeImage.createFromBitmap(pixels, { width: size, height: size }));
  tray.setToolTip("会话浮窗");
  drawMenu();
}

function drawMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "静音", type: "checkbox", checked: muted, click: (item) => { muted = item.checked; } },
    { label: "干完也响", type: "checkbox", checked: settings.finishSound !== false,
      click: (item) => remember({ finishSound: item.checked }) },
    { label: "自动隐藏", type: "checkbox", checked: Boolean(settings.autoHide),
      click: (item) => remember({ autoHide: item.checked }) },
    { label: "开机自动启动", type: "checkbox", checked: app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
      click: (item) => app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: item.checked }) },
    { type: "separator" },
    ...agents.map((agent) => settings[agent.connected]
      ? { label: `断开 ${agent.name}`, click: () => disconnect(agent) }
      : { label: `连接 ${agent.name}`, click: () => connect(agent) }),
    { label: "退出", click: () => app.quit() },
  ]));
}

// --- the hooks inside WSL

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, "utf8")) ?? {};
  } catch {
    return {}; // first start
  }
}

function remember(changes) {
  settings = { ...settings, ...changes };
  fs.writeFileSync(SETTINGS, JSON.stringify(settings));
  drawMenu();
}

async function connect(agent) {
  try {
    await agent.connection.connect();
    const isNew = !settings[agent.connected];
    remember({ [agent.asked]: true, [agent.connected]: app.getVersion() });
    if (isNew && agent.then) await dialog.showMessageBox({ type: "info", title: "会话浮窗", message: `已经连接 ${agent.name}`, detail: agent.then, buttons: ["好"] });
  } catch (error) {
    await tell(`没有连接上 ${agent.name}`, error.message);
  }
}

async function disconnect(agent) {
  try {
    await agent.connection.disconnect();
    remember({ [agent.asked]: true, [agent.connected]: "" });
  } catch (error) {
    await tell(`没有断开 ${agent.name}`, error.message);
  }
}

function tell(message, detail) {
  return dialog.showMessageBox({ type: "warning", title: "会话浮窗", message, detail: `${detail}\n\n可以在托盘图标的菜单里重试。`, buttons: ["好"] });
}

/** Asks on the first start and refreshes the hooks after an update. Any other start leaves WSL asleep. */
async function setUpConnections() {
  if (await undecided(claude)) {
    let status;
    try {
      status = await claude.connection.status();
    } catch (error) {
      await tell("暂时连不上 Claude Code", error.message);
      return; // the others live in the same WSL
    }
    await offer(claude, status);
  }
  for (const agent of [antigravity, codex, copilot]) {
    if (!await undecided(agent) || settings[agent.checked] === app.getVersion()) continue;
    try {
      const status = await agent.connection.status();
      if (status === "unavailable") remember({ [agent.checked]: app.getVersion() });
      else await offer(agent, status);
    } catch (error) {
      log(error); // no more than that: it may not even be in use
    }
  }
}

/** Whether it is still open if the user wants this agent connected. Refreshes the hooks after an update. */
async function undecided(agent) {
  if (!settings[agent.connected]) return !settings[agent.asked];
  if (settings[agent.connected] !== app.getVersion()) await connect(agent);
  return false;
}

async function offer(agent, status) {
  if (status !== "absent") {
    await connect(agent);
    return;
  }
  const { response } = await dialog.showMessageBox({
    type: "question", title: "会话浮窗", message: agent.question,
    detail: `会在 ${agent.file}，改动前先备份，你原有的设置不变。随时可以在托盘图标的菜单里断开。${agent.note ?? ""}`,
    buttons: ["连接", "以后再说"], defaultId: 0, cancelId: 1,
  });
  if (response === 0) await connect(agent);
  else remember({ [agent.asked]: true });
}

async function uninstall() {
  app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: false });
  for (const { connection } of agents) {
    try {
      await connection.disconnect();
    } catch (error) {
      log(error); // without the overlay the hooks do nothing, so this must not stop the uninstaller
    }
  }
  app.quit();
}

function start() {
  mailbox = new Mailbox(path.join(HOME, "overlay"), {
    onEvent: (event) => store.event(event, Date.now(), awake),
    onRequest,
    onDrop,
  }, app.getVersion());
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, (_event, ...args) => handler(...args));
  settings = readSettings();
  desktop.prepareApp(app);
  createWindow();
  createTray();
  for (const change of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(change, () => place());
  powerMonitor.on("resume", beat);
  beat();
  setInterval(beat, BEAT_EVERY);
  setInterval(tick, POLL_EVERY);
  setUpConnections().catch(log);
}

process.on("uncaughtException", log);
process.on("unhandledRejection", log);

const first = app.requestSingleInstanceLock({ stopping });
if (stopping && first) {
  // Nothing is running. Windows shutting down leaves app.json behind, which looks as if something were.
  fs.rmSync(path.join(HOME, "overlay", "app.json"), { force: true });
}
if (uninstalling) {
  app.whenReady().then(uninstall);
} else if (stopping || !first) {
  app.quit();
} else {
  app.on("second-instance", (_event, _argv, _cwd, data) => { if (data?.stopping) app.quit(); });
  app.on("window-all-closed", () => {});
  app.on("before-quit", () => {
    quitting = true;
    window?.destroy(); // it is not closable, so Electron would wait for it forever
  });
  app.on("will-quit", () => mailbox?.close());
  app.whenReady().then(start);
}
