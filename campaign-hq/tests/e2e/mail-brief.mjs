// End-to-end check for each person's own email (Inbox, Email) and the morning brief on Home, against the full server
// with the sample campaign and the practice mailbox (all.mjs runs it):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_MAIL_STANDIN=1 HQ_PORT=4800 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo     (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4800 node tests/e2e/mail-brief.mjs
//
// The candidate's sample mailbox is private (staff see only its two shared conversations; the owner has none). The
// candidate disconnects it (the copy is deleted, so the shares go too), connects the practice mailbox with an app
// password, reads an email (the HTML one shows as plain text, its script never runs), shares one conversation with
// one staff member; that person sees only that one; the candidate makes a to-do from an email and stops sharing.
// The brief card is at the top of the candidate's Home with "What this is based on"; the owner's Home shows the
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
    await waitFor(cand, '.mail-row', 'candidate: the sample inbox lists conversations');
    const rows = await cand.locator('.mail-row').count();
    check(rows >= 15, `candidate: ${rows} conversations in the sample mailbox`);
    await cand.locator('.mail-row').first().click();
    await waitFor(cand, '.mail-msg .mail-body', 'candidate: a conversation opens as plain text');
    await shot(cand, 'inbox-candidate');
    await noOverflow(cand, 'candidate /inbox/email 1440');

    const staff = await open('staff', 1440, '/inbox/email');
    const staffName = (await api(staff, 'GET', '/api/bootstrap')).body?.user?.name || '';
    const sh = await api(staff, 'GET', '/api/mail/shared');
    check(sh.body && sh.body.items.length === 2, `staff: sees exactly the 2 shared sample conversations (${sh.body && sh.body.items.length})`);
    const own = await api(staff, 'GET', '/api/mail/threads');
    check(own.body && own.body.items.length === 0, 'staff: none of the candidate\'s other email shows as theirs');
    await waitFor(staff, 'text=Connect your email', 'staff: their own Email page asks them to connect their own');

    const owner = await open('owner', 1440, '/');
    const o = await api(owner, 'GET', '/api/mail/threads');
    check(o.body && o.body.items.length === 0, 'owner: cannot read the candidate\'s mailbox');
    owner.__expect4xx = true;
    const ok404 = await owner.evaluate(async () => (await fetch('/api/mail/shared/xyz', { headers: { 'X-HQ-Request': '1' } })).status);
    check(ok404 === 404, 'owner: an unknown shared id gives not found');
    owner.__expect4xx = false;
    await waitFor(owner, '.home-side .hq-card:has-text("Field")', 'owner: Home shows the Field card');
    await shot(owner, 'home-owner');

    // ------------------------------------------------------------------ connecting the practice mailbox
    console.log('\n== Disconnect and connect with an app password');
    await cand.locator('button:has-text("Disconnect")').click();
    await cand.locator('.hq-sheet button:has-text("Disconnect and delete"), [role="dialog"] button:has-text("Disconnect and delete")').click();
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
    await cand.locator('button:has-text("Make a to-do from this")').click();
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

    // ------------------------------------------------------------------ the brief
    console.log('\n== The morning brief');
    await cand.goto(`${BASE}/`);
    await settle(cand, 600);
    await laterSheet(cand);
    await waitFor(cand, '.brief-card', 'candidate: the brief card is on Home');
    const top = await cand.locator('.brief-card').first().boundingBox();
    const todo = await cand.locator('.home-todo').first().boundingBox().catch(() => null);
    check(!todo || (top && top.y < todo.y), 'candidate: the brief is above the to-dos');
    const text = await cand.locator('.brief-card').innerText();
    check(/Good morning, \S+\. Here is your day\./.test(text), 'candidate: it starts "Good morning, <name>. Here is your day."');
    for (const s of ['Schedule', 'People to get back to', 'Money', 'To-dos', 'Heads-up']) check(text.includes(s), `candidate: the brief has ${s}`);
    await cand.locator('.brief-card button:has-text("What this is based on")').click();
    await waitFor(cand, '.brief-facts', 'candidate: What this is based on opens the facts');
    await shot(cand, 'brief-candidate', true);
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
          if (await p.locator('.mail-row').count()) { await p.locator('.mail-row').first().click(); await settle(p); await noOverflow(p, 'candidate reading 390'); }
          await shot(p, 'inbox-candidate-390');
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
