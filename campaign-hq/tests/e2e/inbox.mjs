// End-to-end check of the Inbox module: /inbox, /inbox/:contactId, /automations/people and /automations/people/:id.
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4315 HQ_DEMO=1 cargo run -p hq-inbox --example inbox-dev     # in another terminal
//   node tests/e2e/inbox.mjs                                              # HQ_E2E_URL overrides the address
//
// The dev server uses a stand-in Sender (messages are recorded, never sent anywhere) and the made-up sample campaign.
// This script opens every page at 1440, 834 and 390 px, fails on any console error, failed request or unexpected error
// reply, replies, uses a saved reply with "/", writes a note that mentions a teammate, pauses and resumes automation,
// assigns and closes, watches a second teammate's screen update live, checks a closed reply window, tags people in
// bulk, exports, imports a CSV, makes a segment, edits a person, and checks that a viewer sees nothing and signed-out
// requests are refused. Screenshots go to tests/e2e/shots/inbox/.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'inbox');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4315').replace(/\/$/, '');
const stamp = Date.now() % 100000;

const failures = [];
let at = 'start';
let lastPage = null;
const step = (m) => { at = m; if (process.env.E2E_VERBOSE) console.log('..', m); };
const fail = (m) => { failures.push(m); console.error('FAIL', m); };
const check = (cond, m) => { if (!cond) fail(m); };

async function newPage(browser, role, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  lastPage = page;
  const allowed = [/\/api\/(team\/chat|slack)\/unread$/]; // team chat belongs to Team, which this dev server does not run
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of \d+/.test(m.text())) return; // replies are checked below
    fail(`[${role} ${width}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`[${role} ${width}] page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (f && /ERR_ABORTED/.test(f.errorText) && /\/api\/(events|live)|\/api\/inbox\/contacts\/export/.test(r.url())) return;
    fail(`[${role} ${width}] request failed: ${r.url()} ${f ? f.errorText : ''}`);
  });
  page.on('response', (res) => {
    if (res.status() === 404 && new URL(res.url()).pathname === '/api/schedule/calls/now') return; // call time belongs to Schedule, which this dev server does not run
    if (res.status() >= 400 && !allowed.some((re) => re.test(res.url()))) fail(`[${role} ${width}] ${res.status()} from ${res.url()}`);
  });
  const r = await ctx.request.get(`${BASE}/dev/login?as=${role}`, { maxRedirects: 0 });
  if (r.status() >= 400) throw new Error(`could not sign in as ${role}: ${r.status()}`);
  return { ctx, page, allowed };
}

async function shot(page, name) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('[class^="inb"], [class*=" inb"]')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > w + 1 || r.left < -1) && !el.closest('.hq-table-wrap') && !el.closest('.inb-views') && !el.closest('.inb-subtabs')) bad.push(`${el.tagName}.${el.className}`.slice(0, 80));
    }
    // The shell's own tab strip is checked by the shell's tests; only our elements count here.
    return { bad: bad.slice(0, 5) };
  });
  check(!over.bad.length, `${label}: something sticks out sideways ${JSON.stringify(over)}`);
}

