const test = require("node:test");
const assert = require("node:assert/strict");
const { Connection } = require("../src/connection");

const failing = (error) => ({ exec: async () => { throw error; } });
const fake = (answers) => {
  const calls = [];
  return { calls, exec: async (file, args) => { calls.push([file, ...args]); return { stdout: answers.shift() ?? "" }; } };
};

test("runs the installer from the Windows folder inside WSL", async () => {
  const wsl = fake(["/mnt/c/Program Files/hooks\r\n", "connected\n"]);
  assert.equal(await new Connection("C:\\Program Files\\hooks", wsl.exec).status(), "connected");
  assert.deepEqual(wsl.calls, [
    ["wsl.exe", "-e", "wslpath", "-u", "C:\\Program Files\\hooks"],
    ["wsl.exe", "-e", "env", "PYTHONUTF8=1", "/usr/bin/python3", "/mnt/c/Program Files/hooks/install.py", "status"],
  ]);
});

test("connect and disconnect use the matching action", async () => {
  for (const [method, action] of [["connect", "install"], ["disconnect", "uninstall"]]) {
    const wsl = fake(["/h", ""]);
    await new Connection("C:\\h", wsl.exec)[method]();
    assert.equal(wsl.calls[1].at(-1), action);
  }
});

test("agy goes through the same installer and may be missing", async () => {
  const wsl = fake(["/h", "unavailable\n", "/h", ""]);
  const connection = new Connection("C:\\h", wsl.exec, "agy");
  assert.equal(await connection.status(), "unavailable");
  await connection.connect();
  assert.deepEqual([wsl.calls[1].slice(-2), wsl.calls[3].slice(-2)], [["status", "agy"], ["install", "agy"]]);
});

test("an unexpected status is an error, not a guess", async () => {
  await assert.rejects(new Connection("C:\\h", fake(["/h", "???"]).exec).status());
});

for (const [name, error, want] of [
  ["no WSL", Object.assign(new Error(), { code: "ENOENT" }), /没有找到 WSL/],
  ["no distribution", Object.assign(new Error(), { code: 1, stdout: "Windows Subsystem for Linux has no installed distributions." }), /no installed distributions/],
  ["no Python", Object.assign(new Error(), { code: 127, stderr: "env: \u2018/usr/bin/python3\u2019: No such file or directory" }), /没有 Python 3/],
  ["unreadable settings", Object.assign(new Error(), { code: 1, stderr: "/home/u/.claude/settings.json 的内容看不懂，没有做任何改动：x" }), /看不懂/],
  ["too slow", Object.assign(new Error(), { killed: true, signal: "SIGTERM" }), /没有响应/],
]) test(`explains: ${name}`, async () => {
  await assert.rejects(new Connection("C:\\h", failing(error).exec).connect(), want);
});
