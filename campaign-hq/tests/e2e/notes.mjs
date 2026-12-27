// End-to-end check for Home's to-dos and announcements, Notes and Stickies, against the full server with the sample
// campaign (all.mjs runs it after the crawl):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_PORT=4800 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo     (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4800 node tests/e2e/notes.mjs
//
// The owner sends the candidate a big announcement; the candidate sees the banner and presses Got it; the owner sees
// it read (live). The owner sends a to-do; the candidate ticks it. The owner writes a note, shares it with staff to
// edit; staff change it and the owner sees the change live; the candidate and a viewer cannot see it. The owner makes
// it a sticky, drags it on the board (the spot is kept after a reload) and pops it out (Picture-in-Picture where the
// browser allows it, else a small window; the script says which). Home, Notes and Stickies are checked at 1440 and
// 390 px for console errors and sideways scrolling. Screenshots go to tests/e2e/shots/notes/ (and HQ_E2E_SHOT_DIR).

import { mkdir, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'notes');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4800').replace(/\/$/, '');
const STAMP = Date.now().toString(36).slice(-5);

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

async function open(role, width = 1440, start = '/') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}`);
  await settle(page);
  if (start !== '/') { await page.goto(`${BASE}${start}`); await settle(page); }
  return page;
}

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // checked by status below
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

async function waitFor(page, sel, msg, timeout = 8000) {
  try { await page.waitForSelector(sel, { timeout }); ok(msg); return true; } catch { fail(msg); return false; }
}

async function waitText(locator, text, msg, timeout = 8000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await locator.innerText().catch(() => '');
    if (t.includes(text)) { ok(msg); return true; }
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(msg);
  return false;
}

async function shot(page, name, fullPage = false) {
  const file = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  if (EXTRA) await copyFile(file, join(EXTRA, `notes-${name}.png`)).catch(() => {});
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(over <= 1, `${label}: nothing runs off the side (${over}px)`);
}

const api = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

/** Closes the first-open sheet for a big announcement if it is showing. */
async function laterSheet(page) {
  const later = page.locator('.hq-sheet:has(.home-bigsheet__body) button:has-text("Later")');
  if (await later.count()) { await later.first().click(); await page.waitForTimeout(500); }
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  if (EXTRA) await mkdir(EXTRA, { recursive: true });
  browser = await chromium.launch();
  try {
    // ------------------------------------------------------------------ announcements
    console.log('\n== Big announcement to the candidate');
    const owner = await open('owner');
    await waitFor(owner, '.home-todo', 'owner: Home shows the To-do card');
    await waitFor(owner, '.home-anns', 'owner: Home shows Announcements');
    const sendBtn = owner.locator('.home-send-btn');
    await sendBtn.first().waitFor({ timeout: 8000 }).catch(() => {});
    const label = (await sendBtn.first().innerText().catch(() => '')).trim();
    check(/^Send to \S+/.test(label), `owner: "${label}" button is there`);
    const candidateFirst = label.replace(/^Send to /, '');
    await shot(owner, 'home-owner');
    await noOverflow(owner, 'owner Home 1440');

    const headline = `Van leaves at 4 PM ${STAMP}`;
    await sendBtn.first().click();
    await owner.waitForSelector('.hq-sheet [role="radiogroup"], .hq-sheet .hq-seg, .hq-sheet', { timeout: 5000 });
    await owner.locator('.hq-sheet button:has-text("An announcement")').click();
    await owner.locator('.hq-sheet input[placeholder="Debate prep moved to 4 PM"]').fill(headline);
    await owner.locator('.hq-sheet textarea').fill('Meet by the side door.');
    await owner.locator('.hq-sheet button:has-text("Big")').click();
    await owner.locator('.hq-sheet button:has-text("Send big announcement")').click();
    await settle(owner, 600);
    // Show what was sent, to watch the receipt change live.
    await owner.locator('.home-anns button:has-text("Sent")').click();
    const sentRow = owner.locator('.home-ann', { hasText: headline });
    await waitText(sentRow, 'Not read yet', 'owner: the sent announcement says Not read yet');

    const cand = await open('candidate');
    await waitFor(cand, '.home-big', 'candidate: a big banner is at the top of Home');
    const firstSheet = await cand.locator('.home-bigsheet__body').count();
    check(firstSheet === 1, 'candidate: the first big announcement opens as a sheet the first time');
    await laterSheet(cand);
    const banner = cand.locator('.home-big', { hasText: headline });
    check(await banner.count() === 1, 'candidate: the new announcement has its own banner');
    await shot(cand, 'home-candidate-big');
    await banner.locator('button:has-text("Got it")').click();
    await settle(cand, 500);
    check(await cand.locator('.home-big', { hasText: headline }).count() === 0, 'candidate: Got it takes the banner away');
    await waitText(sentRow, `Read by ${candidateFirst}`, `owner: sees "Read by ${candidateFirst}" without reloading`);

    // ------------------------------------------------------------------ to-dos
    console.log('\n== To-do sent to the candidate');
    const todo = `Bring the clipboards ${STAMP}`;
    await sendBtn.first().click();
    await owner.waitForSelector('.hq-sheet input[placeholder="Call back the volunteer coordinator"]', { timeout: 5000 });
    await owner.locator('.hq-sheet input[placeholder="Call back the volunteer coordinator"]').fill(todo);
    await owner.locator('.hq-sheet button:has-text("Urgent")').click();
    await owner.locator('.hq-sheet button:has-text("Send the to-do")').click();
    await settle(owner, 500);
    const row = cand.locator('.home-todo__row', { hasText: todo });
    try { await row.waitFor({ timeout: 8000 }); ok('candidate: the to-do shows up on Home live'); } catch { fail('candidate: the to-do shows up on Home live'); }
    await row.locator('.home-tick').click();
    await cand.waitForTimeout(700);
    check(await cand.locator('.home-todo__row.is-done', { hasText: todo }).count() === 1, 'candidate: ticking it marks it done in place');
    const tasks = await api(cand, 'GET', '/api/home/todos');
    const done = tasks.body && tasks.body.items.find((t) => t.title === todo);
    check(done && done.done, 'the to-do is saved as done');
    cand.__expect4xx = true;
    const adds = await api(cand, 'POST', '/api/home/send/todo', { title: 'not allowed' });
    cand.__expect4xx = false;
    check(adds.status === 403, 'candidate cannot send a to-do to someone else (403)');

    // ------------------------------------------------------------------ notes
    console.log('\n== Notes: write, share, edit together');
    await owner.goto(`${BASE}/team/notes`);
    await settle(owner);
    await owner.locator('.hq-page__actions button:has-text("New note"), button:has-text("New note")').first().click();
    await owner.waitForSelector('.notes-panel .note-ed__title', { timeout: 8000 });
    const title = `Sign-in table ${STAMP}`;
    await owner.locator('.notes-panel .note-ed__title').fill(title);
    const area = owner.locator('.notes-panel textarea.note-ed__area');
    if (!(await area.count())) await owner.locator('.notes-panel .note-ed__view').click();
    // A fast typist: the box added by Enter is in place before the next letter arrives.
    await area.pressSequentially('- [ ] Pens\nName tags');
    check((await area.inputValue()) === '- [ ] Pens\n- [ ] Name tags', 'owner: fast typing lands after the new checkbox');
    await owner.locator('.notes-panel textarea.note-ed__area').fill('- [ ] Pens\n- [ ] Name tags\nMap: https://example.org/map');
    await waitText(owner.locator('.notes-panel .note-save'), 'Saved', 'owner: the note autosaves and says Saved', 6000);
    await owner.locator('.notes-panel .note-ed__title').click();
    await owner.waitForTimeout(300);
    check(await owner.locator('.notes-panel .note-box').count() === 2, 'owner: "- [ ]" lines show as two boxes');
    const link = owner.locator('.notes-panel a.note-link');
    check((await link.getAttribute('rel') || '').includes('noopener') && (await link.getAttribute('target')) === '_blank', 'links open in a new tab with noopener');
    const noteId = new URL(owner.url()).searchParams.get('note');
    check(!!noteId, 'the note has its own address');

    // Share with staff to edit.
    await owner.locator('.notes-panel button:has-text("Share")').click();
    await owner.waitForSelector('.notes-share', { timeout: 5000 });
    await owner.locator('.notes-share button:has-text("Chosen people")').click();
    await owner.waitForSelector('.notes-share__row', { timeout: 5000 });
    const staff = await open('staff', 1440, '/team/notes');
    const me = await api(staff, 'GET', '/api/auth/me');
    const staffName = (me.body.user || me.body).name;
    await owner.locator('.notes-share__row', { hasText: staffName }).locator('button:has-text("Edit")').click();
    await owner.locator('.hq-sheet button:has-text("Save")').click();
    await settle(owner, 500);
    await waitText(owner.locator('.notes-panel'), staffName, 'owner: sees who the note is shared with');

    await staff.goto(`${BASE}/team/notes?note=${noteId}`);
    await settle(staff);
    await waitFor(staff, '.notes-panel .note-ed__title', 'staff: opens the shared note');
    check(await staff.locator('.notes-panel .note-ed__title').inputValue() === title, 'staff: sees the title');
    await staff.locator('.notes-panel .note-box').first().click();
    await waitText(staff.locator('.notes-panel .note-save'), 'Saved', 'staff: ticking a box saves', 6000);
    await waitFor(owner, '.notes-panel .note-box.is-done', 'owner: sees staff\'s tick without reloading', 8000);
    await staff.locator('.notes-panel .note-ed__view').click({ position: { x: 5, y: 5 } });
    await staff.locator('.notes-panel textarea.note-ed__area').press('End');
    await staff.locator('.notes-panel textarea.note-ed__area').evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await staff.locator('.notes-panel textarea.note-ed__area').type('\nStaff added this');
    await waitText(staff.locator('.notes-panel .note-save'), 'Saved', 'staff: the edit saves', 6000);
    await waitText(owner.locator('.notes-panel .note-ed__view, .notes-panel textarea'), 'Staff added this', 'owner: sees staff\'s words live', 8000);

    // Others cannot see it.
    const viewer = await open('viewer', 1440, '/team/notes');
    viewer.__expect4xx = true;
    const vr = await api(viewer, 'GET', `/api/team/notes/${noteId}`);
    check(vr.status === 404, 'a viewer it was not shared with gets "not found"');
    const vc = await api(viewer, 'POST', '/api/team/notes', { title: 'x' });
    check(vc.status === 403, 'a viewer cannot make notes');
    viewer.__expect4xx = false;
    await noOverflow(viewer, 'viewer Notes 1440');
    cand.__expect4xx = true;
    const cr = await api(cand, 'GET', `/api/team/notes/${noteId}`);
    check(cr.status === 404, 'the candidate (not shared) gets "not found"');
    cand.__expect4xx = false;
    await owner.goto(`${BASE}/team/notes?note=${noteId}`);
    await settle(owner);
    await shot(owner, 'notes');

    // ------------------------------------------------------------------ stickies
    console.log('\n== Stickies: make, drag, pop out');
    await owner.locator('.notes-panel button[aria-label="Make it a sticky note"]').click();
    await settle(owner, 400);
    await owner.goto(`${BASE}/team/stickies`);
    await settle(owner, 600);
    const stickyOf = (pg, t) => pg.locator('.sticky-wrap').filter({ has: pg.locator(`article[aria-label="${t}"]`) });
    const sticky = stickyOf(owner, title);
    await sticky.waitFor({ timeout: 8000 }).catch(() => {});
    check(await sticky.count() === 1, 'the note is on the Stickies board');
    // Positions are measured against the board, so page scrolling does not matter.
    const spot = (pg) => pg.evaluate((t) => {
      const b = document.querySelector('.stickies-board').getBoundingClientRect();
      const a = document.querySelector(`article[aria-label="${t}"]`).closest('.sticky-wrap').getBoundingClientRect();
      return { x: a.left - b.left, y: a.top - b.top, room: b.width - a.width };
    }, title);
    await sticky.scrollIntoViewIfNeeded();
    const before = await spot(owner);
    const want = { x: Math.min(before.room, Math.max(0, before.x + (before.x + 200 <= before.room ? 200 : -200))), y: before.y + 150 };
    const g = await sticky.locator('.sticky__strip').boundingBox();
    await owner.mouse.move(g.x + 40, g.y + g.height / 2);
    await owner.mouse.down();
    await owner.mouse.move(g.x + 40 + (want.x - before.x) / 2, g.y + g.height / 2 + 75, { steps: 6 });
    await owner.mouse.move(g.x + 40 + (want.x - before.x), g.y + g.height / 2 + 150, { steps: 6 });
    await owner.mouse.up();
    await owner.waitForTimeout(800);
    await owner.reload();
    await settle(owner, 600);
    const after = await spot(owner);
    check(Math.abs(after.x - want.x) < 6 && Math.abs(after.y - want.y) < 6,
      `dragging moved it and the spot is kept after a reload (moved ${Math.round(after.x - before.x)}, ${Math.round(after.y - before.y)} px)`);
    await shot(owner, 'stickies');
    await noOverflow(owner, 'owner Stickies 1440');

    // Pop out: Picture-in-Picture where the browser has it, then the fallback window in a browser without it.
    await stickyOf(owner, title).locator('button[aria-label="Pop out"]').click();
    await owner.waitForTimeout(800);
    const kind = await owner.evaluate(async () => (await import('/js/pages/team/notes-shared.js')).poppedKind());
    if (kind === 'pip') {
      console.log('  note Pop out used Document Picture-in-Picture (stays on top)');
      const has = await owner.evaluate((t) => !!globalThis.documentPictureInPicture.window.document.querySelector(`article[aria-label="${t}"]`), title);
      check(has, 'Pop out: the Picture-in-Picture window shows the sticky');
      // Type in the popped-out sticky; the board and the saved note follow.
      await owner.evaluate((t) => {
        const doc = globalThis.documentPictureInPicture.window.document;
        const input = doc.querySelector('.note-ed__title');
        input.value = `${t} popped`;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, title);
      try { await stickyOf(owner, `${title} popped`).waitFor({ timeout: 8000 }); ok('the board shows the change typed in the Picture-in-Picture window'); }
      catch { fail('the board shows the change typed in the Picture-in-Picture window'); }
      await owner.waitForTimeout(1200);
      const back = await api(owner, 'GET', `/api/team/notes/${noteId}`);
      check(back.body && back.body.title === `${title} popped`, 'the change typed in the Picture-in-Picture window is saved');
      await owner.evaluate(() => globalThis.documentPictureInPicture.window && globalThis.documentPictureInPicture.window.close());
    } else if (kind !== 'window') {
      fail(`Pop out opened nothing (kind ${kind})`);
    }
    // The fallback, as in a browser without Picture-in-Picture (Firefox, Safari).
    const plain = await open('owner', 1440);
    await plain.addInitScript(() => { try { delete window.documentPictureInPicture; } catch { /* */ } window.documentPictureInPicture = undefined; });
    await plain.goto(`${BASE}/team/stickies`);
    await settle(plain, 600);
    const popup = plain.context().waitForEvent('page', { timeout: 5000 }).catch(() => null);
    await stickyOf(plain, `${title} popped`).locator('button[aria-label="Pop out"]').click();
    const pop = await popup;
    const fallKind = await plain.evaluate(async () => (await import('/js/pages/team/notes-shared.js')).poppedKind());
    if (fallKind === 'window' && pop) {
      console.log('  note without Picture-in-Picture, Pop out used the fallback small window');
      await pop.waitForTimeout(600);
      const text = await pop.evaluate(() => document.body.innerText);
      check(await pop.locator(`article[aria-label="${title} popped"]`).count() === 1, 'fallback: the small window shows the sticky');
      check(/will not stay on top/.test(text), 'fallback: the window says it will not stay on top');
      await pop.locator('.note-ed__title').fill(`${title} again`);
      try { await stickyOf(plain, `${title} again`).waitFor({ timeout: 8000 }); ok('fallback: the board shows the change made in the small window'); }
      catch { fail('fallback: the board shows the change made in the small window'); }
      await pop.close().catch(() => {});
    } else {
      fail(`fallback: Pop out without Picture-in-Picture gave ${fallKind}`);
    }
    await plain.context().close();

    // ------------------------------------------------------------------ widths
    console.log('\n== Widths');
    for (const role of ['owner', 'candidate', 'viewer']) {
      for (const width of [1440, 390]) {
        const p = await open(role, width);
        for (const path of ['/', '/team/notes', '/team/stickies']) {
          await p.goto(`${BASE}${path}`);
          await settle(p, 400);
          await laterSheet(p);
          await noOverflow(p, `${role} ${path} ${width}`);
        }
        if (role === 'candidate' && width === 390) { await p.goto(`${BASE}/`); await settle(p); await laterSheet(p); await shot(p, 'home-candidate-390'); }
        await p.context().close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${failures.length ? `${failures.length} problem(s)` : 'All notes checks passed'}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
