const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const FILE = require.resolve("../src/mac");
const TERMINAL = "com.apple.Terminal", ITERM = "com.googlecode.iterm2", GHOSTTY = "com.mitchellh.ghostty", IDE = "com.example.ide";

/** The real mac.js, with stand-ins for the program in front and for the commands it runs. */
function mac(answer = () => "") {
  const world = { front: "com.example.game", pid: 1, ran: [], reports: [] };
  const execFile = (file, args, _options, done) => {
    world.ran.push([file.split("/").at(-1), ...args]);
    const result = answer(file, args);
    if (result instanceof Error) done(result);
    else done(null, { stdout: result });
  };
  const load = Module._load;
  Module._load = (name, ...rest) => name === "./objc" ? { frontmost: () => ({ id: world.front, pid: world.pid }) }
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

test("knows when the user looks at the program of a session", () => {
  const w = mac();
  assert.equal(w.inFront({ app: ITERM }), false);
  w.front = ITERM;
  assert.equal(w.inFront({ app: ITERM }), true);
  assert.equal(w.inFront({ app: TERMINAL }), false);
  assert.equal(w.inFront({ app: "" }), true); // unknown, as in tmux: any terminal will do
  assert.equal(w.inFront({ app: "", source: "IDE" }), false);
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
  assert.deepEqual(w.ran, [["open", "-b", GHOSTTY], ["open", "-b", IDE, "/w/proj"]]);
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
  for (const [front, pid, back] of [[GHOSTTY, 1, true], ["com.winaitools.overlay", process.pid, true], [ITERM, 1, false]]) {
    const w = mac();
    w.front = GHOSTTY;
    w.rememberForeground();
    Object.assign(w, { front, pid });
    w.restoreForeground();
    assert.deepEqual(w.ran, back ? [["open", "-b", GHOSTTY]] : []);
  }
});
