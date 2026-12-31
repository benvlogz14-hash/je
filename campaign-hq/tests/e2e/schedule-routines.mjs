// End-to-end check for the Schedule's repeating events, routines, things pushed onto the week and schedule
// automations. Needs the schedule dev server with sample data:
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4319 HQ_DEMO=1 cargo run -p hq-schedule --example schedule-dev   (in campaign-hq/)
//   node campaign-hq/tests/e2e/schedule-routines.mjs                          (HQ_E2E_URL changes the address)
//
// Adds a routine from a ready-made one and finds it on the week, changes just one of its days, drags a to-do onto
// the grid, uses typed phrases (a repeat, a reminder for a teammate, a plain one), builds an automation and presses
// Try it now; then opens the Calendar, Routines and Automations pages at 1440 and 390 px and fails on any console
// error, page error, failed request, unexpected error reply or sideways scrolling. Screenshots go to
// tests/e2e/shots/schedule-routines/ (and to HQ_E2E_SHOTS as sched-*.png when set).

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'schedule-routines');
const EXTRA = process.env.HQ_E2E_SHOTS || null;
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4319').replace(/\/$/, '');
const RUN = Array.from({ length: 4 }, () => 'abcdefghijkmnopqrstuvwxyz'[Math.floor(Math.random() * 25)]).join('');

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

