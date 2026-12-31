// End-to-end check of the ActBlue data module: /fundraising/data and Settings, Connections, ActBlue.
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4311 HQ_DEMO=1 cargo run -p hq-actblue --example actblue-dev     # in another terminal
//   node tests/e2e/actblue.mjs                                                 # HQ_E2E_URL overrides the address
//
// The dev server mounts a stand-in for ActBlue's CSV API and fills in made-up sample gifts. This script opens both pages
// at 1440, 834 and 390 px wide, fails on any console error, failed request or unexpected error reply, uploads a CSV
// written with ActBlue's real header, runs Sync now and a history load, sends a webhook and watches it arrive live,
// tests, disconnects and reconnects the API, makes a webhook password, changes the alert, and checks that viewers,
// the candidate and staff cannot reach what they should not. Screenshots go to tests/e2e/shots/actblue/.

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'actblue');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4311').replace(/\/$/, '');
const DEV_ID = '4b8f6c1e-2a37-4f0e-9d55-7c1a0e9b2d41';
const DEV_SECRET = 'sample-secret-for-dev-only';
const HOOK_USER = 'campaignhq-devhook';
const HOOK_PASS = 'dev-webhook-password-not-for-real-use';

// ActBlue's contribution export header (docs/research/actblue-data.md, section 3.1).
const HEADER = 'Receipt ID,Date,Amount,Recurring Total Months,Recurrence Number,Recipient,Fundraising Page,Fundraising Partner,Reference Code 2,Reference Code,Donor First Name,Donor Last Name,Donor Addr1,Donor Addr2,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,New Express Signup,Comments,Check Number,Check Date,Employer Addr1,Employer Addr2,Employer City,Employer State,Employer ZIP,Employer Country,Donor ID,Fundraiser ID,Fundraiser Recipient ID,Fundraiser Contact Email,Fundraiser Contact First Name,Fundraiser Contact Last Name,Partner ID,Partner Contact Email,Partner Contact First Name,Partner Contact Last Name,Reserved,Lineitem ID,AB Test Name,AB Variation,Recipient Committee,Recipient ID,Recipient Gov ID,Recipient Election,Reserved,Payment ID,Payment Date,Disbursement ID,Disbursement Date,Recovery ID,Recovery Date,Refund ID,Refund Date,Fee,Recur Weekly,ActBlue Express Lane,Reserved,Card Type,Reserved,Reserved,Reserved,Reserved,Mobile,Recurring Upsell Shown,Recurring Upsell Succeeded,Double Down,Smart Recurring,Monthly Recurring Amount,Apple Pay,Card Replaced by Account Updater,ActBlue Express Donor,Custom Field 1 Label,Custom Field 1 Value,Donor US Passport Number,Text Message Opt In,Gift Identifier,Gift Declined,Shipping Addr1,Shipping City,Shipping State,Shipping Zip,Shipping Country,Weekly Recurring Amount,Smart Boost Amount,Smart Boost Shown,Bump Recurring Seen,Bump Recurring Succeeded,Weekly to Monthly Rollover Date,Weekly Recurring Sunset,Recurring Type,Recurring Pledged,Paypal,Kind,Managed Entity Name,Managed Entity Committee Name';

