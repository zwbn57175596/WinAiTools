// Runs the real main.js against a stand-in for Electron.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const MAIN = path.join(__dirname, "../main.js");
const DISPLAYS = [{ id: 1, bounds: { x: 0, y: 0, width: 1536 }, workArea: { x: 0, y: 38, width: 1536 } },
  { id: 2, bounds: { x: -2000, y: 0, width: 2000 }, workArea: { x: -2000, y: 30, width: 2000 } }];

async function launch(t, { argv = [], lock = true, exe = "game.exe", prepare, hooks = "connected", version = "1.0.0", choose = 0, fail, agy = "unavailable", codex = "unavailable", copilot = "unavailable", agyFail, platform = "win32" } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "main-"));
  t.mock.method(os, "homedir", () => home); // never the real one: the overlay may be in use on this computer
  const root = path.join(home, ...(platform === "darwin" ? ["Library", "Application Support"] : []), "WinAiTools", "overlay");
  fs.mkdirSync(root, { recursive: true });
  prepare?.(root);
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });

  const world = { root, home, focused: [], ideFocused: [], focusable: true, ide: true, tabs: [], tabWindow: 0, front: 50, windows: [], switches: {}, quits: 0, exe, wsl: [], agy: [], codex: [], copilot: [], dialogs: [], login: [], menu: null };
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  class Connection {
    #agent;
    constructor(_folder, _exec, agent = "claude") { this.#agent = agent; }
    async #run(action, result) {
      world[this.#agent === "claude" ? "wsl" : this.#agent].push(action);
      if (fail || (this.#agent === "agy" && agyFail)) throw new Error(fail ?? agyFail);
      return result;
    }
    status() { return this.#run("status", { claude: hooks, agy, codex, copilot }[this.#agent]); }
    connect() { return this.#run("connect"); }
    disconnect() { return this.#run("disconnect"); }
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      Object.assign(this, { options, sent: [], calls: [], gone: false });
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, isLoading: () => false,
        send: (...message) => {
          if (this.gone) throw new TypeError("Object has been destroyed");
          this.sent.push(message);
        } });
      world.windows.push(this);
      return new Proxy(this, { get: (target, key) => key in target ? target[key] : (...args) => target.calls.push([key, ...args]) });
    }
    isDestroyed() { return this.gone; }
    isVisible() { return this.calls.findLast(([name]) => name === "showInactive" || name === "hide")?.[0] === "showInactive"; }
  }
  const app = Object.assign(new EventEmitter(), {
    setPath() {}, getAppPath: () => "C:\\app", setActivationPolicy: (policy) => { world.policy = policy; }, commandLine: { appendSwitch: (name, value) => { world.switches[name] = value; } }, quit: () => { world.quits++; },
    requestSingleInstanceLock: () => lock, whenReady: () => Promise.resolve(), getLoginItemSettings: () => ({}), setLoginItemSettings: (item) => world.login.push(item.openAtLogin),
    getVersion: () => version, isPackaged: true });
  const electron = { app, BrowserWindow, Menu: { buildFromTemplate: (items) => items },
    Tray: class { setToolTip() {} setContextMenu(menu) { world.menu = menu; } },
    dialog: { showMessageBox: async (options) => { world.dialogs.push(options); return { response: choose }; } }, nativeImage: { createFromBitmap: () => ({}) },
    powerMonitor: new EventEmitter(), ipcMain: { handle: (name, fn) => { (world.ipc ??= {})[name] = (...args) => fn({}, ...args); } },
    screen: Object.assign(new EventEmitter(), { getPrimaryDisplay: () => DISPLAYS[0], getCursorScreenPoint: () => world.mouse ?? { x: 10, y: 10 },
      getDisplayNearestPoint: ({ x }) => DISPLAYS[x < 0 ? 1 : 0] }) };
  const win32 = { foregroundExe: () => world.exe, foreground: () => world.front, isOurs: (window) => window === 1, focus: (window) => { world.front = window; }, focusTerminal: (window) => { world.focused.push(window ?? "any"); return world.focusable; },
    focusIde: (folder, exe) => { world.ideFocused.push(folder); world.ideExe = exe; return world.ide; } };
  const iterm = { canType: (about) => Boolean(world.typed) && about?.app === "iterm", type: async (about, text, report) => { world.typed.push([about.tty, text]); await world.typing; if (world.typeError) report(world.typeError); return world.typeProblem ?? ""; } };
  const tabs = { selectTab: async (tty) => {
    world.tabs.push(tty);
    if (world.tabWindow instanceof Error) throw world.tabWindow;
    return world.tabWindow;
  } };

  const load = Module._load;
  const saved = { argv: process.argv, env: process.env.LOCALAPPDATA, platform: Object.getOwnPropertyDescriptor(process, "platform") };
  const objc = { frontmost: () => ({ id: world.exe, pid: 1 }), clickWithoutActivating() {}, showsFullScreen: () => Boolean(world.fullScreen) };
  const child = { execFile: (file, args, _options, done) => { world.asked = (world.asked ?? 0) + 1; world.reply = (stdout) => done(null, { stdout }); } };
  const listeners = process.listeners("uncaughtException"), rejections = process.listeners("unhandledRejection");
  Module._load = (name, ...rest) => name === "electron" ? electron : name.endsWith("/win32") ? win32 : name.endsWith("/tabs") ? tabs : name.endsWith("/iterm") ? iterm : name.endsWith("/wt") ? { ...iterm, canType: (about) => Boolean(world.typed) && about?.tty != null && about.source !== "Codex" } : name.endsWith("/objc") ? objc : name === "node:child_process" && platform === "darwin" ? child : name.endsWith("/connection") ? { Connection } : load(name, ...rest);
  process.argv = ["electron", "app", ...argv];
  process.env.LOCALAPPDATA = home;
  Object.defineProperty(process, "platform", { ...saved.platform, value: platform });
  for (const file of [MAIN, ...["desktop", "windows", "mac"].map((name) => path.join(__dirname, `../src/${name}.js`))]) delete require.cache[file];
  try {
    require(MAIN);
    await settle();
  } finally {
    Module._load = load;
    process.argv = saved.argv;
    Object.defineProperty(process, "platform", saved.platform);
    if (saved.env === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved.env;
    for (const l of process.listeners("uncaughtException")) if (!listeners.includes(l)) process.off("uncaughtException", l);
    for (const l of process.listeners("unhandledRejection")) if (!rejections.includes(l)) process.off("unhandledRejection", l);
  }
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  world.app = app;
  world.settle = settle;
  world.click = async (label) => {
    const item = world.menu.find((entry) => entry.label === label);
    assert.ok(item, `${label} in ${world.menu.map((entry) => entry.label)}`);
    item.click(item);
    await settle();
  };
  world.beats = (seconds) => {
    const file = path.join(root, "app.json");
    let count = 0;
    for (let i = 0; i < seconds * 4; i++) {
      fs.rmSync(file, { force: true });
      t.mock.timers.tick(250);
      if (fs.existsSync(file)) count++;
    }
    return count;
  };
  world.put = (name, data) => fs.writeFileSync(path.join(root, name), JSON.stringify(data));
  return world;
}
const question = { v: 1, id: "question-s1-0000aaaa", type: "question", session: "s1", cwd: "/w/p", questions: [{ question: "?", options: [{ label: "A" }] }] };

test("beats while it works", async (t) => {
  const w = await launch(t);
  assert.ok(w.beats(20) >= 3);
});

test("the heartbeat says which version is running", async (t) => {
  const w = await launch(t, { version: "9.8.7" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.root, "app.json"), "utf8")), { v: 1, version: "9.8.7" });
});

test("a window that disappears is replaced, so alerts keep showing", async (t) => {
  const w = await launch(t);
  assert.equal(w.windows[0].options.closable, false);
  w.windows[0].gone = true;
  w.windows[0].emit("closed");
  w.put("events/1.json", { kind: "attention", session: "s1", cwd: "/w/p", text: "看" });
  t.mock.timers.tick(250);
  assert.equal(w.windows.length, 2);
  assert.equal(w.windows[1].sent.find(([channel]) => channel === "view")[1].banner.text, "看");
});

test("quitting does not bring the window back", async (t) => {
  const w = await launch(t);
  w.app.emit("before-quit");
  // Electron cannot close a window that is not closable, and would wait for it forever.
  assert.deepEqual(w.windows[0].calls.at(-1), ["destroy"]);
  w.windows[0].gone = true;
  w.windows[0].emit("closed");
  assert.equal(w.windows.length, 1);
  t.mock.timers.tick(5000); // timers may still fire while Electron shuts down
  assert.equal(w.windows.length, 1);
  w.app.emit("will-quit");
  assert.equal(fs.existsSync(path.join(w.root, "app.json")), false);
});

test("stops claiming to be alive when it can no longer show anything", async (t) => {
  const w = await launch(t);
  w.windows[0].gone = true; // without a "closed" event
  w.put("events/1.json", { kind: "attention", session: "s1", cwd: "/w/p", text: "看" });
  w.beats(10);
  assert.equal(w.beats(30), 0);
  assert.ok(fs.statSync(path.join(w.home, "WinAiTools", "overlay.log")).size < 5000, "the log must not flood");
});

test("after a renderer crash clicks pass through again", async (t) => {
  const w = await launch(t);
  w.ipc.setInteractive(true);
  w.windows[0].calls.length = 0;
  w.windows[0].webContents.emit("render-process-gone");
  assert.deepEqual(w.windows[0].calls.filter(([name]) => name !== "reload"),
    [["setIgnoreMouseEvents", true, { forward: true }], ["setFocusable", false]]);
});

test("--stop clears the traces of an overlay that was shut down with Windows", async (t) => {
  const w = await launch(t, { argv: ["--stop"], prepare: (root) => fs.writeFileSync(path.join(root, "app.json"), "{}") });
  assert.deepEqual([w.quits, fs.existsSync(path.join(w.root, "app.json")), w.windows.length], [1, false, 0]);
});

test("--stop leaves the files to the overlay that is running", async (t) => {
  const w = await launch(t, { argv: ["--stop"], lock: false, prepare: (root) => fs.writeFileSync(path.join(root, "app.json"), "{}") });
  assert.deepEqual([w.quits, fs.existsSync(path.join(w.root, "app.json"))], [1, true]);
});

test("a question goes back to a user who is at the terminal, even if the first try fails", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  const answers = path.join(w.root, "answers");
  fs.chmodSync(answers, 0o555);
  w.put("requests/question-s1-0000aaaa.json", question);
  t.mock.timers.tick(250);
  fs.chmodSync(answers, 0o755);
  t.mock.timers.tick(250);
  assert.equal(JSON.parse(fs.readFileSync(path.join(answers, "question-s1-0000aaaa.json"))).action, "release");
});

