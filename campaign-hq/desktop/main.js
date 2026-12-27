// The Campaign HQ desktop app: Campaign HQ in a window of its own, with a real browser view inside it for ActBlue.
// It opens the campaign's online address when one is set (menu: Campaign HQ, Your campaign's address), else it starts the
// program that comes with it, on this computer only.
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, net, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isActBlue, isWeb, isPhone, isSignIn, homeOrigin } = require('./rules.js');

const update = require('./update.js');

// The demo: a separate program with a folder of its own, filled with the made-up sample campaign. It never touches the
// real one on the same computer and does not update itself.
const DEMO = !!require('./package.json').demo || process.env.HQ_SHELL_DEMO === '1';
const NAME = DEMO ? 'Campaign HQ Demo' : 'Campaign HQ';
if (DEMO && !app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'campaign-hq-demo'));
const dataDir = () => process.env.HQ_DATA_DIR || path.join(app.getPath('userData'), 'sample');

const PARTITION = 'persist:actblue';
let win = null;
let asker = null;
let server = null; // the small server this app started: { p, up, ready, answer, fail }
let closing = null; // the one before it, while it finishes
let borrowed = false; // using a copy that was already running, which this app did not start
let home = null; // the origin Campaign HQ is on
let quitting = false;
let reopen = false; // opened again while it was still closing
let turn = 0; // each open() replaces the one before
let lost = false; // the page in the window was loaded while Campaign HQ was not running
let byHand = false; // they asked for the email and password page themselves
const falls = []; // when the server stopped by itself lately

// How long opening may take before the window says so, and before it offers to begin again (tests make these short).
const [SLOW, STUCK] = (process.env.HQ_DESK_WAITS || '15000,300000').split(',').map(Number);

const file = () => path.join(app.getPath('userData'), 'desktop.json');
const saved = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')).address || ''; } catch { return ''; } };
// Written beside the old one and then swapped, so a power cut never leaves half a file.
const save = (address) => { fs.writeFileSync(`${file()}.new`, JSON.stringify({ address })); fs.renameSync(`${file()}.new`, file()); };

// Pages see a normal browser: some sign-in pages turn away anything that names another program.
app.userAgentFallback = app.userAgentFallback.replace(/ (?:campaign-hq-desktop|Campaign HQ|CampaignHQ|Electron)\/\S+/gi, '');

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', again);
  app.whenReady().then(ready).catch((e) => { dialog.showErrorBox('Campaign HQ could not open', String((e && e.message) || e)); app.exit(1); });
}

function ready() {
  guard(session.fromPartition(PARTITION), (origin, what) => isActBlue(origin) && ['media', 'clipboard-sanitized-write', 'fullscreen'].includes(what));
  guard(session.defaultSession, (origin, what) => !!home && origin.startsWith(home) && ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(what));
  menu();
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 420, minHeight: 560, show: false, backgroundColor: '#ebf6ff', title: NAME, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true },
  });
  win.maximize();
  win.on('closed', () => { win = null; });
  const wc = win.webContents;
  wc.on('did-navigate', (_e, url, code) => {
    if (isNote(url)) return;
    // A page fetched while the server is down is an "offline" page or an old copy: it is loaded again afterwards.
    lost = !saved() && !alive();
    if (code >= 400 && saved() && url === `${home}/`) return offline();
    // An address that worked once and was used (or grew too old): get a new one instead of a page that leads nowhere.
    if (code === 410 && !saved() && url.startsWith(`${home}/auth/`) && few(renewed, 3)) return open();
    signedOut(url);
  });
  wc.on('did-navigate-in-page', (_e, url, main) => { if (!main) return; if (isNote(url)) pressed(url.split('#')[1]); else signedOut(url); });
  wc.on('did-fail-load', (_e, code, _d, url, main) => {
    if (!main || code === -3) return; // -3: another page took over
    lost = true;
    // Otherwise the window stays blank. (While it is opening or starting again, that says what is wrong.)
    if (busy || mending) return;
    if (saved() && url.startsWith(`${home}/`)) offline();
    else if (saved() || alive()) trouble('That page did not open. Check that this computer is on the internet.');
  });
  // The page itself crashed: a blank window otherwise.
  wc.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit' && !quitting) { if (few(crashed, 3)) open(); else trouble('Its window stopped by itself.'); } });
  // A newer version that came down last time goes in first. Whatever happens with it, the app opens.
  const next = DEMO ? null : update.waiting();
  if (next) putIn(next); else open();
  if (DEMO) return;
  const look = () => update.look().then((r) => { if (r === 'ready') offer(); });
  setTimeout(look, 5000); setInterval(look, update.EVERY);
  wc.on('did-finish-load', () => { if (offering) offer(); });
}

