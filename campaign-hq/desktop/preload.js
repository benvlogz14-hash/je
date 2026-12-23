'use strict';
// Tells Campaign HQ's own page that it runs in the desktop app, so Call time opens in the floating window. Nothing else
// is handed over.
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('campaignHQ', { desktop: true });