test("a question stays in the overlay while a game is in front", async (t) => {
  const w = await launch(t);
  w.put("requests/question-s1-0000aaaa.json", question);
  t.mock.timers.tick(500);
  assert.deepEqual(fs.readdirSync(path.join(w.root, "answers")), []);
  assert.equal(w.windows[0].sent.filter(([channel]) => channel === "chime").length, 1);
});

const held = (extra = {}) => ({ v: 1, id: "permission-s1-0000aaaa", type: "permission", session: "s1", cwd: "/w/p", tool: "命令行", detail: "rm a", ...extra });
const answered = (w) => fs.readdirSync(path.join(w.root, "answers")).map((name) => JSON.parse(fs.readFileSync(path.join(w.root, "answers", name))).action);

test("a prompt the terminal cannot show meanwhile goes back as soon as the terminal is in front", async (t) => {
  const w = await launch(t);
  w.put("requests/permission-s1-0000aaaa.json", held({ blocking: true }));
  t.mock.timers.tick(500);
  assert.deepEqual(answered(w), []);
  w.exe = "windowsterminal.exe";
  t.mock.timers.tick(250);
  assert.deepEqual(answered(w), ["release"]);
});

test("a prompt that the terminal shows as well, and a reply, stay in the overlay", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  w.put("requests/permission-s1-0000aaaa.json", held());
  w.put("requests/reply-s2-0000aaaa.json", { v: 1, id: "reply-s2-0000aaaa", type: "reply", session: "s2", cwd: "/w/q", source: "agy" });
  t.mock.timers.tick(1000);
  assert.deepEqual(answered(w), []);
});