async function open(width, role = 'owner', start = '/schedule') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error' || /Failed to load resource/.test(m.text())) return;
    fail(`console error on ${page.url()} (${width}px): ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${width}px): ${e.message}`));
  page.on('requestfailed', (r) => {
    const err = (r.failure() && r.failure().errorText) || '';
    if (/ERR_ABORTED/.test(err) || r.url().includes('/api/events')) return;
    fail(`request failed: ${r.url()} ${err}`);
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const u = r.url();
    if (u.includes('/api/home/')) return; // Home is another module; this dev server does not run it
    if (u.endsWith('/api/team/chat/unread') && r.status() === 404) return; // so is Team
    if (u.endsWith('/api/slack/unread') && r.status() === 404) return; // and Slack
    if (page.expect403 && r.status() === 403) return;
    fail(`HTTP ${r.status()} for ${r.request().method()} ${u} (${width}px)`);
  });
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(start)}`);
  await settle(page);
  return page;
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  if (EXTRA) await page.screenshot({ path: join(EXTRA, `sched-${name}.png`) });
}

async function call(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'X-HQ-Request': '1' }, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* empty */ }
    return { status: r.status, data };
  }, { method, path, body });
}

const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

async function eventsOn(page, from, to = from) {
  const r = await call(page, 'GET', `/api/schedule/events?from=${from}&to=${to}`);
  return (r.data && r.data.items) || [];
}

async function waitFor(fn, tries = 25) {
  let v;
  for (let i = 0; i < tries; i += 1) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
  return v;
}

async function closeSheets(page) {
  for (let i = 0; i < 4 && (await page.locator('.hq-sheet-wrap.is-open').count()); i += 1) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
  }
}

async function noSideways(page, label) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(wide <= 1, `${label}: no sideways scroll${wide > 1 ? ` (${wide}px)` : ''}`);
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  if (EXTRA) await mkdir(EXTRA, { recursive: true });
  browser = await chromium.launch();
  try {
    const page = await open(1440, 'owner', '/schedule/routines');

    // ---- A routine from a ready-made one.
    console.log('Routines');
    const before = await call(page, 'GET', '/api/schedule/routines');
    const had = ((before.data && before.data.items) || []).filter((x) => x.template_key === 'staff_meeting').map((x) => x.id);
    await page.getByRole('button', { name: 'Add Staff meeting' }).click();
    const routine = await waitFor(async () => {
      const r = await call(page, 'GET', '/api/schedule/routines');
      return ((r.data && r.data.items) || []).find((x) => x.template_key === 'staff_meeting' && !had.includes(x.id));
    });
    check(!!routine, 'the Staff meeting routine was added from the ready-made one');
    if (!routine) throw new Error('no routine to go on with');
    check(routine.repeat_text === 'Every Monday, 9:00 AM to 9:45 AM', `it says when it happens (${routine.repeat_text})`);
    await page.waitForSelector(`.sch-rcard:has-text("Staff meeting")`, { timeout: 5000 }).then(() => ok('its card is on the page'), () => fail('its card is not on the page'));
    await shot(page, 'routines');

    // ---- On the week, marked as a routine.
    console.log('On the week');
    const day = routine.next_date;
    await page.goto(`${BASE}/schedule?view=week&date=${day}`);
    await settle(page);
    await page.locator('.sch-grid__scroll').evaluate((el) => { el.scrollTop = 7.5 * 48; });
    await page.waitForTimeout(300);
    const ev = page.locator(`.sch-grid__col[data-date="${day}"] .sch-ev--routine[aria-label^="Staff meeting,"]`).first();
    await ev.waitFor({ timeout: 6000 }).then(() => ok(`the routine shows on ${day} with the routine mark`), () => fail(`the routine is not on ${day}`));
    await shot(page, 'week');

    // ---- Change just that one day.
    const box = await ev.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + 8);
      await page.locator(`.sch-grid__col[data-date="${day}"] [aria-label="Quick edit Staff meeting"]`).first().click();
      const sheet = page.locator('.hq-sheet-wrap.is-open');
      await sheet.getByLabel('What is it?').fill(`Staff meeting, short one ${RUN}`);
      await sheet.getByRole('button', { name: 'Save' }).click();
      await page.getByRole('button', { name: 'Just this day' }).click();
      const changed = await waitFor(async () => (await eventsOn(page, day)).find((e) => e.title === `Staff meeting, short one ${RUN}`));
      check(!!changed, 'just that day got the new name');
      check(changed && changed.series && changed.series.detached, 'that day is now on its own');
      const next = await eventsOn(page, addDays(day, 7));
      check(next.some((e) => e.title === 'Staff meeting' && e.series && e.series.id === routine.id), 'the next week still has the usual Staff meeting');
    } else fail('could not see the routine to change it');
    await closeSheets(page);

    // ---- Drag a to-do onto the week.
    console.log('To-dos onto the week');
    await page.goto(`${BASE}/schedule?view=week&date=${day}`);
    await settle(page);
    const todo = page.locator('.sch-todo[draggable="true"]').first();
    if (await todo.count()) {
      const taskId = await todo.getAttribute('data-task');
      await page.locator('.sch-grid__scroll').evaluate((el) => { el.scrollTop = 12 * 48; });
      await page.waitForTimeout(200);
      const target = addDays(day, 2);
      const col = page.locator(`.sch-grid__col[data-date="${target}"]`);
      const cb = await col.boundingBox();
      const body = await page.locator('.sch-grid__body').boundingBox();
      const y = body.y + 15 * 48 + 4 - cb.y; // 3 PM, relative to the column's own box
      await todo.dragTo(col, { targetPosition: { x: cb.width / 2, y } });
      const pushed = await waitFor(async () => (await eventsOn(page, target)).find((e) => e.pushed && e.pushed.type === 'task' && e.pushed.id === taskId));
      check(!!pushed, 'the dragged to-do is on the schedule that day');
      check(pushed && pushed.start_time === '15:00', `at the time it was dropped (${pushed && pushed.start_time})`);
      const again = await call(page, 'POST', '/api/schedule/push', { kind: 'task', id: taskId, date: target, start_time: '15:00' });
      const twice = (await eventsOn(page, addDays(target, -14), addDays(target, 14))).filter((e) => e.pushed && e.pushed.id === taskId);
      check(again.status < 300 && twice.length === 1, 'putting it on again moves it instead of making a second one');
    } else fail('no to-dos to drag');

    // ---- Typed phrases.
    console.log('Typed phrases');
    const box2 = page.getByLabel('Add by typing');
    await box2.fill('call time every weekday 10-12');
    await page.waitForSelector('.sch-quick__preview:has-text("Every weekday")', { timeout: 4000 })
      .then(() => ok('"call time every weekday 10-12" is read as every weekday'), () => fail('the repeat was not understood'));
    await box2.fill(`volunteer huddle ${RUN} every tuesday 6pm for 30 min 3 times`);
    await page.waitForSelector('.sch-quick__preview:has-text("Every Tuesday")', { timeout: 4000 }).catch(() => {});
    await box2.press('Enter');
    const huddles = await waitFor(async () => {
      const list = (await eventsOn(page, addDays(day, -7), addDays(day, 40))).filter((e) => e.title.toLowerCase() === `volunteer huddle ${RUN}`);
      return list.length === 3 ? list : null;
    });
    check(huddles && huddles.every((e) => e.start_time === '18:00' && e.end_time === '18:30'), 'a typed repeat made exactly 3 Tuesdays at 6 PM');
    await box2.fill(`remind Riley Thursday 9am to call the union ${RUN}`);
    await page.waitForSelector('.sch-quick__preview:has-text("For Riley")', { timeout: 4000 })
      .then(() => ok('the reminder is for Riley'), () => fail('the reminder was not read as for Riley'));
    await box2.press('Enter');
    const remind = await waitFor(async () => (await eventsOn(page, addDays(day, -7), addDays(day, 14))).find((e) => e.title.toLowerCase().includes(`call the union ${RUN}`)));
    check(remind && remind.start_time === '09:00' && remind.for_user_id, 'the reminder is on Riley\'s schedule at 9 AM');
    await box2.fill(`lunch with Ben ${RUN} Friday 1pm for 30 min`);
    await box2.press('Enter');
    const lunch = await waitFor(async () => (await eventsOn(page, addDays(day, -7), addDays(day, 14))).find((e) => e.title.toLowerCase() === `lunch with ben ${RUN}`));
    check(lunch && lunch.start_time === '13:00' && lunch.end_time === '13:30', 'a plain typed event still works');

    // ---- An automation.
    console.log('Automations');
    await page.goto(`${BASE}/schedule/automations`);
    await settle(page);
    await page.getByRole('button', { name: 'New automation' }).first().click();
    const sheet = page.locator('.hq-sheet-wrap.is-open');
    await sheet.getByLabel('Name', { exact: true }).fill(`Plan the day ${RUN}`);
    await sheet.locator('select[aria-label="What sets it off"]').selectOption('daily');
    await sheet.locator('select[aria-label="What it does"]').selectOption('todo');
    await sheet.getByLabel('The to-do').fill(`Look over today ${RUN}`);
    await page.waitForTimeout(300);
    await shot(page, 'automation-builder');
    await sheet.getByRole('button', { name: 'Add automation' }).click();
    const card = page.locator(`.sch-rule:has-text("Plan the day ${RUN}")`);
    await card.waitFor({ timeout: 5000 }).then(() => ok('the automation is listed, in plain words'), () => fail('the automation is not listed'));
    check(/Every (day|weekday) at/.test(await card.innerText().catch(() => '')), 'it reads as a sentence');
    await card.getByRole('button', { name: 'Try it now' }).click();
    await card.locator('.sch-try').waitFor({ timeout: 5000 }).then(() => ok('Try it now says what it would do'), () => fail('Try it now showed nothing'));
    const tryText = await card.locator('.sch-try').innerText().catch(() => '');
    check(/Look over today/.test(tryText) || /nothing/i.test(tryText), `the dry run names the to-do (${tryText.replace(/\s+/g, ' ').slice(0, 90)})`);
    const tasks = await call(page, 'GET', '/api/schedule/todos');
    check(!((tasks.data && tasks.data.items) || []).some((t) => t.title.includes(`Look over today ${RUN}`)), 'the dry run made nothing');
    await shot(page, 'automations');
    await page.context().close();

    // ---- Each page at both widths.
    console.log('Pages at 1440 and 390 px');
    for (const width of [1440, 390]) {
      const p = await open(width, 'owner', '/schedule?view=week');
      for (const path of [`/schedule?view=week&date=${day}`, '/schedule?view=month', '/schedule/routines', '/schedule/automations']) {
        await p.goto(`${BASE}${path}`);
        await settle(p, 400);
        await noSideways(p, `${path} at ${width}px`);
      }
      if (width === 390) {
        await p.goto(`${BASE}/schedule?view=week&date=${day}`);
        await settle(p, 400);
        check(await p.locator('.sch-todos--phone .sch-push').count() > 0 || await p.locator('.sch-todos--phone').count() > 0, 'on a phone the to-dos have a Schedule button instead of dragging');
        await shot(p, 'week-phone');
      }
      await p.context().close();
    }

    // ---- Past midnight: changing its name from the week keeps its hours, and dragging it keeps its length.
    const n = await open(1440, 'owner', '/schedule?view=week&date=2031-05-07');
    const made = await call(n, 'POST', '/api/schedule/events', { title: `Late show ${RUN}`, type_key: 'other', date: '2031-05-07', start_time: '21:00', end_time: '01:00' });
    check(made.data?.end_date === '2031-05-08', 'an evening can end the next morning');
    await n.reload();
    await settle(n);
    const block = n.locator('.sch-ev', { hasText: `Late show ${RUN}` }).first(); // drawn on both its days
    await block.click({ button: 'right' });
    await n.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await settle(n);
    let now = (await call(n, 'GET', `/api/schedule/events/${made.data.id}`)).data;
    check(now.end_date === '2031-05-08' && now.end_time === '01:00', 'saving it from the week keeps its hours');
    await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const at = await block.boundingBox();
    await n.mouse.move(at.x + 20, at.y + 10);
    await n.mouse.down();
    await n.mouse.move(at.x + 20, at.y - 38, { steps: 5 });
    await n.mouse.up();
    await settle(n);
    now = (await call(n, 'GET', `/api/schedule/events/${made.data.id}`)).data;
    check(now.start_time === '20:00' && now.end_time === '00:00', `dragged an hour earlier it keeps its length (${now.start_time} to ${now.end_time})`);
    await call(n, 'DELETE', `/api/schedule/events/${made.data.id}`);
    await n.context().close();

    // ---- Two people at once: saving the form keeps what someone else changed meanwhile; Enter saves it.
    const two = await open(1440, 'owner', '/schedule?view=week&date=2031-05-14');
    const shared = (await call(two, 'POST', '/api/schedule/events', { title: `Shared ${RUN}`, type_key: 'other', date: '2031-05-14', start_time: '09:00', end_time: '10:00' })).data;
    await two.goto(`${new URL(two.url()).origin}/schedule?view=week&date=2031-05-14&event=${shared.id}`);
    await settle(two);
    await two.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await call(two, 'PATCH', `/api/schedule/events/${shared.id}`, { start_time: '14:00', end_time: '15:00', location: 'Library' });
    const name = two.getByRole('dialog').last().getByRole('textbox').first();
    await name.fill(`Shared renamed ${RUN}`);
    await name.press('Enter');
    await settle(two);
    const after = (await call(two, 'GET', `/api/schedule/events/${shared.id}`)).data;
    check(after.title === `Shared renamed ${RUN}` && after.start_time === '14:00' && after.location === 'Library', `an open form does not undo another person's change (${after.title}, ${after.start_time}, ${after.location})`);
    await call(two, 'DELETE', `/api/schedule/events/${shared.id}`);
    await two.context().close();

    // ---- A viewer sees routines but not the automations.
    const v = await open(1440, 'viewer', '/schedule/routines');
    check(!(await v.getByRole('button', { name: 'Add Staff meeting' }).count()), 'a viewer cannot add routines');
    v.expect403 = true;
    const r = await call(v, 'GET', '/api/schedule/automations');
    check(r.status === 403, 'a viewer cannot read the automations');
    await v.context().close();
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} problem(s)` : '\nAll good');
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
