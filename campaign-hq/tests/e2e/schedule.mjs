// End-to-end check for the Schedule module: Calendar (Today, Day, Week, Month, Agenda), Requests, Day sheet and the
// Google Calendar connection card. Needs the schedule dev server with sample data (it starts a stand-in Google too):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4319 HQ_DEMO=1 cargo run -p hq-schedule --example schedule-dev   (in campaign-hq/)
//   node campaign-hq/tests/e2e/schedule.mjs                                   (HQ_E2E_URL changes the address)
//
// Opens every page at 1440 and 390 px wide, fails on any console error, page error, failed request or unexpected
// error reply; adds events by typing, by clicking and by dragging on empty time; moves and stretches one by dragging;
// edits, deletes and undoes; filters; asks for time and answers it; checks live updates between two browsers; checks
// what a viewer may not see; connects Google through the stand-in; and saves screenshots to tests/e2e/shots/schedule/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'schedule');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4319').replace(/\/$/, '');
const PAGES = [
  ['/schedule?view=week', 'week'],
  ['/schedule?view=day', 'day'],
  ['/schedule?view=month', 'month'],
  ['/schedule?view=agenda', 'agenda'],
  ['/schedule?view=today', 'today'],
  ['/schedule/requests', 'requests'],
  ['/schedule/day', 'daysheet'],
  ['/settings/connections/google', 'google'],
];

const RUN = Array.from({ length: 5 }, () => 'abcdefghijkmnopqrstuvwxyz'[Math.floor(Math.random() * 25)]).join('');
const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;
let needShim = false;

// The Settings module owns /js/pages/settings/connection.js (the page that shows one connection card). Until it
// exists, the test serves a stand-in that loads the card named in the address, so the Google card can be checked.
const SHIM = `import { html, useState, useEffect } from '/js/lib/html.js';
import { CONNECTIONS } from '/js/pages/registry.js';
export default function OneConnection({ route }) {
  const [M, setM] = useState(null);
  const id = (route && route.params && route.params.id) || location.pathname.split('/').pop();
  useEffect(() => { const c = CONNECTIONS.find((x) => x.id === id); if (c) import(c.file).then((m) => setM(() => m.default)); }, [id]);
  return M ? html\`<\${M} route=\${route} />\` : null;
}`;

