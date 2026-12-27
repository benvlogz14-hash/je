// End-to-end check for the Team module's screens: sign in, set up, invite, Team chat, Tasks, Approvals, Activity,
// and Settings Campaign, People, Appearance and Data. Needs the team dev server with sample data:
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4310 HQ_DEMO=1 cargo run -p hq-team --example team-dev     (in campaign-hq/)
//   node campaign-hq/tests/e2e/team.mjs                                  (HQ_E2E_URL changes the address)
//
// Opens every page at 1440 and 390 px wide, fails on any console error, page error, failed request or unexpected
// error reply, clicks the main actions (chat, tasks, approvals, invites, settings, downloads), checks live updates
// between two browsers, checks what a viewer may not see, and saves screenshots to tests/e2e/shots/team/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'team');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4310').replace(/\/$/, '');
const PAGES = ['/team', '/team/tasks', '/team/approvals', '/team/activity', '/settings', '/settings/people', '/settings/appearance', '/settings/data'];

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

/** A signed-in (or signed-out with role null) page that records every problem. `expect` lists allowed error replies. */
async function open(role, width, { start = '/team' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  page.allowed = [{ path: '/api/home/bell', status: 404 }, { path: '/api/mail/account', status: 404 }]; // the bell belongs to Home, which this dev server does not run
  const allowedHit = (url, status) => page.allowed.some((a) => url.includes(a.path) && (!a.status || a.status === status));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Chrome logs every error reply as "Failed to load resource"; those are checked by status below.
    if (/Failed to load resource/.test(t)) return;
    fail(`console error on ${page.url()} (${role || 'signed out'} ${width}px): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${role || 'signed out'} ${width}px): ${e.message}`));
  page.on('requestfailed', (r) => {
    const err = r.failure() && r.failure().errorText;
    if (/ERR_ABORTED/.test(err || '')) return; // navigation away, closing the event stream
    fail(`request failed: ${r.url()} ${err}`);
  });
  page.on('response', (r) => {
    const s = r.status();
    if (s < 400) return;
    const url = r.url();
    if (!role && url.endsWith('/api/bootstrap') && s === 401) return; // signed out: expected
    if (allowedHit(url, s)) return;
    fail(`HTTP ${s} for ${r.request().method()} ${url} (${role || 'signed out'} ${width}px)`);
  });
  if (role) await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(start)}`);
  else await page.goto(`${BASE}${start}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  return page;
}

let failShots = 0;
/** Waits for a selector; on failure saves a screenshot named after the problem. */
async function expectSel(page, sel, opts, okMsg, failMsg) {
  try {
    await page.waitForSelector(sel, opts);
    ok(okMsg);
  } catch {
    fail(failMsg);
    await page.screenshot({ path: join(SHOTS, `fail-${++failShots}.png`), fullPage: true }).catch(() => {});
  }
}

async function settle(page, ms = 600) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(ms);
}

async function shot(page, name) {
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function noOverflow(page, label) {
  const o = await page.evaluate(() => {
    const doc = document.scrollingElement || document.documentElement;
    const wide = [...document.querySelectorAll('main *, .hq-page *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.right > innerWidth + 2 && getComputedStyle(el).position !== 'fixed' && !el.closest('.team-board, .hq-areatabs, .hq-table-wrap, [data-scroll-x]');
    }).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
    return { scroll: doc.scrollWidth, inner: innerWidth, wide };
  });
  check(o.scroll <= o.inner + 1 && o.wide.length === 0, `${label}: nothing sticks out sideways${o.wide.length ? ` (${o.wide.join(', ')})` : ''}`);
}

/** Calls the API from inside the page (same cookies), with the header the server wants. */
function apiCall(page, method, path, body) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    let data = null;
    try { data = await r.json(); } catch {}
    return { status: r.status, data };
  }, [method, path, body]);
}

