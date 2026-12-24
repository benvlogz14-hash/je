'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('address', {
  get: () => ipcRenderer.invoke('address:get'),
  local: () => ipcRenderer.invoke('address:local'),
  set: (v) => ipcRenderer.invoke('address:set', v),
});
