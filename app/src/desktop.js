/**
 * Everything that differs between Windows and macOS. Both files export the same names:
 * folder, where, prepareApp, windowOptions, prepareWindow, display, top, inFront, jump, rememberForeground, restoreForeground.
 * `about` says where a session runs: { source, app, tty, cwd, folder }.
 * inFront answers true, false or null: not known yet, ask again on the next tick.
 */
module.exports = process.platform === "darwin" ? require("./mac") : require("./windows");
