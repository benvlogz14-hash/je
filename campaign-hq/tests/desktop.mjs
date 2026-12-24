// The desktop app (desktop/): the sample campaign opens in its own window, Call time opens ActBlue in the floating
// window (a stand-in page here), and it moves, resizes, hides and comes back without loading again.
// Run: HQ_SERVER=<campaign-hq program> xvfb-run -a node tests/desktop.mjs [shots dir]
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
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
const start = () => _electron.launch({
  executablePath: process.env.HQ_APP || join(DESK, 'node_modules/electron/dist/electron'),
  args: ['--no-sandbox', `--user-data-dir=${join(data, 'user')}`, ...(process.env.HQ_APP ? [] : [DESK])],
  env: { ...process.env, HQ_DATA_DIR: join(data, 'hq') }, timeout: 60000,
});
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
const until = async (f, t = 15000) => { const end = Date.now() + t; for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > end) return v; await page.waitForTimeout(150); } };
ok((await until(() => guest('document.querySelector("#u") && document.querySelector("#u").textContent'))) === 'secure.actblue.com/', 'ActBlue opens inside the window, though it refuses to be put in other pages');
ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'no second window opened');
ok((await guest('typeof require + typeof window.campaignHQ')) === 'undefinedundefined', 'ActBlue gets nothing of Campaign HQ');
ok(!/electron|campaign/i.test(await guest('navigator.userAgent')), 'it looks like a normal browser');
await page.waitForTimeout(700); await shot('open');
ok(await page.evaluate(() => document.getElementById('app').inert && document.elementFromPoint(4, innerHeight / 2).className === 'callwin-lock'), 'nothing behind it can be pressed on the candidate\'s screen');
await guest('document.cookie = "signed=in; max-age=99999; secure"; document.querySelector("#note").value = "will give 50"');
const box = () => win.boundingBox(); const drag = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 }); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up(); };
let a = await box();
await drag(a.x + a.width, a.y + a.height / 2, -300, 0); let c = await box();
ok(Math.abs(c.width - (a.width - 300)) < 4 && Math.abs(c.x - a.x) < 2, 'the right edge makes it narrower');
await drag(c.x + 6, c.y + c.height - 4, 60, -140); let d = await box();
ok(Math.abs(d.height - (c.height - 140)) < 14 && d.width < c.width, 'a corner changes both');
await drag(d.x + 200, d.y + 34, 120, 60); c = await box();
ok(Math.abs(c.x - d.x - 120) < 3 && Math.abs(c.y - d.y - 60) < 3, 'the bar moves it');
await drag(c.x + 200, c.y + 34, -3000, -3000); c = await box();
ok(c.x >= 0 && c.y >= 0, 'it cannot be lost off the screen'); await drag(c.x + 200, c.y + 34, 260, 80); await shot('moved');
c = await box();
await win.getByRole('button', { name: 'Hide' }).click();
await page.locator('.callwin-open').waitFor(); ok(!(await win.isVisible()) && !(await page.evaluate(() => document.getElementById('app').inert)), 'Hide puts it away, and the app can be used again');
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
await win.getByRole('button', { name: 'Make it bigger' }).click(); await page.waitForTimeout(200); a = await box();
ok(a.width > c.width + 200, 'Bigger fills the app');
await win.getByRole('button', { name: "I'm done" }).click();
await page.locator('.calls-screen').getByText('How many calls did you make?').waitFor(); await page.waitForTimeout(500); await shot('done');
await page.locator('.calls-screen').getByLabel('How many calls').fill('7');
await page.locator('.calls-screen').getByRole('button', { name: "I'm done" }).click();
await page.locator('.calls-screen').waitFor({ state: 'detached' }); ok(true, 'then it asks how many calls');
await page.getByRole('button', { name: 'Team view' }).click();
await page.locator('.calls-team').getByText('7 calls', { exact: true }).waitFor(); ok(true, 'the team sees 7 calls');
await app.close();
app = await start(); await standIn(app); page = await app.firstWindow(); page.setDefaultTimeout(20000);
await page.waitForURL(/127\.0\.0\.1:\d+\/$/, { timeout: 60000 }); await page.waitForSelector('.home-desk');
ok(await app.evaluate(async ({ session }) => (await session.fromPartition('persist:actblue').cookies.get({ name: 'signed' })).length === 1), 'opened again, ActBlue is still signed in');
await app.close();
console.log(bad.length ? `PROBLEMS\n${bad.join('\n')}` : 'all clean');
process.exit(bad.length ? 1 : 0);
