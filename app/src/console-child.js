// Runs as a process of its own, started by wt.js: Windows ends every program that is attached to a console when that
// console closes, so the overlay itself must stay away from the consoles of the terminal's tabs.
const koffi = require("koffi");

const kernel32 = koffi.load("kernel32.dll");
const ProcessEntry = koffi.struct("PROCESSENTRY32W", {
  dwSize: "uint32", cntUsage: "uint32", th32ProcessID: "uint32", th32DefaultHeapID: "uintptr", th32ModuleID: "uint32",
  cntThreads: "uint32", th32ParentProcessID: "uint32", pcPriClassBase: "int32", dwFlags: "uint32",
  szExeFile: koffi.array("char16", 260, "String") });
const ScreenInfo = koffi.struct("CONSOLE_SCREEN_BUFFER_INFO", {
  width: "int16", height: "int16", cursorX: "int16", cursorY: "int16", attributes: "uint16",
  left: "int16", top: "int16", right: "int16", bottom: "int16", maxWidth: "int16", maxHeight: "int16" });
const KeyInput = koffi.struct("KEY_INPUT_RECORD", {
  type: "uint16", padding: "uint16", down: "int32", repeat: "uint16", key: "uint16", scan: "uint16", char: "uint16", state: "uint32" });

const CreateToolhelp32Snapshot = kernel32.func("intptr __stdcall CreateToolhelp32Snapshot(uint32, uint32)");
const Process32FirstW = kernel32.func("bool __stdcall Process32FirstW(intptr, _Inout_ PROCESSENTRY32W*)");
const Process32NextW = kernel32.func("bool __stdcall Process32NextW(intptr, _Inout_ PROCESSENTRY32W*)");
const CloseHandle = kernel32.func("bool __stdcall CloseHandle(intptr)");
const GetLastError = kernel32.func("uint32 __stdcall GetLastError()");
const AttachConsole = kernel32.func("bool __stdcall AttachConsole(uint32)");
const FreeConsole = kernel32.func("bool __stdcall FreeConsole()");
const GetConsoleTitleW = kernel32.func("uint32 __stdcall GetConsoleTitleW(_Out_ uint16*, uint32)");
const SetConsoleTitleW = kernel32.func("bool __stdcall SetConsoleTitleW(str16)");
const CreateFileW = kernel32.func("intptr __stdcall CreateFileW(str16, uint32, uint32, intptr, uint32, uint32, intptr)");
const GetConsoleScreenBufferInfo = kernel32.func("bool __stdcall GetConsoleScreenBufferInfo(intptr, _Out_ CONSOLE_SCREEN_BUFFER_INFO*)");
const ReadConsoleOutputCharacterW = kernel32.func("bool __stdcall ReadConsoleOutputCharacterW(intptr, _Out_ uint16*, uint32, uint32, _Out_ uint32*)");
const WriteConsoleInputW = kernel32.func("bool __stdcall WriteConsoleInputW(intptr, const KEY_INPUT_RECORD*, uint32, _Out_ uint32*)");

const PROCESSES = 2; // TH32CS_SNAPPROCESS
const READ_WRITE = 0xc0000000, SHARE = 3, OPEN_EXISTING = 3;
const KEY_EVENT = 1;
const TITLE_LIMIT = 1024;

let titles = new Map(); // process → the title of its console before we marked one of them

/** The program that Windows Terminal started in each of its tabs, where that is WSL. */
function tabs() {
  const all = new Map();
  const snapshot = CreateToolhelp32Snapshot(PROCESSES, 0);
  try {
    const entry = { dwSize: koffi.sizeof(ProcessEntry), szExeFile: "" };
    for (let ok = Process32FirstW(snapshot, entry); ok; ok = Process32NextW(snapshot, entry)) {
      all.set(entry.th32ProcessID, { name: entry.szExeFile.toLowerCase(), parent: entry.th32ParentProcessID });
    }
  } finally {
    CloseHandle(snapshot);
  }
  return [...all].filter(([, { name, parent }]) => name === "wsl.exe" && all.get(parent)?.name === "windowsterminal.exe").map(([pid]) => pid);
}

function attach(pid) {
  FreeConsole();
  return AttachConsole(pid);
}

function title() {
  const buffer = new Uint16Array(TITLE_LIMIT);
  return String.fromCharCode(...buffer.subarray(0, Math.min(GetConsoleTitleW(buffer, TITLE_LIMIT), TITLE_LIMIT)));
}

function withFile(name, use) {
  const file = CreateFileW(name, READ_WRITE, SHARE, 0, OPEN_EXISTING, 0, 0);
  if (file === -1) throw failure("CreateFile");
  try {
    return use(file);
  } finally {
    CloseHandle(file);
  }
}

const failure = (what) => Object.assign(new Error(), { code: `${what}_${GetLastError()}` });

const actions = {
  /** Remembers what every tab is called, before the caller gives one of them the title it then looks for. */
  remember() {
    titles = new Map(tabs().map((pid) => [pid, attach(pid) ? title() : null]).filter(([, name]) => name !== null));
    FreeConsole();
    return titles.size;
  },
  /** Stays attached to the tab with this title and gives it its old title back. */
  find(mark) {
    for (const [pid, before] of titles) {
      if (!attach(pid) || title() !== mark) continue;
      SetConsoleTitleW(before);
      return true;
    }
    FreeConsole();
    return false;
  },
  read: () => withFile("CONOUT$", (screen) => {
    const info = {};
    if (!GetConsoleScreenBufferInfo(screen, info)) throw failure("GetConsoleScreenBufferInfo");
    const lines = [];
    const width = info.right - info.left + 1, buffer = new Uint16Array(width);
    for (let y = info.top; y <= info.bottom; y++) {
      const count = [0];
      const start = (y << 16 | info.left) >>> 0; // a COORD
      if (!ReadConsoleOutputCharacterW(screen, buffer, width, start, count)) throw failure("ReadConsoleOutputCharacter");
      lines.push(String.fromCharCode(...buffer.subarray(0, count[0])));
    }
    return lines.join("\n");
  }),
  write: (keys) => withFile("CONIN$", (input) => {
    const records = [...Array(keys.length).keys()].flatMap((i) => [1, 0].map((down) => (
      { type: KEY_EVENT, padding: 0, down, repeat: 1, key: 0, scan: 0, char: keys.charCodeAt(i), state: 0 })));
    const written = [0];
    if (!WriteConsoleInputW(input, records, records.length, written)) throw failure("WriteConsoleInput");
    if (written[0] !== records.length) throw Object.assign(new Error(), { code: "WriteConsoleInput_SHORT" });
  }),
};

process.on("message", ({ id, action, args }) => {
  try {
    process.send({ id, result: actions[action](...args) });
  } catch (error) {
    process.send({ id, code: error.code ?? error.name });
  }
});
