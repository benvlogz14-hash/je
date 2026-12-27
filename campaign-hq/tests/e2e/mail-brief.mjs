// End-to-end check for each person's own email (the Emails page) and the morning brief on Home, against the full server
// with the sample campaign and the practice mailbox (all.mjs runs it):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_MAIL_STANDIN=1 HQ_PORT=4800 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo     (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4800 node tests/e2e/mail-brief.mjs
//
// The candidate's sample mailbox is private (staff see only its two shared conversations; the owner has none). The
// candidate answers one (a sample address never really sends), disconnects both addresses (the copies are deleted, so
// the shares go too), connects the practice mailbox with an app password, adds a second address (one list, a filter, a
// label per row), replies and writes a new email from each (to the stand-in sending server), reads an email (the HTML one shows as plain text, its script never runs), shares one conversation with
// one staff member; that person sees only that one; the candidate makes a to-do from an email and stops sharing.
// It opens, downloads, attaches and forwards files, deletes and archives with Undo, marks unread, searches all email on
// the server and names an address; then the candidate's plain screen (simple view) at 1366 and 390 px.
// The brief is one line near the top of the candidate's Home that opens it; the owner's Home shows the
// Field card. Pages are checked at 1440 and 390 px for console errors and sideways scrolling. Screenshots go to
// tests/e2e/shots/mail/ (and HQ_E2E_SHOT_DIR, as mail-*.png).

import { mkdir, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'mail');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4800').replace(/\/$/, '');

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

