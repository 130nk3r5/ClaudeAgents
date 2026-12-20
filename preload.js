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
  onLive: (cb) => ipcRenderer.on('live', (_e, data) => cb(data)),
  chat: {
    get: (id) => ipcRenderer.invoke('chat:get', id),
    start: (opts) => ipcRenderer.invoke('session:start', opts),
    send: (opts) => ipcRenderer.invoke('session:send', opts),
    fork: (opts) => ipcRenderer.invoke('session:fork', opts),
    respond: (id, requestId, decision) => ipcRenderer.invoke('session:respond', id, requestId, decision),
    interrupt: (id) => ipcRenderer.invoke('session:interrupt', id),
    setMode: (id, mode) => ipcRenderer.invoke('session:mode', id, mode),
    disconnect: (id) => ipcRenderer.invoke('session:disconnect', id),
    remove: (ids, opts) => ipcRenderer.invoke('session:delete', ids, opts),
  },
  team: {
    list: () => ipcRenderer.invoke('team:list'),
    save: (role, original) => ipcRenderer.invoke('team:save', role, original),
    remove: (name) => ipcRenderer.invoke('team:remove', name),
    reset: () => ipcRenderer.invoke('team:reset'),
    launch: (opts) => ipcRenderer.invoke('team:launch', opts),
    pickFolder: () => ipcRenderer.invoke('team:pickFolder'),
  },
});
