// The desktop app (desktop/): the sample campaign opens in its own window, Call time opens ActBlue in the floating
// window (a stand-in page here), and it moves, resizes, hides and comes back without loading again. Then what happens
// when things go wrong: signed out, unsaved changes, a server that stops, a wrong address, a slow start.
// Run: HQ_SERVER=<campaign-hq program> xvfb-run -a node tests/desktop.mjs [shots dir]
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { _electron } = require(process.env.HQ_PLAYWRIGHT || 'playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = process.argv[2];
const bad = []; const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad.push(m); };
const data = mkdtempSync(join(tmpdir(), 'hq-desk-'));
const DESK = join(HERE, '../desktop');
const APP = process.env.HQ_APP || join(DESK, 'node_modules/electron/dist/electron');
const ARGS = ['--no-sandbox', `--user-data-dir=${join(data, 'user')}`, ...(process.env.HQ_APP ? [] : [DESK])];
const ENV = { ...process.env, HQ_DATA_DIR: join(data, 'hq'), HQ_NO_UPDATE: '1' };
const SERVER = process.env.HQ_SERVER || join(dirname(APP), 'resources', 'server', process.platform === 'win32' ? 'campaign-hq.exe' : 'campaign-hq');
const start = (env = {}) => _electron.launch({ executablePath: APP, args: ARGS, env: { ...ENV, ...env }, timeout: 60000 });
const standIn = (app) => app.evaluate(({ session, shell }) => {
  globalThis.sent = []; shell.openExternal = async (u) => { globalThis.sent.push(u); };
  session.fromPartition('persist:actblue').protocol.handle('https', (req) => {
    const u = new URL(req.url);
    globalThis.loads = (globalThis.loads || 0) + 1;
    return new Response(`<!doctype html><title>x</title><body style="font:20px sans-serif;padding:24px"><h1>Stand-in for ActBlue</h1><p id=u>${u.host}${u.pathname}</p>
      <input id=note placeholder="Notes"><a id=next href="https://secure.actblue.com/person/2" target="_blank">Next person</a> <a id=tel href="tel:+13035550100">Call</a> <a id=bad href="file:///etc/passwd">x</a></body>`,
    { headers: { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } });
  });
});
let app = await start();
const shot = async (n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/desk-${n}.png` }); };
await standIn(app);
let page = await app.firstWindow(); page.setDefaultTimeout(20000);
page.on('pageerror', (e) => bad.push(e.message));
await page.getByText('Who is this computer for?').waitFor({ timeout: 60000 }); await shot('who');
await page.getByRole('button', { name: /The campaign team/ }).click();
await page.waitForURL(/127\.0\.0\.1:\d+\/$/, { timeout: 60000 });
await page.waitForSelector('.home-desk');
ok(true, 'the app opens signed in on Home');
ok(!(await page.getByText('Sample data', { exact: true }).count()), 'it starts real, with no sample data');
ok(await page.evaluate(() => typeof window.require === 'undefined' && Object.keys(window.campaignHQ).join() === 'desktop'), 'the page gets one flag and nothing else');
await page.getByRole('button', { name: 'Candidate view' }).click();
await page.locator('.hq-nav__item--go').waitFor();
await page.waitForTimeout(800);
if (await page.locator('.home-bigsheet').count()) { await page.keyboard.press('Escape'); await page.locator('.home-bigsheet').waitFor({ state: 'detached' }); }
ok(true, "the candidate's screen, with the Call time button");
await page.locator('.hq-nav__item--go').click();
const win = page.locator('.callwin'); await win.waitFor();
const guest = (js) => app.evaluate(async ({ webContents }, code) => {
  const w = webContents.getAllWebContents().find((x) => x.getType() === 'webview');
  return w ? w.executeJavaScript(code, true) : null;
}, js);
const until = async (f, t = 15000) => { const end = Date.now() + t; for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > end) return v; await new Promise((ok2) => setTimeout(ok2, 150)); } };
ok((await until(() => guest('document.querySelector("#u") && document.querySelector("#u").textContent'))) === 'secure.actblue.com/', 'ActBlue opens inside the window, though it refuses to be put in other pages');
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'no second window opened');
ok((await guest('typeof require + typeof window.campaignHQ')) === 'undefinedundefined', 'ActBlue gets nothing of Campaign HQ');
ok(!/electron|campaign/i.test(await guest('navigator.userAgent')), 'it looks like a normal browser');
await page.waitForTimeout(700); await shot('open');
ok(await page.evaluate(() => document.getElementById('app').inert && document.elementFromPoint(4, innerHeight / 2).className === 'callwin-lock'), 'nothing behind it can be pressed on the candidate\'s screen');
await guest('document.cookie = "signed=in; max-age=99999; secure"; document.querySelector("#note").value = "will give 50"');
ok(await page.evaluate(() => document.querySelector('.callpanel').getBoundingClientRect().right <= document.documentElement.clientWidth), 'the calls box is not under the scroll bar');
const place = () => win.boundingBox(); const drag = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 }); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up(); };
let a = await place();
// On a small screen there is less to take off before it is as narrow as it gets (460).
const off = Math.min(300, Math.round(a.width - 460 - 80)); ok(off > 60, `there is room to make it narrower (${Math.round(a.width)} wide)`);
await drag(a.x + a.width, a.y + a.height / 2, -off, 0); let c = await place();
ok(Math.abs(c.width - (a.width - off)) < 4 && Math.abs(c.x - a.x) < 2, 'the right edge makes it narrower');
await drag(c.x + 6, c.y + c.height - 4, 60, -140); let d = await place();
ok(Math.abs(d.height - (c.height - 140)) < 14 && d.width < c.width, 'a corner changes both');
await drag(d.x + 80, d.y + 34, 120, 60); c = await place();
ok(Math.abs(c.x - d.x - 120) < 3 && Math.abs(c.y - d.y - 60) < 3, 'the bar moves it');
await drag(c.x + 80, c.y + 34, -3000, -3000); c = await place();
ok(c.x >= 0 && c.y >= 0, 'it cannot be lost off the screen'); await drag(c.x + 80, c.y + 34, 260, 80); await shot('moved');
c = await place();
await win.getByRole('button', { name: 'Hide' }).click();
await page.locator('.callwin-open').waitFor(); ok(await until(async () => !(await win.isVisible()) && !(await page.evaluate(() => document.getElementById('app').inert)), 5000), 'Hide puts it away, and the app can be used again');
await page.locator('.hq-nav a', { hasText: 'Calendar' }).first().click(); await page.waitForURL(/schedule/); await page.waitForTimeout(900); await shot('hidden');
await page.locator('.callwin-open').click(); await page.waitForTimeout(300);
ok((await win.isVisible()) && (await guest('document.querySelector("#note").value')) === 'will give 50', 'on another page it comes back with what was typed');
await guest('document.querySelector("#next").click()');
ok(await until(async () => (await guest('document.querySelector("#u").textContent')) === 'secure.actblue.com/person/2'), 'a link for a new tab stays in the window');
await win.getByRole('button', { name: 'Back' }).click();
ok(await until(async () => (await guest('document.querySelector("#u").textContent')) === 'secure.actblue.com/'), 'Back goes back');
await guest('document.querySelector("#tel").click()'); await guest('document.querySelector("#bad").click()'); await page.waitForTimeout(400);
ok((await app.evaluate(() => globalThis.sent.join())) === 'tel:+13035550100', 'a phone number goes to the phone app, and a file address nowhere');
await page.evaluate(() => { const v = document.createElement('webview'); v.setAttribute('partition', 'persist:actblue'); v.setAttribute('src', 'https://example.com/'); document.body.appendChild(v); });
await page.waitForTimeout(500);
ok((await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((x) => x.getType() === 'webview').length)) === 1, 'no other site can start in that window');
// On a small screen the calls box used to cover "I'm done".
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setContentSize(1024, 700); }); await page.waitForTimeout(500); c = await place();
await win.getByRole('button', { name: 'Make it bigger' }).click(); await page.waitForTimeout(200); a = await place();
const room = await page.evaluate(() => document.documentElement.clientWidth); ok(a.width >= room - 30, `Bigger fills the app (${Math.round(a.width)} of ${room})`);
ok(await page.evaluate(() => { const p = document.querySelector('.callpanel').getBoundingClientRect(); return p.top >= document.querySelector('.callwin__bar').getBoundingClientRect().bottom && p.bottom <= innerHeight; }), 'the calls box is below the bar and all on the screen'); await shot('bigger');
await win.getByRole('button', { name: "I'm done" }).click();
await page.locator('.calls-screen').getByText('How many calls did you make?').waitFor(); await page.waitForTimeout(500); await shot('done');
await page.locator('.calls-screen').getByLabel('How many calls').fill('7');
await page.locator('.calls-screen').getByRole('button', { name: "I'm done" }).click();
await page.locator('.calls-screen').waitFor({ state: 'detached' }); ok(true, 'then it asks how many calls');
await page.locator('.hq-nav__user').click(); await page.getByText("Open the team's screen", { exact: true }).click(); await page.getByRole('button', { name: 'Open it' }).click();
await page.locator('.calls-team').getByText('7 calls', { exact: true }).waitFor(); ok(true, 'the team sees 7 calls');
await app.close();
app = await start(); await standIn(app); page = await app.firstWindow(); page.setDefaultTimeout(20000);
await page.waitForURL(/127\.0\.0\.1:\d+\/$/, { timeout: 60000 }); await page.waitForSelector('.home-desk');
ok(await app.evaluate(async ({ session }) => (await session.fromPartition('persist:actblue').cookies.get({ name: 'signed' })).length === 1), 'opened again, ActBlue is still signed in');

// ---- when something goes wrong ----
// Dialogs answer by themselves here: globalThis.answer is the button, globalThis.asked what they said.
const arm = () => app.evaluate(({ dialog }) => {
  globalThis.asked = []; globalThis.answer = 0;
  dialog.showMessageBoxSync = (...a) => { globalThis.asked.push(a[a.length - 1].message); return globalThis.answer; };
  dialog.showMessageBox = async (...a) => { globalThis.asked.push(a[a.length - 1].message); return { response: globalThis.answer }; };
});
const asked = () => app.evaluate(() => globalThis.asked.splice(0).join('|'));
const answer = (n) => app.evaluate((_e, v) => { globalThis.answer = v; }, n);
const press = (label) => app.evaluate(({ Menu }, l) => { Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === l).click(); }, label);
// The servers that run on this test's data folder.
const WIN = process.platform === 'win32';
const pids = (dir = data) => WIN
  ? execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='campaign-hq.exe'\\" | ForEach-Object { \\"$($_.ProcessId) $($_.CommandLine)\\" }"`).toString().split('\n').filter((l) => l.toLowerCase().includes(join(dir, 'hq').toLowerCase())).map((l) => +l.trim().split(' ')[0])
  : execSync('ps -eo pid=,args=').toString().split('\n').filter((l) => l.includes(`--data ${join(dir, 'hq')}`)).map((l) => +l.trim().split(' ')[0]);
