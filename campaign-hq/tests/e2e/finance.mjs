// End-to-end check for the Finance module's screens: Overview, Money in and out, Budget, Reports, Limits and rules,
// Forecast. Needs the finance dev server with sample data:
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev     (in campaign-hq/)
//   node campaign-hq/tests/e2e/finance.mjs                                    (HQ_E2E_URL changes the address)
//
// Opens every page at 1440, 834 and 390 px wide, fails on any console error, page error, failed request or unexpected
// error reply, and on a page wider than the window. Adds, edits, deletes (and undoes) a payment, brings in a bank
// file twice (the second time everything is a duplicate), types a budget, tries the forecast sliders, adds, pays
// part of and removes a debt and a report deadline, marks a timer handled, changes a rule, checks live updates between two browsers,
// tries injection through the filters, checks a viewer never sees a donor's name, and saves screenshots to
// tests/e2e/shots/finance/.

import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'finance');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4313').replace(/\/$/, '');
const PAGES = [
  '/finance', '/finance/ledger', '/finance/budget', '/finance/reports', '/finance/reports?view=tieout', '/finance/reports?view=donors',
  '/finance/reports?view=payments', '/finance/limits', '/finance/forecast',
];

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
const shotName = (s) => s.replace(/^\//, '').replace(/[/?=&]+/g, '-') || 'root';

let browser;

/** A signed-in (or signed-out with role null) page that records every problem. page.allowed lists allowed error replies. */
async function open(role, width, start = '/finance') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  page.allowed = [{ path: '/api/slack/', status: 404 }, { path: '/api/team/chat/unread', status: 404 }, { path: '/api/schedule/calls/', status: 404 }]; // team chat belongs to Team, which this dev server does not run
  const who = `${role || 'signed out'} ${width}px`;
  page.on('console', (m) => {
    if (m.type() !== 'error' && !(m.type() === 'warning' && /no icon called/.test(m.text()))) return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // error replies are checked by status below
    fail(`console ${m.type()} on ${page.url()} (${who}): ${t}`);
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
    const text = await r.text();
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  }, { method, path, body });
}

const dialog = (page) => page.locator('[role="dialog"][aria-modal="true"]').last();
const confirmBox = (page) => page.locator('[role="alertdialog"]').last();
async function closeSheet(page) {
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(500);
}
const stamp = Date.now().toString(36).slice(-5);

