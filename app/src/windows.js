const path = require("node:path");
const { selectTab } = require("./tabs");
const win32 = require("./win32");

const TERMINAL = "windowsterminal.exe";
const HOMES = { IDE: "antigravity ide.exe" }; // where sessions of a source run, unless in the terminal

/** Whether the user is looking at the program that a session runs in. */
function inFront(about) {
  return win32.foregroundExe() === (HOMES[about?.source] ?? TERMINAL);
}

/** Resolves to what went wrong, for the user to read, or "". `report` takes an error or its code. */
async function jump(about, report) {
  if (about?.source === "IDE") return jumpToIde(about.folder, report);
  const shown = win32.focusTerminal(); // at once; finding the tab takes a moment
  if (!shown) report("TERMINAL_NOT_IN_FRONT");
  const tty = about?.tty ?? null;
  if (tty === null) return "不知道这个会话在哪个标签页，请在终端里自己切换。";
  try {
    const window = await selectTab(tty);
    if (!window) {
      report("TAB_NOT_FOUND");
      return "没有找到这个会话的标签页。";
    }
    if (inFront(about)) win32.focusTerminal(window); // unless the user has moved on meanwhile
    return shown ? "" : "标签页已切好，但 Windows 没让终端显示到前面，请手动切过去。";
  } catch (error) {
    report(error);
    return "切换标签页时出错，原因记在 overlay.log 里。";
  }
}

function jumpToIde(folder, report) {
  const shown = win32.focusIde(folder);
  if (shown) return "";
  report(shown === null ? "IDE_NOT_FOUND" : "IDE_NOT_IN_FRONT");
  return shown === null ? "没有找到 Antigravity IDE 的窗口。" : "Windows 没让 IDE 显示到前面，请手动切过去。";
}

module.exports = {
  folder: () => path.join(process.env.LOCALAPPDATA, "WinAiTools"),
  where: "WSL 里的 ",
  prepareApp() {},
  windowOptions: {},
  prepareWindow() {},
  display: (screen) => screen.getPrimaryDisplay(),
  top: ({ bounds }) => bounds.y,
  inFront, jump,
  canType: () => false, // Windows Terminal lets nobody type into a tab that is not in front
  rememberForeground: win32.rememberForeground,
  restoreForeground: win32.restoreForeground,
};