const note = (t) => page.getByRole('heading', { name: t });
const onHome = () => page.waitForURL(/127\.0\.0\.1:\d+\/$/, { timeout: 60000 }).then(() => page.waitForSelector('.home-desk'))
  .catch(async (e) => { console.log('  stuck on', page.url(), '|', (await page.locator('body').innerText().catch(() => '?')).slice(0, 300).replace(/\s+/g, ' ')); throw e; });
const secondStart = () => { spawn(APP, ARGS, { env: ENV, stdio: 'ignore' }); };
await arm();

// Signed out: a way back in, from the page and from the icon.
const origin = new URL(page.url()).origin;
await page.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'hq' }, body: '{}' }); location.assign('/login'); });
await note('You are signed out').waitFor(); await shot('signed-out');
await page.getByRole('link', { name: 'Sign in with an email and password' }).click(); await page.waitForURL(/\/login/); ok(true, 'the email and password page can still be reached');
secondStart(); await onHome(); ok(new URL(page.url()).origin === origin, 'pressing the icon again signs back in');
await page.goto(`${origin}/login`).catch(() => {}); await page.getByRole('link', { name: 'Open Campaign HQ' }).click(); await onHome(); ok(true, 'signed out: one button goes back in');
await page.goto(`${origin}/auth/launch/used-long-ago`).catch(() => {}); await onHome(); ok(true, 'an address that was used gets a new one by itself');

