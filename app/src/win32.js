// The few Win32 calls Electron has no API for.
const koffi = require("koffi");

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const GetForegroundWindow = user32.func("intptr __stdcall GetForegroundWindow()");
const SetForegroundWindow = user32.func("bool __stdcall SetForegroundWindow(intptr)");
const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(intptr, _Out_ uint32*)");
const FindWindowW = user32.func("intptr __stdcall FindWindowW(str16, str16)");
const IsIconic = user32.func("bool __stdcall IsIconic(intptr)");
const ShowWindow = user32.func("bool __stdcall ShowWindow(intptr, int)");
const OpenProcess = kernel32.func("intptr __stdcall OpenProcess(uint32, bool, uint32)");
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(intptr)");
const QueryFullProcessImageNameW = kernel32.func(
  "bool __stdcall QueryFullProcessImageNameW(intptr, uint32, _Out_ uint16*, _Inout_ uint32*)");

const QUERY_LIMITED_INFORMATION = 0x1000;
const SW_RESTORE = 9;
const TERMINAL_CLASS = "CASCADIA_HOSTING_WINDOW_CLASS";

function ownerPid(window) {
  const pid = [0];
  GetWindowThreadProcessId(window, pid);
  return pid[0];
}

/** Lower-case file name of the program in front, or "" when Windows will not say. */
function foregroundExe() {
  const window = GetForegroundWindow();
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
  if (!window) return false;
  if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
  return SetForegroundWindow(window);
}

module.exports = { foregroundExe, rememberForeground, restoreForeground, focusTerminal };
