// End-to-end check for Settings, Connections, against the full server with the sample campaign and the local
// stand-in for OpenFEC, Mobilize, Action Network, Slack and Twilio (all.mjs starts one):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_PORT=4840 HQ_CONNECTIONS_STANDIN=1 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo          (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4840 node tests/e2e/connections.mjs
//
// The owner opens the hub (every group, the sample statuses, the coming-soon cards), sees the Home banner, connects OpenFEC with a stand-in key (a refused key first: plain words, nothing saved),
// sees "saved, ends in ..." and never the key, presses Test (the stand-in now refuses that key), sees the card and
// the Home banner say it needs attention, disconnects it and sees OpenFEC leave the banner. Slack's Test asks first.
// A viewer and staff get no hub and no banner. 1440 and 390 px: no console errors, no sideways scrolling.
// Screenshots go to tests/e2e/shots/connections/ (and HQ_E2E_SHOT_DIR, as conn-*.png).

import { mkdir, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'connections');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4840').replace(/\/$/, '');
const PATH = '/settings/connections';
const KEY = 'flakykeyE2E' + Date.now().toString(36) + 'Ab12';

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return;
    if (m.type() === 'warning' && !/icon/i.test(t)) return;
    fail(`console ${m.type()} on ${page.url()} (${who}): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
  });
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function open(role, width = 1440, path = PATH) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(path)}`);
  await settle(page);
  if (!page.url().includes(path)) { await page.goto(`${BASE}${path}`); await settle(page); }
  return page;
}

async function go(page, path) {
  await page.goto(`${BASE}${path}`);
  await settle(page);
}

async function waitText(page, text, msg, timeout = 15000, where = 'main') {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await page.locator(where).innerText().catch(() => '');
    if (t.includes(text)) { ok(msg); return true; }
    await page.waitForTimeout(250);
  }
  const seen = await page.locator(where).innerText().catch(() => '');
  fail(`${msg} (no "${text}"; saw: ${seen.replace(/\s+/g, ' ').slice(0, 300)})`);
  return false;
}

async function noSideways(page, what) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  check(w[0] <= w[1] + 1, `${what}: no sideways scroll (${w[0]} <= ${w[1]})`);
}

async function save(name, take) {
  await mkdir(SHOTS, { recursive: true });
  const file = join(SHOTS, `${name}.png`);
  await take(file);
  if (EXTRA) { await mkdir(EXTRA, { recursive: true }); await copyFile(file, join(EXTRA, `conn-${name}.png`)); }
}

const card = (page, id) => page.locator(`#conn-${id}`);
// Opens a row (Test, Disconnect and the steps are inside).
const more = async (page, id) => { const b = card(page, id).locator('.conn-row__open'); if (await b.getAttribute('aria-expanded') !== 'true') await b.click(); };
const sheet = (page) => page.locator('[role="dialog"]').last();

