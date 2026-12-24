// The desktop app updates itself: it finds a newer version, downloads and checks it, offers it, and hands over to the
// setup file. With HQ_APP and HQ_SETUP + HQ_SETUP_VERSION (Windows, an installed older app and a real newer setup file)
// the real thing happens: the folders are swapped, the new version opens by itself, and what was saved is still there.
// Run: HQ_SERVER=<campaign-hq program> xvfb-run -a node tests/update.mjs [shots dir]
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { _electron } = require(process.env.HQ_PLAYWRIGHT || 'playwright');
const DESK = join(dirname(fileURLToPath(import.meta.url)), '../desktop');
const SHOTS = process.argv[2];
const bad = []; const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad.push(m); };
const until = async (f, t = 20000) => { const end = Date.now() + t; for (;;) { let v = null; try { v = await f(); } catch { /* not yet */ } if (v || Date.now() > end) return v; await new Promise((y) => setTimeout(y, 200)); } };
const REAL = process.env.HQ_SETUP;
const data = mkdtempSync(join(tmpdir(), 'hq-update-'));
const APP = process.env.HQ_APP || join(DESK, 'node_modules/electron/dist/electron');
const ARGS = ['--no-sandbox', `--user-data-dir=${join(data, 'user')}`, ...(process.env.HQ_APP ? [] : [DESK])];
const ready = () => { try { return JSON.parse(readFileSync(join(data, 'user', 'updates', 'ready.json'), 'utf8')); } catch { return null; } };

// The place new versions come from.
let live = null; let body = Buffer.from('x'); const asked = [];
const feed = createServer((q, r) => {
  asked.push(q.url);
  if (!live) { r.writeHead(404); r.end(); } else if (q.url === '/latest.json') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(live)); } else { r.writeHead(200); r.end(body); }
});
await new Promise((y) => feed.listen(0, '127.0.0.1', y));
const ENV = { ...process.env, HQ_DATA_DIR: join(data, 'hq'), HQ_UPDATE_FEED: `http://127.0.0.1:${feed.address().port}/` };
const goLive = (version, b, over = {}) => { body = b; live = { version, file: `Campaign-HQ-${version}.exe`, size: b.length, sha256: createHash('sha256').update(b).digest('hex'), ...over }; };
const start = () => _electron.launch({ executablePath: APP, args: ARGS, env: ENV, timeout: 60000 });
const home = (page) => page.waitForURL(/127\.0\.0\.1:\d+\/$/, { timeout: 60000 }).then(() => page.waitForSelector('.home-desk'));
const card = (page) => page.locator('#hq-desk-new');

let app = await start(); let page = await app.firstWindow(); page.setDefaultTimeout(20000);
await page.getByText('Who is this computer for?').waitFor({ timeout: 60000 });
await page.getByRole('button', { name: /The campaign team/ }).click(); await home(page);
await page.evaluate(async () => { const r = await fetch('/api/schedule/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hq-request': '1' }, body: JSON.stringify({ title: 'Kept through the update', date: '2030-01-02', start_time: '10:00', type_key: 'other' }) }); if (!r.ok) throw new Error(await r.text()); });
const names = () => page.evaluate(() => fetch('/api/bootstrap').then((r) => r.json()).then((b) => b.campaign.candidate_name + '|' + b.campaign.name));
const who = await names();
await until(() => asked.length > 0);
ok(asked.length > 0 && !(await card(page).count()), 'nothing is live yet: nothing is said');
const now = await app.evaluate(({ app: a }) => a.getVersion());