const waiting = { v: 1, id: "reply-s1-0000aaaa", type: "reply", session: "s1", cwd: "/w/p", tty: 3, app: "iterm" };
const replyCard = (w) => w.windows[0].sent.findLast(([channel]) => channel === "view")[1].rows[0].card;
async function waitingForReply(t, platform, request = waiting) {
  const w = await launch(t, { platform });
  w.typed = [];
  w.put("requests/reply-s1-0000aaaa.json", request);
  t.mock.timers.tick(500);
  return w;
}

for (const platform of ["darwin", "win32"]) test(`on ${platform} a reply is typed into the session's terminal, not handed to the hook`, async (t) => {
  const w = await waitingForReply(t, platform);
  assert.equal(replyCard(w).asUser, true);
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), true);
  assert.deepEqual([w.typed, answered(w)], [[[3, "可以"]], []]);
  assert.equal(replyCard(w), null);
});

test("a reply that could not be typed says why and can be sent again", async (t) => {
  const w = await waitingForReply(t, "darwin");
  w.typeProblem = "终端里有字";
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), "终端里有字");
  assert.equal(replyCard(w).id, waiting.id);
  w.typeProblem = "";
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), true);
  assert.equal(w.typed.length, 2);
});

test("a reply is typed only once, and only while the session waits for it", async (t) => {
  const w = await waitingForReply(t, "darwin");
  let done;
  w.typing = new Promise((resolve) => { done = resolve; });
  const first = w.ipc.answer(waiting.id, "reply", { text: "可以" });
  assert.match(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), /正在/);
  done();
  assert.equal(await first, true);
  fs.rmSync(path.join(w.root, "requests", "reply-s1-0000aaaa.json"));
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), false);
  assert.equal(w.typed.length, 1);
});

test("where nothing can be typed, the hook still passes the reply on", async (t) => {
  const w = await waitingForReply(t, "win32", { ...waiting, tty: null });
  assert.equal(replyCard(w).asUser, false);
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), true);
  assert.deepEqual([w.typed, answered(w)], [[], ["reply"]]);
});

// agy looks busy for as long as its Stop hook waits, and holds back what the user types.
const idle = { ...waiting, source: "agy" };
const stopReading = (w) => fs.rmSync(path.join(w.root, "requests", "reply-s1-0000aaaa.json")); // as the hook does once it has its answer

for (const platform of ["darwin", "win32"]) test(`on ${platform} agy's hook is let go at once, and the reply can still be typed`, async (t) => {
  const w = await waitingForReply(t, platform, idle);
  assert.deepEqual(answered(w), ["release"]);
  stopReading(w);
  t.mock.timers.tick(60_000);
  assert.deepEqual([replyCard(w).id, replyCard(w).asUser], [idle.id, true]);
  w.typeProblem = "终端里有字";
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), "终端里有字");
  w.typeProblem = "";
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), true);
  assert.deepEqual(w.typed, [[3, "可以"], [3, "可以"]]);
  assert.equal(replyCard(w), null);
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), false);
  assert.equal(w.typed.length, 2);
});