async function main() {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch(process.env.HQ_CHROMIUM ? { executablePath: process.env.HQ_CHROMIUM } : {});

  // 1. Signed out: no money.
  console.log('Signed out');
  {
    const page = await open(null, 1440, '/finance');
    page.allowed.push({ path: '/api/', status: 401 });
    for (const p of ['/api/finance/summary', '/api/finance/transactions', '/api/finance/reports/itemized', '/api/finance/alerts']) {
      const r = await api(page, 'GET', p);
      check(r.status === 401, `${p} answers 401 when signed out`);
    }
    const body = await page.locator('body').innerText();
    check(!/\$\d/.test(body), 'no money amounts on the page when signed out');
    await page.context().close();
  }

  // 2. Every page as the owner at three widths.
  for (const width of process.env.FIN_QUICK ? [] : [1440, 834, 390]) {
    console.log(`Every page as the owner at ${width}px`);
    const page = await open('owner', width);
    for (const path of PAGES) {
      await page.goto(BASE + path);
      await settle(page, 900);
      const crashed = await page.getByText('This page hit a problem').count();
      check(crashed === 0, `${path} draws at ${width}px`);
      await noOverflow(page, `${path} at ${width}px`);
      await page.screenshot({ path: join(SHOTS, `owner-${width}-${shotName(path)}.png`), fullPage: true });
    }
    await page.context().close();
  }

  // 3. Overview: the five numbers and the cash explainer.
  console.log('Overview');
  {
    const page = await open('owner', 1440, '/finance');
    const sum = await api(page, 'GET', '/api/finance/summary');
    const keys = ['cash_on_hand_cents', 'raised_cents', 'other_income_cents', 'spent_cents', 'net_cents', 'burn_30d_cents', 'runway_days', 'days_to_election', 'budget_cents', 'budget_used_cents', 'debts_cents'];
    check(sum.status === 200 && keys.every((k) => k in sum.data) && Object.keys(sum.data).length === keys.length, 'the summary has exactly the agreed keys');
    for (const label of ['Money in the bank', 'Money in this month', 'Spent this month', 'Weeks of money left', 'Days to the election']) {
      await expectVisible(page.getByText(label, { exact: true }), `the overview shows "${label}"`, `the overview is missing "${label}"`);
    }
    await expectVisible(page.getByText('How we work out money in the bank'), 'the cash explainer shows', 'no cash explainer');
    await expectVisible(page.getByText('Election day').first(), 'the forecast marks election day', 'no election day marker');
    // Switch the basis and back.
    await page.getByRole('radio', { name: 'When paid out' }).click().catch(() => page.getByText('When paid out').click());
    await expectVisible(page.getByText('so this matches the bank statement'), 'switching to "when paid out" explains it', 'the basis did not switch');
    await page.getByRole('radio', { name: 'When given' }).click().catch(() => page.getByText('When given', { exact: true }).click());
    await settle(page, 600);
    const st = await api(page, 'GET', '/api/finance/settings');
    check(st.data.settings.actblue_basis === 'given', 'the basis is back to "when given"');
    await page.context().close();
  }

  // 4. Ledger: add, see live elsewhere, edit, delete, undo; filters; injection.
  console.log('Money in and out');
  {
    const page = await open('owner', 1440, '/finance/ledger');
    const watcher = await open('admin', 1440, '/finance/ledger');
    const payee = `Lakeside Print ${stamp}`;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'A payment' }).click();
    const d = dialog(page);
    await expectVisible(d.getByText('Record a payment'), 'the payment sheet opens', 'no payment sheet');
    await d.getByLabel('Amount').fill('123.45');
    await d.getByLabel('Paid to').fill(payee);
    await d.getByLabel('What it was for').fill('Printing yard signs');
    await d.getByLabel('Category').selectOption({ label: 'Printing and mail' });
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expectVisible(page.getByText('Payment recorded.'), 'saving says so', 'no saved message');
    await expectVisible(page.locator('table').getByText(payee), 'the payment is in the list', 'the payment is not in the list');
    await expectVisible(watcher.locator('table').getByText(payee), 'it showed in a second browser without a reload', 'no live update in the second browser', 8000);
    // Vendor suggestion: the payee is now a vendor.
    const v = await api(page, 'GET', `/api/finance/vendors?q=${encodeURIComponent('lakeside print')}`);
    check(v.data.items.some((x) => x.name === payee), 'the payee became a vendor for suggestions');
    // Edit.
    await page.locator('table').getByText(payee).click();
    await dialog(page).getByLabel('Amount').fill('150');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectVisible(page.locator('table tr', { hasText: payee }).getByText('$150.00'), 'the edit shows in the list', 'the edit did not show');
    // Search filter.
    await page.getByLabel('Search who, what for or check number').fill(stamp);
    await settle(page, 900);
    const rows = await page.locator('table tbody tr').count();
    check(rows === 1, `searching finds just the one payment (${rows} rows)`);
    await page.screenshot({ path: join(SHOTS, 'ledger-search-1440.png'), fullPage: true });
    // Delete, then undo.
    await page.locator('table').getByText(payee).click();
    await dialog(page).getByRole('button', { name: 'Delete' }).click();
    await confirmBox(page).getByRole('button', { name: 'Delete' }).click();
    await expectVisible(page.getByText('Deleted the payment'), 'deleting offers undo', 'no undo after delete');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expectVisible(page.locator('table').getByText(payee), 'undo puts it back', 'undo did not put it back', 8000);
    // Filters with nasty values never break the server.
    for (const qs of ["q=%27%20OR%201%3D1--", 'sort=amount;DROP%20TABLE%20fin_transactions', 'dir=sideways', 'direction=%27', 'category_id=%27%20OR%20%271%27%3D%271']) {
      const r = await api(page, 'GET', `/api/finance/transactions?${qs}`);
      check(r.status === 200 || r.status === 422, `filter "${decodeURIComponent(qs)}" is handled (${r.status})`);
      if (qs.startsWith('q=') && r.status === 200) check(r.data.items.length === 0, 'a quote in the search matches nothing instead of everything');
    }
    const still = await api(page, 'GET', '/api/finance/transactions?limit=1');
    check(still.status === 200 && still.data.total > 0, 'the ledger is still there after the injection tries');
    // Tidy up: delete for good.
    const mine = await api(page, 'GET', `/api/finance/transactions?q=${stamp}`);
    for (const t of mine.data.items) await api(page, 'DELETE', `/api/finance/transactions/${t.id}`);
    await watcher.context().close();

    // Tools: repeating bills, accounts, categories.
    await page.goto(`${BASE}/finance/ledger`);
    await settle(page);
    await page.getByRole('button', { name: 'More ledger tools' }).click();
    await page.getByRole('menuitem', { name: 'Repeating bills' }).click();
    await expectVisible(dialog(page).getByText('Repeating bills').first(), 'the repeating bills sheet opens', 'no repeating bills sheet');
    await dialog(page).getByRole('button', { name: 'Add a repeating bill' }).click();
    await dialog(page).getByLabel('Name').fill(`Phone plan ${stamp}`);
    await dialog(page).getByLabel('Amount').fill('45');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectVisible(dialog(page).getByText(`Phone plan ${stamp}`), 'a repeating bill is added', 'the repeating bill did not show');
    await page.screenshot({ path: join(SHOTS, 'ledger-recurring-1440.png'), fullPage: true });
    await dialog(page).getByText(`Phone plan ${stamp}`).click();
    await dialog(page).getByRole('button', { name: 'Delete' }).click();
    await confirmBox(page).getByRole('button', { name: 'Delete' }).click();
    await settle(page);
    check((await dialog(page).getByText(`Phone plan ${stamp}`).count()) === 0, 'the repeating bill is deleted');
    await closeSheet(page);
    await settle(page, 400);
    await page.getByRole('button', { name: 'More ledger tools' }).click();
    await page.getByRole('menuitem', { name: 'Categories' }).click();
    await expectVisible(dialog(page).getByText('Printing and mail'), 'the categories sheet lists the defaults', 'no categories');
    await page.screenshot({ path: join(SHOTS, 'ledger-categories-1440.png'), fullPage: true });
    await closeSheet(page);
    await settle(page, 400);
    await page.getByRole('button', { name: 'More ledger tools' }).click();
    await page.getByRole('menuitem', { name: 'Accounts' }).click();
    await expectVisible(dialog(page).getByText('Petty cash'), 'the accounts sheet lists the accounts', 'no accounts');
    await closeSheet(page);
    await page.context().close();
  }

  // 5. Bank file import, twice.
  console.log('Bank file import');
  {
    const page = await open('owner', 1440, '/finance/ledger?tool=import');
    const csv = `Posted Date,Description,Amount,Check Number\n12/02/2026,Card purchase ${stamp} Office Depot,-58.20,\n12/03/2026,Deposit ${stamp} house party,750.00,1042\n12/04/2026,ACH ${stamp} Payroll,-2400.00,\n`;
    const file = join(tmpdir(), `hq-finance-bank-${stamp}.csv`);
    await writeFile(file, csv);
    await expectVisible(dialog(page).getByText('Bring in a bank file'), 'the import sheet opens from the link', 'no import sheet');
    await dialog(page).locator('input[type="file"]').setInputFiles(file);
    await expectVisible(dialog(page).getByText('match the columns'), 'the column step shows', 'no column step');
    await page.screenshot({ path: join(SHOTS, 'import-map-1440.png'), fullPage: true });
    await dialog(page).getByRole('button', { name: 'Check the lines' }).click();
    await expectVisible(dialog(page).getByText('3 new lines'), 'all three lines are new', 'the check did not find 3 new lines');
    await page.screenshot({ path: join(SHOTS, 'import-check-1440.png'), fullPage: true });
    await dialog(page).getByRole('button', { name: /Bring in 3 lines/ }).click();
    await expectVisible(page.getByText('Brought in 3 lines'), 'three lines brought in', 'the import did not finish');
    // Second time: duplicates.
    await page.goto(`${BASE}/finance/ledger?tool=import`);
    await settle(page);
    await dialog(page).locator('input[type="file"]').setInputFiles(file);
    await dialog(page).getByRole('button', { name: 'Check the lines' }).click();
    await expectVisible(dialog(page).getByText('3 already in the ledger'), 'the second time every line is a duplicate', 'duplicates were not spotted');
    await closeSheet(page);
    const mine = await api(page, 'GET', `/api/finance/transactions?q=${stamp}`);
    check(mine.data.items.length === 3, 'exactly three lines are in the ledger');
    for (const t of mine.data.items) await api(page, 'DELETE', `/api/finance/transactions/${t.id}`);
    await page.context().close();
  }

  // 6. Budget: type into a cell; it saves by itself.
  console.log('Budget');
  {
    const page = await open('owner', 1440, '/finance/budget');
    await page.getByRole('radio', { name: '1 month' }).click();
    await settle(page, 700);
    const cell = page.getByLabel(/^Plan for Travel and mileage/).first();
    await expectVisible(cell, 'the budget grid has editable months', 'no editable budget cell');
    const before = await api(page, 'GET', '/api/finance/budget');
    const travel = before.data.rows.find((r) => r.name === 'Travel and mileage');
    const old = travel ? travel.cells[0].budget_cents : 0;
    await cell.fill('432');
    await page.waitForTimeout(1500);
    const after = await api(page, 'GET', '/api/finance/budget');
    const t2 = after.data.rows.find((r) => r.name === 'Travel and mileage');
    check(t2 && t2.cells[0].budget_cents === 43200, 'typing a plan saved it');
    await page.screenshot({ path: join(SHOTS, 'budget-typed-1440.png'), fullPage: true });
    await api(page, 'PUT', '/api/finance/budget', { category_id: t2.id, month: after.data.months[0], amount_cents: old });
    await page.getByRole('button', { name: 'Starter budget' }).click();
    await expectVisible(dialog(page).getByText('One total, spread over the months'), 'the starter budget sheet opens', 'no starter sheet');
    await closeSheet(page);
    await page.context().close();
  }

  // 7. Forecast: sliders and debts.
  console.log('Forecast');
  {
    const page = await open('owner', 1440, '/finance/forecast');
    const key = page.locator('.fin-stats__key');
    const before = await key.innerText();
    const slider = page.getByLabel('Raising').first();
    await slider.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await settle(page, 300);
    const after = await key.innerText();
    check(before !== after, 'moving the raising slider changes money on election day');
    await expectVisible(page.getByText('Back to the plan'), 'there is a way back to the plan', 'no way back');
    await page.screenshot({ path: join(SHOTS, 'forecast-whatif-1440.png'), fullPage: true });
    await page.getByRole('button', { name: 'Back to the plan' }).click();
    // Debts.
    const name = `Sign shop bill ${stamp}`;
    await page.locator('#fin-debts').getByRole('button', { name: 'Add' }).click();
    await dialog(page).getByLabel('What it is').fill(name);
    await dialog(page).getByLabel('Amount at the start').fill('300');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectVisible(page.locator('#fin-debts').getByText(name), 'a debt is added', 'the debt did not show');
    // Paying part of it takes it off what is owed and puts the payment in the ledger.
    await page.locator('#fin-debts').getByText(name).click();
    await dialog(page).getByRole('button', { name: 'Record a payment' }).click();
    await dialog(page).getByLabel('Amount paid').fill('120');
    await dialog(page).getByRole('button', { name: 'Record the payment' }).click();
    await expectVisible(page.locator('#fin-debts tr', { hasText: name }).getByText('$180.00'), 'a payment lowers what is owed', 'the debt did not go down');
    const paid = await page.evaluate((n) => fetch(`/api/finance/transactions?q=${encodeURIComponent(n)}`).then((r) => r.json()), name);
    check(paid.items.length === 1 && paid.items[0].amount_cents === 12000, 'the payment is in the ledger once');
    await page.locator('#fin-debts').getByText(name).click();
    await dialog(page).getByRole('button', { name: 'Delete' }).click();
    await confirmBox(page).getByRole('button', { name: 'Delete' }).click();
    await settle(page, 700);
    check((await page.locator('#fin-debts').getByText(name).count()) === 0, 'the debt is deleted');
    await page.context().close();
  }

  // 8. Reports: deadlines, numbers, lists.
  console.log('Reports');
  {
    const page = await open('owner', 1440, '/finance/reports');
    const pname = `Special report ${stamp}`;
    await page.getByRole('button', { name: 'Add one' }).click();
    await dialog(page).getByLabel('Name').fill(pname);
    await dialog(page).getByLabel('Covers from').fill('2027-01-01');
    await dialog(page).getByLabel('Covers to').fill('2027-01-31');
    await dialog(page).getByLabel('Due').fill('2027-02-10');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectVisible(page.locator('table').getByText(pname), 'a report deadline is added', 'the deadline did not show');
    await page.locator('table tr', { hasText: pname }).getByRole('button', { name: 'Filed' }).click();
    await expectVisible(page.locator('table tr', { hasText: pname }).getByText('Filed', { exact: true }).first(), 'it can be marked filed', 'filing did not show');
    await page.locator('table').getByText(pname).click();
    await dialog(page).getByRole('button', { name: 'Delete' }).click();
    await confirmBox(page).getByRole('button', { name: 'Delete' }).click();
    await settle(page, 600);
    check((await page.locator('table').getByText(pname).count()) === 0, 'the deadline is deleted');
    await page.goto(`${BASE}/finance/reports?view=tieout`);
    await settle(page, 900);
    await expectVisible(page.getByText('Cash on hand at close of period').first(), 'the report numbers show the FEC lines', 'no FEC lines');
    await page.getByRole('radio', { name: 'State layout' }).click();
    await expectVisible(page.getByText('Cash on hand at the start').first(), 'the state layout shows its own lines', 'no state lines');
    await page.getByRole('button', { name: 'Change the state layout' }).click();
    await expectVisible(dialog(page).getByText('State report layout'), 'the state layout editor opens', 'no layout editor');
    await page.screenshot({ path: join(SHOTS, 'reports-layout-1440.png'), fullPage: true });
    await closeSheet(page);
    const csv = await api(page, 'GET', '/api/finance/reports/disbursements/export');
    check(csv.status === 200 && typeof csv.data === 'string' && csv.data.length > 0, 'the payments spreadsheet downloads');
    await page.context().close();
  }

  // 9. Limits and rules.
  console.log('Limits and rules');
  {
    const page = await open('owner', 1440, '/finance/limits');
    const al = await api(page, 'GET', '/api/finance/alerts');
    // Items from the Compliance rules are handled on Compliance; the others (deposits) right here.
    const cards = page.locator('.fin-alert');
    let at = -1;
    for (let i = 0; i < await cards.count() && at < 0; i++) if (await cards.nth(i).getByRole('button', { name: 'Handled' }).count()) at = i;
    if (at >= 0) {
      const first = al.data.items[at];
      await cards.nth(at).getByRole('button', { name: 'Handled' }).click();
      await expectVisible(page.getByText('Marked as handled.'), 'a timer can be marked handled', 'marking handled did not work');
      const al2 = await api(page, 'GET', '/api/finance/alerts');
      check(!al2.data.items.some((a) => a.key === first.key), 'the handled timer leaves the list');
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await settle(page, 800);
      const al3 = await api(page, 'GET', '/api/finance/alerts');
      check(al3.data.items.some((a) => a.key === first.key), 'undo brings it back');
    } else ok('no timers to mark here');
    await page.getByRole('button', { name: 'Use a preset' }).click();
    await expectVisible(dialog(page).getByText('Use a preset').first(), 'the preset sheet opens', 'no preset sheet');
    await page.screenshot({ path: join(SHOTS, 'limits-preset-1440.png'), fullPage: true });
    await closeSheet(page);
    await settle(page, 300);
    const cush = page.getByLabel('Safety cushion');
    await cush.fill('2500');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expectVisible(page.getByText('Rules saved.'), 'the rules save', 'the rules did not save');
    const st = await api(page, 'GET', '/api/finance/settings');
    check(st.data.settings.reserve_cents === 250000, 'the safety cushion is $2,500');
    await api(page, 'PATCH', '/api/finance/settings', { reserve_cents: 0 });
    await page.context().close();
  }

  // 10. A viewer: totals yes, donor names never.
  console.log('A viewer');
  {
    const owner = await open('owner', 1440, '/finance');
    const it = await api(owner, 'GET', '/api/finance/reports/itemized?from=2025-01-01&to=2027-12-31');
    const al = await api(owner, 'GET', '/api/finance/alerts');
    const names = [...new Set([...it.data.items.map((r) => r.name), ...al.data.items.map((a) => a.who).filter(Boolean)])].slice(0, 40);
    check(names.length > 0, `found ${names.length} donor names to look for`);
    await owner.context().close();

    const page = await open('viewer', 1440, '/finance');
    page.allowed.push({ path: '/api/finance/reports/itemized', status: 403 });
    page.allowed.push({ path: '/api/finance/transactions/export', status: 403 });
    page.allowed.push({ path: '/api/finance/transactions', status: 403 });
    await expectVisible(page.getByText('Money in the bank'), 'the viewer sees the totals', 'the viewer sees no totals');
    for (const path of PAGES.filter((p) => !p.includes('donors'))) {
      await page.goto(BASE + path);
      await settle(page, 900);
      const t = await page.locator('main').innerText().catch(() => '');
      const seen = names.filter((n) => t.includes(n));
      check(seen.length === 0, `${path} shows no donor names to a viewer${seen.length ? ` (saw ${seen.slice(0, 3).join(', ')})` : ''}`);
      check((await page.getByRole('button', { name: /^(Add|Record)$/ }).count()) === 0, `${path} has no add buttons for a viewer`);
    }
    await page.screenshot({ path: join(SHOTS, 'viewer-limits-1440.png'), fullPage: true });
    const r = await api(page, 'GET', '/api/finance/reports/itemized');
    check(r.status === 403, 'the itemized donor list refuses a viewer');
    const ex = await api(page, 'GET', '/api/finance/transactions/export');
    check(ex.status === 403, 'the ledger download refuses a viewer');
    const tx = await api(page, 'GET', '/api/finance/transactions?direction=in&limit=200');
    const leaked = tx.data.items.filter((t) => (t.contributor_type === 'individual' || !t.contributor_type) && (t.payee || t.contributor_employer || t.contributor_addr));
    check(leaked.length === 0, 'ledger money from people comes without names or details for a viewer');
    const al2 = await api(page, 'GET', '/api/finance/alerts');
    check(al2.data.items.every((a) => !a.who), 'timers come without names for a viewer');
    const w = await api(page, 'POST', '/api/finance/transactions', { date: '2026-12-01', direction: 'out', amount_cents: 100 });
    check(w.status === 403, 'a viewer cannot add a payment');
    page.allowed.push({ path: '/api/finance/transactions', status: 403 });
    await page.goto(`${BASE}/finance/reports?view=donors`);
    await settle(page, 700);
    check((await page.getByRole('radio', { name: 'Donors by name' }).count()) === 0, 'the viewer has no "Donors by name" view');
    await page.context().close();
  }

  await browser.close();
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll finance checks passed.');
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