// A page that takes over while another is still loading is no trouble (its error does not always have a name).
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0]; const real = w.loadURL;
  w.loadURL = async (u) => { w.loadURL = real; await real.call(w, u); throw Object.assign(new Error(' (-3) loading'), { errno: -3, code: '' }); };
});
await page.goto(`${origin}/login`).catch(() => {}); await page.getByRole('link', { name: 'Open Campaign HQ' }).click(); await onHome(); await page.waitForTimeout(700);
ok(!page.url().includes('note.html'), 'a quick click while it opens is not called trouble');
// Its own page is cut off with nothing in its place: it tries again instead of staying on "Opening" for ever.
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0]; const real = w.loadURL;
  w.loadURL = async () => { w.loadURL = real; globalThis.cut = true; throw Object.assign(new Error('ERR_ABORTED'), { errno: -3, code: 'ERR_ABORTED' }); };
});
await page.goto(`${origin}/login`).catch(() => {}); await page.getByRole('link', { name: 'Open Campaign HQ' }).click(); await onHome(); ok(await app.evaluate(() => globalThis.cut === true), 'cut off while opening: it tries again by itself');

// A page of someone else's that cannot be reached: said in words, with a way back, never a blank window.
await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].loadURL('https://127.0.0.1:9/').catch(() => {}); });
await page.getByText('That page did not open').waitFor(); await page.getByRole('link', { name: 'Try again' }).click(); await onHome(); ok(true, 'a page that cannot be reached: it says so, and goes back');

