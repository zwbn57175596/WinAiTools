const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlay", {
  onView: (callback) => ipcRenderer.on("view", (_event, view) => callback(view)),
  onChime: (callback) => ipcRenderer.on("chime", () => callback()),
  answer: (id, action, extra) => ipcRenderer.invoke("answer", id, action, extra),
  dismiss: (session) => ipcRenderer.invoke("dismiss", session),
  jump: (session) => ipcRenderer.invoke("jump", session),
  setInteractive: (value) => ipcRenderer.invoke("setInteractive", value),
  setTyping: (value) => ipcRenderer.invoke("setTyping", value),
});