async function open(role, width = 1440, start = '/') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(start)}`);
  await settle(page);
  await laterSheet(page);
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
  page.on('dialog', (d) => { fail(`a dialog opened (${who}): ${d.message()}`); d.dismiss().catch(() => {}); });
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
  });
}

async function settle(page, ms = 400) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function waitFor(page, sel, msg, timeout = 10000) {
  try { await page.waitForSelector(sel, { timeout }); ok(msg); return true; } catch { fail(msg); return false; }
}

async function shot(page, name, fullPage = false) {
  const file = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  if (EXTRA) await copyFile(file, join(EXTRA, `mail-${name}.png`)).catch(() => {});
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(over <= 1, `${label}: nothing runs off the side (${over}px)`);
}

const api = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

async function laterSheet(page) {
  const later = page.locator('.hq-sheet:has(.home-bigsheet__body) button:has-text("Later")');
  if (await later.count()) { await later.first().click(); await page.waitForTimeout(500); }
}

/** Switches the simple view, the way Settings does, and shows Emails. */
async function simple(page, on) {
  const { toggled } = await page.evaluate(async (v) => { const m = await import('/js/lib/store.js'); await m.setSimple(v); return { toggled: true }; }, on);
  check(toggled, `candidate: the simple view is ${on ? 'on' : 'off'}`);
  await page.goto(`${BASE}/inbox/email`);
  await settle(page);
}

async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  if (EXTRA) await mkdir(EXTRA, { recursive: true });
  browser = await chromium.launch();
  try {
    // ------------------------------------------------------------------ the sample mailbox is private
    console.log('\n== The sample mailbox');
    const cand = await open('candidate', 1440, '/inbox/email');
    await waitFor(cand, '.smail-row', 'candidate, simple view: the plain list shows');
    check(await cand.locator('.mail-tools, .mail-boxes').count() === 0, 'candidate, simple view: no filters');
    await simple(cand, false);
    await waitFor(cand, '.mail-row', 'candidate: the sample inbox lists conversations');
    const rows = await cand.locator('.mail-row').count();
    check(rows >= 15, `candidate: ${rows} conversations in the sample mailbox`);
    await cand.locator('.mail-row').first().click();
    await waitFor(cand, '.mail-msg .mail-body', 'candidate: a conversation opens as plain text');
    await shot(cand, 'inbox-candidate');
    check((await cand.locator('h1').first().innerText()).trim() === 'Emails', 'candidate: the page is called Emails');
    check(!/read only|own email app/i.test(await cand.locator('main').first().innerText()), 'candidate: nothing says read only any more');
    check(await cand.locator('.mail-who__b').count() === 3, 'candidate: All and the two sample addresses to pick from');
    await cand.locator('.mail-write textarea').fill('Thank you, I will look at this today.');
    await cand.locator('.mail-write button:has-text("Send")').last().click();
    await waitFor(cand, 'text=Practice: nothing was really sent', 'candidate: a sample address says nothing was really sent');
    await waitFor(cand, '.mail-msg .hq-badge:has-text("Sent")', 'candidate: the answer is in the conversation, marked Sent');
    await noOverflow(cand, 'candidate /inbox/email 1440');

    const staff = await open('staff', 1440, '/inbox/email');
    const staffName = (await api(staff, 'GET', '/api/bootstrap')).body?.user?.name || '';
    const sh = await api(staff, 'GET', '/api/mail/shared');
    check(sh.body && sh.body.items.length === 2, `staff: sees exactly the 2 shared sample conversations (${sh.body && sh.body.items.length})`);
    const own = await api(staff, 'GET', '/api/mail/threads');
    check(own.body && own.body.items.length === 0, 'staff: none of the candidate\'s other email shows as theirs');
    await waitFor(staff, 'text=Connect your email', 'staff: their own Email page asks them to connect their own');
    await waitFor(staff, 'text=Looking for the sample email', 'staff: told the sample email is in the candidate\'s inbox');

    const owner = await open('owner', 1440, '/');
    const o = await api(owner, 'GET', '/api/mail/threads');
    check(o.body && o.body.items.length === 0, 'owner: cannot read the candidate\'s mailbox');
    owner.__expect4xx = true;
    const ok404 = await owner.evaluate(async () => (await fetch('/api/mail/shared/xyz', { headers: { 'X-HQ-Request': '1' } })).status);
    check(ok404 === 404, 'owner: an unknown shared id gives not found');
    owner.__expect4xx = false;
    await waitFor(owner, '.home-main .hq-card:has-text("Field")', 'owner: Home shows the Field card');
    await shot(owner, 'home-owner');

    // ------------------------------------------------------------------ connecting the practice mailbox
    console.log('\n== Disconnect and connect with an app password');
    await cand.locator('button:has-text("Your addresses")').click();
    for (let n = 2; n > 0; n -= 1) {
      await cand.locator('.mail-conn button:has-text("Disconnect")').first().click();
      await cand.locator('button:has-text("Disconnect and delete")').click();
      const down = await until(async () => (await api(cand, 'GET', '/api/mail/account')).body?.mailboxes?.length === n - 1, 8000);
      check(!!down, `candidate: ${n - 1} address(es) left after a disconnect`);
      await settle(cand);
    }
    await waitFor(cand, 'text=Connect your email', 'candidate: after Disconnect the page offers to connect again');
    const gone = await until(async () => (await api(staff, 'GET', '/api/mail/shared')).body?.items?.length === 0, 8000);
    const left = (await api(cand, 'GET', '/api/mail/account')).body;
    check(!!gone, `staff: the shared sample conversations went with the disconnect (candidate connected: ${left && left.connected})`);

    await cand.locator('select.mail-select').selectOption('practice');
    await cand.locator('input[type="email"]').fill('practice@example.org');
    await cand.locator('input[type="password"]').fill('practice-password');
    await shot(cand, 'connect');
    await cand.locator('button:has-text("Connect my email")').click();
    const got = await until(async () => (await cand.locator('.mail-row').count()) >= 3);
    check(!!got, 'candidate: the practice mailbox\'s 3 emails arrive');
    await cand.locator('.mail-row', { hasText: 'Thank you for volunteering' }).first().click().catch(() => fail('candidate: the HTML email is listed'));
    await waitFor(cand, '.mail-msg .mail-body', 'candidate: the HTML email opens');
    const body = await cand.locator('.mail-msg .mail-body').first().innerText();
    check(!/<[a-z]/i.test(body), 'candidate: the HTML email shows as text, no tags');
    check(body.includes('Saturday') && body.includes('https://example.org/photos'), 'candidate: its words and link are kept (the alert in its script never ran: no dialog opened)');
    check(await cand.locator('.mail-body script, .mail-body img, .mail-body iframe').count() === 0, 'candidate: nothing from the email is drawn as HTML');

    // ------------------------------------------------------------------ a second address, answering, a new email
    console.log('\n== A second address, reply and new email');
    await cand.locator('button:has-text("Add another email")').first().click();
    await cand.locator('.hq-sheet select.mail-select').selectOption('practice');
    await cand.locator('.hq-sheet input[type="email"]').fill('practice.two@example.org');
    await cand.locator('.hq-sheet input[type="password"]').fill('practice-password-two');
    await shot(cand, 'add-address');
    await cand.locator('.hq-sheet button:has-text("Connect my email")').click();
    const five = await until(async () => (await cand.locator('.mail-row').count()) === 5);
    check(!!five, 'candidate: both addresses are in one list (5 conversations)');
    check(await cand.locator('.mail-row .mail-tag').count() === 5, 'candidate: every row says which address it came to');
    await cand.locator('.mail-who__b', { hasText: 'practice.two@example.org' }).click();
    check(!!(await until(async () => (await cand.locator('.mail-row').count()) === 2)), 'candidate: the filter shows one address');
    await cand.locator('.mail-row', { hasText: 'Volunteer shifts' }).click();
    await waitFor(cand, '.mail-write', 'candidate: the Reply box is under the conversation');
    check((await cand.locator('.mail-write .mail-from').innerText()).includes('Answering from practice.two@example.org'), 'candidate: the answer goes out from the address that got the email');
    await cand.locator('.mail-write button:has-text("Reply all")').click();
    check((await cand.locator('.mail-write__who').innerText()).includes('casey.brooks@example.org'), 'candidate: Reply all names everyone on it');
    await cand.locator('.mail-write textarea').fill('Yes, I will ask my list tonight.');
    await shot(cand, 'reply');
    await cand.locator('.mail-write button:has-text("Send")').last().click();
    await waitFor(cand, '.mail-msg .hq-badge:has-text("Sent")', 'candidate: the answer went to the stand-in server and is in the conversation');
    check((await cand.locator('.mail-write textarea').inputValue()) === '', 'candidate: the box is empty after sending');
    await cand.locator('button:has-text("New email")').click();
    await cand.locator('.hq-sheet select').selectOption({ label: 'practice@example.org' });
    await cand.locator('.hq-sheet input').nth(0).fill('not an address');
    await cand.locator('.hq-sheet input').nth(1).fill('Hello from the new window');
    await cand.locator('.hq-sheet textarea').fill('Just saying hello.');
    cand.__expect4xx = true;
    await cand.locator('.hq-sheet button:has-text("Send")').click();
    await waitFor(cand, '.hq-sheet :text("does not look like an email address")', 'candidate: a wrong address is explained and nothing is lost');
    cand.__expect4xx = false;
    await cand.locator('.hq-sheet input').nth(0).fill('sam.ortiz@example.org');
    await shot(cand, 'new-email');
    await cand.locator('.hq-sheet button:has-text("Send")').click();
    await waitFor(cand, '.mail-reader__subj:has-text("Hello from the new window")', 'candidate: the new email opens as a conversation');
    check((await api(staff, 'GET', '/api/mail/threads')).body?.items?.length === 0, 'staff: sees none of it');
    await cand.locator('.mail-who__b').first().click();
    await settle(cand);

    // ------------------------------------------------------------------ share one with one person
    console.log('\n== Share one conversation');
    await cand.locator('.mail-row').first().click();
    await settle(cand);
    const subject = (await cand.locator('.mail-reader__subj').innerText()).trim();
    await cand.locator('button:has-text("Share this conversation")').click();
    await cand.locator('.hq-sheet label:has-text("Only people I choose")').click();
    await cand.locator(`.hq-sheet label:has-text("${staffName}")`).first().click();
    await cand.locator('.hq-sheet textarea').fill('Can you take this one?');
    await cand.locator('.hq-sheet button:has-text("Share")').last().click();
    await waitFor(cand, '.mail-reader :text("Shared with")', 'candidate: the conversation says who it is shared with');

    await staff.goto(`${BASE}/inbox/email`);
    await settle(staff);
    await staff.locator('button:has-text("see Shared with me")').click();
    await waitFor(staff, '.mail-row', 'staff: Shared with me lists the conversation');
    const sRows = await staff.locator('.mail-row').count();
    check(sRows === 1, `staff: exactly one conversation is shared with them (${sRows})`);
    await staff.locator('.mail-row').first().click();
    await waitFor(staff, '.mail-reader .mail-body', 'staff: they can read the shared conversation');
    const sSubj = (await staff.locator('.mail-reader__subj').innerText()).trim();
    check(sSubj === subject, `staff: it is the one that was shared ("${sSubj}")`);
    await shot(staff, 'shared-staff');
    const other = await open('admin', 1440, '/');
    const oa = await api(other, 'GET', '/api/mail/shared');
    check(oa.body && oa.body.items.length === 0, 'admin: not chosen, so nothing is shared with them');
    await other.context().close();

    // ------------------------------------------------------------------ to-do, needs reply, unshare
    console.log('\n== To-do and needs a reply');
    await cand.locator('button:has-text("Mark needs a reply")').click();
    await waitFor(cand, '.mail-row .hq-badge:has-text("Needs a reply")', 'candidate: the conversation is marked needs a reply');
    await cand.locator('.mail-acts button:has-text("More")').click();
    await cand.locator('text=Make a to-do from this').click();
    await cand.locator('.hq-sheet button:has-text("Add to-do")').click();
    await settle(cand);
    const tasks = await api(cand, 'GET', '/api/team/tasks?assignee=me&ref_type=email');
    const list = (tasks.body && (tasks.body.items || tasks.body.tasks || tasks.body)) || [];
    check(Array.isArray(list) && list.some((t) => /^Reply to /.test(t.title || '')), 'candidate: the to-do is on their list');
    staff.__expect4xx = true; // staff's open copy reloads and is now refused (checked below)
    await cand.locator('button:has-text("Stop sharing")').click();
    await cand.locator('.hq-sheet button:has-text("Stop sharing"), [role="dialog"] button:has-text("Stop sharing")').last().click();
    await settle(cand);
    const sh3 = await api(staff, 'GET', '/api/mail/shared');
    check(sh3.body && sh3.body.items.length === 0, 'staff: after Stop sharing they cannot see it');

    // ------------------------------------------------------------------ attachments, delete, archive, search, names
    console.log('\n== Attachments, Delete, Archive, Search all, names');
    await cand.goto(`${BASE}/inbox/email`);
    await settle(cand);
    await cand.locator('.mail-row', { hasText: 'Forum on Thursday' }).click();
    await waitFor(cand, '.mail-file:has-text("Run of show.pdf")', 'candidate: the attachments are listed');
    const [file] = await Promise.all([cand.waitForEvent('download'), cand.locator('.mail-file:has-text("Run of show.pdf") button').last().click()]);
    check(file.suggestedFilename() === 'Run of show.pdf', 'candidate: an attachment downloads');
    await cand.setInputFiles('.mail-write input[type="file"]', { name: 'Notes.txt', mimeType: 'text/plain', buffer: Buffer.from('My notes') });
    await cand.locator('.mail-write textarea').fill('My notes are attached.');
    await cand.locator('.mail-write button:has-text("Send")').last().click();
    await waitFor(cand, '.mail-file:has-text("Notes.txt")', 'candidate: an answer goes with its file');
    await shot(cand, 'files');
    await cand.setInputFiles('.mail-write input[type="file"]', { name: 'Video.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(19e6) });
    await waitFor(cand, '.mail-write :text("makes this email too big")', 'candidate: too big a file is explained before sending');
    await cand.locator('.mail-acts button:has-text("Forward")').click();
    check(await cand.locator('.mail-pass input[type="checkbox"]:checked').count() === 2, 'candidate: Forward takes both files along');
    await cand.locator('.hq-sheet input[role="combobox"]').first().pressSequentially('priy');
    await cand.locator('.mail-people__list li').first().click();
    check((await cand.locator('.hq-sheet input[role="combobox"]').first().inputValue()).includes('priya.n@example.com'), 'candidate: a person they write with is suggested');
    await cand.locator('.hq-sheet button:has-text("Send")').click();
    await waitFor(cand, '.mail-reader__subj:has-text("Fwd: Forum")', 'candidate: the forwarded email is sent');
    for (const what of ['Delete', 'Archive']) {
      await cand.locator('.mail-row', { hasText: 'Interview request' }).first().click();
      await cand.locator(`.mail-acts button:has-text("${what}")`).click();
      check(!!(await until(async () => (await cand.locator('.mail-row', { hasText: 'Interview request' }).count()) === 0)), `candidate: ${what} takes it out of the list`);
      await cand.locator('button:has-text("Undo")').last().click();
      await waitFor(cand, '.mail-row:has-text("Interview request")', `candidate: Undo after ${what} brings it back`);
    }
    await cand.locator('.mail-row', { hasText: 'Interview request' }).first().click();
    await cand.locator('.mail-acts button:has-text("More")').click();
    await cand.locator('text=Mark unread').click();
    await waitFor(cand, '.mail-row.is-unread:has-text("Interview request")', 'candidate: Mark unread sticks');
    await cand.locator('.mail-tools input').fill('garden party');
    await cand.locator('button:has-text("Search all of my email")').click();
    await cand.locator('.mail-row', { hasText: 'Garden party photos' }).click();
    await waitFor(cand, '.mail-reader .mail-body:has-text("Thank you for coming")', 'candidate: an old email is found on the server and opens');
    await cand.locator('.mail-tools input').fill('');
    await cand.locator('button:has-text("Your addresses")').click();
    await cand.locator('.mail-conn', { hasText: 'practice@example.org' }).locator('button:has-text("Name it")').click();
    await cand.locator('[role="alertdialog"] input').fill('Campaign');
    await cand.keyboard.press('Enter');
    await waitFor(cand, '.mail-who__b:has-text("Campaign")', 'candidate: a name for an address shows in the filter');
    check((await cand.locator('.mail-who__b', { hasText: 'practice.two@example.org' }).count()) === 1, 'candidate: the other address is untouched');

    // ------------------------------------------------------------------ Refresh, colors, a third address
    console.log('\n== Refresh and a color per address');
    await cand.locator('.mail-swatch[aria-label="purple"]').first().click();
    await waitFor(cand, '.mail-who__b[data-mailc="purple"]:has-text("Campaign")', 'candidate: one press on a swatch changes the color');
    check(await cand.locator('.mail-swatch:disabled').count() === 2, 'candidate: a color another address has cannot be picked');
    await cand.keyboard.press('Escape');
    await settle(cand);
    await cand.locator('.mail-refresh__btn').click();
    await waitFor(cand, '.mail-refresh__said:has-text("Nothing new. Checked just now.")', 'candidate: Refresh says what it found');

    // ------------------------------------------------------------------ the plain screen
    console.log('\n== The candidate\'s plain screen');
    for (const width of [1366, 390]) {
      const p = await open('candidate', width, '/');
      await simple(p, true);
      await waitFor(p, '.smail-row', `plain ${width}: the list`);
      await noOverflow(p, `plain list ${width}`);
      if (width === 1366) {
        await p.locator('button:has-text("Add another email")').click();
        await p.locator('.hq-sheet input[type="email"]').fill('practice.three@example.org');
        await p.locator('.hq-sheet input[type="password"]').fill('practice-password-three');
        await p.locator('.hq-sheet button:has-text("Connect my email")').click();
        await waitFor(p, '.smail-row:has-text("Yard signs are in")', 'plain: a third address, its email in the same list');
      }
      check(await p.locator('.mail-who__b[data-mailc]').count() === 3, `plain ${width}: a colored button for each address`);
      check(await p.locator('.smail-row').count() === await p.locator('.smail-row[data-mailc] .mail-tag').count(), `plain ${width}: every row has its color and its name`);
      await p.locator('.mail-refresh__btn').click();
      await waitFor(p, '.mail-refresh__said:has-text("Checked just now")', `plain ${width}: Refresh says what it found`);
      const wr = await p.locator('button:has-text("Write an email")').boundingBox();
      check(wr && wr.x >= 0, `plain ${width}: Write an email is on the screen`);
      await shot(p, `plain-list-${width}`);
      await p.locator('.smail-row', { hasText: 'Interview request' }).click();
      await p.waitForSelector('.smail-bar button');
      check((await p.locator('.smail-bar button').allInnerTexts()).join().replace(/\s/g, '') === 'Reply,Delete,More', `plain ${width}: Reply, Delete, More and nothing else`);
      await p.locator('.smail-bar button:has-text("Reply")').click();
      await p.locator('.hq-sheet textarea').fill('Yes, call me at noon.');
      await p.locator('.hq-sheet button:has-text("Send")').click();
      await waitFor(p, '.smail-msg:has-text("Yes, call me at noon.")', `plain ${width}: the answer is in the conversation`);
      await noOverflow(p, `plain email ${width}`);
      await shot(p, `plain-email-${width}`);
      await p.locator('.smail-bar button:has-text("Delete")').click();
      await p.locator('button:has-text("Undo")').last().click();
      await waitFor(p, '.smail-row:has-text("Interview request")', `plain ${width}: Delete and Undo`);
      await p.context().close();
    }

    // ------------------------------------------------------------------ the brief
    console.log('\n== The morning brief');
    await cand.goto(`${BASE}/`);
    await settle(cand, 600);
    await laterSheet(cand);
    await waitFor(cand, 'button.home-note', 'candidate: the brief is one line on Home');
    const top = await cand.locator('button.home-note').first().boundingBox();
    const todo = await cand.locator('.home-todo').first().boundingBox().catch(() => null);
    check(!todo || (top && top.y < todo.y), 'candidate: the brief is above the to-dos');
    await cand.locator('button.home-note').first().click();
    await waitFor(cand, '.hq-sheet .brief-text', 'candidate: pressing it opens the brief');
    const text = await cand.locator('.hq-sheet .brief-text').innerText();
    for (const s of ['Schedule', 'People to get back to', 'Money', 'To-dos', 'Heads-up']) check(text.includes(s), `candidate: the brief has ${s}`);
    await shot(cand, 'brief-candidate', true);
    await cand.locator('.hq-sheet button:has-text("Done")').click();
    const ob = await api(owner, 'GET', '/api/brief');
    check(ob.body && !ob.body.brief, 'owner: has no brief of their own and cannot see the candidate\'s');

    // ------------------------------------------------------------------ widths
    console.log('\n== Widths');
    for (const role of ['owner', 'staff', 'candidate']) {
      for (const width of [1440, 390]) {
        const p = await open(role, width);
        for (const path of ['/', '/inbox/email', '/settings/connections/email']) {
          if (path.startsWith('/settings') && role !== 'owner') continue;
          await p.goto(`${BASE}${path}`);
          await settle(p, 500);
          await laterSheet(p);
          await noOverflow(p, `${role} ${path} ${width}`);
        }
        if (role === 'candidate' && width === 390) {
          await p.goto(`${BASE}/inbox/email`); await settle(p);
          await simple(p, false);
          if (await p.locator('.mail-row').count()) { await p.locator('.mail-row').first().click(); await settle(p); await noOverflow(p, 'candidate reading 390'); await shot(p, 'reading-candidate-390'); await p.goto(`${BASE}/inbox/email`); await settle(p);
            await p.locator('button:has-text("New email")').first().click(); await settle(p); await noOverflow(p, 'candidate new email 390'); await shot(p, 'new-email-390'); await p.keyboard.press('Escape'); await settle(p); }
          await shot(p, 'inbox-candidate-390');
          await simple(p, true);
        }
        await p.context().close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${failures.length ? `${failures.length} problem(s)` : 'All mail and brief checks passed'}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
