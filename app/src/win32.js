// The few Win32 calls Electron has no API for.
const koffi = require("koffi");
const { pick } = require("./ide");

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const GetForegroundWindow = user32.func("intptr __stdcall GetForegroundWindow()");
const SetForegroundWindow = user32.func("bool __stdcall SetForegroundWindow(intptr)");
const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(intptr, _Out_ uint32*)");
const FindWindowW = user32.func("intptr __stdcall FindWindowW(str16, str16)");
const FindWindowExW = user32.func("intptr __stdcall FindWindowExW(intptr, intptr, str16, str16)");
const GetWindowTextW = user32.func("int __stdcall GetWindowTextW(intptr, _Out_ uint16*, int)");
const IsWindowVisible = user32.func("bool __stdcall IsWindowVisible(intptr)");
const IsIconic = user32.func("bool __stdcall IsIconic(intptr)");
const ShowWindow = user32.func("bool __stdcall ShowWindow(intptr, int)");
const OpenProcess = kernel32.func("intptr __stdcall OpenProcess(uint32, bool, uint32)");
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(intptr)");
const QueryFullProcessImageNameW = kernel32.func(
  "bool __stdcall QueryFullProcessImageNameW(intptr, uint32, _Out_ uint16*, _Inout_ uint32*)");

const QUERY_LIMITED_INFORMATION = 0x1000;
const SW_RESTORE = 9;
const TERMINAL_CLASS = "CASCADIA_HOSTING_WINDOW_CLASS";
const IDE_CLASS = "Chrome_WidgetWin_1"; // shared by everything built on Electron
const IDE_EXE = "antigravity ide.exe";

function ownerPid(window) {
  const pid = [0];
  GetWindowThreadProcessId(window, pid);
  return pid[0];
}

/** Lower-case file name of the program in front, or "" when Windows will not say. */
function foregroundExe() {
  return exeOf(GetForegroundWindow());
}

function exeOf(window) {
  if (!window) return "";
  const process = OpenProcess(QUERY_LIMITED_INFORMATION, false, ownerPid(window));
  if (!process) return "";
  const buffer = new Uint16Array(1024);
  const length = [buffer.length];
  const ok = QueryFullProcessImageNameW(process, 0, buffer, length);
  CloseHandle(process);
  return ok ? String.fromCharCode(...buffer.subarray(0, length[0])).split("\\").at(-1).toLowerCase() : "";
}

let remembered = 0;

function rememberForeground() {
  remembered = GetForegroundWindow();
}

/** Hands the keyboard back, unless the user has already moved on to another window. */
function restoreForeground() {
  if (remembered && ownerPid(GetForegroundWindow()) === process.pid) SetForegroundWindow(remembered);
  remembered = 0;
}

/** Brings a Windows Terminal window to the front: the given one, or the one used last. */
function focusTerminal(window = FindWindowW(TERMINAL_CLASS, null)) {
  return Boolean(window) && bringToFront(window);
}

function bringToFront(window) {
  if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
  return SetForegroundWindow(window);
}

/** Brings the IDE window that has this folder open to the front, or any other. null: there is none. */
function focusIde(folder) {
  const windows = [];
  for (let window = 0; (window = FindWindowExW(0, window, IDE_CLASS, null));) {
    if (!IsWindowVisible(window)) continue;
    const buffer = new Uint16Array(512);
    const title = String.fromCharCode(...buffer.subarray(0, GetWindowTextW(window, buffer, buffer.length)));
    if (title && exeOf(window) === IDE_EXE) windows.push({ window, title });
  }
  const window = pick(windows, folder);
  return window ? bringToFront(window) : null;
}

module.exports = { foregroundExe, rememberForeground, restoreForeground, focusTerminal, focusIde };
