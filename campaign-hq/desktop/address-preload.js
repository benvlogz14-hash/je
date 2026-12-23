'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('address', {
  get: () => ipcRenderer.invoke('address:get'),
  set: (v) => ipcRenderer.invoke('address:set', v),
});
