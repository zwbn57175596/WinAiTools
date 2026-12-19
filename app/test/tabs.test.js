const test = require("node:test");
const assert = require("node:assert/strict");
const { selectTab } = require("../src/tabs");

const fake = (stdout) => {
  const calls = [];
  return { calls, exec: async (file, args) => { calls.push([file, args]); return { stdout }; } };
};

test("marks the session's terminal and returns the window that shows its tab", async () => {
  const shell = fake("131526\r\n");
  assert.equal(await selectTab(12, shell.exec), 131526);
  const [[file, args]] = shell.calls;
  assert.equal(file, "powershell.exe");
  assert.match(args.at(-1), /\/dev\/pts\/12'/);
  assert.ok(!args.at(-1).includes('"'), "a double quote would not survive the command line");
});

test("no window when the tab is not found", async () => {
  assert.equal(await selectTab(0, fake("").exec), 0);
});

test("only a terminal number gets anywhere near a shell", async () => {
  const shell = fake("1");
  for (const tty of ["2", "2; rm -rf ~", -1, 1.5, null, undefined, NaN]) await assert.rejects(selectTab(tty, shell.exec));
  assert.deepEqual(shell.calls, []);
});