function csvOf(rows) {
  const cols = HEADER.split(',');
  const esc = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((c, i) => (cols.indexOf(c) === i && r[c] !== undefined ? esc(String(r[c])) : '')).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

const stamp = Date.now() % 100000;
const uploadRows = [
  { 'Receipt ID': `AB9${stamp}1`, Date: '2026-11-02 10:15:00', Amount: '42.00', 'Lineitem ID': `88${stamp}1`, 'Donor First Name': 'Rowan', 'Donor Last Name': 'Uploadtest', 'Donor Email': `rowan${stamp}@example.com`, 'Donor ZIP': '06103', 'Donor State': 'CT', 'Reference Code': 'e2e_upload', 'Fundraising Page': 'jane-doe-2026', Fee: '1.66', Kind: 'page', 'Recipient Committee': 'Friends of Jane Doe', 'Donor US Passport Number': 'NOT-KEPT-123' },
  { 'Receipt ID': `AB9${stamp}2`, Date: '2026-11-03 18:40:00', Amount: '15.00', 'Lineitem ID': `88${stamp}2`, 'Donor First Name': 'Sky', 'Donor Last Name': 'Uploadtest', 'Donor Email': `sky${stamp}@example.com`, 'Donor ZIP': '06510', Fee: '0.59', Kind: 'page' },
  { 'Receipt ID': `AB9${stamp}3`, Date: '2026-11-04 09:00:00', Amount: '20.00', 'Donor First Name': 'No', 'Donor Last Name': 'Lineitem' },
];

const failures = [];
let at = 'start';
let lastPage = null;
const step = (m) => { at = m; if (process.env.E2E_VERBOSE) console.log('..', m); };
const fail = (m) => { failures.push(m); console.error('FAIL', m); };
const check = (cond, m) => { if (!cond) fail(m); };

async function newPage(browser, role, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  lastPage = page;
  const allowed = [/\/api\/(team\/chat|slack)\/unread$/]; // team chat belongs to Team, which this dev server does not run
  // [regex] of replies we expect to be errors
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // Error replies are already checked one by one below (some are expected, such as a wrong secret).
    if (/^Failed to load resource: the server responded with a status of \d+/.test(m.text())) return;
    fail(`[${role} ${width}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`[${role} ${width}] page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (f && /ERR_ABORTED/.test(f.errorText) && /\/api\/events/.test(r.url())) return; // the live stream closes on navigation
    fail(`[${role} ${width}] request failed: ${r.url()} ${f ? f.errorText : ''}`);
  });
  page.on('response', (res) => {
    // Other areas' (call time, email, approvals): this dev server does not run them.
    if (res.status() === 404 && ['/api/schedule/calls/now', '/api/mail/account', '/api/team/approvals'].includes(new URL(res.url()).pathname)) return;
    if (res.status() >= 400 && !allowed.some((re) => re.test(res.url()))) fail(`[${role} ${width}] ${res.status()} from ${res.url()}`);
  });
  // Sign in without opening Home (another module's page).
  const r = await ctx.request.get(`${BASE}/dev/login?as=${role}`, { maxRedirects: 0 });
  if (r.status() >= 400) throw new Error(`could not sign in as ${role}: ${r.status()}`);
  return { ctx, page, allowed };
}

async function shot(page, name) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('.ab-page *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > w + 1 || r.left < -1) && !el.closest('.hq-table-wrap')) bad.push(`${el.tagName}.${el.className}`.slice(0, 80));
    }
    return { scroll: document.documentElement.scrollWidth > w + 1, bad: bad.slice(0, 5) };
  });
  check(!over.scroll && !over.bad.length, `${label}: something sticks out sideways ${JSON.stringify(over)}`);
}