async function open(role, width, { start = '/schedule' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  if (needShim) {
    await page.route(/\/js\/pages\/settings\/connection\.js(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: SHIM }));
  }
  page.allowed = [{ path: '/api/home/bell', status: 404 }, { path: '/api/slack/', status: 404 }, { path: '/api/team/chat/unread', status: 404 }, { path: '/api/team/approvals', status: 404 }, { path: '/api/mail/account', status: 404 }]; // the bell belongs to Home, which this dev server does not run
  const allowedHit = (url, status) => page.allowed.some((a) => url.includes(a.path) && (!a.status || a.status === status));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return;
    fail(`console error on ${page.url()} (${role || 'signed out'} ${width}px): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${role || 'signed out'} ${width}px): ${e.message}`));
  page.on('requestfailed', (r) => {
    const err = r.failure() && r.failure().errorText;
    if (/ERR_ABORTED/.test(err || '')) return;
    fail(`request failed: ${r.url()} ${err}`);
  });
  page.on('response', (r) => {
    const s = r.status();
    if (s < 400) return;
    const url = r.url();
    if (!role && url.endsWith('/api/bootstrap') && s === 401) return;
    if (allowedHit(url, s)) return;
    fail(`HTTP ${s} for ${r.request().method()} ${url} (${role || 'signed out'} ${width}px)`);
  });
  if (role) await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(start)}`);
  else await page.goto(`${BASE}${start}`);
  await settle(page);
  return page;
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(ms);
}

let failShots = 0;
async function expectSel(page, sel, opts, okMsg, failMsg) {
  try {
    await page.waitForSelector(sel, { timeout: 5000, ...opts });
    ok(okMsg);
    return true;
  } catch {
    fail(failMsg);
    await page.screenshot({ path: join(SHOTS, `fail-${++failShots}.png`), fullPage: true }).catch(() => {});
    return false;
  }
}

async function closeSheets(page) {
  for (let i = 0; i < 4 && (await page.locator('.hq-sheet-wrap.is-open').count()); i += 1) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(300);
}

const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });

/** Calls the API from inside the signed-in page (its cookie and the request header). */
async function call(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'X-HQ-Request': '1' }, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* empty */ }
    return { status: r.status, data };
  }, { method, path, body });
}

function todayIn(tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Polls for up to 4 s until the event matches `pred` (saves land a moment after the click). */
async function waitEvent(page, title, from, to, pred = (e) => !!e) {
  let e;
  for (let i = 0; i < 20; i += 1) {
    e = await findEvent(page, title, from, to);
    if (pred(e)) return e;
    await page.waitForTimeout(200);
  }
  return e;
}

async function findEvent(page, title, from, to) {
  const r = await call(page, 'GET', `/api/schedule/events?from=${from}&to=${to}&q=${encodeURIComponent(title)}`);
  return (r.data?.items || []).find((e) => e.title === title);
}

// ---------------------------------------------------------------------------------------------------------------

async function everyPage() {
  console.log('Every page, owner, 1440 and 390');
  for (const width of [1440, 390]) {
    const page = await open('owner', width, { start: '/schedule' });
    for (const [path, name] of PAGES) {
      await page.goto(`${BASE}${path}`);
      await settle(page, 700);
      const h = await page.locator('[data-page-title]').first().textContent().catch(() => '');
      check(!!h, `${path} at ${width}px has a title (${h})`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 1, `${path} at ${width}px does not scroll sideways (${overflow}px)`);
      await shot(page, `${name}-${width}`);
    }
    await page.context().close();
  }
  console.log('The candidate');
  for (const width of [1440, 390]) {
    const page = await open('candidate', width, { start: '/schedule' });
    await settle(page, 700);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 1, `the candidate's calendar at ${width}px does not scroll sideways (${overflow}px)`);
    check((await page.locator('.scal').count()) > 0, `the candidate gets the plain one-list calendar at ${width}px`);
    await shot(page, `candidate-${width}`);
    await page.context().close();
  }
}

/** The candidate puts blocks on the calendar: from the list, by clicking and dragging on the full one; changes one, takes it off. */
async function candidateBlocks() {
  const page = await open('candidate', 1366, { start: '/schedule' });
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const what = page.locator('.scal-add input').first();
  const block = (t) => page.locator('.sch-ev', { hasText: t }).first();
  const saved = () => page.locator('.scal-add').waitFor({ state: 'detached' });
  await btn('Add to calendar').click();
  await btn('Add it').click();
  check(await page.getByText('Type what it is first').isVisible(), 'an empty block says what is missing');
  await what.fill('Porch talk');
  await page.keyboard.press('Enter');
  await saved();
  await btn('Open full calendar').click();
  await page.locator('.sch-grid__col').first().waitFor();
  await btn('Later week').click();
  await settle(page, 700);
  const grid = await page.locator('.sch-grid__scroll').boundingBox();
  const col = async (i) => (await page.locator('.sch-grid__col').nth(i).boundingBox()).x + 50;
  // The sample campaign has things on most days: Sunday early is free.
  await page.mouse.click(await col(6), grid.y + 14);
  await what.fill('Clicked block');
  await btn('Add it').click();
  await saved();
  await expectSel(page, '.sch-ev', { hasText: 'Clicked block' }, 'the candidate clicks an empty spot and adds a block there', 'the clicked block is not there');
  await page.locator('.sch-grid__scroll').evaluate((el) => { el.scrollTop = 0; });
  await page.mouse.move(await col(6), grid.y + 60);
  await page.mouse.down();
  await page.mouse.move(await col(6), grid.y + 200, { steps: 6 });
  await page.mouse.up();
  await what.fill('Dragged block');
  await btn('Add it').click();
  await saved();
  await block('Dragged block').waitFor();
  const h = (await block('Dragged block').boundingBox()).height;
  check(h > 120, `a dragged block is as long as the drag (${Math.round(h)}px)`);
  await block('Dragged block').click();
  await btn('Change it').click();
  await what.fill('Changed block');
  await btn('Save').click();
  await expectSel(page, '.sch-ev', { hasText: 'Changed block' }, 'the candidate changes a block', 'the change did not show');
  await shot(page, 'candidate-full-week');
  await btn('Take it off').click();
  await btn('Take it off').last().click();
  await block('Changed block').waitFor({ state: 'detached' });
  ok('the candidate takes a block off');
  await btn('Back to my list').click();
  await page.locator('.scal').waitFor();
  ok('back on the simple list');
  await page.context().close();
}

