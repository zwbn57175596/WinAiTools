// The macOS calls Electron has no API for.
const koffi = require("koffi");

const lib = koffi.load("/usr/lib/libobjc.A.dylib"); // AppKit itself is already loaded by Electron
const getClass = lib.func("objc_getClass", "void *", ["str"]);
const selector = lib.func("sel_registerName", "void *", ["str"]);
const send = lib.func("objc_msgSend", "void *", ["void *", "void *"]);
const sendForText = lib.func("objc_msgSend", "str", ["void *", "void *"]);
const sendWithSelector = lib.func("objc_msgSend", "bool", ["void *", "void *", "void *"]);
const sendBool = lib.func("objc_msgSend", "void", ["void *", "void *", "bool"]);
const sendForInt = lib.func("objc_msgSend", "int", ["void *", "void *"]);

/** The program in front: its identifier, such as "com.apple.Terminal" or "", and its pid. */
function frontmost() {
  const workspace = send(getClass("NSWorkspace"), selector("sharedWorkspace"));
  const app = send(workspace, selector("frontmostApplication"));
  if (!app) return { id: "", pid: 0 };
  const id = send(app, selector("bundleIdentifier"));
  return { id: (id && sendForText(id, selector("UTF8String"))) || "", pid: sendForInt(app, selector("processIdentifier")) };
}

/**
 * Clicks on the window leave the program the user works in in front. Electron's panels have the style for that, but
 * macOS only honours it if it is there from the start, which Electron 45 does not manage. The method is private, so it
 * may be gone one day; then a click takes the keyboard, and nothing else changes.
 */
function clickWithoutActivating(window) {
  const native = send(koffi.decode(window.getNativeWindowHandle(), "void *"), selector("window"));
  const method = selector("_setPreventsActivation:");
  if (native && sendWithSelector(native, selector("respondsToSelector:"), method)) sendBool(native, method, true);
}

module.exports = { frontmost, clickWithoutActivating };
