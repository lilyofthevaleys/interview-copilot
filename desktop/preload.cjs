// Lets the overlay page ask the overlay app to show its window (for example when
// you click "Open floating window" in the browser tab). Nothing else is exposed.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("copilotOverlay", {
  show: () => ipcRenderer.send("overlay:show"),
});
