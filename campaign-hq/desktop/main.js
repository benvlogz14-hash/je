// The Campaign HQ desktop app: Campaign HQ in a window of its own, with a real browser view inside it for ActBlue.
// It opens the campaign's online address when one is set (menu: Campaign HQ, Your campaign's address), else it starts the
// program that comes with it, on this computer only.
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isActBlue, isWeb, isPhone, isSignIn, homeOrigin } = require('./rules.js');

const PARTITION = 'persist:actblue';
let win = null;
let asker = null;
let server = null;
let home = null; // the origin Campaign HQ is on
let quitting = false;

const file = () => path.join(app.getPath('userData'), 'desktop.json');
const saved = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')).address || ''; } catch { return ''; } };
const save = (address) => fs.writeFileSync(file(), JSON.stringify({ address }));

// Pages see a normal browser: some sign-in pages turn away anything that names another program.
app.userAgentFallback = app.userAgentFallback.replace(/ (?:campaign-hq-desktop|Campaign HQ|CampaignHQ|Electron)\/\S+/gi, '');

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(ready).catch((e) => trouble(String((e && e.message) || e)));
}

function ready() {
  guard(session.fromPartition(PARTITION), (origin, what) => isActBlue(origin) && ['media', 'clipboard-sanitized-write', 'fullscreen'].includes(what));
  guard(session.defaultSession, (origin, what) => !!home && origin.startsWith(home) && ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(what));
  menu();
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 420, minHeight: 560, show: false, backgroundColor: '#ebf6ff', title: 'Campaign HQ', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true },
  });
  win.maximize();
  win.on('closed', () => { win = null; });
  open();
}

/** Asks for nothing the page has no use for (camera, location...). */
function guard(ses, ok) {
  ses.setPermissionRequestHandler((wc, what, done, d) => done(ok((d && (d.securityOrigin || d.requestingUrl)) || wc.getURL(), what) && !(d && d.mediaTypes && d.mediaTypes.includes('video'))));
  ses.setPermissionCheckHandler((wc, what, origin) => ok(origin || '', what));
}

async function open() {
  const online = homeOrigin(saved());
  await win.loadFile('starting.html');
  try {
    const url = online ? `${online}/` : await startServer();
    home = new URL(url).origin;
    await win.loadURL(url).catch((e) => { if (e.code !== 'ERR_ABORTED') throw e; });
  } catch (e) {
    trouble(online ? `Campaign HQ at ${online} did not open. Check that this computer is on the internet.` : String((e && e.message) || e));
  }
}

function trouble(detail) {
  if (quitting) return;
  const again = dialog.showMessageBoxSync({ type: 'warning', title: 'Campaign HQ', message: 'Campaign HQ could not open', detail, buttons: ['Try again', 'Close'], cancelId: 1 });
  if (again === 0 && win) open(); else app.quit();
}