async function everyPage() {
  for (const width of [1440, 390]) {
    console.log(`\nEvery page at ${width} px (owner)`);
    const page = await open('owner', width);
    for (const p of PAGES) {
      await page.goto(`${BASE}${p}`);
      await settle(page, 900);
      const problem = await page.locator('.hq-problem').count();
      check(problem === 0, `${p} draws without a problem panel`);
      const built = await page.locator('text=This part is being built').count();
      check(built === 0, `${p} is a real page`);
      await noOverflow(page, `${p} at ${width}`);
      await shot(page, `${p.replace(/\//g, '_').slice(1)}-${width}`);
    }
    await page.context().close();
  }
  console.log('\nThe tablet width (834 px)');
  const tab = await open('owner', 834);
  for (const p of ['/team', '/team/tasks', '/settings/people']) {
    await tab.goto(`${BASE}${p}`);
    await settle(tab, 800);
    await noOverflow(tab, `${p} at 834`);
    await shot(tab, `${p.replace(/\//g, '_').slice(1)}-834`);
  }
  await tab.context().close();
}

async function chatFlows() {
  console.log('\nChat: send, mention, reply, edit, delete, direct message, live update');
  const owner = await open('owner', 1440);
  const staff = await open('staff', 1440);
  await owner.goto(`${BASE}/team?room=general`); await settle(owner);
  await staff.goto(`${BASE}/team?room=general`); await settle(staff);

  const box = owner.locator('.team-composer__box');
  await box.click();
  await box.type('Hello team, quick note for @Ja');
  await expectSel(owner, '.team-suggest__item', { timeout: 6000 }, 'typing @ suggests teammates', 'no mention suggestions');
  await owner.keyboard.press('Enter'); // picks the suggestion
  await box.type('please look at the mailer');
  await owner.keyboard.press('Enter'); // sends
  await expectSel(owner, '.team-msg.is-mine >> text=please look at the mailer', { timeout: 8000 }, 'a message is sent with Enter', 'the message did not appear');
  check(await owner.locator('.team-msg.is-mine .team-mention').last().textContent().then((t) => t.includes('Jane Doe'), () => false), 'the mention is highlighted');
  await expectSel(staff, 'text=please look at the mailer', { timeout: 12000 }, 'the other browser shows the new message live', 'live update did not reach the other browser');

  // Reply from staff.
  const msg = staff.locator('.team-msg', { hasText: 'please look at the mailer' }).last();
  await msg.hover();
  await msg.locator('.team-msg__actions button').click();
  await staff.getByRole('menuitem', { name: 'Reply' }).click();
  await staff.locator('.team-composer__box').type('On it, will do by noon');
  await staff.keyboard.press('Enter');
  await expectSel(staff, '.team-msg.is-mine .team-quote', { timeout: 8000 }, 'a reply shows the quoted message', 'reply quote missing');

  // Edit and delete on the owner's side.
  const mine = owner.locator('.team-msg.is-mine', { hasText: 'please look at the mailer' }).last();
  await mine.hover();
  await mine.locator('.team-msg__actions button').click();
  await owner.getByRole('menuitem', { name: 'Edit' }).click();
  await owner.locator('.team-msg__editbox').fill('Hello team, the mailer proof is ready');
  await owner.getByRole('button', { name: 'Save' }).click();
  await expectSel(owner, 'text=the mailer proof is ready', { timeout: 8000 }, 'editing a message works', 'edit did not save');
  check(await owner.locator('.team-msg__edited').count() > 0, 'an edited message says Edited');
  const edited = owner.locator('.team-msg.is-mine', { hasText: 'the mailer proof is ready' }).last();
  await edited.hover();
  await edited.locator('.team-msg__actions button').click();
  await owner.getByRole('menuitem', { name: 'Delete' }).click();
  await owner.getByRole('button', { name: 'Delete' }).last().click();
  await expectSel(owner, 'text=This message was deleted', { timeout: 8000 }, 'deleting leaves "This message was deleted"', 'delete did not show');

  // A direct message.
  await owner.locator('.team-room', { hasText: 'Riley Chen' }).click();
  await settle(owner, 400);
  await owner.locator('.team-composer__box').type('Riley, can you take the 3 pm call?');
  await owner.keyboard.press('Enter');
  await expectSel(owner, '.team-msg.is-mine >> text=take the 3 pm call', { timeout: 8000 }, 'a direct message is sent', 'direct message failed');
  check(/room=dm/.test(owner.url()), 'the address remembers the conversation');
  // Staff must not see the owner and admin's direct message anywhere.
  await staff.goto(`${BASE}/team`); await settle(staff);
  check((await staff.locator('text=take the 3 pm call').count()) === 0, 'a third person does not see a direct message');

  // Attach a file.
  await owner.locator('.team-room', { hasText: 'Everyone' }).click();
  await settle(owner, 300);
  await owner.locator('.team-composer input[type=file]').setInputFiles({ name: 'walk-list.csv', mimeType: 'text/csv', buffer: Buffer.from('name,street\nA,Main\n') });
  await expectSel(owner, '.team-composer__file >> text=walk-list.csv', { timeout: 10000 }, 'a file attaches', 'attach failed');
  await owner.locator('.team-composer__send').click();
  await expectSel(owner, '.team-msg.is-mine .team-file >> text=walk-list.csv', { timeout: 8000 }, 'a message with only a file is sent', 'file message missing');

  // Typing the next message while the last one is still on its way loses nothing.
  const sends = '**/chat/rooms/general/messages';
  await owner.route(sends, async (r) => { if (r.request().method() === 'POST') await new Promise((done) => setTimeout(done, 1200)); await r.continue(); });
  await box.click();
  await owner.keyboard.type('first of two');
  await owner.keyboard.press('Enter');
  await owner.keyboard.type('second of two');
  await owner.waitForTimeout(2000);
  check((await box.inputValue()) === 'second of two', 'what is typed while a message is sending stays in the box');
  await owner.keyboard.press('Enter');
  await expectSel(owner, '.team-msg.is-mine >> text=second of two', { timeout: 8000 }, 'the next message sends too', 'the second message was lost');
  await owner.unroute(sends);

  await shot(owner, 'chat-after-actions-1440');
  await owner.context().close();
  await staff.context().close();

  console.log('\nChat on a phone: list, then the conversation, then back');
  const phone = await open('candidate', 390);
  await phone.goto(`${BASE}/team`); await settle(phone);
  check(await phone.locator('.team-chat__rooms').isVisible(), 'the phone starts on the list of conversations');
  await phone.locator('.team-room', { hasText: 'Everyone' }).click();
  await settle(phone, 500);
  check(await phone.locator('.team-composer__box').isVisible(), 'tapping opens the conversation');
  await shot(phone, 'chat-phone-conversation-390');
  await phone.getByRole('button', { name: 'All conversations' }).click();
  await settle(phone, 400);
  check(await phone.locator('.team-chat__rooms').isVisible(), 'the back button returns to the list');
  await phone.context().close();
}