// ---- newer versions (update.js) ----
let updating = false; // the setup file is working and is about to close this window
let offering = false; // the card is up (each page that loads gets it again)
let later = false; // they pressed Later: not again until the app is opened next time
async function putIn(next) {
  if (updating || !win || quitting) return;
  updating = true; offering = false;
  const mine = ++turn;
  busy = true; stayed = false;
  await say('Getting the newest version', 'This takes about a minute. Campaign HQ closes and opens again by itself. Everything you saved stays.');
  if (stayed) { busy = updating = false; return; } // something on the page was not saved yet
  if (mine === turn && !quitting) {
    await stopServer();
    keepCopy();
    await update.install(next);
  }
  updating = false;
  if (win && !quitting) open(); // still here: it did not work, so the version they have opens as always
}
/** What is saved, as it was before the newer version first opened it. Only the last one is kept. */
function keepCopy() {
  const db = path.join(dataDir(), 'campaign-hq.db');
  try { for (const x of ['', '-wal']) if (fs.existsSync(db + x)) fs.copyFileSync(db + x, `${db}.before-update${x}`); else fs.rmSync(`${db}.before-update${x}`, { force: true }); } catch { /* a full disk does not stop it */ }
}
/** A small card in the corner: Update now, or Later (then it goes in when the app is opened next). */
async function offer() {
  if (!win || updating || quitting || later) return;
  const next = update.waiting();
  const at = win.webContents.getURL();
  if (!next || !home || !at.startsWith(`${home}/`) || /^\/auth\//.test(pathOf(at))) return;
  offering = true;
  const said = await win.webContents.executeJavaScript(`new Promise((done) => {
    if (document.getElementById('hq-desk-new')) return done('');
    const e = document.createElement('div'); e.id = 'hq-desk-new'; e.setAttribute('role', 'status');
    e.style.cssText = 'position:fixed;z-index:80;right:24px;top:84px;width:min(22rem,calc(100vw - 48px));box-sizing:border-box;padding:20px 22px;border-radius:24px;background:#fff;color:#1d1d1f;box-shadow:0 10px 40px rgb(0 40 60 / .22);font:18px/1.4 "Segoe UI",system-ui,sans-serif';
    const t = document.createElement('b'); t.textContent = 'A new version is ready'; t.style.cssText = 'display:block;font-size:20px';
    const d = document.createElement('p'); d.textContent = 'It takes about a minute. Everything you saved stays.'; d.style.cssText = 'margin:6px 0 14px';
    const b = (words, css, what) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = words; x.style.cssText = 'border:0;border-radius:18px;padding:14px 20px;font:inherit;font-weight:700;cursor:pointer;margin-right:8px;' + css; x.onclick = () => { e.remove(); done(what); }; return x; };
    e.append(t, d, b('Update now', 'background:#52c196;color:#03301f', 'now'), b('Later', 'background:#eef1f3;color:#1d1d1f', 'later'));
    document.body.append(e);
  })`).catch(() => '');
  if (said === 'later') { later = true; offering = false; }
  if (said === 'now') putIn(next);
}
async function lookNow() {
  if (!win || updating) return;
  const tell = (message, detail = '') => dialog.showMessageBox(win, { title: 'Campaign HQ', message, detail, buttons: ['OK'] });
  if (update.waiting()) { later = false; putIn(update.waiting()); return; }
  const r = await update.look();
  if (!win) return;
  if (r === 'ready' && update.waiting()) { later = false; offer(); } else if (r === 'failed') tell('The newest version could not be fetched', 'Check that this computer is on the internet. It is tried again by itself.');
  else tell('You have the newest version', `Version ${app.getVersion()}`);
}
const renewed = []; const crashed = [];
/** True up to `n` times in five minutes, so nothing repeats for ever. */
function few(list, n) {
  const now = Date.now();
  while (list.length && now - list[0] > 300000) list.shift();
  if (list.length >= n) return false;
  list.push(now);
  return true;
}

const alive = () => borrowed || !!(server && server.up);

/** The icon was pressed again: show the window, and mend it when it is not showing a working page. */
function again() {
  if (quitting) { reopen = true; return; }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  if (asker || busy || mending || updating) return; // already on its way
  const at = win.webContents.getURL();
  if (!saved() && !alive() && !isNote(at)) mend();
  else if (lost || isNote(at) || (!saved() && /^\/(login$|auth\/)/.test(pathOf(at)))) open();
}

/** Asks for nothing the page has no use for (camera, location...). */
function guard(ses, ok) {
  ses.setPermissionRequestHandler((wc, what, done, d) => done(ok((d && (d.securityOrigin || d.requestingUrl)) || wc.getURL(), what) && !(d && d.mediaTypes && d.mediaTypes.includes('video'))));
  ses.setPermissionCheckHandler((wc, what, origin) => ok(origin || '', what));
}

// ---- the app's own pages: opening, trouble, signed out ----
const NOTE = path.join(__dirname, 'note.html');
const isNote = (u) => /^file:.*\/note\.html/.test(u);
const pathOf = (u) => { try { return new URL(u).pathname; } catch { return ''; } };
let busy = false; // open() is under way
let stayed = false; // they chose to stay on a page with unsaved changes
const say = (t = '', d = '', b = []) => (win ? win.loadFile(NOTE, { query: { t, d, b: JSON.stringify(b) } }).catch(() => {}) : Promise.resolve());

function trouble(detail) {
  if (quitting || !win) return;
  busy = false;
  const b = [['again', 'Try again']];
  if (saved()) b.push(['address', 'Change the address'], ['here', 'Use Campaign HQ on this computer']);
  b.push(['close', 'Close']);
  say('Campaign HQ could not open', detail, b);
}
const offline = () => trouble(`Campaign HQ at ${saved()} did not open. Check that this computer is on the internet. If it is, the address may be wrong, or the online copy may be switched off.`);

/** Signing out (or a sign-in that ran out) ends on a page asking for a password that nobody here was ever given. */
function signedOut(url) {
  if (saved() || !home || url.split(/[?#]/)[0] !== `${home}/login`) { byHand = false; return; }
  if (!byHand) say('You are signed out', 'Everything is saved. Press the button to go back in.', [['again', 'Open Campaign HQ'], ['email', 'Sign in with an email and password']]);
}

function pressed(name) {
  if (name === 'again') open();
  else if (name === 'restart') { stopServer(); open(); } // the new one waits until this one is gone
  else if (name === 'address') ask();
  else if (name === 'here') { const no = here(); if (no) trouble(no); }
  else if (name === 'email') { byHand = true; win.loadURL(`${home}/login`).catch(() => {}); }
  else if (name === 'close') app.quit();
}
/** Back to the copy on this computer. */
function here() { try { save(''); } catch { return 'That could not be saved. Try again.'; } open(); return ''; }

// ---- opening ----
async function open() {
  const mine = ++turn;
  const old = () => mine !== turn || !win || quitting;
  const online = homeOrigin(saved());
  busy = true;
  stayed = false;
  await say();
  if (old()) return;
  if (stayed) { busy = false; return; }
  const slow = setTimeout(() => { if (!old()) say('Still opening', online ? 'The online copy is waking up. This can take a minute.' : 'This computer is taking its time. There is nothing you need to do: Campaign HQ opens by itself.'); }, SLOW);
  const stuck = setTimeout(() => { if (!old()) say('Still opening', 'This is taking much longer than usual. You can keep waiting, or begin again.', online ? [['again', 'Begin again'], ['address', 'Change the address'], ['here', 'Use Campaign HQ on this computer']] : [['restart', 'Begin again'], ['close', 'Close']]); }, STUCK);
  try {
    if (online && server) stopServer();
    for (let go = 0; go < 4; go++) {
      const url = online ? `${online}/` : await startServer();
      if (old()) return;
      clearTimeout(slow); clearTimeout(stuck);
      home = new URL(url).origin;
      // Another page took over before this one was done (a quick click): nothing is wrong. Its name is not always given.
      const cut = await win.loadURL(url).then(() => false, (e) => { if (e.errno !== -3 && e.code !== 'ERR_ABORTED') throw e; return true; });
      if (old()) return;
      if (!cut) break;
      // Unless nothing did: then this window would say "Opening" for ever, or keep an address that no longer works.
      busy = false;
      await new Promise((ok) => setTimeout(ok, 1500));
      if (old()) return;
      const at = win.webContents.getURL();
      if (!isNote(at) && !/^\/auth\//.test(pathOf(at))) break;
      busy = true;
    }
    if (mine === turn) busy = false;
  } catch (e) {
    if (old()) return;
    if (online) offline(); else trouble(String((e && e.message) || e));
  } finally { clearTimeout(slow); clearTimeout(stuck); }
}

/**
 * Starts Campaign HQ's own small server and answers with the one-time address that signs the person in. One that is
 * running is asked for a new address, and one that is still starting is waited for, never stopped and begun again.
 */
function startServer(port) {
  if (closing) return closing.then(() => startServer(port));
  if (server) {
    if (server.up) { server.ready = new Promise((resolve, reject) => { server.answer = resolve; server.fail = reject; }); server.p.stdin.write('open\n'); }
    return server.ready;
  }
  const name = process.platform === 'win32' ? 'campaign-hq.exe' : 'campaign-hq';
  const exe = process.env.HQ_SERVER || path.join(process.resourcesPath, 'server', name);
  const args = ['--open', '--data', dataDir(), ...(port ? ['--port', port] : [])];
  // The pipe into it is how it knows this app is still there: when the pipe ends, it stops in good order.
  const p = spawn(exe, args, { env: { ...process.env, HQ_SHELL: '1', HQ_SHELL_PIPE: '1', HQ_SAMPLE_COPY: DEMO ? '1' : '', HQ_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || '' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const s = { p, up: false };
  s.ready = new Promise((resolve, reject) => { s.answer = resolve; s.fail = reject; });
  s.gone = new Promise((resolve) => { p.on('exit', resolve); p.on('error', resolve); });
  server = s;
  let out = ''; let all = ''; let m1 = ''; let err = '';
  p.stdin.on('error', () => {});
  p.stdout.on('data', (b) => {
    out = (out + b).slice(-8000); if (!s.up) all = out;
    for (let m; (m = /^HQ_ADDRESS (http:\/\/127\.0\.0\.1:\d+\/\S+)\r?\n/m.exec(out));) { out = out.slice(m.index + m[0].length); s.up = true; m1 = m[1]; s.answer(m1); }
    // A copy was already running (left from before): this one only asked it for the address, and ends by itself.
    if (s.up && server === s && /already running/.test(all)) { server = null; borrowed = true; watch(m1); }
  });
  // When it cannot run it says why and waits for Enter, as in a window of its own. The end of the pipe is the Enter.
  p.stderr.on('data', (b) => { err = (err + b).slice(-2000); if (/Press Enter/.test(err)) p.stdin.end(); });
  p.on('error', (e) => { if (server === s) server = null; s.fail(new Error(e.code === 'ENOENT' ? 'A part of Campaign HQ is missing from this computer. Open the Campaign HQ setup file again to put it back. What you saved is safe.' : `Its program could not start (${e.code || e.message}).`)); });
  p.on('exit', () => {
    const mine = server === s;
    if (mine) server = null;
    s.fail(new Error(err.replace(/Press Enter.*/s, '').trim() || 'It stopped by itself.'));
    if (mine && s.up && !quitting && !saved()) mend();
  });
  s.ready.catch(() => {});
  return s.ready;
}

/** Closes the server in good order (it finishes what it is doing), and ends it after a while if it does not. */
function stopServer() {
  if (!server) return closing || Promise.resolve();
  const s = server;
  server = null;
  s.fail(new Error('Campaign HQ was closed.'));
  if (s.up) s.p.stdin.end(); else s.p.kill();
  const timer = setTimeout(() => s.p.kill('SIGKILL'), 12000);
  closing = s.gone.then(() => { clearTimeout(timer); closing = null; });
  return closing;
}

/**
 * The server stopped while the window is open. It is started again on the same address with the page left as it is, so
 * what someone was typing stays; a line across the top says what is going on.
 */
let mending = false;
async function mend() {
  if (quitting || !win || saved() || mending || updating) return;
  mending = true;
  try { await mendNow(); } finally { mending = false; }
}
async function mendNow() {
  const mine = ++turn;
  const old = () => mine !== turn || !win || quitting;
  busy = false;
  if (!few(falls, 3)) {
    banner('');
    const { response } = await dialog.showMessageBox(win, { type: 'warning', title: 'Campaign HQ', message: 'Campaign HQ keeps stopping', detail: 'It was started again a few times and stopped each time. Restarting the computer often helps. What you saved is safe.', buttons: ['Try again', 'Close'], cancelId: 1 });
    if (old()) return;
    if (response !== 0) { app.quit(); return; }
    falls.length = 0; falls.push(Date.now());
  }
  const at = win.webContents.getURL();
  if (isNote(at) || !home) { open(); return; } // nothing on the screen to keep
  if (at.startsWith(`${home}/`)) banner('Campaign HQ stopped for a moment. It is starting again by itself. Leave this page open.');
  let url = await startServer(new URL(home).port).catch(() => null);
  if (!url && !old()) url = await startServer().catch(() => null); // its old place was taken
  if (old()) return;
  if (!url) { banner(''); open(); return; } // that says why it cannot start
  banner('');
  if (new URL(url).origin === home && !lost) return;
  home = new URL(url).origin;
  win.loadURL(url).catch(() => {});
}

/** Watches a copy this app did not start (left from before), since nobody tells us when that one stops. */
let watching = null;
function watch(url) {
  clearInterval(watching);
  let miss = 0; const at = new URL(url).origin;
  watching = setInterval(async () => {
    if (quitting || server || saved()) { borrowed = false; clearInterval(watching); return; }
    const ok = await net.fetch(`${at}/healthz`, { signal: AbortSignal.timeout(4000), cache: 'no-store' }).then((r) => r.ok, () => false);
    miss = ok ? 0 : miss + 1;
    if (miss >= 3 && borrowed) { borrowed = false; clearInterval(watching); mend(); }
  }, 4000);
}

/** A line across the top of the page that is open ('' takes it away). */
function banner(text) {
  if (!win) return;
  win.webContents.executeJavaScript(`(() => {
    const id = 'hq-desk-line', t = ${JSON.stringify(text)}; let e = document.getElementById(id);
    if (!t) { if (e) e.remove(); return; }
    if (!e) { e = document.createElement('div'); e.id = id; e.setAttribute('role', 'status'); document.documentElement.append(e); }
    e.style.cssText = 'position:fixed;z-index:2147483647;left:0;right:0;top:0;padding:16px 24px;background:#ffe9a8;color:#3d2c00;font:600 18px/1.4 "Segoe UI",system-ui,sans-serif;text-align:center';
    e.textContent = t;
  })()`).catch(() => {});
}

app.on('before-quit', () => { quitting = true; session.fromPartition(PARTITION).cookies.flushStore().catch(() => {}); });
let ended = false;
app.on('will-quit', (e) => {
  if (ended) return;
  if (!server && !closing) { if (reopen) app.relaunch(); return; }
  e.preventDefault();
  stopServer().then(() => setImmediate(() => { ended = true; if (reopen) app.relaunch(); app.quit(); }));
});
app.on('window-all-closed', () => app.quit());

// ---- what may open where ----
app.on('web-contents-created', (_e, wc) => {
  // Something typed is not saved yet. A browser asks by itself; here nothing would happen at all, and the window could
  // not be closed.
  wc.on('will-prevent-unload', (e) => {
    const own = BrowserWindow.fromWebContents(wc) || win;
    const box = { type: 'question', title: 'Campaign HQ', message: 'You have changes that are not saved', detail: 'If you leave now, those changes are lost.', buttons: ['Stay', 'Leave without saving'], defaultId: 0, cancelId: 0, noLink: true };
    if ((own ? dialog.showMessageBoxSync(own, box) : dialog.showMessageBoxSync(box)) === 1) e.preventDefault(); else { quitting = reopen = false; if (win && wc === win.webContents) stayed = true; }
  });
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
/** Whose program this is. The agreement is put beside the app by its setup (build/installer.nsi). */
async function about() {
  const paper = path.join(path.dirname(process.execPath), 'License.txt');
  const has = fs.existsSync(paper);
  const { response } = await dialog.showMessageBox(win, { type: 'info', title: `About ${NAME}`, message: `${NAME} ${app.getVersion()}`,
    detail: 'Designed and made by Euclidean Media LLC.\n\nCopyright (c) 2026 Euclidean Media LLC. All rights reserved.', buttons: has ? ['OK', 'Read the license'] : ['OK'], cancelId: 0 });
  if (has && response === 1) shell.openPath(paper);
}
function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Campaign HQ', submenu: [
      { label: 'Home', click: () => go(() => win.loadURL(`${home}/`).catch(() => {})) },
      { label: 'Load again', accelerator: 'CmdOrCtrl+R', click: () => go(() => win.webContents.reload()) },
      { type: 'separator' },
      ...(DEMO ? [{ label: 'Start the demo over...', click: startOver }] : [{ label: "Your campaign's address...", click: ask }]),
      { label: 'Sign out of ActBlue on this computer', click: forget },
      ...(DEMO ? [] : [{ label: 'Look for a new version', click: lookNow }]),
      { type: 'separator' },
      { label: `About ${NAME}`, click: about },
      { role: 'quit', label: 'Close Campaign HQ' },
    ] },
    { role: 'editMenu' },
    { label: 'Text size', submenu: [{ role: 'zoomIn', label: 'Bigger' }, { role: 'zoomOut', label: 'Smaller' }, { role: 'resetZoom', label: 'Normal' }] },
  ]));
}
/** Does it when there is a working page to do it on, else opens Campaign HQ again. */
function go(what) {
  if (!win || busy) return;
  const at = win.webContents.getURL();
  if (mending) return; // it is starting again by itself
  if (home && at.startsWith(`${home}/`) && !lost) what(); else open();
}
/** The demo as it was the first time: its own folder is emptied and filled again. */
async function startOver() {
  if (!DEMO || !win || busy) return;
  const { response } = await dialog.showMessageBox(win, { type: 'question', title: NAME, message: 'Start the demo over?', detail: 'Everything goes back to the made-up sample campaign. Anything you added to the demo goes away.', buttons: ['Start over', 'Cancel'], defaultId: 0, cancelId: 1 });
  if (response !== 0 || !win) return;
  ++turn; busy = true;
  say('Starting the demo over', 'This takes a few seconds.').catch(() => {});
  await stopServer();
  try { fs.rmSync(dataDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* it opens as it was */ }
  open();
}
async function forget() {
  await session.fromPartition(PARTITION).clearStorageData();
  if (win) dialog.showMessageBox(win, { message: 'ActBlue is signed out on this computer.', buttons: ['OK'] });
}
function ask() {
  if (asker) { asker.focus(); return; }
  asker = new BrowserWindow({ parent: win, modal: true, width: 640, height: 400, resizable: false, minimizable: false, autoHideMenuBar: true, title: "Your campaign's address",
    webPreferences: { preload: path.join(__dirname, 'address-preload.js'), contextIsolation: true, sandbox: true } });
  asker.removeMenu();
  asker.loadFile('address.html');
  asker.on('closed', () => { asker = null; });
}
const mine = (e) => asker && e.sender === asker.webContents;
ipcMain.handle('address:get', (e) => (mine(e) ? saved() : ''));
const shut = () => setTimeout(() => { if (asker) asker.close(); }, 50);
ipcMain.handle('address:local', (e) => { if (!mine(e)) return ''; const no = here(); if (!no) shut(); return no; });
ipcMain.handle('address:set', async (e, v) => {
  if (!mine(e)) return '';
  const origin = homeOrigin(String(v || '').trim());
  if (!origin) return 'That does not look like a web address. It starts with https://';
  const found = await answers(origin);
  if (!asker) return ''; // they closed the box while it was checking
  if (!found) return 'Campaign HQ did not answer there, so nothing was changed. Check the spelling, and that this computer is on the internet.';
  try { save(found); } catch { return 'That could not be saved. Try again.'; }
  shut(); open();
  return '';
});
/** The origin a Campaign HQ answers on, or null. A sleeping online copy gets up to a minute and a half to wake up. */
async function answers(origin) {
  for (const end = Date.now() + 90000; Date.now() < end && asker;) {
    try {
      const r = await net.fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(Math.max(1000, end - Date.now())), cache: 'no-store', credentials: 'omit' });
      if (r.ok && (await r.text()).trim() === 'ok') return homeOrigin(r.url) || origin;
      if (![502, 503, 504].includes(r.status)) return null;
    } catch { return null; }
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  return null;
}