async function calendarFlows() {
  console.log('Adding, moving, stretching, editing and deleting');
  const page = await open('owner', 1440, { start: '/schedule?view=day' });
  const boot = await call(page, 'GET', '/api/bootstrap');
  const tz = boot.data?.campaign?.time_zone || boot.data?.campaign?.timezone || 'America/New_York';
  const today = todayIn(tz);
  const nextWeek = new Date(Date.parse(today) + 10 * 86400000).toISOString().slice(0, 10);

  // Quick add by typing
  const input = page.locator('.sch-quick__input');
  await input.fill(`Coffee with the library board ${RUN} tomorrow 9am for 45 min at Corner Cafe`);
  await expectSel(page, '.sch-quick__preview', {}, 'quick add shows what it understood', 'quick add preview did not show');
  const preview = await page.locator('.sch-quick__preview').textContent().catch(() => '');
  check(/Tomorrow/.test(preview) && /9 AM/.test(preview), `preview reads the day and time (${preview.trim()})`);
  await page.locator('.sch-quick').getByRole('button', { name: 'Add' }).click();
  await settle(page);
  const q = await findEvent(page, `Coffee with the library board ${RUN}`, today, nextWeek);
  check(q && q.start_time === '09:00' && q.end_time === '09:45' && q.location === 'Corner Cafe', 'typed event saved with time, length and place');

  // A day with nothing between noon and 7 PM, for clicking and dragging on empty time
  let day = today;
  for (let i = 30; i < 400; i += 1) {
    const d = new Date(Date.parse(today) + i * 86400000).toISOString().slice(0, 10);
    const r = await call(page, 'GET', `/api/schedule/events?from=${d}&to=${d}`);
    if (!(r.data?.items || []).some((e) => !e.all_day && e.start_time < '19:00' && e.end_time > '12:00')) { day = d; break; }
  }
  // Click on empty time in day view: 2 PM
  await page.goto(`${BASE}/schedule?view=day&date=${day}`);
  await settle(page);
  const col = page.locator('.sch-grid__col').first();
  await col.scrollIntoViewIfNeeded();
  await page.locator('.sch-grid__scroll').evaluate((el) => { el.scrollTop = 12 * 48; });
  await page.waitForTimeout(200);
  let box = await col.boundingBox();
  let body = await page.locator('.sch-grid__cols').boundingBox();
  const yFor = (min) => body.y + (min / 60) * 48;
  await page.mouse.click(box.x + box.width / 2, yFor(14 * 60) + 4);
  await expectSel(page, '.hq-sheet >> text=New event', {}, 'clicking empty time opens a new event', 'clicking empty time did not open the form');
  const startVal = await page.locator('.hq-sheet input[type="time"]').first().inputValue().catch(() => '');
  check(startVal === '14:00', `the form starts at the clicked time (${startVal})`);
  await page.locator('.hq-sheet input').first().fill(`Clicked meeting ${RUN}`);
  await page.locator('.hq-sheet').getByRole('button', { name: 'Add to schedule' }).click();
  await settle(page);
  const clicked = await findEvent(page, `Clicked meeting ${RUN}`, day, day);
  check(clicked && clicked.start_time === '14:00' && clicked.end_time === '15:00', 'clicked event saved 2 to 3 PM');
  await expectSel(page, '.hq-sheet .sch-sheet', {}, 'the new event opens with its briefing', 'the new event did not open');
  await closeSheets(page);

  // Drag on empty time: 4 PM to 5:30 PM
  box = await col.boundingBox();
  body = await page.locator('.sch-grid__cols').boundingBox();
  await page.mouse.move(box.x + 20, yFor(16 * 60) + 2);
  if (process.env.DEBUG) console.log('hit', await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e && (e.className + ' ' + e.tagName); }, [box.x + 20, yFor(16 * 60) + 2]), JSON.stringify(box), JSON.stringify(body));
  await page.mouse.down();
  await page.mouse.move(box.x + 20, yFor(17 * 60), { steps: 4 });
  await page.mouse.move(box.x + 20, yFor(17 * 60 + 30) - 2, { steps: 4 });
  await shot(page, 'drag-to-add-1440');
  await page.mouse.up();
  await expectSel(page, '.hq-sheet >> text=New event', {}, 'dragging on empty time opens a new event', 'drag to add did not open the form');
  const ends = await page.locator('.hq-sheet input[type="time"]').nth(1).inputValue().catch(() => '');
  check(ends === '17:30', `dragged length carried into the form (ends ${ends})`);
  await page.locator('.hq-sheet input').first().fill(`Dragged block ${RUN}`);
  await page.locator('.hq-sheet').getByRole('button', { name: 'Add to schedule' }).click();
  await settle(page);
  await page.waitForSelector('.hq-sheet .sch-sheet', { timeout: 5000 }).catch(() => {});
  await closeSheets(page);

  // Move the clicked meeting down an hour by dragging
  const ev = page.locator('.sch-ev', { hasText: `Clicked meeting ${RUN}` }).first();
  box = await ev.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 30, { steps: 3 });
  await page.mouse.move(box.x + box.width / 2, box.y + 10 + 48, { steps: 5 });
  await page.mouse.up();
  await settle(page);
  let moved = await waitEvent(page, `Clicked meeting ${RUN}`, day, day, (e) => e && e.start_time === '15:00');
  check(moved && moved.start_time === '15:00' && moved.end_time === '16:00', `dragging moves it an hour later (${moved?.start_time} to ${moved?.end_time})`);

  // Stretch it by dragging the bottom edge
  const ev2 = page.locator('.sch-ev', { hasText: `Clicked meeting ${RUN}` }).first();
  box = await ev2.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 10, { steps: 3 });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 3 + 24, { steps: 4 });
  await page.mouse.up();
  await settle(page);
  moved = await waitEvent(page, `Clicked meeting ${RUN}`, day, day, (e) => e && e.end_time === '16:30');
  check(moved && moved.start_time === '15:00' && moved.end_time === '16:30', `dragging the bottom edge makes it longer (${moved?.end_time})`);

  // Open, edit, briefing
  await page.locator('.sch-ev', { hasText: `Clicked meeting ${RUN}` }).first().click();
  await expectSel(page, '.hq-sheet .sch-sheet', {}, 'clicking an event opens its sheet', 'event sheet did not open');
  await shot(page, 'sheet-1440');
  await page.locator('.hq-sheet').getByRole('button', { name: 'Edit' }).click();
  await expectSel(page, '.hq-sheet >> text=Edit event', {}, 'Edit opens the form', 'Edit did not open the form');
  await page.locator('.hq-sheet input').first().fill(`Meeting with the PTA ${RUN}`);
  await page.locator('.hq-sheet .hq-seg__opt', { hasText: 'Briefing' }).click();
  await page.locator('.hq-sheet textarea').first().fill('Hear their concerns about the school budget.');
  await page.locator('.hq-sheet').getByRole('button', { name: 'Save' }).click();
  await settle(page);
  const edited = await waitEvent(page, `Meeting with the PTA ${RUN}`, day, day, (e) => e && e.briefing?.purpose);
  check(edited && edited.briefing?.purpose?.includes('school budget'), 'edits and the briefing are saved');
  await expectSel(page, '.hq-sheet .sch-brief >> text=school budget', {}, 'the sheet shows the new briefing live', 'the sheet did not update');

  // Delete and undo
  page.allowed.push({ path: `/api/schedule/events/${edited?.id}/history`, status: 404 });
  await page.locator('.hq-sheet').getByRole('button', { name: 'Delete' }).click();
  await page.locator('.hq-dialog').getByRole('button', { name: 'Delete' }).click();
  await settle(page, 300);
  let gone = await waitEvent(page, `Meeting with the PTA ${RUN}`, day, day, (e) => !e);
  check(!gone, 'delete takes it off the schedule');
  const undo = page.locator('.hq-toast__action', { hasText: 'Undo' });
  try { await undo.first().waitFor({ timeout: 4000 }); await undo.first().click(); await settle(page); } catch { fail('no Undo button after deleting'); }
  gone = await waitEvent(page, `Meeting with the PTA ${RUN}`, day, day);
  check(!!gone, 'Undo brings it back');

  // Filters and views
  await page.goto(`${BASE}/schedule?view=agenda&date=${today}`);
  await settle(page);
  await page.locator('.sch-filters input[type="search"]').fill(`library board ${RUN}`);
  await settle(page, 700);
  const rows = await page.locator('.sch-arow').count();
  check(rows === 1, `search narrows the agenda to the one event (${rows})`);
  await page.locator('.sch-filters input[type="search"]').fill('');
  await settle(page, 500);
  await page.locator('.sch-filters select[aria-label="Type"]').selectOption('call_time').catch(() => {});
  await settle(page, 700);
  const types = await page.locator('.sch-arow .sch-muted').allTextContents();
  check(types.every((t) => /Call time/.test(t)), `type filter shows only that type (${types.length} rows)`);
  await shot(page, 'agenda-filtered-1440');

  // Month drag to another day
  await page.goto(`${BASE}/schedule?view=month&date=${day}`);
  await settle(page);
  await shot(page, 'month-after-1440');
  await page.context().close();
}

