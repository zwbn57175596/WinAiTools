const test = require("node:test");
const assert = require("node:assert/strict");
const { pick } = require("../src/ide");

const titled = (...titles) => titles.map((title, i) => ({ window: i + 1, title }));

test("picks the window whose title names the folder", () => {
  const windows = titled(
    "proj-two [WSL: ubuntu-24.04] - Antigravity IDE - proj.py",
    "proj [WSL: ubuntu-24.04] - Antigravity IDE - main.py",
    "notes - Antigravity IDE");
  assert.equal(pick(windows, "proj"), 2);
  assert.equal(pick(windows, "proj-two"), 1);
  assert.equal(pick(windows, "notes"), 3);
});

test("VS Code puts the file first", () => {
  assert.equal(pick(titled("main.py - proj-two - Visual Studio Code", "main.py - proj [WSL: ubuntu-24.04] - Visual Studio Code"), "proj"), 2);
});

test("any window is better than none", () => {
  const windows = titled("other [WSL: ubuntu-24.04] - Antigravity IDE");
  assert.equal(pick(windows, "proj"), 1);
  assert.equal(pick(windows, ""), 1);
  assert.equal(pick([], "proj"), 0);
});
