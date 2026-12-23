// The one macOS call Electron has no API for.
const koffi = require("koffi");

const lib = koffi.load("/usr/lib/libobjc.A.dylib"); // AppKit itself is already loaded by Electron
const getClass = lib.func("objc_getClass", "void *", ["str"]);
const selector = lib.func("sel_registerName", "void *", ["str"]);
const send = lib.func("objc_msgSend", "void *", ["void *", "void *"]);
const sendForText = lib.func("objc_msgSend", "str", ["void *", "void *"]);
const sendForInt = lib.func("objc_msgSend", "int", ["void *", "void *"]);

/** The program in front: its identifier, such as "com.apple.Terminal" or "", and its pid. */
function frontmost() {
  const workspace = send(getClass("NSWorkspace"), selector("sharedWorkspace"));
  const app = send(workspace, selector("frontmostApplication"));
  if (!app) return { id: "", pid: 0 };
  const id = send(app, selector("bundleIdentifier"));
  return { id: (id && sendForText(id, selector("UTF8String"))) || "", pid: sendForInt(app, selector("processIdentifier")) };
}

module.exports = { frontmost };