/** Two people writing in one note at once: nobody's words go missing. */
async function noteMerge() {
  console.log('\nTwo people in one note');
  const page = await open('owner', 1440);
  const got = await page.evaluate(async () => {
    const { mergeText } = await import('/js/pages/team/notes-shared.js');
    return [mergeText('a\nb\nc', 'A\nb\nc', 'a\nb\nC'), mergeText('a', 'a\nmine', 'a\ntheirs'), mergeText('a\nb', 'a\nX', 'a\nY')];
  });
  check(got[0] === 'A\nb\nC', 'changes to different lines are both kept');
  check(got[1] === 'a\ntheirs\nmine', 'two lines added at the end are both kept');
  check(got[2].includes('X') && got[2].includes('Y'), 'the same line changed twice keeps both');
  await page.context().close();
}

async function taskFlows() {
  console.log('\nTasks: add, finish, board, filters, open by address');
  const page = await open('owner', 1440);
  await page.goto(`${BASE}/team/tasks`); await settle(page);
  const title = `Call the printer about lawn signs ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'New task' }).first().click();
  await page.locator('.hq-sheet input').first().fill(title);
  await page.locator('.hq-sheet select').first().selectOption({ label: 'Casey Brooks' });
  await page.locator('.hq-sheet').getByRole('radio', { name: 'Urgent' }).click().catch(() => page.locator('.hq-sheet').getByText('Urgent', { exact: true }).click());
  await page.getByRole('button', { name: 'Add task' }).click();
  await expectSel(page, `.team-task >> text=${title}`, { timeout: 8000 }, 'a new task shows in the list', 'new task missing');
  const row = page.locator('.team-task', { hasText: title });
  await row.locator('.team-check').click();
  await expectSel(page, 'text=Done: Call the printer', { timeout: 8000 }, 'ticking a task finishes it (with Undo)', 'no done toast');
  await settle(page, 400);
  check((await page.locator('.team-task', { hasText: title }).count()) === 0, 'a finished task leaves the open list');
  await page.locator('.hq-chip', { hasText: 'Done' }).first().locator('button').click();
  await settle(page, 400);
  check((await page.locator('.team-task', { hasText: title }).count()) === 1, 'the Done filter shows it');
  await page.locator('.hq-chip', { hasText: 'Open' }).first().locator('button').click();
  await page.getByRole('radio', { name: 'Board' }).click().catch(() => page.getByText('Board', { exact: true }).click());
  await settle(page, 500);
  check(await page.locator('.team-board').isVisible(), 'the board view draws');
  const card = page.locator('.team-col').first().locator('.team-card').first();
  const cardTitle = (await card.locator('.team-card__title').first().textContent().catch(() => '')).trim();
  await card.locator('.team-card__row button[aria-label^="Move"]').click();
  await page.getByRole('menuitem', { name: 'Move to doing' }).click();
  await settle(page, 600);
  check(cardTitle && (await page.locator('.team-col', { hasText: 'Doing' }).locator('.team-card', { hasText: cardTitle }).count()) >= 1, `moving a card puts it in Doing (${cardTitle})`);
  await shot(page, 'tasks-board-1440');
  const list = await apiCall(page, 'GET', '/api/team/tasks?status=all');
  const t = list.data.items.find((x) => x.title.startsWith('Book the hall'));
  await page.goto(`${BASE}/team/tasks?task=${t.id}`); await settle(page);
  check(await page.locator('.hq-sheet').isVisible(), '?task= opens the task');
  await page.getByRole('button', { name: 'Discuss' }).click();
  await settle(page, 500);
  await page.locator('.hq-drawer .team-composer__box').type('I called the hall, they have the 14th free');
  await page.keyboard.press('Enter');
  await expectSel(page, '.hq-drawer >> text=they have the 14th free', { timeout: 8000 }, 'the thread panel works from a task', 'thread panel message missing');
  await shot(page, 'tasks-thread-panel-1440');
  await page.context().close();
}

async function approvalFlows() {
  console.log('\nApprovals: the candidate approves and declines; staff asks for a yes');
  const staff = await open('staff', 1440);
  await staff.goto(`${BASE}/team/approvals`); await settle(staff);
  await staff.getByRole('button', { name: 'Ask for a yes' }).first().click();
  await staff.locator('.hq-sheet input').first().fill('Statement on the library budget');
  await staff.locator('.hq-sheet textarea').fill('We will keep every branch open on Saturdays.');
  await staff.locator('.hq-sheet').getByRole('button', { name: 'Ask', exact: true }).click();
  await expectSel(staff, '.team-ap >> text=Statement on the library budget', { timeout: 8000 }, 'staff can ask for a yes', 'ask failed');
  check((await staff.locator('.team-ap', { hasText: 'Statement on the library budget' }).getByRole('button', { name: 'Approve', exact: true }).count()) === 0, 'staff cannot approve');

  const cand = await open('candidate', 390);
  await cand.goto(`${BASE}/team/approvals`); await settle(cand);
  await shot(cand, 'approvals-candidate-390');
  const card = cand.locator('.team-ap', { hasText: 'Statement on the library budget' });
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expectSel(cand, 'text=/(Approved|You said yes): Statement on the library budget/', { timeout: 8000 }, 'the candidate approves with one tap', 'approve failed');
  const rotary = cand.locator('.team-ap', { hasText: 'Speak at the Rotary' });
  await rotary.getByRole('button', { name: 'Decline' }).click();
  // The full view asks for a note first; the candidate's simple view answers in one press.
  const noted = await cand.locator('.hq-sheet textarea').waitFor({ timeout: 1500 }).then(() => true, () => false);
  if (noted) {
    await cand.locator('.hq-sheet textarea').fill('That evening is family time.');
    await cand.locator('.hq-sheet').getByRole('button', { name: 'Decline' }).click();
  }
  await expectSel(cand, 'text=/(Declined|You said no): Speak at the Rotary/', { timeout: 8000 }, noted ? 'declining with a note works' : 'declining is one press', 'decline failed');
  // The simple view holds an answer for a few seconds (Undo) before it is sent: then the server has both.
  let left = 2;
  for (let i = 0; i < 24 && left; i++) {
    left = await cand.evaluate(async () => {
      const r = await fetch('/api/team/approvals?status=pending'); const j = await r.json();
      return (j.items || []).filter((x) => /Statement on the library budget|Speak at the Rotary/.test(x.title)).length;
    });
    if (left) await cand.waitForTimeout(500);
  }
  check(left === 0, 'both answers reach the server');
  await settle(cand, 800);
  await cand.getByRole('radio', { name: 'Decided' }).click().catch(() => cand.getByText('Decided', { exact: true }).click());
  await settle(cand, 600);
  check((await cand.locator(noted ? 'text=That evening is family time.' : 'text=Speak at the Rotary').count()) > 0, 'the decided list shows the answer');
  await shot(cand, 'approvals-decided-390');
  await expectSel(staff, '.team-ap >> text=Statement on the library budget', { state: 'detached', timeout: 12000 }, 'the staff page updates live when the candidate decides', 'staff page did not update');
  await cand.context().close();
  await staff.context().close();
}

async function activityFlows() {
  console.log('\nActivity: filters and search');
  const page = await open('admin', 1440);
  await page.goto(`${BASE}/team/activity`); await settle(page);
  check((await page.locator('.team-feed__item').count()) > 3, 'the feed lists changes');
  await page.locator('.team-activity__chips .hq-chip', { hasText: 'Team' }).locator('button').click();
  await settle(page, 500);
  const texts = await page.locator('.team-feed__text').allTextContents();
  check(texts.length > 0 && !texts.some((t) => t.includes('ActBlue sent')), 'the Team chip filters out other areas');
  await page.locator('.team-activity__tools input').fill('approved');
  await settle(page, 900);
  const found = await page.locator('.team-feed__text').allTextContents();
  check(found.length > 0 && found.every((t) => t.toLowerCase().includes('approved')), 'search narrows the feed');
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await settle(page, 600);
  await shot(page, 'activity-filtered-1440');
  await page.context().close();
}

async function settingsFlows() {
  console.log('\nSettings: campaign, people, appearance, data');
  const page = await open('owner', 1440);
  await page.goto(`${BASE}/settings`); await settle(page);
  const district = page.locator('.hq-field', { hasText: 'District' }).locator('input');
  await district.fill('District 12');
  await expectSel(page, '.set-savebar', { timeout: 4000 }, 'a change shows the save bar', 'no save bar');
  await page.locator('.set-savebar').getByRole('button', { name: 'Save' }).click();
  await expectSel(page, '.set-savebar', { state: 'detached', timeout: 8000 }, 'saving the campaign works', 'save failed');
  await page.reload(); await settle(page);
  check(await district.inputValue() === 'District 12', 'the saved district is there after a reload');
  page.allowed.push({ path: '/api/settings/campaign', status: 422 });
  await page.locator('.hq-field', { hasText: 'Default donate page' }).locator('input').fill('http://not-secure.example');
  await page.locator('.set-savebar').getByRole('button', { name: 'Save' }).click();
  await expectSel(page, 'text=starting with https://', { timeout: 8000 }, 'a bad donate address gets a plain message', 'no message for a bad address');
  await page.locator('.set-savebar').getByRole('button', { name: 'Undo' }).click();

  await page.goto(`${BASE}/settings/people`); await settle(page);
  await page.getByRole('button', { name: 'Invite someone' }).first().click();
  await page.locator('.hq-sheet input').nth(0).fill('Pat Rivera');
  await page.locator('.hq-sheet input').nth(1).fill(`pat.${Date.now()}@example.org`);
  await page.locator('.hq-sheet .set-role', { hasText: 'Viewer' }).click();
  await page.getByRole('button', { name: 'Make the invite link' }).click();
  await expectSel(page, '.set-link__box', { timeout: 8000 }, 'inviting shows a link to copy', 'no invite link');
  const inviteUrl = (await page.locator('.set-link__box').textContent()).trim();
  check(/\/invite\//.test(inviteUrl), 'the link is an invite address');
  await shot(page, 'people-invite-link-1440');
  await page.getByRole('button', { name: 'Done' }).click();
  await settle(page, 400);
  const casey = page.locator('.set-person', { hasText: 'Casey Brooks' });
  await casey.locator('button[aria-label^="Options"]').click();
  await page.getByRole('menuitem', { name: 'Make a sign-in link' }).click();
  await expectSel(page, '.set-link__box', { timeout: 8000 }, 'a sign-in link can be made', 'no sign-in link');
  await page.getByRole('button', { name: 'Done' }).click();
  await casey.locator('button[aria-label^="Options"]').click();
  await page.getByRole('menuitem', { name: 'Change what they can do' }).click();
  await page.locator('.hq-sheet .set-role', { hasText: 'Admin' }).click();
  await page.locator('.hq-sheet').getByRole('button', { name: 'Save' }).click();
  await expectSel(page, '.set-person:has-text("Casey Brooks") >> text=Admin', { timeout: 8000 }, 'changing a role works', 'role change failed');
  await casey.locator('button[aria-label^="Options"]').click();
  await page.getByRole('menuitem', { name: 'Change what they can do' }).click();
  await page.locator('.hq-sheet .set-role', { hasText: 'Staff' }).click();
  await page.locator('.hq-sheet').getByRole('button', { name: 'Save' }).click();
  await settle(page, 500);

  // The invite works in a signed-out browser.
  const guest = await open(null, 390, { start: new URL(inviteUrl).pathname });
  await settle(guest, 800);
  await shot(guest, 'invite-390');
  await guest.locator('input[type=password]').nth(0).fill('a long enough password');
  await guest.locator('input[type=password]').nth(1).fill('a long enough password');
  await guest.getByRole('button', { name: 'Join the team' }).click();
  await guest.waitForURL((u) => !u.pathname.startsWith('/invite'), { timeout: 6000 }).then(() => ok('accepting an invite signs the person in'), () => fail('invite accept failed'));
  await guest.context().close();

  await page.goto(`${BASE}/settings/appearance`); await settle(page);
  check(await page.getByRole('radio', { name: 'Dark' }).count() === 0, 'Campaign HQ is light only (no Dark choice)');
  await page.getByRole('radio', { name: 'Larger' }).click();
  await settle(page, 300);
  check(await page.evaluate(() => document.documentElement.getAttribute('data-text-size')) === '2', 'text size changes right away');
  await shot(page, 'appearance-larger-1440');
  await page.reload(); await settle(page);
  check(await page.evaluate(() => document.documentElement.getAttribute('data-text-size')) === '2', 'the text size is remembered after a reload');
  await page.getByRole('radio', { name: 'Standard' }).click();
  await settle(page, 300);
  await page.locator('.hq-field', { hasText: 'Your title' }).locator('input').fill('Campaign manager');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expectSel(page, 'text=Saved', { timeout: 6000 }, 'the profile saves', 'profile save failed');

  await page.goto(`${BASE}/settings/data`); await settle(page);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('link', { name: 'Download everything' }).click()]);
  check(/\.zip$/.test(dl.suggestedFilename()), `the export downloads as a zip (${dl.suggestedFilename()})`);
  const [bk] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('link', { name: 'Download a backup' }).click()]);
  check(/\.sqlite$/.test(bk.suggestedFilename()), `the backup downloads (${bk.suggestedFilename()})`);
  for (const tab of ['Waiting', 'Done', 'Failed']) {
    await page.locator('.hq-card').filter({ hasText: 'Background work' }).getByText(tab, { exact: true }).first().click();
    await settle(page, 300);
  }
  ok('the job tabs switch');
  await page.context().close();
}

async function viewerChecks() {
  console.log('\nA viewer: no chat, no tasks, no settings, no donor details');
  const page = await open('viewer', 1440, { start: '/settings/appearance' });
  for (const p of ['/team', '/team/approvals', '/settings', '/settings/people', '/settings/data']) {
    await page.goto(`${BASE}${p}`); await settle(page, 500);
    check((await page.locator('text=This page is not open to you').count()) === 1, `${p} is closed to a viewer`);
  }
  for (const p of ['/api/team/chat/rooms', '/api/team/tasks', '/api/team/data/export', '/api/team/people/manage', '/api/team/activity']) {
    page.allowed.push({ path: p, status: 403 });
    const r = await apiCall(page, 'GET', p);
    check(r.status === 403, `${p} answers 403 to a viewer`);
  }
  const people = await apiCall(page, 'GET', '/api/team/people');
  check(people.status === 200 && people.data.items.every((p) => !('email' in p)), 'the team list never includes emails');
  await page.goto(`${BASE}/settings/appearance`); await settle(page);
  check((await page.locator('.hq-problem').count()) === 0, 'a viewer can still change their own appearance');
  await shot(page, 'appearance-viewer-390');
  await page.context().close();
}

async function signInPages() {
  console.log('\nSign-in pages');
  const page = await open(null, 1440, { start: '/login' });
  await settle(page);
  await shot(page, 'login-1440');
  page.allowed.push({ path: '/api/auth/login', status: 422 });
  await page.locator('input[type=email]').fill('owner@example.org');
  await page.locator('input[type=password]').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectSel(page, '.team-auth__error', { timeout: 8000 }, 'a wrong password shows a plain message', 'no wrong-password message');
  await page.context().close();

  // First run: the bootstrap is stubbed to say nobody has an account yet.
  const setup = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const sp = await setup.newPage();
  sp.on('pageerror', (e) => fail(`page error on setup: ${e.message}`));
  sp.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) fail(`console error on setup: ${m.text()}`); });
  await sp.route('**/api/bootstrap', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ setup_needed: true, version: 'test' }) }));
  let posted = null;
  await sp.route('**/api/auth/setup', (r) => { posted = JSON.parse(r.request().postData() || '{}'); r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'conflict', message: 'This campaign is already set up. Please sign in.' } }) }); });
  await sp.goto(`${BASE}/setup`);
  await sp.waitForTimeout(900);
  await shot(sp, 'setup-step1-390');
  await sp.getByRole('button', { name: 'Next' }).click();
  check((await sp.locator('.team-auth__error').count()) === 1, 'setup checks the first step');
  const inputs = sp.locator('.team-auth__form input');
  await inputs.nth(0).fill('Morgan Lee');
  await inputs.nth(2).fill('morgan@example.org');
  await inputs.nth(3).fill('a long enough password');
  await inputs.nth(4).fill('a long enough password');
  await sp.getByRole('button', { name: 'Next' }).click();
  await sp.locator('.team-auth__form input').nth(0).fill('Jane Doe for State Senate');
  await sp.locator('.team-auth__form input').nth(1).fill('Jane Doe');
  await shot(sp, 'setup-step2-390');
  await sp.getByRole('button', { name: 'Next' }).click();
  await sp.locator('.team-auth__form input').nth(0).fill('Friends of Jane Doe');
  await sp.getByRole('button', { name: 'Finish setting up' }).click();
  await sp.waitForSelector('.team-auth__error', { timeout: 4000 });
  check(posted && posted.campaign && posted.campaign.name === 'Jane Doe for State Senate' && posted.email === 'morgan@example.org', 'setup sends the owner and the campaign basics');
  check((await sp.locator('text=already set up').count()) > 0, 'setup shows the server message');
  await shot(sp, 'setup-step3-390');
  await setup.close();
}

(async () => {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch();
  try {
    const r = await fetch(`${BASE}/healthz`).catch(() => null);
    if (!r || !r.ok) throw new Error(`The dev server is not answering at ${BASE}. Start it first (see the top of this file).`);
    await everyPage();
    await chatFlows();
    await noteMerge();
  await taskFlows();
    await approvalFlows();
    await activityFlows();
    await settingsFlows();
    await viewerChecks();
    await signInPages();
  } catch (e) {
    fail(`the run stopped: ${e.stack || e.message}`);
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll good.');
  process.exit(failures.length ? 1 : 0);
})();
