/**
 * Everything that differs between Windows and macOS. Both files export the same names:
 * folder, where, prepareApp, windowOptions, prepareWindow, top, inFront, jump, rememberForeground, restoreForeground.
 * `about` says where a session runs: { source, app, tty, cwd, folder }.
 */
module.exports = process.platform === "darwin" ? require("./mac") : require("./windows");
