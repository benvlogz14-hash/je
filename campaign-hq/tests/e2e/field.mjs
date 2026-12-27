// End-to-end check for Field (door knocking from the campaign's own voter file), against the full server with the
// sample campaign (all.mjs starts one for it):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_PORT=4820 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo          (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4820 node tests/e2e/field.mjs
//
// The owner drops a voter file whose voter ID column has a name we cannot guess, fixes it on the mapping screen,
// ticks the use agreement and imports it. They pick that town's voters on Target lists (the count updates), cut them
// into walk lists, give one to a staff member with a due date and make a share link. The staff member opens it on a
// 390 px phone, saves a door, goes offline (context.setOffline), saves two more ("2 waiting to sync"), comes back
// online and they sync. The voter's page and the dashboard show the knocks; the share link opens the list without an
// account and shows no last names. Every Field page is checked at 1440 and 390 px for console errors and sideways
// scrolling. Screenshots go to tests/e2e/shots/field/ (and HQ_E2E_SHOT_DIR, as field-*.png).

import { mkdir, mkdtemp, writeFile, rm, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'field');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4820').replace(/\/$/, '');

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const t = m.text();
    if (/Failed to load resource|net::ERR_INTERNET_DISCONNECTED/.test(t)) return;
    if (m.type() === 'warning' && !/icon/i.test(t)) return;
    fail(`console ${m.type()} on ${page.url()} (${who}): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx && !(r.status() === 401 && u.pathname === '/api/bootstrap' && !who.startsWith('owner') && !who.startsWith('staff') && !who.startsWith('viewer'))) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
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
  if (role) await page.goto(`${BASE}/dev/login?as=${role}`);
  await settle(page);
  if (start !== '/') { await page.goto(`${BASE}${start}`); await settle(page); }
  return page;
}

async function waitText(page, sel, text, msg, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await page.locator(sel).first().innerText().catch(() => '');
    if (t.includes(text)) { ok(msg); return true; }
    await page.waitForTimeout(250);
  }
  fail(`${msg} (no "${text}")`);
  return false;
}

async function api(page, method, path, body) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, headers: { 'Content-Type': 'application/json', 'X-HQ-Request': '1' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, body]);
}

async function noSideways(page, what) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  check(w[0] <= w[1] + 1, `${what}: no sideways scroll (${w[0]} <= ${w[1]})`);
}

async function shot(page, name) {
  await mkdir(SHOTS, { recursive: true });
  const file = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  if (EXTRA) { await mkdir(EXTRA, { recursive: true }); await copyFile(file, join(EXTRA, `${name}.png`)); }
}

// A small voter file for a made-up town. "Elector Number" is a name we cannot guess, so it is mapped by hand.
function voterFile() {
  const rows = [['Elector Number', 'First Name', 'Last Name', 'House Number', 'Street Name', 'Street Type', 'Unit Number', 'City', 'Zip Code', 'Party', 'Birth Year']];
  const streets = [['Piñon', 'Dr'], ['Cholla', 'St']];
  let n = 0;
  for (const [st, ty] of streets) {
    for (let h = 1; h <= 12; h++) {
      const people = h % 4 === 0 ? 2 : 1;
      for (let p = 0; p < people; p++) {
        n++;
        rows.push([`9${String(n).padStart(8, '0')}`, ['Avery', 'Rowan', 'Quinn', 'Sage', 'Ellis'][n % 5], ['Marsh', 'Tilden', 'Okafor', 'Lindqvist'][n % 4],
          String(h * 2 - (h % 2)), st, ty, '', 'Test Mesa', '80999', n % 3 === 0 ? 'UAF' : 'DEM', String(1950 + (n * 7) % 50)]);
      }
    }
  }
  return { csv: rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n', voters: n };
}

async function main() {
  browser = await chromium.launch();
  const dir = await mkdtemp(join(tmpdir(), 'hq-field-'));
  try {
    // ---- import through the mapping screen
    console.log('  import');
    const owner = await open('owner', 1440, '/field/voters');
    const { csv, voters } = voterFile();
    const file = join(dir, 'test-mesa-voters.csv');
    await writeFile(file, csv);
    await owner.setInputFiles('input[type=file]', file);
    await waitText(owner, '.hq-sheet, [role=dialog]', 'Check the columns', 'the mapping sheet opens');
    await waitText(owner, '[role=dialog]', 'Voter ID', 'the voter ID row is shown');
    const sel = owner.locator('select[aria-label="Voter ID"]');
    check(await sel.inputValue() === '', 'the voter ID column could not be guessed');
    await sel.selectOption('Elector Number');
    await settle(owner);
    const tick = owner.getByText('The campaign will use the voter file for election purposes only');
    if (await tick.count()) { await tick.click(); ok('the use agreement is ticked once'); }
    await owner.getByRole('button', { name: 'Import the voters' }).click();
    await waitText(owner, 'main', `${voters} new`, `the import says ${voters} new`, 30000);
    const status = await api(owner, 'GET', '/api/field/status');
    check(status.body && !!status.body.agreed, 'the use agreement is remembered');

    // ---- target list and walk lists
    console.log('  target list');
    await owner.goto(`${BASE}/field/universe`);
    await settle(owner);
    const before = await owner.locator('.fld-big').innerText();
    await owner.locator('.hq-chip__btn', { hasText: 'Test Mesa' }).click();
    await waitText(owner, '.fld-universe__count', `${voters} voters`, 'the count updates for one town');
    await owner.locator('.fld-universe__count').getByText(/At \d+ doors/).waitFor();
    check(before !== (await owner.locator('.fld-big').innerText()), 'the count changed from every voter');
    await waitText(owner, '.fld-universe__count', 'in Test Mesa', 'the filters are described in plain words');
    await shot(owner, 'field-universe');
    await noSideways(owner, 'target lists 1440');
    await owner.locator('.fld-universe__count input[type=number]').fill('10');
    await owner.getByRole('button', { name: /Cut into (about \d+ )?walk lists/ }).click();
    await owner.waitForURL(/\/field\/lists$/);
    await settle(owner);
    const lists = await api(owner, 'GET', '/api/field/lists');
    const mine = (lists.body.lists || []).filter((l) => l.name.startsWith('Test Mesa'));
    check(mine.length >= 2, `cut into ${mine.length} walk lists of about 10 doors`);
    check(mine.every((l) => l.doors <= 13), 'no list is far over 10 doors');
    const list = mine[0];

    // ---- assign with a due date, make a share link
    console.log('  assign');
    const phone = await open('staff', 390);
    const me = await api(phone, 'GET', '/api/bootstrap');
    const team = await api(owner, 'GET', '/api/field/team');
    const staff = (team.body.people || []).find((p) => p.id === me.body.user.id);
    check(!!staff, 'the staff member can be given a list');
    await owner.goto(`${BASE}/field/lists/${list.id}`);
    await settle(owner);
    await owner.locator('select').first().selectOption(staff.id);
    await settle(owner);
    const due = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
    await owner.locator('input[type=date]').fill(due);
    await settle(owner, 800);
    const got = await api(owner, 'GET', `/api/field/lists/${list.id}`);
    check(got.body.list.assignee_id === staff.id && got.body.list.due_date === due, 'given to staff with a due date');
    const first = got.body.doors[0];
    check(/^\d+ /.test(first.address) && first.side === 'odd', `walking order starts on the odd side (${first.address})`);
    await owner.getByPlaceholder('Their name, so results say who knocked').fill('Pat Volunteer');
    await owner.getByRole('button', { name: 'Make a link' }).click();
    await owner.locator('.fld-code').waitFor();
    const link = (await owner.locator('.fld-code').innerText()).trim();
    check(link.includes('/walk/'), 'a share link is made');

    // ---- canvass on the phone, offline and back
    console.log('  canvass at 390 px');
    await phone.goto(`${BASE}/field/mine`);
    await settle(phone);
    await waitText(phone, 'main', list.name, 'the staff member sees the list under My lists');
    await phone.locator('.hq-card', { hasText: list.name }).first().click();
    await phone.waitForURL(/\/field\/canvass\//);
    await settle(phone);
    await waitText(phone, '.fld-phone', 'What to say', 'the script shows at the top');
    await shot(phone, 'field-canvass');
    await noSideways(phone, 'canvassing 390');
    await phone.getByRole('button', { name: /Start at the first door|Next door/ }).click();
    await phone.getByRole('button', { name: 'Talked', exact: true }).click();
    await phone.getByRole('button', { name: '1 Strong yes' }).click();
    await phone.locator('.hq-chip__btn', { hasText: 'Housing costs' }).first().click().catch(() => {});
    await phone.locator('.hq-chip__btn', { hasText: 'yard sign' }).first().click();
    await phone.locator('textarea').fill('Friendly, wants a sign.');
    await shot(phone, 'field-canvass-door');
    await noSideways(phone, 'a door at 390');
    await phone.getByRole('button', { name: 'Save and go to the next door' }).click();
    await waitText(phone, '.fld-sync', 'All saved', 'the first door is sent');

    await phone.context().setOffline(true);
    await phone.evaluate(() => window.dispatchEvent(new Event('offline')));
    await phone.getByRole('button', { name: 'Not home', exact: true }).click();
    await phone.getByRole('button', { name: 'Save and go to the next door' }).click();
    await phone.getByRole('button', { name: 'Refused', exact: true }).click();
    await phone.getByRole('button', { name: 'Save and go to the next door' }).click();
    await waitText(phone, '.fld-sync', '2 waiting to sync', 'offline: 2 waiting to sync');
    await phone.getByRole('button', { name: 'List' }).click();
    await waitText(phone, '.fld-doors', '(not sent)', 'unsent doors are marked on the list');
    await shot(phone, 'field-canvass-offline');
    await phone.context().setOffline(false);
    await phone.evaluate(() => window.dispatchEvent(new Event('online')));
    await waitText(phone, '.fld-sync', 'All saved', 'back online: everything syncs', 20000);
    const after = await api(phone, 'GET', `/api/field/canvass/${list.id}`);
    const done = after.body.doors.filter((d) => d.result).length;
    check(done === 3, `the server has 3 doors done (${done})`);

    // ---- the voter page and dashboard
    console.log('  results');
    const talkedDoor = after.body.doors.find((d) => d.result === 'talked');
    const vid = talkedDoor.voters[0].id;
    await owner.goto(`${BASE}/field/voters/${vid}`);
    await settle(owner);
    await waitText(owner, 'main', 'Talked, support 1 of 5', 'the voter page shows the knock with its support');
    await waitText(owner, 'main', 'Friendly, wants a sign.', 'and the note');
    await owner.goto(`${BASE}/field`);
    await settle(owner);
    await waitText(owner, 'main', 'Doors knocked', 'the dashboard loads');
    const dash = await api(owner, 'GET', '/api/field/dashboard');
    const row = (dash.body.lists || []).find((l) => l.id === list.id);
    check(row && row.knocked === 3, 'the dashboard counts the list\'s 3 doors');
    check((dash.body.volunteers || []).some((v) => v.doors >= 3), 'the volunteer is on the dashboard');
    await shot(owner, 'field-dashboard');
    await noSideways(owner, 'dashboard 1440');

    // ---- the share link, no account
    console.log('  share link');
    const vol = await open(null, 390, new URL(link).pathname);
    await waitText(vol, '.fld-phone', list.name, 'the share link opens the list without an account');
    await waitText(vol, '.fld-phone', 'For Pat Volunteer', 'it says who it is for');
    const text = await vol.locator('.fld-doors').innerText();
    check(!/Marsh|Tilden|Okafor|Lindqvist/.test(text), 'no last names on the share link');
    await noSideways(vol, 'share link 390');
    await vol.context().close();

    // ---- a viewer sees numbers only
    const viewer = await open('viewer', 1440, '/field');
    await waitText(viewer, 'main', 'Doors knocked', 'a viewer sees the dashboard');
    viewer.__expect4xx = true;
    const vv = await api(viewer, 'GET', '/api/field/voters');
    check(vv.status === 403, 'a viewer cannot list voters');
    const vd = await api(viewer, 'GET', '/api/field/dashboard');
    check((vd.body.volunteers || []).length === 0 && (vd.body.lists || []).every((l) => !l.name), 'a viewer gets no names on the dashboard');
    await viewer.context().close();

    // ---- every Field page at both widths
    console.log('  pages');
    for (const width of [1440, 390]) {
      const p = await open('owner', width);
      for (const path of ['/field', '/field/mine', '/field/lists', `/field/lists/${list.id}`, '/field/universe', '/field/voters', `/field/voters/${vid}`, `/field/canvass/${list.id}`]) {
        await p.goto(`${BASE}${path}`);
        await settle(p, 500);
        await noSideways(p, `${path} ${width}`);
      }
      await p.context().close();
    }
    await phone.context().close();
    await owner.context().close();
  } catch (e) {
    fail(`stopped: ${e.message.split('\n')[0]}`);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
  console.log(failures.length ? `\n${failures.length} FAILED` : '\nall field checks passed');
  process.exit(failures.length ? 1 : 0);
}

main();
