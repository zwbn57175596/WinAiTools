const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const FILE = require.resolve("../src/mac");
const TERMINAL = "com.apple.Terminal", ITERM = "com.googlecode.iterm2", GHOSTTY = "com.mitchellh.ghostty", IDE = "com.example.ide";

const LATER = Symbol("no answer yet");
const settled = () => new Promise(setImmediate);

/** The real mac.js, with stand-ins for the program in front and for the commands it runs. */
function mac(answer = () => "") {
  const world = { front: "com.example.game", pid: 1, ran: [], reports: [], passive: [], fullScreen: [] };
  const execFile = (file, args, _options, done) => {
    world.ran.push([file.split("/").at(-1), ...args]);
    const result = answer(file, args);
    if (result === LATER) world.finish = (stdout) => done(null, { stdout });
    else if (result instanceof Error) done(result);
    else done(null, { stdout: result });
  };
  const load = Module._load;
  Module._load = (name, ...rest) => name === "./objc" ? { frontmost: () => ({ id: world.front, pid: world.pid }), clickWithoutActivating: (window) => world.passive.push(window), showsFullScreen: (id) => world.fullScreen.includes(id) }
    : name === "node:child_process" ? { execFile } : load(name, ...rest);
  delete require.cache[FILE];
  try {
    Object.assign(world, require(FILE));
  } finally {
    Module._load = load;
  }
  world.go = (about) => world.jump({ source: "", tty: 3, cwd: "/w/proj", folder: "proj", ...about }, (error) => world.reports.push(error));
  return world;
}

test("clicking the window must not make the overlay the program in front", () => {
  const w = mac(), window = { setVisibleOnAllWorkspaces() {} };
  w.prepareWindow(window);
  assert.deepEqual(w.passive, [window]);
});

test("it sits below the menu bar, and at the very top where a full-screen program hides that", () => {
  const w = mac(), display = { id: 7, internal: false, bounds: { y: 10 }, workArea: { y: 40 } };
  assert.equal(w.top(display), 40);
  w.fullScreen = [7];
  assert.equal(w.top(display), 10);
  assert.equal(w.top({ ...display, id: 8 }), 40);
  assert.equal(w.top({ ...display, internal: true }), 40); // a notch may be there
});

test("knows when the user looks at the program of a session", () => {
  const w = mac();
  assert.equal(w.inFront({ app: ITERM }), false);
  w.front = ITERM;
  assert.equal(w.inFront({ app: ITERM }), true); // in no tab that we know of
  assert.equal(w.inFront({ app: TERMINAL, tty: 3 }), false);
  w.front = GHOSTTY;
  assert.equal(w.inFront({ app: GHOSTTY, tty: 3 }), true); // it does not tell which tab is in front
  assert.deepEqual(w.ran, []);
  w.front = ITERM;
  assert.equal(w.inFront({ app: "" }), true); // unknown, as in tmux: any terminal will do
  for (const source of ["IDE", "Copilot"]) assert.equal(w.inFront({ app: "", source }), false);
});

for (const app of [TERMINAL, ITERM]) test(`jumping selects the tab in ${app}`, async () => {
  const w = mac((file) => file.endsWith("osascript") ? "found\n" : "");
  assert.equal(await w.go({ app }), "");
  assert.deepEqual(w.ran.map(([file]) => file), ["osascript", "open"]);
  assert.ok(w.ran[0][2].includes(`application id "${app}"`) && w.ran[0][2].includes('"/dev/ttys003"'));
  assert.deepEqual(w.ran[1], ["open", "-b", app]);
});

test("other programs are only brought to the front, an IDE with its folder", async () => {
  const w = mac();
  assert.equal(await w.go({ app: GHOSTTY }), "");
  assert.equal(await w.go({ app: IDE, source: "IDE", tty: null }), "");
  assert.equal(await w.go({ app: IDE, source: "Copilot", tty: null }), "");
  assert.deepEqual(w.ran, [["open", "-b", GHOSTTY], ["open", "-b", IDE, "/w/proj"], ["open", "-b", IDE, "/w/proj"]]);
});

