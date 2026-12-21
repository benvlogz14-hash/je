// End-to-end check for the Connections hub's imports, against the full server with the sample campaign (all.mjs
// starts one for it with the sign-in connector allowed to read a page on this computer):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_PORT=4810 HQ_SIGNIN_ALLOW_LOCAL=1 HQ_SIGNIN_HEADLESS=1 HQ_BROWSER_PATH=/opt/pw-browsers/chromium-1243/chrome-linux/chrome \
//     $CARGO_TARGET_DIR/release/campaign-hq --dev --demo                  (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4810 node tests/e2e/imports.mjs
//
// The owner drops a VAN contact-history export whose date column has a name we cannot guess, fixes that one column on
// the mapping screen and imports it; the same file again adds nothing. The donor's page shows the door knock on their
// timeline ("From VAN export"), and the Field card counts it. Picking up exports from a folder: the next file with the
// same columns is imported by itself, a file with other columns waits under "Found, not imported". Sign-in and sync:
// a source pointing at a page this script serves is opened (headless), "Use this page" finds its table, it is imported,
// then synced again with nothing doubled; a VAN address is refused. A viewer sees the Field numbers without names.
// Pages are checked at 1440 and 390 px for console errors and sideways scrolling. Screenshots go to
// tests/e2e/shots/imports/ (and HQ_E2E_SHOT_DIR, as imp-*.png).

import { mkdir, mkdtemp, writeFile, utimes, copyFile, rm, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'imports');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4810').replace(/\/$/, '');

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return;
    fail(`console error on ${page.url()} (${who}): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
  });
}

async function settle(page, ms = 400) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function open(role, width = 1440, start = '/') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}`);
  await settle(page);
  if (start !== '/') { await page.goto(`${BASE}${start}`); await settle(page); }
  return page;
}

async function waitText(page, sel, text, msg, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await page.locator(sel).first().innerText().catch(() => '');
    if (t.includes(text)) { ok(msg); return true; }
    await page.waitForTimeout(200);
  }
  fail(msg);
  return false;
}

async function shot(page, name) {
  await mkdir(SHOTS, { recursive: true });
  const file = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  if (EXTRA) { await mkdir(EXTRA, { recursive: true }); await copyFile(file, join(EXTRA, `${name}.png`)); }
}

async function noSideways(page, what) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  check(w[0] <= w[1] + 1, `${what}: no sideways scroll (${w[0]} <= ${w[1]})`);
}

async function api(page, method, path, body) {
  const r = await page.request.fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-hq-request': '1' }, data: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch { /* none */ }
  return { status: r.status(), json };
}

// A tiny "outside tool" with a sign-in page and a report table.
function standIn() {
  let rows = [
    ['T-9001', 'Text', 'Sam Sample', 'sam.sample@example.org', 'Replied', '12/20/2026 10:15 AM'],
    ['T-9002', 'Text', 'Pat Example', 'pat.example@example.org', 'Sent', '12/20/2026 11:00 AM'],
  ];
  const page = () => `<!doctype html><html><head><title>Texting report</title></head><body>
    <h1>Replies this week</h1>
    <table><thead><tr><th>Message ID</th><th>Channel</th><th>Name</th><th>Email</th><th>Status</th><th>Sent at</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page());
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/reports`, add: (row) => rows.push(row) })));
}

const HEAD = 'VANID,Last Name,First Name,Zip5,Preferred Email,Contact Type,Result,When we knocked,Canvassed By';

