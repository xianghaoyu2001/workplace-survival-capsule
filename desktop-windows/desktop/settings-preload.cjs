const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("macstSettings", {
  read: () => ipcRenderer.invoke("macst-settings:read"),
  copyAdmin: () => ipcRenderer.invoke("macst-settings:copy-admin"),
  save: (draft) => ipcRenderer.invoke("macst-settings:save", draft),
  restart: () => ipcRenderer.invoke("macst-settings:restart"),
});
