// The demo program (desktop/main.js, DEMO): it opens filled with the made-up sample campaign, keeps what somebody does
// in it, and "Start the demo over" puts it back. It leaves the real program's folder alone.
// Run: HQ_SERVER=<campaign-hq program> xvfb-run -a node tests/demo.mjs [shots dir]
// With HQ_DEMO_APP (Windows, the installed demo) it tries that very program, in the folder it really uses.
import { createRequire } from 'node:module';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const { _electron } = createRequire(import.meta.url)(process.env.HQ_PLAYWRIGHT || 'playwright');
const DESK = join(dirname(fileURLToPath(import.meta.url)), '../desktop');
const SHOTS = process.argv[2]; const bad = [];
const ok = (c, m) => { console.log(c ? '  ok  ' : '  FAIL', m); if (!c) bad.push(m); };
const REAL = process.env.HQ_DEMO_APP;
const conf = REAL ? process.env.APPDATA : mkdtempSync(join(tmpdir(), 'hq-demo-'));
const start = async () => {
  const app = await _electron.launch({ executablePath: REAL || join(DESK, 'node_modules/electron/dist/electron'), args: REAL ? ['--no-sandbox'] : ['--no-sandbox', DESK],
    env: REAL ? process.env : { ...process.env, XDG_CONFIG_HOME: conf, HQ_SHELL_DEMO: '1', HQ_DATA_DIR: '' }, timeout: 60000 });
  const page = await app.firstWindow(); page.setDefaultTimeout(60000); page.on('pageerror', (e) => bad.push(e.message));
  return { app, page };
};
const get = (page, path) => page.evaluate((p) => fetch(p, { headers: { 'X-HQ-Request': '1' } }).then((r) => r.json()), path);
const people = async (page) => (await get(page, '/api/people')).total;
let { app, page } = await start();
await page.getByText('Who is this computer for?').waitFor();
if (SHOTS) await page.screenshot({ path: `${SHOTS}/demo-who.png` });
await page.getByRole('button', { name: /The campaign team/ }).click();
await page.waitForSelector('.home-desk');
ok(await page.getByText('Sample data', { exact: true }).count(), 'it opens filled, and says it is sample data');
const first = await people(page); ok(first > 20, `there are people in it (${first})`);
ok(existsSync(join(conf, 'campaign-hq-demo', 'sample', 'campaign-hq.db')), 'it has a folder of its own');
if (!REAL) ok(!existsSync(join(conf, 'campaign-hq-desktop')) && !existsSync(join(conf, 'Campaign HQ')), "the real program's folder is not made");
const words = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.map((i) => i.label).join('|'));
ok(/Start the demo over/.test(words) && !/new version|address/.test(words), 'its menu has Start over, and nothing about updates');
if (SHOTS) { await page.waitForTimeout(1500); await page.screenshot({ path: `${SHOTS}/demo-home.png` }); }
for (const p of ['/analytics', '/people', '/lists', '/pathways', '/inbox', '/schedule', '/fundraising', '/field', '/finance', '/finance/compliance', '/automations', '/team', '/settings/connections']) {
  await page.evaluate((u) => { location.href = u; }, p); await page.waitForTimeout(400); await page.waitForSelector('h1'); await page.waitForTimeout(900);
  const said = await page.evaluate(() => document.body.innerText);
  ok(!/could not find that page|something went wrong/i.test(said), `${p} opens`);
}
await page.evaluate(() => { location.href = '/'; }); await page.waitForTimeout(400); await page.waitForSelector('.home-desk');
const made = await page.evaluate(() => fetch('/api/people', { method: 'POST', headers: { 'X-HQ-Request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Added In The Demo' }) }).then((r) => r.status));
ok(made < 300 && await people(page) === first + 1, 'somebody can be added');
await app.close();
({ app, page } = await start());
await page.waitForSelector('.home-desk');
ok(await people(page) === first + 1, 'closed and opened again, what was added is still there');
await app.evaluate(({ dialog, Menu }) => { dialog.showMessageBox = async () => ({ response: 0 }); Menu.getApplicationMenu().items[0].submenu.items.find((i) => /over/.test(i.label)).click(); });
await page.getByText('Who is this computer for?').waitFor();
await page.getByRole('button', { name: /The campaign team/ }).click();
await page.waitForSelector('.home-desk');
ok(await people(page) === first, 'started over, it is as it was the first time');
await app.close();
console.log(bad.length ? `FAILED: ${bad.join('; ')}` : 'the demo works'); process.exit(bad.length ? 1 : 0);