test("a tab that cannot be selected is explained, and the terminal still comes to the front", async () => {
  const cases = [
    [{}, "", /没有找到/],
    [{ tty: null }, "", /不知道/],
    [{}, Object.assign(new Error(), { stderr: "Not authorized to send Apple events to Terminal. (-1743)" }), /自动化/],
    [{}, new Error("timeout"), /出错/],
  ];
  for (const [about, answer, expected] of cases) {
    const w = mac((file) => file.endsWith("osascript") ? answer : "");
    assert.match(await w.go({ app: TERMINAL, ...about }), expected);
    assert.deepEqual(w.ran.at(-1), ["open", "-b", TERMINAL]);
  }
});

test("a program that is unknown or gone is reported", async () => {
  const w = mac(() => new Error("Unable to find application"));
  assert.match(await w.go({ app: "" }), /不知道/);
  assert.match(await w.jump(null, () => {}), /不知道/);
  assert.deepEqual(w.ran, []);
  assert.match(await w.go({ app: GHOSTTY }), /没能/);
  assert.equal(w.reports.length, 1);
});

test("the keyboard goes back, unless the user has moved on", () => {
  const OVERLAY = "com.winaitools.overlay";
  for (const [front, pid, ran, calls] of [
    [GHOSTTY, 1, [], ["blur", "moveTop"]], // it stayed in front, so opening it again would not give it the keyboard
    [OVERLAY, process.pid, [["open", "-b", GHOSTTY]], ["blur", "moveTop"]],
    [ITERM, 1, [], []],
  ]) {
    const w = mac(), called = [];
    w.front = GHOSTTY;
    w.rememberForeground();
    Object.assign(w, { front, pid });
    w.restoreForeground({ blur: () => called.push("blur"), moveTop: () => called.push("moveTop"), setFocusable: (value) => called.push(value) });
    assert.deepEqual([w.ran, called], [ran, [...calls, false]]); // letting go comes last
  }
});

for (const app of [TERMINAL, ITERM]) test(`knows which tab of ${app} the user looks at`, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  let front = "/dev/ttys003\n";
  const w = mac(() => front);
  w.front = app;
  const look = (tty) => w.inFront({ app, tty });
  assert.equal(look(3), null); // asked, but no answer yet
  await settled();
  assert.deepEqual([look(3), look(12)], [true, false]);
  assert.equal(w.ran.length, 1);
  assert.ok(w.ran[0][2].includes(`application id "${app}"`));
  front = "/dev/ttys012\n";
  t.mock.timers.tick(1500);
  assert.equal(look(3), null);
  await settled();
  assert.deepEqual([look(3), look(12), w.ran.length], [false, true, 2]);
  w.front = "com.example.game";
  t.mock.timers.tick(1500);
  assert.deepEqual([look(12), w.ran.length], [false, 2]); // nobody looks at a terminal: no reason to ask
});

test("a terminal that will not tell its tab counts as looked at, and is left alone for a while", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  const w = mac(() => new Error("not authorized (-1743)"));
  w.front = ITERM;
  assert.equal(w.inFront({ app: ITERM, tty: 3 }), null);
  await settled();
  t.mock.timers.tick(30_000);
  assert.deepEqual([w.inFront({ app: ITERM, tty: 3 }), w.ran.length], [true, 1]);
  t.mock.timers.tick(31_000);
  assert.deepEqual([w.inFront({ app: ITERM, tty: 3 }), w.ran.length], [null, 2]);
});

test("no alert is held back while macOS asks whether we may control the terminal", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  const w = mac(() => LATER);
  w.front = ITERM;
  assert.equal(w.inFront({ app: ITERM, tty: 3 }), null);
  t.mock.timers.tick(1500);
  assert.deepEqual([w.inFront({ app: ITERM, tty: 3 }), w.ran.length], [true, 1]);
  w.finish("/dev/ttys012\n");
  await settled();
  assert.equal(w.inFront({ app: ITERM, tty: 3 }), false);
});
