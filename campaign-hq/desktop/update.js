// Keeps the app up to date by itself. While it is open it looks for a newer version, downloads it in the background and
// checks that every byte arrived. It is put in place the next time the app opens, or at once when the person presses
// "Update now". The setup file swaps the program's own folder only: what is saved is somewhere else and stays.
'use strict';

const { app, net } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LIVE = 'https://github.com/benvlogz14-hash/je/releases/download/campaign-hq-live/';
const HOUR = 3600000;
// Tests give their own place, on this computer only.
const test = /^http:\/\/127\.0\.0\.1:\d+\/$/.test(process.env.HQ_UPDATE_FEED || '') ? process.env.HQ_UPDATE_FEED : '';
const FEED = test || LIVE;
const on = () => !!test || (process.platform === 'win32' && app.isPackaged && !process.env.HQ_NO_UPDATE);

const dir = () => path.join(app.getPath('userData'), 'updates');
const list = () => path.join(dir(), 'ready.json');
const read = () => { try { return JSON.parse(fs.readFileSync(list(), 'utf8')); } catch { return null; } };
const write = (r) => { fs.writeFileSync(`${list()}.new`, JSON.stringify(r)); fs.renameSync(`${list()}.new`, list()); };

/** True when version `a` is newer than `b` ("1.10.0" is newer than "1.9.0"). */
function newer(a, b) {
  const n = (v) => String(v).split('.').map(Number);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
/** What the live list says, or null when it is not a proper answer. Only plain file names: nothing may leave the folder. */
function proper(m) {
  return m && /^\d+\.\d+\.\d+$/.test(m.version) && /^[\w.-]+\.exe$/.test(m.file) && /^[0-9a-f]{64}$/.test(m.sha256)
    && Number.isInteger(m.size) && m.size > 0 && m.size < 1e9 ? { version: m.version, file: m.file, sha256: m.sha256, size: m.size } : null;
}
async function sum(file) {
  const h = crypto.createHash('sha256');
  for await (const b of fs.createReadStream(file)) h.update(b);
  return h.digest('hex');
}

let looking = null;
/** Looks for a newer version and downloads it. Answers 'none', 'ready', or 'failed' (no internet, a cut-off download). */
function look() {
  if (!on()) return Promise.resolve('none');
  if (!looking) looking = lookNow().catch(() => 'failed').finally(() => { looking = null; });
  return looking;
}
async function lookNow() {
  const r = await net.fetch(`${FEED}latest.json`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(30000) });
  if (r.status === 404) return 'none'; // nothing has gone live yet
  if (!r.ok) return 'failed';
  const m = proper(await r.json());
  if (!m) return 'failed';
  if (!newer(m.version, app.getVersion())) { clear(); return 'none'; }
  const have = read();
  if (have && have.sha256 === m.sha256 && fs.existsSync(path.join(dir(), have.file))) return 'ready';
  clear();
  fs.mkdirSync(dir(), { recursive: true });
  const to = path.join(dir(), m.file);
  const stop = new AbortController();
  // No limit on the whole download (a slow connection is fine), only on standing still.
  let still = setTimeout(() => stop.abort(), 60000);
  const out = fs.createWriteStream(`${to}.part`);
  const wrong = new Promise((_ok, no) => out.on('error', no)); wrong.catch(() => {});
  try {
    const d = await net.fetch(`${FEED}${m.file}`, { cache: 'no-store', credentials: 'omit', signal: stop.signal });
    if (!d.ok) return 'failed';
    let got = 0;
    for await (const b of d.body) {
      clearTimeout(still); still = setTimeout(() => stop.abort(), 60000);
      got += b.length;
      if (got > m.size) return 'failed';
      if (!out.write(b)) await Promise.race([new Promise((ok) => out.once('drain', ok)), wrong]);
    }
    await Promise.race([new Promise((ok) => out.end(ok)), wrong]);
    if (got !== m.size || (await sum(`${to}.part`)) !== m.sha256) return 'failed';
    fs.renameSync(`${to}.part`, to);
    write({ ...m, tries: 0 });
    return 'ready';
  } finally {
    clearTimeout(still);
    out.destroy();
    fs.rm(`${to}.part`, { force: true }, () => {});
  }
}
function clear() { try { fs.rmSync(dir(), { recursive: true, force: true }); } catch { /* in use: next time */ } }

/** The downloaded newer version, if there is one. After two tries that did not work it waits a day before the next. */
function waiting() {
  if (!on()) return null;
  const r = read();
  if (!proper(r) || !newer(r.version, app.getVersion()) || !fs.existsSync(path.join(dir(), r.file))) return null;
  if (r.tries >= 2 && Date.now() - r.at < 24 * HOUR) return null;
  return r;
}

/**
 * Starts the setup file: it unpacks beside this copy, closes this window, swaps the folders and opens the new version.
 * Answers false when it could not be started or ended without doing so; while it is working this does not answer (it
 * closes this app).
 */
async function install(r) {
  const file = path.join(dir(), r.file);
  try {
    write({ ...r, tries: r.at && Date.now() - r.at >= 24 * HOUR ? 1 : (r.tries || 0) + 1, at: Date.now() });
    // Checked again: this is about to be run.
    if ((await sum(file)) !== r.sha256) { clear(); return false; }
  } catch { return false; }
  return new Promise((done) => {
    const p = spawn(file, ['/S', '/OPEN'], { cwd: app.getPath('temp'), detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => done(false));
    // Ending while this copy is still here means it did not work (the icon pressed twice counts as working on it).
    p.on('exit', () => setTimeout(() => done(false), 20000));
    p.unref();
  });
}

module.exports = { look, waiting, install, newer, proper, on, EVERY: test ? 1500 : HOUR / 2 };