const api = async (page, method, path, body) => {
  const r = await page.request.fetch(`${BASE}${path}`, { method, data: body, headers: { 'X-HQ-Request': '1' } });
  let json = null;
  try { json = await r.json(); } catch (_) { /* not json */ }
  return { status: r.status(), json };
};

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  // ---- find people to work with ----
  step('setup');
  const setup = await newPage(browser, 'owner', 1440);
  const open = await api(setup.page, 'GET', '/api/inbox/conversations?view=all&limit=200');
  const all = open.json.items;
  const talkable = all.filter((c) => c.reply_open && !c.opted_out);
  const closedOne = all.find((c) => !c.reply_open && !c.opted_out && c.last_message_at);
  check(talkable.length >= 2, 'at least two people can be replied to in the sample data');
  const A = talkable[0];
  const B = talkable[1];
  // A clean start for A: open, unpaused, nobody has it.
  await api(setup.page, 'POST', `/api/inbox/conversations/${A.id}/status`, { status: 'open' });
  await api(setup.page, 'POST', `/api/inbox/conversations/${A.id}/automation`, { paused: false });
  await api(setup.page, 'POST', `/api/inbox/conversations/${A.id}/assign`, { user_id: null });
  const rep = await api(setup.page, 'POST', '/api/inbox/replies', { title: `Where to vote ${stamp}`, body: 'Hi {{first_name}}, you can find your polling place on the state site.', shortcut: `vote${stamp}` });
  check(rep.status === 200, `saved reply made (${rep.status})`);
  const team = await api(setup.page, 'GET', '/api/inbox/teammates');
  const staff = team.json.items.find((u) => u.role === 'staff');
  await setup.ctx.close();

  // ---- every page at every width ----
  for (const width of [1440, 834, 390]) {
    step(`pages at ${width}`);
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/inbox`);
    await page.getByRole('heading', { name: 'Inbox' }).first().waitFor();
    await page.locator('.inb-row').first().waitFor();
    await noOverflow(page, `inbox at ${width}`);
    await shot(page, `inbox-${width}`);

    await page.goto(`${BASE}/inbox/${A.id}`);
    await page.locator('.inb-thread__name', { hasText: A.display_name }).waitFor();
    await page.locator('.inb-composer textarea').waitFor();
    if (width === 1440) check(await page.locator('.inb-person .inb-pd__name').count() === 1, 'the person panel shows on wide screens');
    if (width === 390) check(await page.locator('.inb-list').count() === 0, 'on a phone the list gives way to the conversation');
    await noOverflow(page, `conversation at ${width}`);
    await shot(page, `conversation-${width}`);
    if (width !== 1440) {
      await page.getByRole('button', { name: `About ${A.display_name}` }).click();
      await page.getByRole('dialog').locator('.inb-pd__name').waitFor();
      await shot(page, `person-panel-${width}`);
      await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
    }
    if (closedOne) {
      await page.goto(`${BASE}/inbox/${closedOne.id}`);
      await page.locator('.inb-window.is-closed').waitFor();
      check(await page.locator('.inb-composer textarea[placeholder*="closed"]').count() === 1, 'a closed window says replies are closed');
      if (width === 1440) await shot(page, 'conversation-closed-window-1440');
    }

    await page.goto(`${BASE}/automations/people`);
    await page.getByRole('heading', { name: 'Followers' }).first().waitFor();
    await page.locator('.hq-table tbody tr').nth(2).waitFor();
    await noOverflow(page, `people at ${width}`);
    await shot(page, `people-${width}`);
    for (const tab of ['tags', 'fields', 'segments', 'replies']) {
      await page.goto(`${BASE}/automations/people?tab=${tab}`);
      await page.locator('.inb-lib').waitFor();
      await page.waitForTimeout(300);
      await noOverflow(page, `people ${tab} at ${width}`);
      if (width !== 834) await shot(page, `people-${tab}-${width}`);
    }
    await page.goto(`${BASE}/automations/people/${A.id}`);
    await page.locator('.inb-pd__name', { hasText: A.display_name }).waitFor();
    await noOverflow(page, `person at ${width}`);
    await shot(page, `person-${width}`);
    await ctx.close();
  }

  // ---- the main inbox actions, with a second teammate watching live ----
  step('reply');
  {
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    const watcher = await newPage(browser, 'staff', 1440);
    await page.goto(`${BASE}/inbox/${A.id}`);
    await watcher.page.goto(`${BASE}/inbox/${A.id}`);
    await page.locator('.inb-composer textarea').waitFor();
    await watcher.page.locator('.inb-composer textarea').waitFor();

    const text = `Thanks for writing in, test ${stamp}`;
    await page.locator('.inb-composer textarea').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.locator('.hq-chat__bubble', { hasText: text }).waitFor();
    await watcher.page.locator('.hq-chat__bubble', { hasText: text }).waitFor({ timeout: 8000 });
    check(true, 'the other teammate saw the reply live');
    await page.locator('.inb-strip.is-paused').waitFor();
    check(await page.getByText('Automation is paused for this person.').count() === 1, 'replying pauses automation and says so');
    await shot(page, 'after-reply-1440');

    step('resume');
    await page.locator('.inb-strip.is-paused').getByRole('button', { name: 'Resume' }).click();
    await page.locator('.inb-strip.is-paused').waitFor({ state: 'detached' });

    step('saved reply');
    await page.locator('.inb-composer textarea').fill(`/vote${stamp}`);
    await page.locator('.inb-suggest__item').first().waitFor();
    await shot(page, 'saved-reply-picker-1440');
    await page.locator('.inb-composer textarea').press('Enter');
    const filled = await page.locator('.inb-composer textarea').inputValue();
    check(filled.startsWith(`Hi ${A.display_name.split(' ')[0]},`), `the saved reply fills in their first name (got "${filled.slice(0, 40)}")`);
    await page.locator('.inb-composer textarea').fill('');

    step('note');
    await page.getByRole('tab', { name: 'Team note' }).click();
    const first = staff.name.split(' ')[0];
    await page.locator('.inb-composer textarea').fill(`Can you call them ${stamp}? @${first.slice(0, 3)}`);
    await page.locator('.inb-suggest__item', { hasText: staff.name }).click();
    await page.locator('.inb-composer textarea').press('End');
    await page.locator('.inb-composer textarea').type('thanks');
    await page.getByRole('button', { name: 'Save note' }).click();
    await page.locator('.inb-note', { hasText: `Can you call them ${stamp}?` }).waitFor();
    await watcher.page.locator('.inb-note', { hasText: `Can you call them ${stamp}?` }).waitFor({ timeout: 8000 });
    const bell = await api(watcher.page, 'GET', '/api/notifications');
    const items = (bell.json && (bell.json.items || bell.json)) || [];
    check(Array.isArray(items) && items.some((n) => /mentioned you/.test(n.title || '')), 'the mentioned teammate got a bell notice');
    await page.getByRole('tab', { name: 'Reply' }).click();

    step('assign');
    await page.locator('.inb-thread__actions .hq-btn').first().click();
    await page.locator('[role^="menuitem"]', { hasText: staff.name }).first().click();
    await page.locator('.inb-thread__sub', { hasText: `With ${staff.name}` }).waitFor();

    step('pause from the menu');
    await page.locator('.inb-thread__head').getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pause automation for this person' }).click();
    await page.locator('.inb-strip.is-paused').waitFor();
    await watcher.page.locator('.inb-strip.is-paused').waitFor({ timeout: 8000 });
    await page.locator('.inb-strip.is-paused').getByRole('button', { name: 'Resume' }).click();

    step('live inbound');
    const inbound = `Is there a rally this weekend? ${stamp}`;
    const r = await api(page, 'POST', '/api/inboxdev/inbound', { contact_id: A.id, text: inbound });
    check(r.status === 200, `the stand-in inbound message went in (${r.status})`);
    await page.locator('.hq-chat__bubble', { hasText: inbound }).waitFor({ timeout: 8000 });
    await watcher.page.locator('.hq-chat__bubble', { hasText: inbound }).waitFor({ timeout: 8000 });
    await page.locator('.inb-row', { hasText: A.display_name }).locator('.inb-row__preview', { hasText: inbound }).waitFor({ timeout: 8000 });

    step('emoji and quick replies');
    await page.getByRole('button', { name: 'Emoji' }).click();
    await page.getByRole('button', { name: 'Add 👍' }).click();
    check((await page.locator('.inb-composer textarea').inputValue()).includes('👍'), 'emoji goes into the reply');
    await page.getByRole('button', { name: 'Quick reply buttons' }).click();
    await page.getByLabel('Quick reply text').fill('Yes');
    await page.getByLabel('Quick reply text').press('Enter');
    await page.locator('.inb-composer textarea').fill(`Want to come? ${stamp}`);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.locator('.hq-chat__qr', { hasText: 'Yes' }).last().waitFor();

    step('close');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Reopen' }).waitFor();
    const after = await api(page, 'GET', `/api/inbox/conversations/${A.id}`);
    check(after.json.conversation.status === 'closed', 'the conversation is closed');
    await page.getByRole('button', { name: 'Reopen' }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).waitFor();

    step('filters');
    await page.goto(`${BASE}/inbox?view=all`);
    await page.locator('.inb-row').first().waitFor();
    await page.getByPlaceholder('Search names, handles and messages').fill(inbound.slice(0, 22));
    await page.locator('.inb-row', { hasText: A.display_name }).waitFor();
    check(await page.locator('.inb-row').count() >= 1, 'search by message text finds them');
    await page.getByPlaceholder('Search names, handles and messages').fill(`zz-nobody-${stamp}`);
    await page.getByText('Nobody matches').waitFor();
    await shot(page, 'inbox-no-match-1440');
    await ctx.close();
    await watcher.ctx.close();
  }

  // ---- people: bulk tags, export, import, segments, editing ----
  step('people bulk');
  {
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    const tags = await api(page, 'GET', '/api/inbox/tags');
    const tag = tags.json.items[0];
    await page.goto(`${BASE}/automations/people?sort=name&dir=asc`);
    await page.locator('.hq-table tbody tr').nth(3).waitFor();
    const rows = page.locator('.hq-table tbody tr');
    await rows.nth(0).getByRole('checkbox').check();
    await rows.nth(1).getByRole('checkbox').check();
    await page.locator('.inb-bulk').waitFor();
    await shot(page, 'people-bulk-1440');
    await page.locator('.inb-bulk').getByRole('button', { name: 'Add tag' }).click();
    await page.getByRole('menuitem', { name: tag.name }).first().click();
    await page.locator('.inb-bulk').waitFor({ state: 'detached' });

    step('export');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Export/ }).first().click()]);
    const path = await dl.path();
    const csv = path ? (await (await import('node:fs/promises')).readFile(path, 'utf8')) : '';
    check(/^Name,Username/.test(csv), 'the export is a CSV with a header row');

    step('import');
    const file = join(tmpdir(), `inbox-e2e-${stamp}.csv`);
    await writeFile(file, `First name,Last name,E-mail,Phone,Tags\nRowan,Sample${stamp},rowan${stamp}@example.com,860-555-0199,Signup sheet\nSky,Sample${stamp},sky${stamp}@example.com,,\n`);
    await page.getByRole('button', { name: 'Import' }).click();
    await page.getByRole('dialog').locator('input[type=file]').setInputFiles(file);
    await page.getByRole('dialog').getByText('Match each column').waitFor();
    await shot(page, 'people-import-map-1440');
    await page.getByRole('dialog').getByRole('button', { name: /Import 2 rows/ }).click();
    await page.getByText('Import finished').waitFor();
    await page.getByRole('button', { name: 'Done' }).click();
    const found = await api(page, 'GET', `/api/inbox/contacts?q=Sample${stamp}`);
    check(found.json.total === 2, `both imported people are there (${found.json.total})`);

    step('segment');
    await page.goto(`${BASE}/automations/people?tab=segments`);
    await page.getByRole('button', { name: 'New segment' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Name').fill(`Tagged ${stamp}`);
    await dlg.getByLabel('Tag', { exact: true }).selectOption({ label: tag.name });
    await dlg.locator('.inb-count strong').waitFor();
    await shot(page, 'segment-editor-1440');
    await dlg.getByRole('button', { name: 'Save segment' }).click();
    await page.getByText(`Tagged ${stamp}`).waitFor();

    step('edit person');
    const person = found.json.items[0];
    await page.goto(`${BASE}/automations/people/${person.id}`);
    await page.locator('.inb-pd__name').waitFor();
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByLabel('ZIP code').fill('06105');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.locator('.hq-kv__item', { hasText: '06105' }).waitFor();
    await ctx.close();
  }

  // ---- who may see what ----
  step('permissions');
  {
    const { page, ctx, allowed } = await newPage(browser, 'viewer', 1440);
    allowed.push(/\/api\/inbox\//);
    for (const p of ['/api/inbox/conversations', `/api/inbox/conversations/${B.id}`, `/api/inbox/contacts/${B.id}`, '/api/inbox/contacts', '/api/inbox/contacts/export', '/api/inbox/tags']) {
      const r = await page.request.get(`${BASE}${p}`);
      check(r.status() === 403, `a viewer gets 403 from ${p} (got ${r.status()})`);
      const t = await r.text();
      check(!/donated_cents|total_cents|@example\.com/.test(t), `a viewer sees no donor details from ${p}`);
    }
    const w = await page.request.post(`${BASE}/api/inbox/conversations/${B.id}/reply`, { data: { text: 'hi' }, headers: { 'X-HQ-Request': '1' } });
    check(w.status() === 403, 'a viewer cannot reply');
    await page.goto(`${BASE}/inbox`);
    await page.waitForTimeout(1500);
    check(await page.locator('.inb-row').count() === 0, 'a viewer does not see the inbox list');
    await shot(page, 'blocked-viewer-1440');
    await ctx.close();
  }
  {
    const { page, ctx, allowed } = await newPage(browser, 'staff', 1440);
    allowed.push(/\/api\/inbox\/contacts\/export/);
    const r = await page.request.get(`${BASE}/api/inbox/contacts/export`);
    check(r.status() === 403, 'staff cannot export');
    await page.goto(`${BASE}/automations/people`);
    await page.locator('.hq-table tbody tr').first().waitFor();
    check(await page.getByRole('button', { name: /^Export/ }).count() === 0, 'staff do not see Export');
    await ctx.close();
  }
  for (const p of ['/api/inbox/conversations', '/api/inbox/summary', `/api/inbox/contacts/${B.id}`]) {
    const r = await fetch(`${BASE}${p}`);
    check(r.status === 401, `signed out gets 401 from ${p} (got ${r.status})`);
  }
} catch (e) {
  if (lastPage) await lastPage.screenshot({ path: join(SHOTS, 'failure.png'), fullPage: true }).catch(() => {});
  fail(`stopped at "${at}": ${e.message.split('\n')[0]}`);
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} problem(s).`);
  process.exit(1);
}
console.log(`Inbox e2e passed. Screenshots in ${SHOTS}`);
