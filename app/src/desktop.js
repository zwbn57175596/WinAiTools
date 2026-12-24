/**
 * Everything that differs between Windows and macOS. Both files export the same names:
 * folder, where, prepareApp, windowOptions, prepareWindow, display, top, inFront, jump, canType, rememberForeground, restoreForeground; and type, needed only where canType can be true.
 * `about` says where a session runs: { source, app, tty, cwd, folder }.
 * canType tells whether a reply can be typed into the session's terminal, so that it counts as said by the user.
 * inFront answers true, false or null: not known yet, ask again on the next tick.
 */
module.exports = process.platform === "darwin" ? require("./mac") : require("./windows");