test("a message typed in agy's terminal takes the reply box away", async (t) => {
  const w = await waitingForReply(t, "darwin", idle);
  stopReading(w);
  w.put("events/1.json", { kind: "prompt", session: "s1", cwd: "/w/p", source: "agy", tty: 3, app: "iterm" });
  t.mock.timers.tick(500);
  assert.equal(replyCard(w), null);
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), false);
  assert.deepEqual(w.typed, []);
});

test("where nothing can be typed, agy's hook goes on waiting for the reply", async (t) => {
  const w = await waitingForReply(t, "darwin", { ...idle, app: "" });
  t.mock.timers.tick(2000);
  assert.deepEqual(answered(w), []);
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), true);
  assert.deepEqual([w.typed, answered(w)], [[], ["reply"]]);
});

test("where nothing can be typed, dismissing lets agy's hook go and closes the reply box", async (t) => {
  const w = await waitingForReply(t, "darwin", { ...idle, app: "" });
  assert.equal(replyCard(w).holds, true);
  await w.ipc.dismiss("s1");
  assert.equal(replyCard(w), null);
  t.mock.timers.tick(250);
  assert.deepEqual(answered(w), ["release"]);
  assert.equal(await w.ipc.answer(idle.id, "reply", { text: "可以" }), false);
});

for (const [name, request] of [["agy in a terminal we can type into", idle], ["Claude Code", { ...waiting, app: "" }]]) {
  test(`dismissing leaves the reply box of ${name}`, async (t) => {
    const w = await waitingForReply(t, "darwin", request);
    const before = answered(w);
    await w.ipc.dismiss("s1");
    t.mock.timers.tick(500);
    assert.deepEqual([replyCard(w).id, replyCard(w).holds, answered(w)], [request.id, false, before]);
  });
}

test("Claude Code's hook waits in the background, so it is not let go", async (t) => {
  const w = await waitingForReply(t, "darwin");
  t.mock.timers.tick(2000);
  assert.deepEqual(answered(w), []);
});

test("the window is shown once and never hidden, or it would stop taking clicks", async (t) => {
  const w = await launch(t);
  const shown = () => w.windows[0].calls.map(([name]) => name).filter((name) => ["showInactive", "show", "hide"].includes(name));
  t.mock.timers.tick(500);
  assert.deepEqual(shown(), ["showInactive"]);
  w.put("events/1.json", { kind: "start", session: "s1", cwd: "/w/p" });
  t.mock.timers.tick(250);
  w.put("events/2.json", { kind: "end", session: "s1", cwd: "/w/p" });
  t.mock.timers.tick(250);
  w.put("events/3.json", { kind: "start", session: "s2", cwd: "/w/p" });
  t.mock.timers.tick(250);
  assert.deepEqual(w.windows[0].sent.filter(([channel]) => channel === "view").map(([, view]) => view.rows.length), [0, 1, 0, 1]);
  assert.deepEqual(shown(), ["showInactive"]);
});

test("Chromium does not watch whether the window can be seen, or it would stop taking clicks once the screen was off", async (t) => {
  const w = await launch(t);
  assert.ok((w.switches["disable-features"] ?? "").split(",").includes("CalculateNativeWinOcclusion"));
});

const started = (tty) => ({ kind: "start", session: "s1", cwd: "/w/p", tty });

test("jumping shows the terminal at once and then the window that has the session's tab", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  w.put("events/1.json", started(2));
  t.mock.timers.tick(250);
  w.tabWindow = 77;
  const jump = w.ipc.jump("s1");
  assert.deepEqual(w.focused, ["any"]);
  await jump;
  assert.deepEqual([w.tabs, w.focused], [[2], ["any", 77]]);
});

test("jumping does not pull back a user who has already moved on", async (t) => {
  const w = await launch(t, { exe: "game.exe" });
  w.put("events/1.json", started(2));
  t.mock.timers.tick(250);
  w.tabWindow = 77;
  await w.ipc.jump("s1");
  assert.deepEqual(w.focused, ["any"]);
});

test("jumping still shows the terminal when the tab is unknown, not found or cannot be reached", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  w.put("events/1.json", started(null));
  t.mock.timers.tick(250);
  await w.ipc.jump("s1");
  await w.ipc.jump("gone");
  assert.deepEqual([w.tabs, w.focused], [[], ["any", "any"]]);
  w.put("events/2.json", started(3));
  t.mock.timers.tick(250);
  await w.ipc.jump("s1");
  w.tabWindow = new Error("PowerShell is gone");
  await w.ipc.jump("s1");
  assert.deepEqual([w.tabs, w.focused], [[3, 3], ["any", "any", "any", "any"]]);
});

test("a jump reports what went wrong and logs it", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  const logged = () => fs.readFileSync(path.join(w.home, "WinAiTools", "overlay.log"), "utf8");
  w.put("events/1.json", started(null));
  t.mock.timers.tick(250);
  assert.match(await w.ipc.jump("s1"), /不知道/);
  w.put("events/2.json", started(3));
  t.mock.timers.tick(250);
  assert.match(await w.ipc.jump("s1"), /没有找到/);
  assert.match(logged(), /TAB_NOT_FOUND/);
  w.tabWindow = new Error("PowerShell is gone");
  assert.match(await w.ipc.jump("s1"), /出错/);
  w.tabWindow = 77;
  assert.equal(await w.ipc.jump("s1"), "");
});