async function main() {
  browser = await chromium.launch();
  try {
    // ---- the hub
    console.log('owner at 1440 px');
    const page = await open('owner', 1440);
    await waitText(page, 'Extras', 'the page shows its rows');
    const text = await page.locator('main').innerText();
    for (const n of ['ActBlue', 'OpenFEC', 'Mobilize', 'Action Network', 'Slack', 'Twilio', 'Colorado voter file', 'Google Calendar', 'Daisychain', 'Pingdex', 'Zoom']) check(text.includes(n), `card ${n}`);
    check((await card(page, 'actblue').innerText()).includes('Sample'), 'ActBlue shows its sample status');
    check((await card(page, 'google').innerText()).includes('Not connected'), 'Google Calendar starts not connected in the sample');
    check((await card(page, 'daisychain').innerText()).includes('Import files'), 'Daisychain comes in with a file');
    check((await card(page, 'openfec').innerText()).includes('Not connected'), 'OpenFEC starts not connected');
    await more(page, 'openfec');
    await page.locator('#conn-openfec summary').click();
    await waitText(page, 'api.data.gov', 'OpenFEC shows how to get the key');
    await noSideways(page, 'hub 1440');
    await save('hub-1440', (f) => page.screenshot({ path: f, fullPage: true }));

    // ---- a refused key: plain words, nothing saved
    await card(page, 'openfec').getByRole('button', { name: 'Connect', exact: true }).click();
    await page.waitForTimeout(400);
    page.__expect4xx = true;
    await sheet(page).locator('input').first().fill('badkeyE2E0123456789');
    await sheet(page).getByRole('button', { name: 'Test and save' }).click();
    await waitText(page, 'did not accept', 'a refused key says so in plain words', 10000, '[role="dialog"]');
    page.__expect4xx = false;
    // ---- a working key
    await sheet(page).locator('input').first().fill(KEY);
    await sheet(page).getByRole('button', { name: 'Test and save' }).click();
    await page.waitForTimeout(800);
    await settle(page);
    await more(page, 'openfec');
    const c1 = await card(page, 'openfec').innerText();
    check(c1.includes('Connected') && !c1.includes('Not connected'), 'OpenFEC is connected');
    check(c1.includes(`saved, ends in ${KEY.slice(-4)}`), 'the key shows only as its last four');
    const html = await page.content();
    check(!html.includes(KEY), 'the key is nowhere on the page');
    const got = await page.evaluate(async () => (await fetch('/api/connections', { headers: { 'X-HQ-Request': '1' } })).text());
    check(!got.includes(KEY), 'the key is not in the answer from the server');
    await save('openfec-connected', (f) => card(page, 'openfec').screenshot({ path: f }));

    // ---- Test: the stand-in now refuses that key
    await card(page, 'openfec').getByRole('button', { name: 'Test', exact: true }).click();
    await page.waitForTimeout(1200);
    await settle(page);
    await more(page, 'openfec');
    check((await card(page, 'openfec').innerText()).includes('Needs attention'), 'after a failed Test OpenFEC needs attention');
    check((await card(page, 'openfec').innerText()).includes('did not accept'), 'and says why');

    // ---- Slack asks before posting
    // Slack has its own screen; the alerts-only address is folded away at the bottom of it.
    await card(page, 'slack').getByRole('link', { name: 'Connect', exact: true }).click();
    await settle(page);
    await page.locator('.slack-old summary').click();
    await page.locator('.slack-old input').fill('https://hooks.slack.com/services/TE2E/BE2E/e2etestwebhook');
    await page.getByRole('button', { name: 'Save address' }).click();
    await settle(page);
    await go(page, PATH);
    await more(page, 'slack');
    await card(page, 'slack').getByRole('button', { name: 'Test', exact: true }).click();
    await waitText(page, 'Post a test message in Slack?', 'Slack asks before posting', 5000, 'body');
    await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(400);
    check((await card(page, 'slack').innerText()).includes('Post in Slack when'), 'Slack shows its alert switches');

    // ---- Action Network brings people in by itself
    await card(page, 'actionnetwork').getByRole('button', { name: 'Connect', exact: true }).click();
    await page.waitForTimeout(400);
    await sheet(page).locator('input').first().fill('an-e2e-key-' + Date.now());
    await sheet(page).getByRole('button', { name: 'Test and save' }).click();
    await settle(page);
    let there = 0;
    for (let i = 0; i < 40 && !there; i++) {
      there = (await page.evaluate(async () => (await fetch('/api/people?tag=Action%20Network', { headers: { 'X-HQ-Request': '1' } })).json())).items.length;
      if (!there) await page.waitForTimeout(500);
    }
    check(there > 0, 'its people are in People by themselves');
    await save('actionnetwork', (f) => card(page, 'actionnetwork').screenshot({ path: f }));
    check((await card(page, 'callhub').innerText()).includes('Import files'), 'CallHub comes in with a file');

    // ---- Home banner shows OpenFEC
    await go(page, '/');
    await waitText(page, 'connections need attention', 'Home banner shows the problems');
    const home = await page.locator('main').innerText();
    check(home.includes('OpenFEC') && !home.includes('Google Calendar'), 'the banner names OpenFEC, not Google Calendar');
    await noSideways(page, 'home 1440');
    await save('home-banner-1440', (f) => page.locator('.conn-health').screenshot({ path: f }));

    // ---- Disconnect OpenFEC: it leaves the banner
    await go(page, `${PATH}#conn-openfec`);
    await card(page, 'openfec').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForTimeout(300);
    await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForTimeout(800);
    await settle(page);
    check((await card(page, 'openfec').innerText()).includes('Not connected'), 'OpenFEC is disconnected');
    await more(page, 'slack');
    await card(page, 'slack').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForTimeout(300);
    await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForTimeout(800);
    await go(page, '/');
    await page.waitForTimeout(1500);
    const left = await page.locator('.conn-health').innerText().catch(() => '');
    check(!left.includes('OpenFEC'), `OpenFEC left the banner (${left.replace(/\s+/g, ' ').slice(0, 160)})`);
    await page.context().close();

    // ---- phone width
    console.log('owner at 390 px');
    const phone = await open('owner', 390);
    await waitText(phone, 'Extras', 'the hub at phone width');
    await noSideways(phone, 'hub 390');
    await save('hub-390', (f) => phone.screenshot({ path: f, fullPage: false }));
    await card(phone, 'mobilize').scrollIntoViewIfNeeded();
    await card(phone, 'mobilize').getByRole('button', { name: 'Connect', exact: true }).click();
    await phone.waitForTimeout(500);
    await save('sheet-390', (f) => phone.screenshot({ path: f }));
    await noSideways(phone, 'connect sheet 390');
    await phone.keyboard.press('Escape');
    await go(phone, '/');
    await waitText(phone, 'Raised', 'Home at phone width');
    await noSideways(phone, 'home 390');
    await save('home-390', (f) => phone.screenshot({ path: f, fullPage: false }));
    await phone.context().close();

    // ---- an invite link with no web address says it only works on this computer
    {
      const p = await open('owner', 1440, '/settings/people');
      await p.getByRole('button', { name: /Invite/ }).first().click();
      const d = p.getByRole('dialog');
      await d.getByLabel(/their name/i).fill('Kim Po');
      await d.getByLabel(/their email/i).fill(`kim${Date.now()}@example.org`);
      await d.getByRole('button', { name: 'Make the invite link' }).click();
      await waitText(p, 'only works on this computer', 'the invite link says it only works on this computer', 8000, '[role=dialog]');
    }

    // ---- search in the candidate's simple view still finds a person by name
    {
      const p = await open('candidate', 1366, '/');
      await p.getByRole('button', { name: 'Later' }).click({ timeout: 3000 }).catch(() => {});
      await p.waitForTimeout(600);
      await p.getByRole('button', { name: 'Search' }).first().click();
      await p.getByRole('dialog').locator('input').fill('Cynthia ');
      await waitText(p, '@example.', 'the candidate can find a person by name', 8000, '[role=dialog]');
    }

    // ---- other people: no hub, no banner
    for (const [role, width] of [['staff', 1440], ['viewer', 390]]) {
      console.log(`${role} at ${width} px`);
      const p = await open(role, width, '/');
      await settle(p, 900);
      const t = await p.locator('main').innerText();
      check(!(await p.locator('.conn-health').count()) && !t.includes('Open Connections'), `${role}: no connections banner on Home`);
      const r = await p.evaluate(async () => (await fetch('/api/connections/health', { headers: { 'X-HQ-Request': '1' } })).json());
      check(Array.isArray(r.items) && r.items.length === 0, `${role}: the health list is empty`);
      p.__expect4xx = true;
      const s = await p.evaluate(async () => (await fetch('/api/connections', { headers: { 'X-HQ-Request': '1' } })).status);
      check(s === 403, `${role}: the hub's list is refused (${s})`);
      p.__expect4xx = false;
      await noSideways(p, `${role} home ${width}`);
      await p.context().close();
    }
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} failed` : '\nAll connections checks passed');
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
