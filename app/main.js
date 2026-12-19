const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, powerMonitor, screen } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Chime } = require("./src/chime");
const { Mailbox } = require("./src/mailbox");
const { Store } = require("./src/store");
const win32 = require("./src/win32");

const HOME = path.join(process.env.LOCALAPPDATA, "WinAiTools");
const SIZE = { width: 440, height: 600 };
const POLL_EVERY = 250;
const BEAT_EVERY = 5000;
const TERMINAL = "windowsterminal.exe";
const ACTIONS = new Set(["allow", "deny", "answer", "reply", "release"]);
const LOGIN_ITEM = { path: process.execPath, args: [`"${app.getAppPath()}"`] };

const stopping = process.argv.includes("--stop");
app.setPath("userData", path.join(HOME, "profile"));
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

const store = new Store();
const chime = new Chime();
let mailbox = null;
let window = null;
let tray = null;
let muted = false;
let sent = "";
let awake = 0; // like a clock, but stands still while the computer sleeps
let lastPoll = Date.now();

/** Where something went wrong, never what the sessions were saying. */
function log(error) {
  const where = String(error?.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 6).join("\n");
  fs.appendFileSync(path.join(HOME, "overlay.log"), `${new Date().toISOString()} ${error?.name} ${error?.code ?? ""}\n${where}\n`);
}

function createWindow() {
  window = new BrowserWindow({
    ...SIZE, show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, fullscreenable: false, maximizable: false, minimizable: false, title: "会话浮窗",
    webPreferences: { preload: path.join(__dirname, "preload.js"), backgroundThrottling: false },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  window.setIgnoreMouseEvents(true, { forward: true });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("did-finish-load", () => { sent = ""; });
  window.webContents.on("render-process-gone", () => window.reload());
  window.loadFile(path.join(__dirname, "renderer", "index.html"));
  place();
}

function place() {
  const { bounds } = screen.getPrimaryDisplay();
  window.setBounds({ x: bounds.x + Math.round((bounds.width - SIZE.width) / 2), y: bounds.y, ...SIZE });
}

function inTerminal() {
  return win32.foregroundExe() === TERMINAL;
}

function onRequest(request) {
  const now = Date.now();
  store.request(request, now);
  // While our hook waits the terminal does not show the question, so give it back to a user who is right there.
  if (request.type === "question" && inTerminal() && mailbox.answer(request.id, "release")) {
    store.answered(request.id, "release", now);
  }
}

function tick() {
  const now = Date.now();
  awake += Math.min(Math.max(now - lastPoll, 0), 1000);
  lastPoll = now;
  mailbox.poll(awake);
  update(now);
}

function update(now = Date.now()) {
  const view = store.view(now);
  const { needs } = view;
  const ring = chime.tick({ needs, quiet: muted || (needs.length > 0 && inTerminal()) }, now);
  const json = JSON.stringify(view);
  if (json !== sent && !window.webContents.isLoading()) {
    const alerted = JSON.parse(sent || '{"needs":[]}').needs.map((need) => need.key);
    sent = json;
    window.webContents.send("view", view);
    if (!view.rows.length) window.hide();
    else if (!window.isVisible()) window.showInactive();
    if (needs.some((need) => !alerted.includes(need.key))) window.moveTop();
  }
  if (ring) window.webContents.send("chime");
}

const handlers = {
  answer(id, action, extra) {
    if (!ACTIONS.has(action) || !mailbox.answer(id, action, extra)) return false;
    store.answered(id, action, Date.now());
    update();
    return true;
  },
  dismiss(session) {
    store.dismiss(session, Date.now());
    update();
  },
  jump: () => win32.focusTerminal(),
  setInteractive: (value) => window.setIgnoreMouseEvents(!value, { forward: true }),
  setTyping(value) {
    if (value) {
      win32.rememberForeground();
      window.setFocusable(true);
      window.setSkipTaskbar(true);
      window.focus();
    } else {
      win32.restoreForeground();
      window.setFocusable(false);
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
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "静音", type: "checkbox", click: (item) => { muted = item.checked; } },
    { label: "开机自动启动", type: "checkbox", checked: app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
      click: (item) => app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: item.checked }) },
    { type: "separator" },
    { label: "退出", click: () => app.quit() },
  ]));
}

function start() {
  mailbox = new Mailbox(path.join(HOME, "overlay"), {
    onEvent: (event) => store.event(event, Date.now()),
    onRequest,
    onDrop: (id) => store.dropRequest(id, Date.now()),
  });
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, (_event, ...args) => handler(...args));
  createWindow();
  createTray();
  for (const change of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(change, place);
  powerMonitor.on("resume", () => mailbox.beat());
  mailbox.beat();
  setInterval(() => mailbox.beat(), BEAT_EVERY);
  setInterval(tick, POLL_EVERY);
}

process.on("uncaughtException", log);
process.on("unhandledRejection", log);

if (!app.requestSingleInstanceLock({ stopping }) || stopping) {
  app.quit();
} else {
  app.on("second-instance", (_event, _argv, _cwd, data) => { if (data?.stopping) app.quit(); });
  app.on("window-all-closed", () => {});
  app.on("will-quit", () => mailbox?.close());
  app.whenReady().then(start);
}