/** Starts Campaign HQ's own small server and answers with the one-time address that signs the person in. */
function startServer() {
  stopServer();
  const name = process.platform === 'win32' ? 'campaign-hq.exe' : 'campaign-hq';
  const exe = process.env.HQ_SERVER || path.join(process.resourcesPath, 'server', name);
  return new Promise((resolve, reject) => {
    const args = ['--open', '--data', process.env.HQ_DATA_DIR || path.join(app.getPath('userData'), 'sample')];
    const p = spawn(exe, args, { env: { ...process.env, HQ_SHELL: '1', HQ_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    server = p;
    let out = '';
    const timer = setTimeout(() => reject(new Error('It took too long to start.')), 90000);
    p.stdout.on('data', (b) => {
      out = (out + b).slice(-8000);
      const m = /^HQ_ADDRESS (http:\/\/127\.0\.0\.1:\d+\/\S+)\s*$/m.exec(out);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    let err = '';
    p.stderr.on('data', (b) => { err = (err + b).slice(-2000); });
    p.on('error', (e) => { clearTimeout(timer); reject(new Error(`Its program could not start (${e.code || e.message}).`)); });
    p.on('exit', () => { clearTimeout(timer); if (server === p) server = null; reject(new Error(err.replace(/Press Enter.*/s, '').trim() || 'It stopped by itself.')); });
  });
}
function stopServer() { if (server) { const p = server; server = null; p.kill(); } }

app.on('before-quit', () => { quitting = true; session.fromPartition(PARTITION).cookies.flushStore().catch(() => {}); });
app.on('will-quit', stopServer);
app.on('window-all-closed', () => app.quit());

// ---- what may open where ----
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() === 'webview') return actblue(wc);
  // The floating window: only ActBlue, kept apart from Campaign HQ, with no way back into it.
  wc.on('will-attach-webview', (e, prefs, params) => {
    const from = wc.getURL();
    if (!home || !from.startsWith(`${home}/`) || params.partition !== PARTITION || !isActBlue(params.src)) { e.preventDefault(); return; }
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false });
  });
  const stay = (e, url) => {
    if (session.fromPartition(PARTITION) === wc.session) { if (!isWeb(url)) { e.preventDefault(); outside(url); } return; }
    if (url.startsWith('file:') || (home && url.startsWith(`${home}/`)) || isSignIn(url)) return;
    e.preventDefault();
    outside(url);
  };
  wc.on('will-navigate', stay);
  wc.setWindowOpenHandler(({ url }) => {
    if (session.fromPartition(PARTITION) === wc.session) return isWeb(url) ? { action: 'allow' } : { action: 'deny' };
    // Campaign HQ's own small windows (sticky notes, a page to print).
    if (url === 'about:blank' || url === '' || (home && url.startsWith(`${home}/`))) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { webviewTag: false } } };
    outside(url);
    return { action: 'deny' };
  });
  return undefined;
});

/** Inside the ActBlue window: links that want a new tab stay in it, small sign-in windows may open, phone links dial. */
function actblue(wc) {
  const go = (e, url) => { if (!isWeb(url)) { e.preventDefault(); outside(url); } };
  wc.on('will-navigate', go);
  wc.on('will-redirect', go);
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window' && (isWeb(url) || url === 'about:blank')) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 560, height: 720, parent: win || undefined, autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    }
    if (isWeb(url)) wc.loadURL(url).catch(() => {}); else outside(url);
    return { action: 'deny' };
  });
}

/** The computer's own browser, or its phone app for a phone number. Anything else goes nowhere. */
function outside(url) { if (isWeb(url) || isPhone(url) || /^mailto:/i.test(url)) shell.openExternal(url).catch(() => {}); }

// ---- the menu and the address ----
function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Campaign HQ', submenu: [
      { label: 'Home', click: () => win && home && win.loadURL(`${home}/`).catch(() => {}) },
      { label: 'Load again', accelerator: 'CmdOrCtrl+R', click: () => win && win.reload() },
      { type: 'separator' },
      { label: "Your campaign's address...", click: ask },
      { label: 'Sign out of ActBlue on this computer', click: forget },
      { type: 'separator' },
      { role: 'quit', label: 'Close Campaign HQ' },
    ] },
    { role: 'editMenu' },
    { label: 'Text size', submenu: [{ role: 'zoomIn', label: 'Bigger' }, { role: 'zoomOut', label: 'Smaller' }, { role: 'resetZoom', label: 'Normal' }] },
  ]));
}
async function forget() {
  await session.fromPartition(PARTITION).clearStorageData();
  if (win) dialog.showMessageBox(win, { message: 'ActBlue is signed out on this computer.', buttons: ['OK'] });
}
function ask() {
  if (asker) { asker.focus(); return; }
  asker = new BrowserWindow({ parent: win, modal: true, width: 560, height: 360, resizable: false, minimizable: false, autoHideMenuBar: true, title: "Your campaign's address",
    webPreferences: { preload: path.join(__dirname, 'address-preload.js'), contextIsolation: true, sandbox: true } });
  asker.removeMenu();
  asker.loadFile('address.html');
  asker.on('closed', () => { asker = null; });
}
const mine = (e) => asker && e.sender === asker.webContents;
ipcMain.handle('address:get', (e) => (mine(e) ? saved() : ''));
ipcMain.handle('address:set', (e, v) => {
  if (!mine(e)) return '';
  const text = String(v || '').trim();
  const origin = text ? homeOrigin(text) : '';
  if (origin === null) return 'That does not look like a web address. It starts with https://';
  save(origin);
  setTimeout(() => { if (asker) asker.close(); if (origin) stopServer(); open(); }, 50);
  return '';
});