test("a jump reports a terminal that Windows keeps in the background", async (t) => {
  const w = await launch(t, { exe: "game.exe" });
  w.put("events/1.json", started(2));
  t.mock.timers.tick(250);
  w.tabWindow = 77;
  w.focusable = false;
  assert.match(await w.ipc.jump("s1"), /前面/);
  assert.deepEqual(w.tabs, [2]); // the tab is right once the user gets there
  assert.match(fs.readFileSync(path.join(w.home, "WinAiTools", "overlay.log"), "utf8"), /TERMINAL_NOT_IN_FRONT/);
});

const IDE = { session: "s1", cwd: "/w/p", source: "IDE", tty: null };

test("jumping to an IDE conversation shows the window of its project, not the terminal", async (t) => {
  const w = await launch(t);
  w.put("events/1.json", { kind: "start", ...IDE });
  t.mock.timers.tick(250);
  assert.equal(await w.ipc.jump("s1"), "");
  assert.deepEqual([w.ideFocused, w.ideExe, w.focused, w.tabs], [["p"], "antigravity ide.exe", [], []]);
  w.ide = false;
  assert.match(await w.ipc.jump("s1"), /前面/);
  w.ide = null;
  assert.match(await w.ipc.jump("s1"), /没有找到/);
  assert.match(fs.readFileSync(path.join(w.home, "WinAiTools", "overlay.log"), "utf8"), /IDE_NOT_IN_FRONT[^]*IDE_NOT_FOUND/);
});

test("a Copilot session is in VS Code", async (t) => {
  const w = await launch(t, { exe: "code.exe" });
  w.put("events/1.json", { kind: "attention", ...IDE, source: "Copilot", text: "等你批准", reason: "permission_prompt" });
  t.mock.timers.tick(500);
  assert.equal(w.windows[0].sent.filter(([name]) => name === "chime").length, 0); // the user is right there
  assert.equal(await w.ipc.jump("s1"), "");
  assert.deepEqual([w.ideFocused, w.ideExe], [["p"], "code.exe"]);
  w.ide = null;
  assert.match(await w.ipc.jump("s1"), /没有找到 VS Code/);
});

test("dismissing a question of Copilot lets VS Code ask it, and it is over when it is answered there", async (t) => {
  const w = await launch(t);
  w.put("requests/question-s1-0000aaaa.json", { ...question, source: "Copilot", blocking: true });
  t.mock.timers.tick(500);
  await w.ipc.dismiss("s1");
  t.mock.timers.tick(250);
  assert.deepEqual(answered(w), ["release"]);
  w.put("events/1.json", { kind: "attention", session: "s1", cwd: "/w/p", source: "Copilot", text: "?", reason: "permission_prompt" });
  t.mock.timers.tick(500);
  assert.notEqual(w.windows[0].sent.findLast(([name]) => name === "view")[1].rows[0].level, "need"); // the watcher sees it waiting in VS Code; the user knows
  w.put("events/2.json", { kind: "tool", session: "s1", cwd: "/w/p", source: "Copilot", text: "" });
  t.mock.timers.tick(500);
  assert.equal(w.windows[0].sent.findLast(([name]) => name === "view")[1].rows[0].level, "busy");
});

test("a question goes back to the program it came from, and only to that one", async (t) => {
  for (const [source, elsewhere, home] of [["Copilot", "windowsterminal.exe", "code.exe"], ["IDE", "windowsterminal.exe", "antigravity ide.exe"], ["agy", "antigravity ide.exe", "windowsterminal.exe"]]) {
    const w = await launch(t, { exe: elsewhere });
    w.put("requests/question-s1-0000aaaa.json", { ...question, source, blocking: true });
    t.mock.timers.tick(500);
    assert.deepEqual(answered(w), []);
    w.exe = home;
    t.mock.timers.tick(250);
    assert.deepEqual(answered(w), ["release"]);
    t.mock.timers.reset();
  }
});

test("the chime is quiet only for the program in front", async (t) => {
  const w = await launch(t, { exe: "antigravity ide.exe" });
  const rings = () => w.windows[0].sent.filter(([name]) => name === "chime").length;
  w.put("events/1.json", { kind: "attention", ...IDE, text: "在等你处理", reason: "permission_prompt" });
  t.mock.timers.tick(500);
  assert.equal(rings(), 0);
  w.put("events/2.json", { kind: "failure", session: "s2", cwd: "/w/q", text: "x" });
  t.mock.timers.tick(500);
  assert.equal(rings(), 1);
});

const SETTINGS = (w) => path.join(w.home, "WinAiTools", "settings.json");
const remembered = (data) => (root) => fs.writeFileSync(path.join(root, "../settings.json"), JSON.stringify(data));

test("the first start asks before touching the Claude Code settings", async (t) => {
  const w = await launch(t, { hooks: "absent", choose: 0 });
  assert.equal(w.dialogs.length, 1);
  assert.deepEqual(w.wsl, ["status", "connect"]);
  await w.click("断开 Claude Code");
  assert.deepEqual(w.wsl, ["status", "connect", "disconnect"]);
});