// Unsaved changes: it asks (the app answers, not this test), Stay stays, Leave leaves.
page.on('dialog', () => {});
await page.goto(`${origin}/settings`); const name = page.locator('main input[type=text], main input:not([type])').first(); await name.waitFor(); const was = await name.inputValue();
await name.fill(`${was}zz`); await page.waitForTimeout(300);
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()); await page.waitForTimeout(500);
ok((await asked()) === 'You have changes that are not saved' && (await name.inputValue()) === `${was}zz`, 'closing with unsaved changes asks, and Stay keeps them');

// The server stops while that page is open: it comes back by itself and what was typed stays.
let [first] = pids(); process.kill(first, 'SIGKILL');
await page.locator('#hq-desk-line').waitFor(); await shot('stopped');
await page.locator('#hq-desk-line').waitFor({ state: 'detached', timeout: 60000 });
ok(pids().length === 1 && pids()[0] !== first && (await name.inputValue()) === `${was}zz`, 'the server stops: it starts again by itself and nothing typed is lost');
ok(await page.evaluate(() => fetch('/api/auth/me').then((r) => r.ok)), 'on the same address, still signed in');
await answer(1); await press('Home'); await onHome(); ok((await asked()) === 'You have changes that are not saved', 'Leave without saving leaves'); await answer(0);

// It keeps stopping: after three times it asks instead of going round for ever.
for (let i = 0; i < 3; i++) {
  const [p] = pids(); process.kill(p, 'SIGKILL');
  await until(async () => pids().length === 1 && pids()[0] !== p && !(await page.locator('#hq-desk-line').count()), 60000);
  if (i < 2) ok(!(await asked()), `stopped again (${i + 2}): started again without a question`);
}
ok((await asked()) === 'Campaign HQ keeps stopping', 'the fourth time it says so, and Try again starts it');
await press('Load again'); await page.waitForTimeout(500); await onHome(); ok(true, 'and it works again');

// Its page crashes: it opens again. (A real crash ends this test's own connection too, so the app is told of one.)
const before = page.url(); let opened = 0; page.on('framenavigated', (f) => { if (f === page.mainFrame() && f.url().includes('note.html')) opened++; });
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' }));
await until(async () => opened); await onHome(); ok(opened > 0 && page.url() === before, 'the page crashes: it opens again by itself');

// Closing stops the server in good order, and nothing stays behind.
await app.close(); ok(await until(async () => !pids().length, 15000) !== null && !pids().length && !existsSync(join(data, 'hq', 'running.json')), 'closed: its server stopped too, in good order');

