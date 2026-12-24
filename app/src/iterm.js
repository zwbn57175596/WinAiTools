// Types a reply into the iTerm2 tab of a session, so that the agent gets it from its user. What a hook passes on is
// marked as not coming from the user, and then "yes, go ahead" counts for nothing.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const ITERM = "com.googlecode.iterm2";
const AGENTS = new Set(["claude", "agy", "node"]);
const TIMEOUT = 60_000; // the first time macOS asks the user whether we may control iTerm2
const PATIENCE = 2000; // the agent draws the text a moment after it got it
const LOOK_EVERY = 100;
const RULE = /^─{4,}.*─{2,}$/;
const BELOW = 6; // lines that an agent shows under its input box
const FOLDED = /\[Pastedtext#\d+(\+\d+lines)?\]$/; // how Claude Code shows a long paste, without the blanks
const NOT_AT_PROMPT = "终端现在没有停在输入框，回复没有发送。请跳到终端看一下。";
const DRAFT = "终端的输入框里有没发出的字，回复没有发送。请到终端处理。";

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
const pause = () => new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
const compact = (text) => text.replace(/\s/g, "");

function canType(about) {
  return about?.app === ITERM && about.source !== "IDE" && Number.isInteger(about.tty) && about.tty >= 0;
}

/** Resolves to why the reply was not sent, for the user to read, or "". `report` takes an error. */
async function type(about, text, report, patience = PATIENCE) {
  const name = `ttys${String(about.tty).padStart(3, "0")}`, device = `/dev/${name}`;
  const words = printable(text), wanted = compact(words);
  const box = async () => inputBox(await tab(device));
  const waitFor = async (test) => {
    const end = Date.now() + patience;
    let seen;
    while (!test(seen = await box()) && Date.now() < end) await pause();
    return seen;
  };
  const arrived = (seen) => seen !== null && (seen === wanted || FOLDED.test(seen) && seen.replace(FOLDED, "") === "");
  try {
    if (!(await agentInFront(name))) return "这个会话不在它那个终端的前台，回复没有发送。";
    const before = await box();
    if (before === null) return NOT_AT_PROMPT;
    await tab(device, `\x1b[200~${words}\x1b[201~`); // pasted, so that no menu takes it for a choice
    // Only what stands in the input box may be sent: elsewhere Enter could choose something for the user.
    const seen = await waitFor((now) => arrived(now) || endsWithReply(now, before, wanted));
    if (!arrived(seen)) {
      if (!endsWithReply(seen, before, wanted)) return NOT_AT_PROMPT;
      await tab(device, "\x7f".repeat(FOLDED.test(seen) ? 1 : [...new Intl.Segmenter().segment(words)].length));
      return DRAFT;
    }
    await tab(device, "\r");
    if (arrived(await waitFor((now) => !arrived(now)))) return "回复已经写进终端的输入框，但没有发出去，请到终端按回车。";
    return "";
  } catch (error) {
    report(error);
    const { stderr = "" } = error;
    if (stderr.includes("(1000)")) return "没有找到这个会话的标签页，回复没有发送。";
    if (stderr.includes("-1743")) return "macOS 不允许浮窗往终端里写字。请在“系统设置 › 隐私与安全性 › 自动化”里允许它控制 iTerm。";
    return "往终端里写字时出错，请到终端看一下。原因记在 overlay.log 里。";
  }
}

/** Whether the reply stands behind words that the user had written before. */
const endsWithReply = (now, before, wanted) => now !== null && now !== before && now.startsWith(before)
  && (now === before + wanted || FOLDED.test(now.slice(before.length)));

/** What stands in the input box of Claude Code or agy, without blanks. null if there is none, as in a menu. */
function inputBox(screen) {
  const lines = screen.split("\n").map((line) => line.trim()).filter(Boolean);
  const bottom = lines.findLastIndex((line) => RULE.test(line));
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((line) => RULE.test(line));
  if (top < 0 || lines.length - 1 - bottom > BELOW || !/^[❯>]/.test(lines[top + 1])) return null;
  return compact(lines.slice(top + 1, bottom).join("")).slice(1);
}

async function agentInFront(name) {
  const processes = await run("/bin/ps", ["-t", name, "-o", "stat=,comm="]);
  return processes.split("\n").some((line) => {
    const [, state, program] = /^\s*(\S+)\s+(.*?)\s*$/.exec(line) ?? [];
    return state?.includes("+") && AGENTS.has(program.split("/").at(-1));
  });
}

/** Without anything that a terminal would take for a key. */
const printable = (text) => text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

module.exports = { canType, type };