test("saying later is respected, also after a restart, and the tray can still connect", async (t) => {
  const w = await launch(t, { hooks: "absent", choose: 1 });
  assert.deepEqual(w.wsl, ["status"]);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { hooks: "absent", prepare: remembered(saved) });
  assert.deepEqual([again.wsl, again.dialogs.length], [[], 0]);
  await again.click("连接 Claude Code");
  assert.deepEqual(again.wsl, ["connect"]);
});

test("hooks that are already there are adopted without asking", async (t) => {
  const w = await launch(t, { hooks: "outdated" });
  assert.deepEqual([w.wsl, w.dialogs.length], [["status", "connect"], 0]);
});

test("an ordinary start leaves WSL alone", async (t) => {
  for (const settings of [{ agyChecked: "1.0.0", copilotChecked: "1.0.0" }, { agyAsked: true, copilotAsked: true }, { agyConnected: "1.0.0", copilotConnected: "1.0.0" }]) {
    const w = await launch(t, { agy: "absent", copilot: "absent", prepare: remembered({ connected: "1.0.0", codexChecked: "1.0.0", ...settings }) });
    assert.deepEqual([w.wsl, w.agy, w.copilot, w.dialogs.length], [[], [], [], 0]);
    t.mock.timers.reset();
  }
});

test("agy is offered once it is there, and declining is remembered", async (t) => {
  const w = await launch(t, { agy: "absent", choose: 1, prepare: remembered({ connected: "1.0.0" }) });
  assert.equal(w.dialogs[0].message, "要连接 WSL 里的 Antigravity（agy）吗？");
  assert.deepEqual([w.wsl, w.agy, w.dialogs.length], [[], ["status"], 1]);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { agy: "absent", version: "1.1.0", prepare: remembered(saved) });
  assert.deepEqual([again.agy, again.dialogs.length], [[], 0]);
  await again.click("连接 Antigravity");
  await again.click("断开 Antigravity");
  assert.deepEqual([again.agy, again.wsl], [["connect", "disconnect"], ["connect"]]);
});

test("accepting connects agy, and an update refreshes both agents", async (t) => {
  const w = await launch(t, { agy: "absent", hooks: "absent" });
  assert.deepEqual([w.wsl, w.agy, w.dialogs.length], [["status", "connect"], ["status", "connect"], 2]);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { version: "1.1.0", prepare: remembered(saved) });
  assert.deepEqual([again.wsl, again.agy, again.dialogs.length], [["connect"], ["connect"], 0]);
});

test("without agy nothing is asked, and it is only looked for again after an update", async (t) => {
  const w = await launch(t, { prepare: remembered({ connected: "1.0.0" }) });
  assert.deepEqual([w.agy, w.dialogs.length], [["status"], 0]);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const same = await launch(t, { prepare: remembered(saved) });
  assert.deepEqual(same.agy, []);
  t.mock.timers.reset();
  const updated = await launch(t, { version: "1.1.0", prepare: remembered(saved) });
  assert.deepEqual(updated.agy, ["status"]);
});

test("connecting Codex tells the user to trust the hooks, an update does not", async (t) => {
  const w = await launch(t, { codex: "absent", prepare: remembered({ connected: "1.0.0", agyAsked: true }) });
  assert.deepEqual([w.wsl, w.agy, w.codex], [[], [], ["status", "connect"]]);
  assert.equal(w.dialogs[0].message, "要连接 WSL 里的 Codex 吗？");
  assert.match(w.dialogs[1].detail, /Trust all/);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { version: "1.1.0", prepare: remembered(saved) });
  assert.deepEqual([again.codex, again.dialogs.length], [["connect"], 0]);
  await again.click("断开 Codex");
  assert.deepEqual(again.codex, ["connect", "disconnect"]);
});

test("without Codex nothing is asked, and it is only looked for again after an update", async (t) => {
  const w = await launch(t, { prepare: remembered({ connected: "1.0.0", agyAsked: true }) });
  assert.deepEqual([w.codex, w.dialogs.length], [["status"], 0]);
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  assert.deepEqual((await launch(t, { prepare: remembered(saved) })).codex, []);
});

test("a reply to Codex goes through its hook and counts as the user's", async (t) => {
  const w = await waitingForReply(t, "win32", { ...waiting, source: "Codex" });
  assert.equal(w.windows[0].sent.filter(([channel]) => channel === "view").at(-1)[1].rows[0].card.asUser, true);
  assert.equal(await w.ipc.answer(waiting.id, "reply", { text: "可以" }), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.root, "answers", `${waiting.id}.json`))).text, "可以");
});

test("a failed look for agy does not bother the user, a failed connection does", async (t) => {
  const w = await launch(t, { agyFail: "都已经有你自己的命令", prepare: remembered({ connected: "1.0.0" }) });
  assert.deepEqual([w.agy, w.dialogs.length], [["status"], 0]);
  await w.click("连接 Antigravity");
  assert.equal(w.dialogs[0].message, "没有连接上 Antigravity");
  assert.match(w.dialogs[0].detail, /都已经有你自己的命令/);
});

