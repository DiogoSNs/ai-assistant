/** Preload isolado do worker oculto de wake-word offline (Vosk PT-BR). */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kikiWakeBridge", {
  sendStatus: (status, detail) =>
    ipcRenderer.send("wakeworker:status", { status, detail }),
  sendWakeDetected: (keyword) =>
    ipcRenderer.send("wakeworker:wake-detected", { keyword }),
  sendInterruptDetected: (keyword) =>
    ipcRenderer.send("wakeworker:interrupt-detected", { keyword }),
  onModeChange: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("wakeworker:set-mode", handler);
    return () => ipcRenderer.removeListener("wakeworker:set-mode", handler);
  },
});