async function liveUpdates() {
  console.log('Live updates between two browsers');
  const a = await open('owner', 1440, { start: '/schedule?view=week' });
  const b = await open('staff', 1440, { start: '/schedule?view=agenda' });
  const boot = await call(a, 'GET', '/api/bootstrap');
  const tz = boot.data?.campaign?.time_zone || 'America/New_York';
  const d = todayIn(tz);
  await call(a, 'POST', '/api/schedule/events', { title: `Live update check ${RUN}`, date: d, start_time: '07:15', end_time: '07:45', type_key: 'staff' });
  await expectSel(b, `.sch-arow >> text=Live update check ${RUN}`, { timeout: 6000 }, 'a new event shows up in the other browser by itself', 'the other browser did not update');
  await a.context().close();
  await b.context().close();
}

async function requestFlows() {
  console.log('Requests');
  const staff = await open('staff', 1440, { start: '/schedule/requests' });
  await staff.getByRole('button', { name: 'Ask for time' }).first().click();
  await expectSel(staff, '.hq-sheet >> text=Ask for the candidate', {}, 'the ask form opens', 'the ask form did not open');
  const boot = await call(staff, 'GET', '/api/bootstrap');
  const tz = boot.data?.campaign?.time_zone || 'America/New_York';
  const day = new Date(Date.parse(todayIn(tz)) + 9 * 86400000).toISOString().slice(0, 10);
  const sheet = staff.locator('.hq-sheet');
  await sheet.locator('input').first().fill(`Elm Street block club spring meeting ${RUN}`);
  await sheet.locator('input[type="date"]').first().fill(day);
  await sheet.getByLabel('Group or host').fill('Elm Street Block Club');
  await sheet.getByLabel('Contact email').fill('host@example.org');
  await shot(staff, 'request-form-1440');
  await sheet.getByRole('button', { name: 'Send the request' }).click();
  await settle(staff);
  await expectSel(staff, `.sch-req >> text=Elm Street block club spring meeting ${RUN}`, {}, 'the request is listed', 'the request is not listed');
  await staff.context().close();

  const owner = await open('owner', 1440, { start: '/schedule/requests' });
  await expectSel(owner, `.sch-req >> text=Elm Street block club spring meeting ${RUN}`, {}, 'the owner sees it waiting', 'the owner does not see it');
  await shot(owner, 'requests-waiting-1440');
  const card = owner.locator('.sch-req', { hasText: `Elm Street block club spring meeting ${RUN}` }).first();
  await card.getByRole('button', { name: 'Yes, add it' }).click();
  await settle(owner);
  const ev = await findEvent(owner, `Elm Street block club spring meeting ${RUN}`, day, day);
  check(ev && ev.status === 'confirmed', 'Yes puts it on the schedule');
  await owner.goto(`${BASE}/schedule/requests`);
  await settle(owner);
  await owner.locator('.hq-seg').getByText('Answered').click();
  await settle(owner);
  await expectSel(owner, '.sch-req >> text=Answered by', {}, 'answered requests show who answered', 'answered list missing');
  await owner.context().close();
}