test("Copilot is offered as well, even if the look for agy failed", async (t) => {
  const w = await launch(t, { agyFail: "坏了", copilot: "absent", prepare: remembered({ connected: "1.0.0" }) });
  assert.deepEqual(w.dialogs.map(({ message }) => message), ["要连接 WSL 里的 Copilot（VS Code）吗？"]);
  assert.match(w.dialogs[0].detail, /已经打开的对话要新开才有提醒/);
  assert.deepEqual(w.copilot, ["status", "connect"]);
  await w.click("断开 Copilot");
  assert.deepEqual(w.copilot, ["status", "connect", "disconnect"]);
});

test("a new version refreshes the hooks without asking", async (t) => {
  const w = await launch(t, { version: "1.1.0", prepare: remembered({ connected: "1.0.0" }) });
  assert.deepEqual([w.wsl, w.dialogs.length], [["connect"], 0]);
  assert.equal(JSON.parse(fs.readFileSync(SETTINGS(w))).connected, "1.1.0");
});

test("disconnecting stays disconnected after a restart", async (t) => {
  const w = await launch(t, { prepare: remembered({ connected: "1.0.0" }) });
  await w.click("断开 Claude Code");
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { prepare: remembered(saved) });
  assert.deepEqual([again.wsl, again.dialogs.length], [[], 0]);
});

test("a failed connection says why and can be tried again", async (t) => {
  const w = await launch(t, { prepare: remembered({ asked: true }), fail: "没有找到 WSL" });
  await w.click("连接 Claude Code");
  assert.match(w.dialogs[0].detail, /没有找到 WSL/);
  await w.click("连接 Claude Code");
  assert.deepEqual(w.wsl, ["connect", "connect"]);
});

test("a failed first check does not get in the way, and is tried on the next start", async (t) => {
  const w = await launch(t, { fail: "没有找到 WSL" });
  assert.equal(w.dialogs.length, 1);
  t.mock.timers.tick(250);
  assert.ok(fs.existsSync(path.join(w.root, "app.json")));
  assert.equal(fs.existsSync(SETTINGS(w)), false);
});

test("auto-hide is off at first, reaches the window when switched on, and survives a restart", async (t) => {
  const views = (w) => w.windows[0].sent.filter(([channel]) => channel === "view").map(([, view]) => view.autoHide);
  const item = (w) => w.menu.find((entry) => entry.label === "自动隐藏");
  const w = await launch(t, { prepare: remembered({ connected: "1.0.0" }) });
  t.mock.timers.tick(250);
  assert.deepEqual([item(w)?.checked, views(w)], [false, [false]]);
  item(w).checked = true; // Electron flips it before calling click
  await w.click("自动隐藏");
  t.mock.timers.tick(250);
  assert.deepEqual(views(w), [false, true]);
  await w.click("断开 Claude Code");
  const saved = JSON.parse(fs.readFileSync(SETTINGS(w)));
  t.mock.timers.reset();
  const again = await launch(t, { prepare: remembered(saved) });
  t.mock.timers.tick(250);
  assert.deepEqual([item(again).checked, views(again)], [true, [true]]);
});

test("broken settings do not stop the overlay", async (t) => {
  const w = await launch(t, { prepare: (root) => fs.writeFileSync(path.join(root, "../settings.json"), "{oops") });
  assert.equal(w.windows.length, 1);
});

test("--uninstall disconnects, drops the login item and quits, even if WSL fails", async (t) => {
  for (const fail of [undefined, "没有找到 WSL"]) {
    const w = await launch(t, { argv: ["--uninstall"], fail });
    await w.settle();
    assert.deepEqual(w.agy, ["disconnect"]);
    assert.deepEqual([w.wsl, w.login, w.quits, w.windows.length, w.dialogs.length], [["disconnect"], [false], 1, 0, 0]);
    t.mock.timers.reset();
  }
});

test("on a Mac it stays out of the Dock and sits below the menu bar, on every desktop", async (t) => {
  const w = await launch(t, { platform: "darwin", hooks: "absent" });
  const calls = Object.fromEntries(w.windows[0].calls.map(([name, ...args]) => [name, args]));
  assert.deepEqual([w.policy, w.windows[0].options.type, calls.setBounds[0].y], ["accessory", "panel", 38]);
  assert.equal(calls.setVisibleOnAllWorkspaces[1].visibleOnFullScreen, true);
  assert.equal(w.windows[0].options.enableLargerThanScreen, true); // or macOS keeps it off the top edge
  assert.equal(w.dialogs[0].message, "要连接 Claude Code 吗？");
});

const placed = (w) => w.windows[0].calls.filter(([name]) => name === "setBounds").map(([, { x, y }]) => [x, y]);
const polls = (t, times) => { for (let i = 0; i < times; i++) t.mock.timers.tick(250); };
const MAIN_DISPLAY = [548, 38], OTHER_DISPLAY = [-1220, 30];

test("on a Mac it follows the mouse to another display, once it stays there", async (t) => {
  const w = await launch(t, { platform: "darwin" });
  assert.deepEqual(placed(w), [MAIN_DISPLAY]);
  w.mouse = { x: -5, y: 10 };
  polls(t, 1);
  w.mouse = { x: 5, y: 10 }; // only passing by
  polls(t, 4);
  assert.deepEqual(placed(w), [MAIN_DISPLAY]);
  w.mouse = { x: -5, y: 10 };
  polls(t, 4);
  assert.deepEqual(placed(w), [MAIN_DISPLAY, OTHER_DISPLAY]);
});

