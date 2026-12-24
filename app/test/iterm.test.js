const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const FILE = require.resolve("../src/iterm");
const RULE = "─".repeat(60);
const HERE = { source: "", app: "com.googlecode.iterm2", tty: 3 };
const PASTE = /^\x1b\[200~([^]*)\x1b\[201~$/;

/** The real iterm.js in front of a pretend tab: `box` is what its input box holds, null while a menu is there instead. */
function tab({ box = "", placeholder = "", mark = "❯", menu = false, program = "Ss+  /opt/bin/claude", fold = false, deaf = false, fail } = {}) {
  const w = { box, written: [], sent: [], reports: [] };
  const screen = () => box === null ? `Run this command?\n${RULE}\n${mark} 1. Yes\n  2. No\nesc to cancel\n`
    : [`⏺ May I?`, ...(menu ? [RULE, " Teach it?", " ❯ 1. Yes", "   2. Not now", ""] : []), RULE, `${mark} ${(w.box || placeholder).replaceAll("\n", "\n  ")} `, RULE, "  ⏸ manual mode on", "", ""].join("\n");
  const execFile = (file, args, _options, done) => {
    if (file.endsWith("/ps")) return done(null, { stdout: `Ss   -zsh\n${program}\n` });
    if (fail) return done(Object.assign(new Error(), { stderr: fail }));
    const [device, keys] = args.slice(args.indexOf("/dev/ttys003"));
    assert.equal(device, "/dev/ttys003");
    if (keys === undefined) return done(null, { stdout: screen() });
    w.written.push(keys);
    const pasted = PASTE.exec(keys)?.[1];
    if (menu || box === null) { /* it takes no text */ }
    else if (pasted !== undefined) w.box += fold ? "[Pasted text #1 +11 lines]" : pasted;
    else if (keys === "\r") { if (!deaf) { w.sent.push(w.box); w.box = ""; } }
    else assert.match(keys, /^\x7f+$/);
    done(null, { stdout: "" });
  };
  const load = Module._load;
  Module._load = (name, ...rest) => name === "node:child_process" ? { execFile } : load(name, ...rest);
  delete require.cache[FILE];
  try {
    Object.assign(w, require(FILE));
  } finally {
    Module._load = load;
  }
  w.go = (text, about = HERE) => w.type(about, text, (error) => w.reports.push(error), 50);
  return w;
}
const enters = (w) => w.written.filter((keys) => keys.includes("\r")).length;

test("only a tab of iTerm2 can be typed into", () => {
  const { canType } = tab();
  assert.equal(canType(HERE), true);
  for (const other of [null, { ...HERE, app: "com.apple.Terminal" }, { ...HERE, app: "" }, { ...HERE, tty: null }, { ...HERE, source: "IDE" }, { ...HERE, source: "Codex" }]) assert.equal(canType(other), false);
});

test("a reply is pasted and then sent, in Claude Code and in agy", async () => {
  for (const options of [{}, { placeholder: "Try something" }, { mark: ">", program: "Ss+ agy" }, { fold: true }]) {
    const w = tab(options);
    assert.equal(await w.go("可以，\n继续 \"now\""), "");
    assert.deepEqual(w.written, ["\x1b[200~可以，\n继续 \"now\"\x1b[201~", "\r"]);
    assert.equal(w.sent.length, 1);
  }
});

test("a reply cannot smuggle in keys", async () => {
  const w = tab();
  assert.equal(await w.go("a\x1b[201~\rb\tc\x03"), "");
  assert.equal(PASTE.exec(w.written[0])[1], "a[201~\nb c");
});

test("nothing is written unless the agent runs in front and shows its input box", async () => {
  for (const options of [{ program: "S+   vim" }, { program: "T    claude" }, { box: null }]) {
    const w = tab(options);
    assert.match(await w.go("可以"), /没有发送/);
    assert.deepEqual(w.written, []);
  }
});

test("Enter is never pressed while a menu takes the keys", async () => {
  const w = tab({ menu: true });
  assert.match(await w.go("1"), /没有发送/);
  assert.equal(enters(w), 0);
});

test("words the user has not sent yet stay as they were", async () => {
  for (const [fold, reply, deletes] of [[false, "可以👍🏽 ok\n好", 8], [true, "a\nb", 1]]) { // a folded paste goes away as one piece
    const w = tab({ box: "half a sentence", fold });
    assert.match(await w.go(reply), /没发出/);
    assert.equal(enters(w), 0);
    assert.equal(w.written.at(-1), "\x7f".repeat(deletes));
  }
});

test("a reply that stays in the input box is not called sent", async () => {
  assert.match(await tab({ deaf: true }).go("可以"), /按回车/);
});

test("a closed tab, a missing permission and other errors are explained", async () => {
  for (const [fail, expected] of [["execution error: no such tab (1000)", /标签页/], ["Not authorized (-1743)", /自动化/], ["boom", /出错/]]) {
    const w = tab({ fail });
    assert.match(await w.go("可以"), expected);
    assert.equal(w.reports.length, 1);
  }
});
