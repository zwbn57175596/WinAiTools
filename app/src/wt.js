// Types a reply into the Windows Terminal tab of a session; see typing.js. Every tab has a console of its own, which
// another program can attach to, read and write, no matter which tab or window is in front.
const { execFile, fork } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");
const { promisify } = require("node:util");
const { typeInto, agentInFront, isKnown, NOT_IN_FRONT } = require("./typing");

const HELPER = path.join(__dirname, "console-child.js");
const TIMEOUT = 15_000;
const MARK_PATIENCE = 2000; // the mark travels from WSL to the console
const LOOK_EVERY = 50;
const SET_TITLE = (tty) => `printf '\\033]0;%s\\007' "$1" > /dev/pts/${tty}`;

const run = (file, args) => promisify(execFile)(file, args, { timeout: TIMEOUT, windowsHide: true });
const failure = (code) => Object.assign(new Error(), { code });

// Hooks report a terminal's number only if it belongs to a tab of Windows Terminal.
function canType(about) {
  return Boolean(about) && isKnown(about) && Number.isInteger(about.tty) && about.tty >= 0;
}

/** Resolves to why the reply was not sent, for the user to read, or "". `report` takes an error. */
async function type(about, text, report, { exec = run, connect = connectHelper, patience } = {}) {
  let helper = null;
  try {
    const { stdout } = await exec("wsl.exe", ["--exec", "/bin/ps", "-t", `pts/${about.tty}`, "-o", "stat=,comm="]);
    if (!agentInFront(stdout)) return NOT_IN_FRONT;
    helper = connect();
    if (!(await findTab(helper, about.tty, exec))) return "没有找到这个会话的标签页，回复没有发送。";
    return await typeInto({
      read: async () => spelled(await helper.call("read")),
      write: (keys) => helper.call("write", keys),
      shown: spelled,
    }, text, patience);
  } catch (error) {
    report(error);
    return "往终端里写字时出错，请到终端看一下。原因记在 overlay.log 里。";
  } finally {
    helper?.close();
  }
}

/** Windows cannot tell which tab has a Linux terminal, so give that terminal a title nobody else has and look for it. */
async function findTab(helper, tty, exec) {
  if (!(await helper.call("remember"))) return false;
  const mark = `winaitools-${crypto.randomUUID()}`;
  await exec("wsl.exe", ["--exec", "/bin/sh", "-c", SET_TITLE(tty), "sh", mark]);
  const end = Date.now() + MARK_PATIENCE;
  while (!(await helper.call("find", mark))) {
    if (Date.now() >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
  }
  return true;
}

/** Emoji come back from the console as replacement characters, some more and some fewer. */
const spelled = (text) => text.replace(/[\u200d\ufe0f]/g, "").replace(/[\ufffd\u{10000}-\u{10ffff}](?:\s*[\ufffd\u{10000}-\u{10ffff}])*/gu, "\ufffd");

function connectHelper() {
  const child = fork(HELPER, [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const waiting = new Map(); // id → { resolve, reject }
  let count = 0, gone = null;
  const end = (error) => {
    gone ??= error;
    for (const { reject } of waiting.values()) reject(gone);
    waiting.clear();
  };
  child.on("error", end);
  child.on("exit", () => end(failure("CONSOLE_CLOSED"))); // Windows ends it together with the console
  child.on("message", ({ id, result, code }) => {
    const { resolve, reject } = waiting.get(id) ?? {};
    waiting.delete(id);
    if (code) reject?.(failure(code)); else resolve?.(result);
  });
  const timer = setTimeout(() => { end(failure("CONSOLE_TIMEOUT")); child.kill(); }, TIMEOUT);
  return {
    call: (action, ...args) => new Promise((resolve, reject) => {
      if (gone) return reject(gone);
      const id = ++count;
      waiting.set(id, { resolve, reject });
      child.send({ id, action, args }, (error) => { if (error) end(error); });
    }),
    close() {
      clearTimeout(timer);
      child.kill();
    },
  };
}

module.exports = { canType, type };