async function bigLetters() {
  console.log('The largest letters: the hours down the side of the week are not cut off');
  const page = await open('candidate', 1366, { start: '/schedule' });
  await page.goto(`${BASE}/schedule?view=week`);
  await page.locator('.sch-grid__hour').nth(9).waitFor();
  await page.evaluate(() => document.documentElement.style.setProperty('--text-scale', '1.3'));
  const cut = await page.evaluate(() => [...document.querySelectorAll('.sch-grid__hour')]
    .filter((e) => e.textContent.trim() && e.getBoundingClientRect().left < e.closest('.sch-grid__hours').getBoundingClientRect().left).length);
  check(cut === 0, `every hour label fits its column (${cut} cut off)`);
  await page.context().close();
}

async function viewerChecks() {
  console.log('A viewer');
  const v = await open('viewer', 1440, { start: '/schedule?view=agenda' });
  const boot = await call(v, 'GET', '/api/bootstrap');
  const tz = boot.data?.campaign?.time_zone || 'America/New_York';
  const from = todayIn(tz);
  const to = new Date(Date.parse(from) + 30 * 86400000).toISOString().slice(0, 10);
  const r = await call(v, 'GET', `/api/schedule/events?from=${from}&to=${to}&include=requests`);
  const items = r.data?.items || [];
  check(r.status === 200, 'a viewer can read the schedule');
  check(items.every((e) => !e.briefing || (!e.briefing.attendees && !e.briefing.contacts)), 'a viewer never gets attendees or contacts (donor details)');
  check(items.every((e) => !e.request || (!e.request.contact_email && !e.request.contact_phone)), 'a viewer never gets a requester\u2019s email or phone');
  check(items.filter((e) => e.hidden).every((e) => e.title === 'Busy' && !e.location && !e.notes), 'private events show only as Busy');
  v.allowed.push({ path: '/api/schedule/events', status: 403 });
  const w = await call(v, 'POST', '/api/schedule/events', { title: 'Viewer try', date: from, start_time: '10:00' });
  check(w.status === 403, `a viewer cannot add events (${w.status})`);
  check((await v.locator('.sch-quick').count()) === 0, 'a viewer has no quick add box');
  await v.goto(`${BASE}/settings/connections/google`);
  await settle(v);
  check((await v.locator('text=/Only an owner or admin|not open to you/').count()) > 0, 'a viewer cannot open the Google card');
  await shot(v, 'viewer-google-1440');
  await v.context().close();

  console.log('Signed out');
  const s = await open(null, 1440, { start: '/schedule' });
  for (const p of ['/api/schedule/events?from=2026-01-01&to=2026-01-02', '/api/schedule/today', '/api/schedule/requests', '/api/schedule/google', '/api/schedule/daysheet']) {
    s.allowed.push({ path: p.split('?')[0], status: 401 });
    const r2 = await call(s, 'GET', p);
    check(r2.status === 401, `${p} needs sign-in (${r2.status})`);
  }
  await s.context().close();
}

