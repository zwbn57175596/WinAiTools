const test = require("node:test");
const assert = require("node:assert/strict");
const { canType, type } = require("../src/wt");

const HERE = { source: "", tty: 4 };
const RULE = "─".repeat(60);

/** Pretends to be WSL and the helper process: `box` is what the input box of the tab holds. */
function terminal({ box = "", program = "Ss+  claude", tabs = 1, closes = false, fail, spell = (text) => text } = {}) {
  const w = { box, sent: [], calls: [], written: [], reports: [], closed: 0, mark: null };
  const exec = async (file, args) => {
    assert.equal(file, "wsl.exe");
    if (fail) throw Object.assign(new Error(), { code: fail });
    if (args.includes("/bin/ps")) {
      assert.deepEqual(args.slice(-4), ["-t", "pts/4", "-o", "stat=,comm="]);
      return { stdout: `Ss   bash\n${program}\n` };
    }
    w.calls.push("mark");
    assert.match(args.join(" "), /> \/dev\/pts\/4/);
    w.mark = args.at(-1);
    return { stdout: "" };
  };
  const actions = {
    remember: () => tabs,
    find: (mark) => tabs > 0 && mark === w.mark,
    read: () => ["⏺ May I?", RULE, `❯ ${spell(w.box)} `, RULE, "  ⏵⏵ auto mode on", ""].join("\n"),
    write(keys) {
      if (closes) throw Object.assign(new Error(), { code: "CONSOLE_CLOSED" });
      w.written.push(keys);
      const pasted = /^\x1b\[200~([^]*)\x1b\[201~$/.exec(keys)?.[1];
      if (pasted !== undefined) w.box += pasted;
      else if (keys === "\r") { w.sent.push(w.box); w.box = ""; }
    },
  };
  const connect = () => ({ call: async (action, ...args) => { w.calls.push(action); return actions[action](...args); }, close: () => { w.closed++; } });
  w.go = (text) => type(HERE, text, (error) => w.reports.push(error), { exec, connect, patience: 50 });
  return w;
}

test("every session in a known tab can be typed into, but not the IDE's or Codex's", () => {
  assert.equal(canType(HERE), true);
  assert.equal(canType({ source: "agy", tty: 0 }), true);
  for (const other of [null, { source: "", tty: null }, { source: "", tty: undefined }, { source: "", tty: -1 }, { source: "IDE", tty: 4 }, { source: "Codex", tty: 4 }]) assert.equal(canType(other), false);
});

test("a reply goes to the marked tab, and the helper is let go", async () => {
  const w = terminal();
  assert.equal(await w.go("可以，\n继续"), "");
  assert.deepEqual(w.sent, ["可以，\n继续"]);
  assert.deepEqual(w.calls.slice(0, 3), ["remember", "mark", "find"]);
  assert.equal(w.closed, 1);
  assert.deepEqual(w.reports, []);
});

test("the mark differs every time", async () => {
  const marks = new Set();
  for (let i = 0; i < 5; i++) { const w = terminal(); await w.go("a"); marks.add(w.mark); }
  assert.equal(marks.size, 5);
});

test("characters that the console cannot tell apart do not keep a reply back", async () => {
  // The console gives two replacement characters for each emoji, whatever it is made of.
  const spell = (text) => text.replace(/👍🏽|✌️|👨‍👩‍👧/gu, "\ufffd\ufffd");
  for (const reply of ["可以👍🏽 ok", "👍🏽👨‍👩‍👧", "a 👨‍👩‍👧 👍🏽 b"]) {
    const w = terminal({ spell });
    assert.equal(await w.go(reply), "", reply);
    assert.deepEqual(w.sent, [reply]);
  }
});

test("without the agent in front nothing is looked for or written", async () => {
  const w = terminal({ program: "S+   vim" });
  assert.match(await w.go("可以"), /没有发送/);
  assert.deepEqual([w.calls, w.written, w.closed], [[], [], 0]);
});

test("a tab that is not found is explained, soon", async () => {
  const w = terminal({ tabs: 0 });
  assert.match(await w.go("可以"), /没有找到.*标签页.*没有发送/);
  assert.deepEqual(w.written, []);
  assert.equal(w.closed, 1);
});

test("a draft is not sent", async () => {
  const w = terminal({ box: "half a sentence" });
  assert.match(await w.go("可以"), /没发出/);
  assert.deepEqual(w.sent, []);
});

test("errors are reported and explained, and the helper is let go", async () => {
  const closing = terminal({ closes: true });
  assert.match(await closing.go("可以"), /出错/);
  assert.deepEqual([closing.reports.length, closing.closed], [1, 1]);
  const broken = terminal({ fail: "ENOENT" });
  assert.match(await broken.go("可以"), /出错/);
  assert.deepEqual([broken.reports[0].code, broken.closed], ["ENOENT", 0]);
});
