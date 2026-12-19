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
const LOG_AGAIN_AFTER = 10 * 60_000;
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
let quitting = false;
let healthy = true; // whether the last tick got all the way to the window
const toRelease = new Set(); // questions that belong in the terminal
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

function createWindow() {
  window = new BrowserWindow({
    ...SIZE, show: false, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, fullscreenable: false, maximizable: false, minimizable: false, closable: false, title: "会话浮窗",
    webPreferences: { preload: path.join(__dirname, "preload.js"), backgroundThrottling: false },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  window.setIgnoreMouseEvents(true, { forward: true });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("did-finish-load", () => { sent = ""; });
  window.webContents.on("render-process-gone", () => {
    window.setIgnoreMouseEvents(true, { forward: true }); // the new page starts out closed
    window.setFocusable(false);
    window.reload();
  });
  window.on("closed", () => { if (!quitting) createWindow(); });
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
  if (request.type === "question" && inTerminal()) toRelease.add(request.id);
}

function onDrop(id) {
  toRelease.delete(id);
  store.dropRequest(id, Date.now());
}

function tick() {
  if (quitting) return;
  const now = Date.now();
  awake += Math.min(Math.max(now - lastPoll, 0), 1000);
  lastPoll = now;
  try {
    mailbox.poll(awake);
    for (const id of toRelease) {
      if (!mailbox.answer(id, "release")) continue; // tried again on the next tick
      toRelease.delete(id);
      store.answered(id, "release", now);
    }
    update(now);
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
  const view = store.view(now);
  const { needs } = view;
  const ring = chime.tick({ needs, quiet: muted || (needs.length > 0 && inTerminal()) }, now);
  const json = JSON.stringify(view);
  if (json !== sent && !window.webContents.isLoading()) {
    const alerted = JSON.parse(sent || '{"needs":[]}').needs.map((need) => need.key);
    window.webContents.send("view", view);
    sent = json;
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
    onDrop,
  });
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, (_event, ...args) => handler(...args));
  createWindow();
  createTray();
  for (const change of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(change, place);
  powerMonitor.on("resume", beat);
  beat();
  setInterval(beat, BEAT_EVERY);
  setInterval(tick, POLL_EVERY);
}

process.on("uncaughtException", log);
process.on("unhandledRejection", log);

const first = app.requestSingleInstanceLock({ stopping });
if (stopping && first) {
  // Nothing is running. Windows shutting down leaves app.json behind, which looks as if something were.
  fs.rmSync(path.join(HOME, "overlay", "app.json"), { force: true });
}
if (stopping || !first) {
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