/** Electron hands the keyboard to whatever lies below the overlay, which is the taskbar, when a window gives it up. */
async function typing(t) {
  const w = await launch(t);
  Object.assign(w.windows[0], { focus: () => { w.front = 1; }, setFocusable: (value) => { w.accepts = value; if (!value) w.front = 99; } });
  await w.ipc.setTyping(true);
  assert.deepEqual([w.front, w.accepts], [1, true]);
  return w;
}

test("on Windows the keyboard goes back to the window the user came from, not to the taskbar", async (t) => {
  const w = await typing(t);
  await w.ipc.setTyping(false);
  assert.deepEqual([w.front, w.accepts], [50, false]);
});

test("on Windows a user who has moved on to another window stays there", async (t) => {
  const w = await typing(t);
  w.front = 70;
  await w.ipc.setTyping(false);
  assert.deepEqual([w.front, w.accepts], [70, false]);
});

test("on a Mac it stays where the user is typing a reply", async (t) => {
  const w = await launch(t, { platform: "darwin" });
  await w.ipc.setTyping(true);
  w.mouse = { x: -5, y: 10 };
  polls(t, 8);
  assert.deepEqual(placed(w), [MAIN_DISPLAY]);
  await w.ipc.setTyping(false);
  polls(t, 4);
  assert.deepEqual(placed(w), [MAIN_DISPLAY, OTHER_DISPLAY]);
});

test("on a Mac it moves to the top edge for a full-screen program, and back, but not under the mouse", async (t) => {
  const w = await launch(t, { platform: "darwin" });
  w.fullScreen = true;
  await w.ipc.setInteractive(true);
  polls(t, 8);
  assert.deepEqual(placed(w), [MAIN_DISPLAY]);
  await w.ipc.setInteractive(false);
  polls(t, 4);
  assert.deepEqual(placed(w), [MAIN_DISPLAY, [548, 0]]);
  w.fullScreen = false;
  polls(t, 4);
  assert.deepEqual(placed(w), [MAIN_DISPLAY, [548, 0], MAIN_DISPLAY]);
});

test("on Windows it stays on the main display", async (t) => {
  const w = await launch(t);
  w.mouse = { x: -5, y: 10 };
  polls(t, 8);
  assert.equal(placed(w).length, 1);
});

test("on a Mac a question goes back to the program it came from", async (t) => {
  const w = await launch(t, { platform: "darwin", exe: "com.apple.Terminal" });
  const root = path.join(w.home, "Library/Application Support/WinAiTools/overlay");
  const answers = () => fs.readdirSync(path.join(root, "answers"));
  fs.writeFileSync(path.join(root, "requests/question-s1-0000aaaa.json"), JSON.stringify({ ...question, app: "com.googlecode.iterm2", blocking: true }));
  t.mock.timers.tick(500);
  assert.deepEqual(answers(), []);
  w.exe = "com.googlecode.iterm2";
  t.mock.timers.tick(250);
  assert.deepEqual(answers(), ["question-s1-0000aaaa.json"]);
});

test("the end of a turn rings, wherever the user is looking, unless that is switched off", async (t) => {
  const w = await launch(t, { exe: "windowsterminal.exe" });
  const rings = () => w.windows[0].sent.filter(([channel]) => channel === "chime").length;
  const turn = (n) => {
    w.put(`events/${n}.json`, { kind: "stop", session: `s${n}`, cwd: "/w/p", text: "好了。" });
    t.mock.timers.tick(20_000);
  };
  turn(1);
  assert.equal(rings(), 1);
  const item = () => w.menu.find((entry) => entry.label === "干完也响");
  assert.equal(item().checked, true);
  item().click({ checked: false });
  turn(2);
  assert.equal(rings(), 1);
  assert.equal(item().checked, false);
  item().click({ checked: true });
  t.mock.timers.tick(20_000);
  assert.equal(rings(), 1, "turns that ended before stay silent");
  turn(3);
  assert.equal(rings(), 2);
});

test("on a Mac a question waits until it is known which tab is in front", async (t) => {
  for (const [front, expected, rings] of [["/dev/ttys003", ["question-s1-0000aaaa.json"], 0], ["/dev/ttys012", [], 1]]) {
    const w = await launch(t, { platform: "darwin", exe: "com.googlecode.iterm2" });
    const root = path.join(w.home, "Library/Application Support/WinAiTools/overlay");
    fs.writeFileSync(path.join(root, "requests/question-s1-0000aaaa.json"), JSON.stringify({ ...question, app: "com.googlecode.iterm2", tty: 3 }));
    t.mock.timers.tick(250);
    const answers = () => fs.readdirSync(path.join(root, "answers"));
    assert.deepEqual([answers(), w.asked], [[], 1]);
    w.reply(`${front}\n`);
    await w.settle();
    t.mock.timers.tick(250);
    assert.deepEqual(answers(), expected);
    assert.equal(w.windows[0].sent.filter(([channel]) => channel === "chime").length, rings);
    t.mock.timers.reset();
  }
});
