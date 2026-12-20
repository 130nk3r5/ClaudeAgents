const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('agentWatch', {
  onSnapshot: (cb) => ipcRenderer.on('snapshot', (_e, data) => cb(data)),
  onWindowState: (cb) => ipcRenderer.on('win:state', (_e, data) => cb(data)),
  minimize: () => ipcRenderer.invoke('win:minimize'),
  maximize: () => ipcRenderer.invoke('win:maximize'),
  close: () => ipcRenderer.invoke('win:close'),
  copy: (text) => ipcRenderer.invoke('copy', text),
  openFolder: (dir) => ipcRenderer.invoke('openFolder', dir),
  refresh: () => ipcRenderer.invoke('refresh'),
});
