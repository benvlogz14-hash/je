// End-to-end check for the Fundraising module's screens: Overview, Ref codes (and the link builder), Donors, one donor,
// Recurring, Forms and tests, Map, Call time and one call list. Needs the fundraising dev server with sample data:
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4312 HQ_DEMO=1 cargo run -p hq-fundraising --example fundraising-dev     (in campaign-hq/)
//   node campaign-hq/tests/e2e/fundraising.mjs                                         (HQ_E2E_URL changes the address)
//
// Opens every page at 1440, 834 and 390 px wide, fails on any console error, page error, failed request or unexpected
// error reply, and on a page wider than the window. Makes, edits and deletes a goal, a ref code name and cost, a
// tracked link, donor notes and a call list (with a promise), uses the filters, checks live updates between two
// browsers, checks a viewer sees totals but never a name, and saves screenshots to tests/e2e/shots/fundraising/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'fundraising');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4312').replace(/\/$/, '');
const PAGES = [
  '/fundraising', '/fundraising/refcodes', '/fundraising/refcodes?build=1', '/fundraising/donors', '/fundraising/recurring',
  '/fundraising/forms', '/fundraising/map', '/fundraising/calltime',
];

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
const shotName = (s) => s.replace(/^\//, '').replace(/[/?=&]+/g, '-') || 'root';

let browser;

/** A signed-in (or signed-out with role null) page that records every problem. page.allowed lists allowed error replies. */
async function open(role, width, start = '/fundraising') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  page.allowed = [{ path: '/api/slack/', status: 404 }, { path: '/api/team/chat/unread', status: 404 }, { path: '/api/schedule/calls/', status: 404 },
    { path: '/api/team/approvals', status: 404 }, { path: '/api/mail/account', status: 404 }]; // team chat, approvals and mail belong to modules this dev server does not run
  const who = `${role || 'signed out'} ${width}px`;
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // error replies are checked by status below
    if (page.allowed.some((a) => t.includes(a.path))) return;
    fail(`console error on ${page.url()} (${who}): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('requestfailed', (r) => {
    const err = (r.failure() && r.failure().errorText) || '';
    if (/ERR_ABORTED/.test(err)) return; // navigation away, closing the event stream
    fail(`request failed: ${r.url()} ${err}`);
  });
  page.on('response', (r) => {
    const s = r.status();
    if (s < 400) return;
    const url = r.url();
    if (!role && url.endsWith('/api/bootstrap') && s === 401) return;
    if (page.allowed.some((a) => url.includes(a.path) && (!a.status || a.status === s))) return;
    fail(`HTTP ${s} for ${r.request().method()} ${url} (${who})`);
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
async function expectVisible(locator, okMsg, failMsg, timeout = 6000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout });
    ok(okMsg);
    return true;
  } catch {
    fail(failMsg);
    await locator.page().screenshot({ path: join(SHOTS, `fail-${++failShots}.png`), fullPage: true }).catch(() => {});
    return false;
  }
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(over <= 1, `${label}: no sideways scroll${over > 1 ? ` (wider by ${over}px)` : ''}`);
}

async function api(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-HQ-Request': '1' }, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
  }, { method, path, body });
}

const dialog = (page) => page.locator('[role="dialog"][aria-modal="true"]').last();
const confirmBox = (page) => page.locator('[role="alertdialog"]').last();

async function main() {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch(process.env.HQ_CHROMIUM ? { executablePath: process.env.HQ_CHROMIUM } : {});

  // 1. Signed out: no money, no names.
  console.log('Signed out');
  {
    const page = await open(null, 1440, '/fundraising');
    page.allowed.push({ path: '/api/', status: 401 });
    const r = await api(page, 'GET', '/api/fundraising/summary');
    check(r.status === 401, 'the API answers 401 when signed out');
    const body = await page.locator('body').innerText();
    check(!/\$\d/.test(body), 'no money amounts on the page when signed out');
    await page.context().close();
  }

  // 2. Every page as the owner at three widths.
  for (const width of (process.env.HQ_E2E_QUICK ? [] : [1440, 834, 390])) {
    console.log(`Every page as the owner at ${width}px`);
    const page = await open('owner', width);
    for (const path of PAGES) {
      await page.goto(BASE + path);
      await settle(page, 700);
      const crashed = await page.getByText('This page hit a problem').count();
      check(crashed === 0, `${path} draws at ${width}px`);
      await noOverflow(page, `${path} at ${width}px`);
      if (width !== 834) await page.screenshot({ path: join(SHOTS, `owner-${width}-${shotName(path)}.png`), fullPage: true });
    }
    await page.context().close();
  }

  // 3. Overview: chart splits and a goal from start to finish, seen live in a second browser.
  console.log('Overview and goals');
  {
    const page = await open('owner', 1440, '/fundraising');
    const other = await open('staff', 1440, '/fundraising');
    await expectVisible(page.getByText('Money raised').first(), 'the Money raised card shows', 'no Money raised card');
    for (const label of ['Link tag', 'Monthly', 'New or not', 'In all']) {
      await page.getByRole('radio', { name: label, exact: true }).first().click().catch(() => page.getByText(label, { exact: true }).first().click());
      await settle(page, 300);
    }
    ok('switched the chart between its four splits');

    const goalName = `Test goal ${Date.now() % 100000}`;
    await page.getByRole('button', { name: 'New goal' }).click();
    const sheet = dialog(page);
    await expectVisible(sheet.getByText('New goal'), 'the New goal sheet opens', 'no New goal sheet');
    await sheet.getByLabel('Name').fill(goalName);
    await sheet.getByLabel('Target').fill('5000');
    await sheet.getByRole('button', { name: 'Add goal' }).click();
    await expectVisible(page.getByText(goalName), 'the new goal shows on the page', 'the new goal did not show');
    await expectVisible(other.getByText(goalName), 'the new goal showed in a second browser without a reload', 'no live update in the second browser', 8000);

    await page.getByRole('button', { name: 'Goal options' }).last().click();
    await page.getByRole('menuitem', { name: 'Edit goal' }).click();
    const edit = dialog(page);
    await edit.getByLabel('Name').fill(`${goalName} edited`);
    await edit.getByRole('button', { name: 'Save goal' }).click();
    await expectVisible(page.getByText(`${goalName} edited`), 'the goal was renamed', 'the goal rename did not show');

    await page.getByRole('button', { name: 'Goal options' }).last().click();
    await page.getByRole('menuitem', { name: 'Delete goal' }).click();
    await confirmBox(page).getByRole('button', { name: 'Delete goal' }).click();
    await settle(page);
    check((await page.getByText(`${goalName} edited`).count()) === 0, 'the goal was deleted');
    await page.screenshot({ path: join(SHOTS, 'overview-after-goals.png'), fullPage: true });
    await other.context().close();
    await page.context().close();
  }

  // 4. Ref codes: name one, add and remove a cost, make a tracked link with a QR code.
  console.log('Ref codes and the link builder');
  {
    const page = await open('owner', 1440, '/fundraising/refcodes');
    await page.getByRole('cell', { name: /door_qr/ }).first().click().catch(() => page.getByText('door_qr').first().click());
    const sheet = dialog(page);
    await expectVisible(sheet.getByLabel('Name'), 'a ref code opens in a sheet', 'no ref code sheet');
    await sheet.getByLabel('Name').fill('Door hanger QR (test)');
    await sheet.getByLabel('Amount').fill('75');
    const costNote = `Printing ${Date.now() % 100000}`;
    await sheet.getByLabel('What for').fill(costNote);
    await sheet.getByRole('button', { name: 'Add cost' }).click();
    await expectVisible(sheet.getByText(costNote), 'a cost was added', 'the cost did not show');
    // Costs are listed newest first and the sample data may already have some, so remove the one just added.
    await sheet.locator('.fr-costs li', { hasText: costNote }).getByRole('button', { name: 'Remove this cost' }).click();
    await expectVisible(confirmBox(page), 'removing a cost asks first', 'no question before removing a cost');
    await confirmBox(page).getByRole('button', { name: 'Remove' }).click();
    await settle(page);
    check((await sheet.getByText(costNote).count()) === 0, 'the cost was removed');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expectVisible(page.getByText('Door hanger QR (test)'), 'the new name shows in the table', 'the new name did not show');

    // The builder refuses a bad tag before asking the server.
    await page.goto(`${BASE}/fundraising/refcodes?build=1`);
    await settle(page);
    const tag = page.getByLabel('Link tag (ref code)');
    await tag.fill('Bad Tag!');
    await expectVisible(page.getByText(/lower-case letters|Lower case letters/i), 'a bad tag is explained', 'no message for a bad tag');
    const code = `e2e_${Date.now() % 100000}`;
    await tag.fill(code);
    await page.getByLabel('Name for the tag').fill('End to end test link');
    await settle(page, 600);
    await expectVisible(page.locator('.fr-url').getByText(`refcode=${code}`), 'the address updates with the tag', 'the address did not show the tag');
    await page.getByRole('button', { name: 'Make the tracked link' }).click();
    await expectVisible(page.locator('img[alt*="QR"]'), 'a tracked link with a QR code was made', 'no QR code after making the link');
    await page.screenshot({ path: join(SHOTS, 'link-builder-made.png'), fullPage: true });
    await page.context().close();
  }

  // 5. Donors: search, filters, sort, one donor's notes.
  console.log('Donors');
  {
    const page = await open('owner', 1440, '/fundraising/donors');
    const rows = () => page.locator('tbody tr');
    const before = await rows().count();
    check(before > 10, `the donor list shows people (${before})`);
    const search = page.getByPlaceholder(/Search by name/);
    await search.fill("'; drop table ab_donors; --");
    await settle(page, 900);
    await expectVisible(page.getByText(/Nobody matches|No one matches|No donors match/i), 'a search with SQL in it just finds nobody', 'odd search did not show the empty state');
    // Search for a donor who is on the list (the shared sample data or this module's own, whichever was added).
    await search.fill('');
    await settle(page, 900);
    const firstName = ((await rows().first().locator('td').first().innerText()) || '').split('\n')[0].trim();
    const lastName = firstName.split(/\s+/).pop();
    await search.fill(lastName);
    await settle(page, 900);
    check(lastName.length > 1 && (await rows().count()) >= 1 && (await page.locator('tbody').getByText(firstName).count()) > 0, `search by last name finds the donor (${lastName})`);
    await search.fill('');
    await settle(page, 900);
    await page.getByRole('button', { name: 'Monthly donors' }).first().click();
    await settle(page, 700);
    const monthly = await rows().count();
    check(monthly > 0 && monthly < before + 1, `the Monthly donors filter narrows the list (${monthly})`);
    check(page.url().includes('monthly'), 'the filter is kept in the address');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await settle(page, 700);
    await page.getByRole('row').nth(1).click();
    await page.waitForURL(/\/fundraising\/donors\/[a-z]+_/);
    await settle(page);
    await noOverflow(page, 'a donor page at 1440px');
    const tagBox = page.getByLabel('New tag');
    const tagName = `host committee ${Date.now() % 1000}`;
    await tagBox.fill(tagName);
    await page.getByRole('button', { name: 'Add tag' }).click();
    await expectVisible(page.getByText(tagName), 'a tag was added', 'the tag did not show');
    const note = `Met at the launch party (${Date.now() % 100000}). Likes texts more than calls.`;
    await page.getByLabel('Notes').first().fill(note);
    await page.getByRole('button', { name: 'Save notes' }).click();
    await settle(page);
    await page.reload();
    await settle(page);
    check((await page.getByText(tagName).count()) > 0, 'the tag stays after a reload');
    check((await page.locator('textarea').first().inputValue()) === note, 'the notes stay after a reload');
    await page.screenshot({ path: join(SHOTS, 'donor-1440.png'), fullPage: true });
    // The over-limit donor shows the warning.
    await page.goto(`${BASE}/fundraising/donors/dnr_s000`);
    await settle(page);
    await expectVisible(page.getByText('Over the limit: fix needed'), 'the over-limit donor shows a warning', 'no over-limit warning');
    // A donor that does not exist shows a plain message, not a crash.
    page.allowed.push({ path: '/api/fundraising/donors/dnr_nobody', status: 404 });
    await page.goto(`${BASE}/fundraising/donors/dnr_nobody`);
    await settle(page);
    check((await page.getByText('This page hit a problem').count()) === 0, 'an unknown donor does not crash the page');
    await page.context().close();
    const phone = await open('owner', 390, '/fundraising/donors/dnr_s001');
    await noOverflow(phone, 'a donor page at 390px');
    await phone.screenshot({ path: join(SHOTS, 'donor-390.png'), fullPage: true });
    await phone.context().close();
  }

  // 6. Call time: make a list, call, record a promise, see it in the promises list, delete the list.
  console.log('Call time');
  {
    const page = await open('candidate', 1440, '/fundraising/calltime');
    const watcher = await open('owner', 1440, '/fundraising/calltime');
    const listName = `E2E calls ${Date.now() % 100000}`;
    await page.getByRole('button', { name: /New call list|Make your first list/ }).first().click();
    const sheet = dialog(page);
    await expectVisible(sheet.getByText('Who is on it'), 'the New call list sheet opens with a preview', 'no call list sheet');
    await sheet.getByLabel('Name').fill(listName);
    await settle(page, 600);
    await sheet.getByRole('button', { name: /Make the list/ }).click();
    await page.waitForURL(/\/fundraising\/calltime\/[a-z]+_/, { timeout: 8000 }).catch(() => fail('did not open the new list'));
    const listUrl = new URL(page.url()).pathname;
    await settle(page);
    await expectVisible(page.getByRole('heading', { name: listName }), 'the new list opens', 'the new list did not open');
    await expectVisible(watcher.getByText(listName), 'the new list shows live for someone else', 'the list did not show live', 8000);
    await page.getByRole('button', { name: 'Start calling' }).click();
    await expectVisible(page.getByRole('button', { name: /Stop the clock/ }), 'the clock starts', 'the clock did not start');
    await page.getByRole('button', { name: 'No answer' }).click();
    await settle(page);
    await page.getByRole('button', { name: /Promised/ }).first().click();
    await page.getByLabel('How much did they promise?').fill('250');
    await page.getByRole('button', { name: 'Save the promise' }).click();
    await settle(page);
    await page.screenshot({ path: join(SHOTS, 'call-list-1440.png'), fullPage: true });
    await page.getByRole('button', { name: /Stop the clock/ }).click();
    await expectVisible(page.getByRole('button', { name: 'Start calling' }), 'the clock stops', 'the clock did not stop');
    await page.getByRole('radio', { name: 'Whole list' }).click().catch(() => page.getByText('Whole list').click());
    await settle(page);
    await page.screenshot({ path: join(SHOTS, 'call-list-whole-1440.png'), fullPage: true });
    await page.goto(`${BASE}/fundraising/calltime`);
    await settle(page);
    await expectVisible(page.getByText('$250').first(), 'the promise is on the promises list', 'the promise was not listed');
    const sheetUrl = listUrl.startsWith('/fundraising/calltime/') ? listUrl : null;
    const phone = await open('candidate', 390, sheetUrl || '/fundraising/calltime');
    await noOverflow(phone, 'a call list at 390px');
    await phone.screenshot({ path: join(SHOTS, 'call-list-390.png'), fullPage: true });
    await phone.context().close();
    if (sheetUrl) {
      await page.goto(BASE + sheetUrl);
      await settle(page);
      // A live reload already on its way when the list is deleted may come back "not found"; the page has moved on by then.
      page.allowed.push({ path: `/api/fundraising/calltime/sheets/${sheetUrl.split('/').pop()}`, status: 404 });
      await page.getByRole('button', { name: 'List options' }).first().click();
      await page.getByRole('menuitem', { name: 'Delete the list' }).click();
      await confirmBox(page).getByRole('button', { name: 'Delete list' }).click();
      await page.waitForURL(/\/fundraising\/calltime$/, { timeout: 8000 }).catch(() => {});
      await settle(page);
      check((await page.getByText(listName).count()) === 0, 'the list was deleted');
    }
    await watcher.context().close();
    await page.context().close();
  }

  // 7. Viewer: totals and charts, never a name.
  console.log('Viewer');
  {
    const page = await open('viewer', 1440, '/fundraising');
    page.allowed.push({ path: '/api/fundraising/donors', status: 403 }, { path: '/api/fundraising/calltime', status: 403 }, { path: '/api/fundraising/recurring', status: 403 });
    await expectVisible(page.getByText('Money raised').first(), 'the viewer sees the totals', 'the viewer sees no totals');
    const text = await page.locator('main').innerText();
    for (const name of ['Avery Ashgrove', 'Blake Hollowell', 'Briar Jasperly', '@example.org']) check(!text.includes(name), `the viewer's overview does not show "${name}"`);
    check((await page.locator('main a[href^="/fundraising/donors/"]').count()) === 0, 'the viewer has no links to donors');
    const r = await api(page, 'GET', '/api/fundraising/donors');
    check(r.status === 403, 'the donor list API refuses a viewer');
    const latest = await api(page, 'GET', '/api/fundraising/latest');
    check(latest.status === 200 && latest.data.items.every((g) => !g.donor_id && g.name === 'A donor'), 'latest gifts come without names for a viewer');
    const csv = await api(page, 'GET', '/api/fundraising/donors.csv');
    check(csv.status === 403, 'the donor download refuses a viewer');
    await page.screenshot({ path: join(SHOTS, 'viewer-overview-1440.png'), fullPage: true });
    for (const path of ['/fundraising/refcodes', '/fundraising/forms', '/fundraising/map']) {
      await page.goto(BASE + path);
      await settle(page, 600);
      const t = await page.locator('main').innerText();
      check(!/@example\.org|Ashgrove|Hollowell/.test(t), `${path} shows no names to a viewer`);
    }
    await page.goto(`${BASE}/fundraising/donors`);
    await settle(page, 600);
    const t = await page.locator('main').innerText().catch(() => '');
    check(!/@example\.org|Ashgrove/.test(t), 'the donors page shows no names to a viewer');
    await page.context().close();
  }

  await browser.close();
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll fundraising checks passed.');
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
