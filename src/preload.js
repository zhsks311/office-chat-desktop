'use strict';
/** 렌더러에 노출하는 최소 IPC API. Node 접근은 열지 않는다. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('officeChat', {
  getState: () => ipcRenderer.invoke('state:get'),
  sendMessage: (text) => ipcRenderer.invoke('message:send', text),
  reset: () => ipcRenderer.invoke('state:reset'),
  onStateChanged: (callback) => {
    ipcRenderer.on('state:changed', (_event, state) => callback(state));
  },
});