async function sendHook(body) {
  const auth = Buffer.from(`${HOOK_USER}:${HOOK_PASS}`).toString('base64');
  const r = await fetch(`${BASE}/hooks/actblue`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${auth}` }, body: JSON.stringify(body) });
  return r.status;
}

function hookBody(id, amount, first) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return {
    donor: { firstname: first, lastname: 'Webhooktest', addr1: '1 Sample St', city: 'Hartford', state: 'CT', zip: '06103', country: 'United States', email: `${first.toLowerCase()}${stamp}@example.com`, employerData: { employer: 'Example Co', occupation: 'Teacher' } },
    contribution: { createdAt: now, orderNumber: `AB7${id}`, contributionForm: 'jane-doe-2026', refcodes: { refcode: 'e2e_hook' }, recurringPeriod: 'once', isMobile: true, textMessageOption: 'unknown', customFields: [], status: 'approved' },
    lineitems: [{ sequence: 0, entityId: 123456, committeeName: 'Friends of Jane Doe', amount, paidAt: now, lineitemId: Number(id), amountLessAbFees: amount }],
    form: { name: 'jane-doe-2026', kind: 'page' },
  };
}

// ---------------------------------------------------------------------------------------------------------------

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  // --- the data page, every width ---
  for (const width of [1440, 834, 390]) {
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/fundraising/data`);
    await page.getByRole('heading', { name: 'ActBlue data' }).first().waitFor();
    await page.getByText('Gifts copied from ActBlue').first().waitFor();
    await page.getByText('Import history').first().waitFor();
    await page.getByText('Possible duplicate donors').first().waitFor();
    await noOverflow(page, `data page at ${width}`);
    await shot(page, `data-${width}`);
    await ctx.close();
  }

  // --- the main actions, as the owner at 1440 ---
  {
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    await page.goto(`${BASE}/fundraising/data`);
    await page.getByText('Import history').first().waitFor();

    step('upload');
    // Upload: drop a file with ActBlue's real header, read the preview, add it.
    await page.locator('.ab-upload input[type=file]').setInputFiles({ name: 'e2e-contributions.csv', mimeType: 'text/csv', buffer: Buffer.from(csvOf(uploadRows)) });
    await page.getByText('ActBlue contributions file').first().waitFor({ timeout: 15000 });
    await page.getByText('Rowan Uploadtest').first().waitFor();
    check(await page.getByText('Not stored, to keep it private').count() > 0, 'the passport column is shown as not stored');
    check(await page.getByText('1 row will be skipped').count() > 0, 'the preview says one row will be skipped');
    await shot(page, 'upload-preview-1440');
    await page.getByRole('button', { name: /Show all 101 columns/ }).click();
    check(await page.getByText('Kept with the gift\'s original row').count() > 0, 'all columns show what they became');
    await page.getByRole('button', { name: 'Add 2 rows' }).click();
    const row = page.locator('tr', { hasText: 'e2e-contributions.csv' }).first();
    await row.waitFor({ timeout: 20000 });
    await row.getByText('2 new').first().waitFor({ timeout: 20000 });
    await row.getByText('1 skipped').first().waitFor();
    await row.click();
    await page.getByText('Why rows were skipped').first().waitFor();
    const dl = page.getByRole('link', { name: 'Download skipped rows' });
    const href = await dl.getAttribute('href');
    const res = await page.request.get(BASE + href);
    check(res.status() === 200 && (await res.text()).includes('no Lineitem ID'), 'the skipped rows download');
    await shot(page, 'import-detail-1440');
    await page.getByRole('button', { name: 'Done' }).click();

    step('filters');
    // Filters.
    await page.getByRole('radio', { name: 'Files' }).or(page.getByRole('tab', { name: 'Files' })).or(page.getByRole('button', { name: 'Files', exact: true })).first().click();
    await page.waitForTimeout(600);
    const kinds = await page.locator('.ab-page tbody tr').allInnerTexts();
    check(kinds.length > 0 && kinds.every((t) => /File upload/.test(t)), `the Files filter shows only uploads: ${kinds.join(' | ')}`);
    await page.getByRole('radio', { name: 'All' }).or(page.getByRole('tab', { name: 'All' })).or(page.getByRole('button', { name: 'All', exact: true })).first().click();

    step('webhook live');
    // A webhook delivery shows up live, without reloading.
    const id = `55${stamp}`;
    check((await sendHook(hookBody(id, '77.77', 'Lark'))) === 200, 'a webhook with the right sign-in is taken');
    await page.getByText('Gift, $77.77').first().waitFor({ timeout: 15000 });
    const bad = await fetch(`${BASE}/hooks/actblue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    check(bad.status === 401, 'a webhook without the sign-in is refused');

    step('sync now');
    // Sync now (the stand-in answers like ActBlue).
    await page.getByRole('button', { name: 'Sync now' }).first().click();
    await page.getByText(/Asking ActBlue for the newest gifts/).first().waitFor();

    step('load history');
    // Load history.
    await page.getByRole('button', { name: 'Load history' }).click();
    await page.getByText('Load your ActBlue history').first().waitFor();
    await page.locator('.hq-sheet input[type=date]').fill('2026-10-01');
    await page.getByText(/That is \d+ months/).first().waitFor();
    await shot(page, 'backfill-sheet-1440');
    await page.getByRole('button', { name: 'Start' }).click();
    await page.locator('tr', { hasText: 'History from' }).first().waitFor({ timeout: 15000 });
    await page.locator('tr', { hasText: 'History from' }).first().getByText('Done').first().waitFor({ timeout: 90000 });
    await page.locator('tr', { hasText: 'Sync now' }).first().waitFor({ timeout: 30000 });
    await shot(page, 'data-after-actions-1440');
    await ctx.close();
  }

  step('phone upload');
  // --- the phone: upload preview fits ---
  {
    const { page, ctx } = await newPage(browser, 'staff', 390);
    await page.goto(`${BASE}/fundraising/data`);
    await page.getByText('Import history').first().waitFor();
    await page.locator('.ab-upload input[type=file]').setInputFiles({ name: 'phone.csv', mimeType: 'text/csv', buffer: Buffer.from(csvOf(uploadRows.slice(0, 2))) });
    await page.getByText('ActBlue contributions file').first().waitFor({ timeout: 15000 });
    await page.getByText('Already here').first().waitFor();
    await shot(page, 'upload-preview-390');
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await ctx.close();
  }

  step('card widths');
  // --- the ActBlue card, every width ---
  for (const width of [1440, 834, 390]) {
    const { page, ctx } = await newPage(browser, 'admin', width);
    await page.goto(`${BASE}/settings/connections/actblue`);
    await page.getByText('1. The sync').first().waitFor();
    await page.getByText('2. Webhooks').first().waitFor();
    await noOverflow(page, `card at ${width}`);
    await shot(page, `connection-${width}`);
    await ctx.close();
  }

  // --- the card's actions ---
  {
    const { page, ctx, allowed } = await newPage(browser, 'owner', 1440);
    await page.goto(`${BASE}/settings/connections/actblue`);
    await page.getByText('1. The sync').first().waitFor();
    await page.getByRole('button', { name: 'Test the connection' }).click();
    await page.getByText('ActBlue accepted the credentials.').first().waitFor();

    step('alert');
    // Alert threshold.
    const money = page.locator('.ab-money input');
    // Pick a value that differs from what is saved (the dev data folder may be reused between runs).
    const target = (await money.inputValue()).replace(/[^0-9]/g, '') === '750' ? '800' : '750';
    await money.fill(target);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText(new RegExp(`The bell rings for gifts of \\$${target} or more`)).first().waitFor();

    step('pause');
    // Pause and resume the sync.
    const toggle = page.getByRole('switch', { name: /Sync every 15 minutes/ }).or(page.getByLabel('Sync every 15 minutes')).first();
    await toggle.click();
    await page.getByText('The sync is paused').first().waitFor();
    await toggle.click();
    await page.getByText('The sync runs every 15 minutes').first().waitFor();

    step('disconnect');
    // Disconnect, then a wrong secret, then reconnect.
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
    await page.getByText('Paste both parts', { exact: true }).first().waitFor();
    await shot(page, 'connection-form-1440');
    allowed.push(/\/api\/actblue\/connection\/api$/);
    await page.getByPlaceholder('Paste the client id').fill(DEV_ID);
    await page.getByPlaceholder('Paste the client secret').fill('wrong-secret');
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByText(/did not accept the API client id and secret/).first().waitFor();
    await page.getByPlaceholder('Paste the client secret').fill(DEV_SECRET);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByText('Test the connection').first().waitFor();
    allowed.pop();

    step('new password');
    // A new webhook password is shown once.
    await page.getByRole('button', { name: 'Make a new password' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Make a new one' }).click();
    await page.getByText('Copy the password now').first().waitFor();
    const pw = await page.locator('.ab-secret code').innerText();
    check(pw.length >= 20, 'a long password is made');
    await shot(page, 'connection-new-password-1440');
    const st = await page.request.get(`${BASE}/api/actblue/connection`);
    check(!(await st.text()).includes(pw), 'the password is never sent again');
    await ctx.close();
  }

  step('permissions');
  // --- who may see what ---
  for (const role of ['viewer', 'candidate']) {
    const { page, ctx, allowed } = await newPage(browser, role, 1440);
    allowed.push(/\/api\/actblue\//);
    for (const p of ['status', 'imports', 'check', 'webhooks', 'connection']) {
      const r = await page.request.get(`${BASE}/api/actblue/${p}`);
      check(r.status() === 403, `${role} gets 403 from /api/actblue/${p} (got ${r.status()})`);
      const t = await r.text();
      check(!/example\.com/.test(t), `${role} sees no donor details from ${p}`);
    }
    await page.goto(`${BASE}/fundraising/data`);
    await page.waitForTimeout(1500);
    check(await page.getByText('Gifts copied from ActBlue').count() === 0, `${role} does not see the ActBlue data page`);
    await shot(page, `blocked-${role}-1440`);
    await ctx.close();
  }
  {
    const { page, ctx, allowed } = await newPage(browser, 'staff', 1440);
    allowed.push(/\/api\/actblue\/connection/);
    const r = await page.request.get(`${BASE}/api/actblue/connection`);
    check(r.status() === 403, 'staff cannot open the connection settings');
    await ctx.close();
  }
  const anon = await fetch(`${BASE}/api/actblue/status`);
  check(anon.status === 401, 'signed out gets 401');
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
console.log(`ActBlue e2e passed. Screenshots in ${SHOTS}`);