async function main() {
  browser = await chromium.launch();
  const folder = await mkdtemp(join(tmpdir(), 'hq-e2e-downloads-'));
  const stand = await standIn();
  try {
    // ---- a donor from the sample campaign to knock on
    const owner = await open('owner', 1440, '/settings/connections/imports');
    const donors = await api(owner, 'GET', '/api/fundraising/donors?limit=50');
    const d = ((donors.json && donors.json.items) || []).find((x) => x.email && x.zip);
    check(!!d, 'found a sample donor with an email and ZIP');
    if (!d) throw new Error('no donor');
    const first = d.first_name || 'Sample';
    const last = d.last_name || 'Donor';
    const fullName = `${first} ${last}`;
    const today = new Date();
    const mdy = `${today.getMonth() + 1}/${today.getDate()}/${today.getFullYear()}`;
    const csv = `${HEAD}\n880001,${last},${first},${d.zip},${d.email},Walk,Talked to,${mdy},Rosa M.\n880002,Doe,Jordan,06511,,Walk,Not Home,${mdy},Rosa M.\n`;

    // ---- drop the file, fix the date column, import
    await owner.setInputFiles('.imp-drop input[type=file]', { name: 'van-knocks-e2e.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await owner.waitForSelector('.imp-cols__row', { timeout: 15000 }).then(() => ok('mapping screen opened'), () => fail('mapping screen opened'));
    await waitText(owner, '.hq-sheet, [role=dialog]', 'Pick the date column', 'the unguessed date column is flagged');
    await owner.waitForTimeout(800);
    await shot(owner, 'imp-mapping');
    const row = owner.locator('.imp-cols__row', { hasText: 'When we knocked' });
    await row.locator('select').selectOption({ label: 'Date' });
    await settle(owner, 600);
    const importBtn = owner.getByRole('button', { name: /^Import 2 lines$/ });
    check(await importBtn.isEnabled().catch(() => false), 'Import is ready after fixing one column (2 new lines)');
    await importBtn.click();
    await waitText(owner, '.hq-sheet, [role=dialog]', 'Imported', 'the import finished');
    await owner.getByRole('button', { name: 'Done' }).click();
    await settle(owner);

    // ---- the same file again: remembered, nothing doubled
    await owner.setInputFiles('.imp-drop input[type=file]', { name: 'van-knocks-e2e.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await waitText(owner, '.hq-sheet, [role=dialog]', 'Read the way you set it up', 'the column choice is remembered for this layout');
    await waitText(owner, '.hq-sheet, [role=dialog]', '2, left alone', 'the same rows again are already here');
    await owner.getByRole('button', { name: 'Cancel' }).click();
    await settle(owner);

    // ---- the timeline and the Field card
    await owner.goto(`${BASE}/fundraising/donors/${d.id}`);
    await settle(owner, 800);
    await waitText(owner, '.imp-tl', 'Door knock', 'the door knock is on the donor\'s timeline');
    await waitText(owner, '.imp-tl', 'From VAN export', 'it says where it came from');
    await owner.locator('.imp-tl').scrollIntoViewIfNeeded();
    await shot(owner, 'imp-timeline');
    await owner.goto(`${BASE}/fundraising/field`);
    await settle(owner, 800);
    await waitText(owner, '.imp-field', 'Doors knocked this week', 'the Field card shows this week\'s doors');
    const doors = await api(owner, 'GET', '/api/imports/field');
    check(doors.json && doors.json.doors_week >= 2, `the Field numbers count the new knocks (${doors.json && doors.json.doors_week} this week)`);
    await shot(owner, 'imp-field');

    // ---- picking up exports from a folder
    const on = await api(owner, 'PUT', '/api/imports/folder', { on: true, path: folder });
    check(on.status === 200, 'picking up exports switched on for a folder');
    const next = `${HEAD}\n880003,Lane,Morgan,06511,,Walk,Talked to,${mdy},Rosa M.\n`;
    const f1 = join(folder, 'van-knocks-next.csv');
    const f2 = join(folder, 'something-else.csv');
    await writeFile(f1, next);
    await writeFile(f2, 'Colour,Shape\nred,round\n');
    const old = new Date(Date.now() - 120000);
    await utimes(f1, old, old);
    await utimes(f2, old, old);
    await api(owner, 'POST', '/api/imports/folder/scan');
    await owner.waitForTimeout(1200);
    const scan = await api(owner, 'POST', '/api/imports/folder/scan');
    const rep = (scan.json && scan.json.report) || {};
    check((rep.imported || []).length === 1, 'the file with known columns was imported by itself');
    check((rep.no_layout || []).length === 1, 'the file with other columns waits for a layout');
    const again = await api(owner, 'POST', '/api/imports/folder/scan');
    check(((again.json && again.json.report && again.json.report.imported) || []).length === 0, 'each file is imported once');
    check((await readdir(folder)).length === 2, 'the files are left where they were');
    await owner.goto(`${BASE}/settings/connections/imports`);
    await settle(owner, 800);
    await waitText(owner, 'main', 'Found, not imported', 'the page lists the file waiting for a layout');
    await waitText(owner, 'main', 'came in from VAN', 'the page shows the last pick-up');
    await waitText(owner, 'main', 'Campaign HQ daily', 'the export recipe is on the page');
    await noSideways(owner, 'Import files 1440');

    // ---- sign-in and sync
    await owner.goto(`${BASE}/settings/connections/signin`);
    await settle(owner);
    owner.__expect4xx = true;
    const refused = await api(owner, 'POST', '/api/imports/signin', { name: 'VAN', start_url: 'https://www.votebuilder.com/' });
    owner.__expect4xx = false;
    check(refused.status === 422 && /party data rules/i.test((refused.json && refused.json.error && refused.json.error.message) || JSON.stringify(refused.json)), 'a VAN address is refused with the reason');
    await owner.getByRole('button', { name: 'Add a source' }).first().click();
    await owner.getByLabel('Name').fill('Texting replies');
    await owner.getByLabel('Address to start at').fill(stand.url);
    await owner.getByRole('button', { name: 'Add', exact: true }).click();
    await settle(owner, 600);
    const card = owner.locator('section.hq-section', { hasText: 'Texting replies' });
    await card.getByRole('button', { name: 'Open and sign in' }).click();
    await card.getByRole('button', { name: 'Use this page' }).waitFor({ timeout: 30000 }).then(() => ok('the browser window opened'), () => fail('the browser window opened'));
    await card.getByRole('button', { name: 'Use this page' }).click();
    await waitText(owner, '.hq-sheet, [role=dialog]', 'Message ID', 'Use this page found the table', 20000);
    await owner.getByRole('button', { name: 'Use this table' }).first().click();
    await owner.waitForSelector('.imp-cols__row', { timeout: 15000 }).then(() => ok('the table opened on the mapping screen'), () => fail('the table opened on the mapping screen'));
    await settle(owner, 600);
    const imp = owner.getByRole('button', { name: /^Import 2 lines$/ });
    if (await imp.isEnabled().catch(() => false)) {
      await imp.click();
      await waitText(owner, '.hq-sheet, [role=dialog]', 'Imported', 'the page\'s rows were imported');
      await owner.getByRole('button', { name: 'Done' }).click();
    } else fail('the page\'s table was ready to import');
    await settle(owner, 800);
    stand.add(['T-9003', 'Text', 'Lee Sample', 'lee.sample@example.org', 'Replied', '12/21/2026 9:00 AM']);
    await card.getByRole('button', { name: 'Sync now' }).click();
    await waitText(owner, 'body', 'Read 3 rows; new: 1 text', 'Sync now read the page again', 40000);
    const src = await api(owner, 'GET', '/api/imports/signin');
    const mine = ((src.json && src.json.items) || []).find((x) => x.name === 'Texting replies');
    check(mine && mine.status === 'ready' && mine.last_new === 1, `the second sync added only the new row (${mine && mine.last_new})`);
    await settle(owner, 600);
    await shot(owner, 'imp-signin');
    await noSideways(owner, 'Sign-in and sync 1440');
    await owner.context().close();

    // ---- every page at 390 px, and the viewer
    for (const path of ['/settings/connections/imports', '/settings/connections/van', '/settings/connections/signin', '/fundraising/field', `/fundraising/donors/${d.id}`]) {
      const p = await open('owner', 390, path);
      await settle(p, 800);
      await noSideways(p, `${path} 390`);
      await p.context().close();
    }
    const viewer = await open('viewer', 1440, '/fundraising/field');
    await settle(viewer, 800);
    const vt = await viewer.locator('main').innerText().catch(() => '');
    check(vt.includes('Doors knocked this week'), 'a viewer sees the Field numbers');
    check(!vt.includes(fullName) && !vt.includes('People who gave after a knock'), 'a viewer sees no names');
    await viewer.context().close();
  } catch (e) {
    fail(`stopped: ${e.message}`);
  } finally {
    stand.server.close();
    await rm(folder, { recursive: true, force: true }).catch(() => {});
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} problem(s)` : '\nAll imports checks passed');
  process.exit(failures.length ? 1 : 0);
}

main();
