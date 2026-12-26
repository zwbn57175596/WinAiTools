const { execFile } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { ideOf } = require("./ide");
const { canType, type } = require("./iterm");
const { frontmost, clickWithoutActivating, showsFullScreen } = require("./objc");

const TIMEOUT = 60_000; // the first time macOS asks the user whether we may control the terminal
const NOT_ALLOWED = /-1743/;
const TERMINALS = new Set(["com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.Warp-Stable",
  "com.github.wez.wezterm", "net.kovidgoyal.kitty", "org.alacritty"]);

// Both can tell which tab has a terminal device. Everything else is only brought to the front.
const SELECT_TAB = {
  "com.apple.Terminal": (device) => `
    tell application id "com.apple.Terminal"
      repeat with w in windows
        try
          repeat with t in tabs of w
            if tty of t is "${device}" then
              set selected of t to true
              set miniaturized of w to false
              set index of w to 1
              return "found"
            end if
          end repeat
        end try
      end repeat
    end tell`,
  "com.googlecode.iterm2": (device) => `
    tell application id "com.googlecode.iterm2"
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            if tty of s is "${device}" then
              tell w to select
              tell t to select
              tell s to select
              return "found"
            end if
          end repeat
        end repeat
      end repeat
    end tell`,
};

const run = (file, args) => promisify(execFile)(file, args, { timeout: TIMEOUT });
const open = (...args) => run("/usr/bin/open", ["-b", ...args]);

const FRONT_TAB = {
  "com.apple.Terminal": 'tell application id "com.apple.Terminal" to tty of selected tab of front window',
  "com.googlecode.iterm2": 'tell application id "com.googlecode.iterm2" to tty of current session of current window',
};
const FRESH_FOR = 1000;
const PATIENCE = 1000; // the terminal answers much faster, unless macOS is asking the user for permission
const LEAVE_ALONE = 60_000; // after a failure
let front = { app: "", device: "", until: 0 }; // device "": the terminal does not tell
let askedAt = null;

/** Whether the user is looking at where a session runs. null: not known yet, ask again soon. */
function inFront(about) {
  const { id } = frontmost();
  if (!about?.app) return !ideOf(about) && TERMINALS.has(id);
  if (id !== about.app) return false;
  if (ideOf(about) || !FRONT_TAB[id] || !isTerminalNumber(about.tty)) return true;
  if (front.app !== id || Date.now() >= front.until) {
    if (askedAt === null) askForTab(id);
    return Date.now() - askedAt < PATIENCE ? null : true;
  }
  return !front.device || front.device === deviceOf(about.tty);
}

async function askForTab(app) {
  askedAt = Date.now();
  try {
    const device = (await run("/usr/bin/osascript", ["-e", FRONT_TAB[app]])).stdout.trim();
    front = { app, device, until: Date.now() + FRESH_FOR };
  } catch {
    front = { app, device: "", until: Date.now() + LEAVE_ALONE };
  }
  askedAt = null;
}

const isTerminalNumber = (tty) => Number.isInteger(tty) && tty >= 0;
const deviceOf = (tty) => `/dev/ttys${String(tty).padStart(3, "0")}`;

/** Resolves to what went wrong, for the user to read, or "". `report` takes an error or its code. */
async function jump(about, report) {
  if (!about?.app) return "不知道这个会话在哪个程序里，请自己切换过去。";
  const { app, tty, cwd } = about;
  let problem = "";
  if (!ideOf(about) && SELECT_TAB[app]) problem = await selectTab(app, tty, report);
  try {
    // An IDE shows the window that has the folder open.
    await (ideOf(about) && cwd ? open(app, cwd) : open(app));
  } catch (error) {
    report(error);
    return "没能把会话所在的程序调到前面，原因记在 overlay.log 里。";
  }
  return problem;
}

async function selectTab(app, tty, report) {
  if (!isTerminalNumber(tty)) return "不知道这个会话在哪个标签页，请在终端里自己切换。";
  try {
    const { stdout } = await run("/usr/bin/osascript", ["-e", SELECT_TAB[app](deviceOf(tty))]);
    if (stdout.trim() === "found") return "";
    report("TAB_NOT_FOUND");
    return "没有找到这个会话的标签页。";
  } catch (error) {
    report(error);
    return NOT_ALLOWED.test(error.stderr ?? "")
      ? "macOS 不允许浮窗切换标签页。请在“系统设置 › 隐私与安全性 › 自动化”里允许它控制终端。"
      : "切换标签页时出错，原因记在 overlay.log 里。";
  }
}

let remembered = "";

function rememberForeground() {
  remembered = frontmost().id;
}

/** Hands the keyboard back, unless the user has already moved on to another program. */
function restoreForeground(window) {
  const { id, pid } = frontmost();
  const ours = pid === process.pid;
  if (remembered && (ours || id === remembered)) {
    // A panel keeps the keyboard while another program stays in front, until it is taken off the screen for a moment.
    window.blur();
    window.moveTop();
    if (ours) open(remembered).catch(() => {});
  }
  remembered = "";
  window.setFocusable(false);
}

module.exports = {
  folder: () => path.join(os.homedir(), "Library", "Application Support", "WinAiTools"),
  where: "",
  prepareApp: (app) => app.setActivationPolicy("accessory"), // no Dock icon
  // A panel can take the keyboard without becoming the program in front. Without enableLargerThanScreen macOS pushes
  // the window down to where the menu bar ends, even while a full-screen program hides that.
  windowOptions: { type: "panel", enableLargerThanScreen: true },
  prepareWindow(window) {
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    clickWithoutActivating(window);
  },
  display: (screen) => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), // where the user works
  // Below the menu bar. A full-screen program hides that; a built-in display may have a notch there instead.
  top: ({ id, internal, bounds, workArea }) => !internal && showsFullScreen(id) ? bounds.y : workArea.y,
  inFront, jump, canType, type, rememberForeground, restoreForeground,
};