if (!REAL) {
  const sh = (words) => Buffer.from(`#!/bin/sh\n${words}\n`);
  goLive(now, sh('exit 0')); let n = asked.length; await until(() => asked.length > n + 1);
  ok(!ready() && !asked.some((u) => u.endsWith('.exe')), 'the same version is not downloaded again');
  goLive('99.0.0', sh('exit 0'), { sha256: 'a'.repeat(64) }); await until(() => asked.some((u) => u.endsWith('99.0.0.exe'))); await page.waitForTimeout(800);
  ok(!ready() && !(await card(page).count()), 'a download that is not right is thrown away');
  goLive('99.0.0', sh('exit 0'), { file: '../../evil.exe' }); n = asked.length; await until(() => asked.length > n + 1);
  ok(!ready() && !existsSync(join(data, 'evil.exe')), 'a file name that leaves its folder is refused');
  // A setup file that does not manage it: the app they have opens again.
  goLive('99.0.1', sh(`echo "$@" >> "${join(data, 'ran')}"; exit 2`));
  await card(page).waitFor(); if (SHOTS) await page.screenshot({ path: `${SHOTS}/update-card.png` });
  ok(ready()?.version === '99.0.1', 'a newer version is downloaded and offered');
  await app.evaluate(async ({ app: a }) => { const fs = process.getBuiltinModule('node:fs'); fs.chmodSync(`${a.getPath('userData')}/updates/Campaign-HQ-99.0.1.exe`, 0o755); });
  await card(page).getByRole('button', { name: 'Later' }).click(); await page.waitForTimeout(3500);
  ok(!(await card(page).count()) && !existsSync(join(data, 'ran')), 'Later leaves them alone');
  await app.close();
  app = await start(); page = await app.firstWindow(); page.setDefaultTimeout(20000);
  await page.getByRole('heading', { name: 'Getting the newest version' }).waitFor(); if (SHOTS) await page.screenshot({ path: `${SHOTS}/update-going.png` });
  ok(true, 'the next time the app opens, it goes in');
  await home(page);
  ok(readFileSync(join(data, 'ran'), 'utf8') === '/S /OPEN\n' && ready().tries === 1, 'it did not work: the version they have opens as always');
  ok(existsSync(join(data, 'hq', 'campaign-hq.db.before-update')), 'a copy of what is saved was kept first');
  await card(page).waitFor(); await card(page).getByRole('button', { name: 'Update now' }).click();
  await page.getByRole('heading', { name: 'Getting the newest version' }).waitFor(); await home(page);
  await page.waitForTimeout(3500);
  ok(ready().tries === 2 && !(await card(page).count()), 'after two tries it does not ask again for a day');
  await app.close();
  app = await start(); page = await app.firstWindow(); await home(page); ok(readFileSync(join(data, 'ran'), 'utf8').split('\n').length === 3, 'and the app opens straight away');
  await app.close();
} else {
  const asar = join(dirname(APP), 'resources', 'app.asar');
  goLive(process.env.HQ_SETUP_VERSION, readFileSync(REAL));
  await card(page).waitFor({ timeout: 180000 }); ok(true, 'the newer version came down and is offered');
  const gone = new Promise((y) => app.process().on('exit', y)); const t0 = Date.now();
  await card(page).getByRole('button', { name: 'Update now' }).click();
  await Promise.race([gone, new Promise((y) => setTimeout(y, 240000))]);
  const v = await until(() => { const s = readFileSync(asar).toString('latin1'); return s.includes(`"version": "${process.env.HQ_SETUP_VERSION}"`) || s.includes(`"version":"${process.env.HQ_SETUP_VERSION}"`); }, 240000);
  ok(v, `the new version is in place (${Math.round((Date.now() - t0) / 1000)} s after Update now)`);
  ok(!existsSync(`${dirname(APP)}.old`) || await until(() => !existsSync(`${dirname(APP)}.old`)), 'nothing of the old one is left behind');
  const list = () => execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'Campaign HQ.exe\'\\" | ForEach-Object { $_.CommandLine }"').toString();
  ok(await until(() => /Campaign HQ\.exe/.test(list()), 60000), 'and it opened by itself');
  // That one uses the everyday folders. Ours is opened on this test's folder to look at what was saved.
  execSync('taskkill /F /T /IM "Campaign HQ.exe"', { stdio: 'ignore' }); await new Promise((y) => setTimeout(y, 2500));
  app = await start(); page = await app.firstWindow(); page.setDefaultTimeout(30000); await home(page);
  ok((await app.evaluate(({ app: a }) => a.getVersion())) === process.env.HQ_SETUP_VERSION, 'opened again, it is the new version');
  ok((await names()) === who, `the campaign's name stays (${who})`);
  ok(await page.evaluate(() => fetch('/api/schedule/events?from=2030-01-01&to=2030-01-05').then((r) => r.json()).then((d) => d.items.some((e) => e.title === 'Kept through the update'))), 'what was saved is still there');
  await until(() => !ready()); ok(!ready(), 'the downloaded file is cleared away');
  await page.waitForTimeout(3500); ok(!(await card(page).count()), 'and it does not offer itself again');
  await app.close();
}
feed.close();
console.log(bad.length ? `PROBLEMS\n${bad.join('\n')}` : 'all clean');
process.exit(bad.length ? 1 : 0);