async function googleFlows() {
  console.log('Google Calendar through the stand-in');
  const page = await open('owner', 1440, { start: '/settings/connections/google' });
  const st = await call(page, 'GET', '/api/schedule/google');
  if (st.data?.connected) {
    ok('already connected (a previous run)');
  } else {
    await page.getByLabel('Client ID').fill('1234-test.apps.googleusercontent.com');
    await page.getByLabel('Client secret').fill('GOCSPX-standin-secret');
    await page.getByRole('button', { name: 'Save' }).click();
    await settle(page);
    await shot(page, 'google-saved-1440');
    await page.getByRole('button', { name: 'Connect Google Calendar' }).click();
    // On the campaign's own computer Google opens in the computer's browser; this page then updates by itself.
    await page.waitForSelector('text=Connected to Google Calendar', { timeout: 15000 }).catch(() => {});
    await settle(page, 1500);
    check((await call(page, 'GET', '/api/schedule/google')).data?.connected === true, 'the sign-in comes back connected');
  }
  await expectSel(page, 'text=Connected to Google Calendar', { timeout: 8000 }, 'the card says connected', 'the card does not say connected');
  await expectSel(page, '.sch-calrow', {}, 'the calendars are listed', 'no calendars listed');
  await shot(page, 'google-connected-1440');
  const sec = await call(page, 'GET', '/api/schedule/google');
  const text = JSON.stringify(sec.data);
  check(!/GOCSPX|rt-standin|at-\d/.test(text), 'no secret or token in the reply');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await settle(page, 1500);
  // The feed address
  const make = page.getByRole('button', { name: 'Make the address' });
  if (await make.count()) {
    await make.click();
    await settle(page);
    const code = await page.locator('.sch-copyrow code').last().textContent().catch(() => '');
    check(/\/ical\/.+\.ics$/.test(code || ''), 'the feed address is shown once');
    if (code) {
      const ics = await fetch(code.replace(/^https?:\/\/[^/]+/, BASE)).then((r) => r.text()).catch(() => '');
      check(ics.startsWith('BEGIN:VCALENDAR'), 'the feed serves a calendar');
    }
  }
  await page.goto(`${BASE}/schedule?view=week`);
  await settle(page, 1200);
  await shot(page, 'week-with-google-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/settings/connections/google`);
  await settle(page);
  await shot(page, 'google-connected-390');
  await page.context().close();
}

async function phoneFlows() {
  console.log('Phone width: open an event and the day sheet');
  const page = await open('candidate', 390, { start: '/schedule?view=today' });
  const next = page.locator('.scal-row').first();
  if (await next.count()) {
    await next.click();
    await expectSel(page, '.hq-sheet .scal-what', {}, 'the candidate opens the briefing on a phone', 'the briefing did not open on a phone');
    await shot(page, 'candidate-sheet-390');
  } else ok('nothing today to open');
  await page.goto(`${BASE}/schedule/day`);
  await settle(page);
  await shot(page, 'daysheet-candidate-390');
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 800, height: 1100 });
  await shot(page, 'daysheet-print');
  await page.context().close();
}

(async () => {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch();
  try {
    const r = await fetch(`${BASE}/healthz`).catch(() => null);
    if (!r || !r.ok) throw new Error(`The dev server is not answering at ${BASE}. Start it first (see the top of this file).`);
    needShim = (await fetch(`${BASE}/js/pages/settings/connection.js`)).status === 404;
    if (needShim) console.log('  note settings/connection.js is not there yet; using a stand-in to show the Google card');
    const steps = { everyPage, candidateBlocks, bigLetters, calendarFlows, liveUpdates, requestFlows, viewerChecks, googleFlows, phoneFlows };
    const only = (process.env.ONLY || '').split(',').filter(Boolean);
    for (const [name, fn] of Object.entries(steps)) if (!only.length || only.includes(name)) await fn();
  } catch (e) {
    fail(`the run stopped: ${e.stack || e.message}`);
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll good.');
  process.exit(failures.length ? 1 : 0);
})();