// Another Campaign HQ is on the port this one used last time.
const other = mkdtempSync(join(tmpdir(), 'hq-desk-other-'));
const rival = spawn(SERVER, ['--open', '--data', join(other, 'hq')], { env: { ...process.env, HQ_SHELL: '1', HQ_SHELL_PIPE: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
const taken = await new Promise((yes) => { let t = ''; rival.stdout.on('data', (b) => { t += b; const m = /HQ_ADDRESS http:\/\/127\.0\.0\.1:(\d+)/.exec(t); if (m) yes(m[1]); }); });
writeFileSync(join(data, 'hq', 'running.json'), JSON.stringify({ port: +taken, pid: 1 }));
app = await start(); await arm(); page = await app.firstWindow(); page.setDefaultTimeout(20000); await onHome();
ok(new URL(page.url()).port !== taken, 'another copy has its port: it opens its own, on another port');
rival.stdin.end();

// The online address: checked before it is kept, and never a trap.
const box = async () => { await press("Your campaign's address..."); let w; await until(async () => { w = app.windows().find((x) => x.url().includes('address.html')); return w; }); await w.locator('#a').waitFor(); return w; };
const kept = () => { try { return JSON.parse(readFileSync(join(data, 'user', 'desktop.json'), 'utf8')).address; } catch { return ''; } };
let ask = await box();
await ask.locator('#a').fill('http://127.0.0.1:9'); await ask.getByRole('button', { name: 'Save and open' }).click();
await ask.getByText('did not answer there').waitFor(); ok(kept() === '', 'a wrong address is not kept'); if (SHOTS) await ask.screenshot({ path: `${SHOTS}/desk-address.png` });
const online = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(q.url === '/healthz' ? 'ok' : '<h1>The online copy</h1>'); });
await new Promise((yes) => online.listen(0, '127.0.0.1', yes)); const there = `http://127.0.0.1:${online.address().port}`;
await ask.locator('#a').fill(there); await ask.getByRole('button', { name: 'Save and open' }).click();
await page.getByText('The online copy').waitFor(); ok(kept() === there, 'a good one is kept, and opens');
online.closeAllConnections(); await new Promise((yes) => online.close(yes));
await press('Load again'); await note('Campaign HQ could not open').waitFor(); ok(true, 'it goes away while open: Load again says so instead of a blank window');
await app.close(); app = await start(); await arm(); page = await app.firstWindow(); page.setDefaultTimeout(20000);
await note('Campaign HQ could not open').waitFor(); await shot('offline');
await page.getByRole('link', { name: 'Change the address' }).click();
ok(await until(async () => app.windows().some((x) => x.url().includes('address.html'))), 'the online copy is gone: the address can be changed');
await app.windows().find((x) => x.url().includes('address.html')).close();
await app.evaluate(() => { const fs = process.getBuiltinModule('node:fs'); const real = fs.renameSync; fs.renameSync = () => { fs.renameSync = real; throw new Error('in use'); }; });
await page.getByRole('link', { name: 'Use Campaign HQ on this computer' }).click(); await page.getByText('That could not be saved').waitFor(); ok(kept() === there, 'the choice cannot be saved: it says so');
await page.getByRole('link', { name: 'Use Campaign HQ on this computer' }).click(); await onHome();
ok(kept() === '', 'or this computer used, with everything saved on it'); await app.close();

// A slow start: it waits for the same program, says so, and opens in the end.
if (!WIN) { // (a small shell script stands in for the program here)
const slow = join(data, 'slow.sh'); writeFileSync(slow, `#!/bin/sh\necho x >> "${join(data, 'starts')}"\nsleep 5\nexec "$HQ_REAL" "$@"\n`, { mode: 0o755 });
app = await start({ HQ_SERVER: slow, HQ_REAL: process.env.HQ_SERVER, HQ_DESK_WAITS: '1000,3000' }); page = await app.firstWindow(); page.setDefaultTimeout(20000);
await note('Still opening').waitFor(); await page.getByRole('link', { name: 'Begin again' }).waitFor(); await shot('slow'); secondStart(); await onHome();
ok(readFileSync(join(data, 'starts'), 'utf8') === 'x\n', 'a slow start is waited for, never begun again'); await app.close();
}

// Its program is missing (taken away by a virus scanner).
app = await start({ HQ_SERVER: join(data, 'nothing-here') }); page = await app.firstWindow(); page.setDefaultTimeout(20000);
await page.getByText('A part of Campaign HQ is missing').waitFor(); await shot('missing'); ok(true, 'a missing part: it says what to do');
await app.close();
console.log(bad.length ? `PROBLEMS\n${bad.join('\n')}` : 'all clean');
process.exit(bad.length ? 1 : 0);
