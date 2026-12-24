const test = require("node:test");
const assert = require("node:assert/strict");
const { Connection } = require("../src/connection");

/** As on Windows, whatever these tests run on. */
const windows = (folder, exec, agent) => new Connection(folder, exec, agent, false);
const failing = (error) => ({ exec: async () => { throw error; } });
const fake = (answers) => {
  const calls = [];
  return { calls, exec: async (file, args) => { calls.push([file, ...args]); return { stdout: answers.shift() ?? "" }; } };
};

test("runs the installer from the Windows folder inside WSL", async () => {
  const wsl = fake(["/mnt/c/Program Files/hooks\r\n", "connected\n"]);
  assert.equal(await windows("C:\\Program Files\\hooks", wsl.exec).status(), "connected");
  assert.deepEqual(wsl.calls, [
    ["wsl.exe", "-e", "wslpath", "-u", "C:\\Program Files\\hooks"],
    ["wsl.exe", "-e", "env", "PYTHONUTF8=1", "/usr/bin/python3", "/mnt/c/Program Files/hooks/install.py", "status"],
  ]);
});

test("connect and disconnect use the matching action", async () => {
  for (const [method, action] of [["connect", "install"], ["disconnect", "uninstall"]]) {
    const wsl = fake(["/h", ""]);
    await windows("C:\\h", wsl.exec)[method]();
    assert.equal(wsl.calls[1].at(-1), action);
  }
});

test("agy goes through the same installer and may be missing", async () => {
  const wsl = fake(["/h", "unavailable\n", "/h", ""]);
  const connection = windows("C:\\h", wsl.exec, "agy");
  assert.equal(await connection.status(), "unavailable");
  await connection.connect();
  assert.deepEqual([wsl.calls[1].slice(-2), wsl.calls[3].slice(-2)], [["status", "agy"], ["install", "agy"]]);
});

test("an unexpected status is an error, not a guess", async () => {
  await assert.rejects(windows("C:\\h", fake(["/h", "???"]).exec).status());
});

for (const [name, error, want] of [
  ["no WSL", Object.assign(new Error(), { code: "ENOENT" }), /没有找到 WSL/],
  ["no distribution", Object.assign(new Error(), { code: 1, stdout: "Windows Subsystem for Linux has no installed distributions." }), /no installed distributions/],
  ["no Python", Object.assign(new Error(), { code: 127, stderr: "env: \u2018/usr/bin/python3\u2019: No such file or directory" }), /没有 Python 3/],
  ["unreadable settings", Object.assign(new Error(), { code: 1, stderr: "/home/u/.claude/settings.json 的内容看不懂，没有做任何改动：x" }), /看不懂/],
  ["too slow", Object.assign(new Error(), { killed: true, signal: "SIGTERM" }), /没有响应/],
]) test(`explains: ${name}`, async () => {
  await assert.rejects(windows("C:\\h", failing(error).exec).connect(), want);
});

test("on a Mac the installer runs directly", async () => {
  const mac = fake(["absent\n"]);
  const folder = "/Applications/WinAiTools Overlay.app/Contents/Resources/hooks";
  assert.equal(await new Connection(folder, mac.exec, "agy", true).status(), "absent");
  assert.deepEqual(mac.calls, [["/usr/bin/env", "PYTHONUTF8=1", "/usr/bin/python3", `${folder}/install.py`, "status", "agy"]]);
});

test("on a Mac without Python it says how to get it", async () => {
  const { exec } = failing({ code: 1, stderr: "xcode-select: note: No developer tools were found, requesting install." });
  await assert.rejects(new Connection("/h", exec, "", true).status(), /xcode-select --install/);
});
