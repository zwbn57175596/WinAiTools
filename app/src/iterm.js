// Types a reply into the iTerm2 tab of a session; see typing.js.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { typeInto, agentInFront, isKnown, NOT_IN_FRONT } = require("./typing");

const ITERM = "com.googlecode.iterm2";
const TIMEOUT = 60_000; // the first time macOS asks the user whether we may control iTerm2

// Reads the screen of a tab, or writes to it if there is a second argument.
const SCRIPT = `
on run argv
  tell application id "${ITERM}"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is (item 1 of argv) then
            if (count of argv) is 1 then return contents of s
            tell s to write text (item 2 of argv) newline no
            return ""
          end if
        end repeat
      end repeat
    end repeat
  end tell
  error "no such tab" number 1000
end run`;

const run = async (file, args) => (await promisify(execFile)(file, args, { timeout: TIMEOUT })).stdout;
const tab = (...args) => run("/usr/bin/osascript", ["-e", SCRIPT, ...args]);

function canType(about) {
  return about?.app === ITERM && isKnown(about) && Number.isInteger(about.tty) && about.tty >= 0;
}

/** Resolves to why the reply was not sent, for the user to read, or "". `report` takes an error. */
async function type(about, text, report, patience) {
  const name = `ttys${String(about.tty).padStart(3, "0")}`, device = `/dev/${name}`;
  try {
    if (!agentInFront(await run("/bin/ps", ["-t", name, "-o", "stat=,comm="]))) return NOT_IN_FRONT;
    return await typeInto({ read: () => tab(device), write: (keys) => tab(device, keys) }, text, patience);
  } catch (error) {
    report(error);
    const { stderr = "" } = error;
    if (stderr.includes("(1000)")) return "没有找到这个会话的标签页，回复没有发送。";
    if (stderr.includes("-1743")) return "macOS 不允许浮窗往终端里写字。请在“系统设置 › 隐私与安全性 › 自动化”里允许它控制 iTerm。";
    return "往终端里写字时出错，请到终端看一下。原因记在 overlay.log 里。";
  }
}

module.exports = { canType, type };
