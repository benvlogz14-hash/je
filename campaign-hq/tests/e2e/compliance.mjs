// End-to-end check for Finance, Compliance, against the full server with the sample campaign (all.mjs starts one):
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   cargo build --release --bin campaign-hq
//   HQ_PORT=4830 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo          (in campaign-hq/)
//   HQ_E2E_URL=http://localhost:4830 node tests/e2e/compliance.mjs
//
// The owner sees the sample's issues (over the limit, missing occupation, an LLC, cash over the cap), switches the
// rules to Federal and back to Colorado on the page, marks one handled with a note (and opens it again), drafts a
// letter and downloads it, previews a report and downloads the Colorado spreadsheet and the federal .fec draft
// (checked for the FEC's separators and CRLF lines), and checks the Paid for by line. The candidate sees counts and
// deadlines with no names; a viewer sees counts only. Every view at 1440 and 390 px: no console errors, no sideways
// scrolling. Screenshots go to tests/e2e/shots/compliance/ (and HQ_E2E_SHOT_DIR, as comp-*.png).

import { mkdir, copyFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'compliance');
const EXTRA = process.env.HQ_E2E_SHOT_DIR || '';
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4830').replace(/\/$/, '');
const PATH = '/finance/compliance';
const NAMES = ['Morgan Ellis', 'Riley Brooks', 'Casey Lindqvist'];

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return;
    if (m.type() === 'warning' && !/icon/i.test(t)) return;
    fail(`console ${m.type()} on ${page.url()} (${who}): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
  });
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function open(role, width = 1440) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(PATH)}`);
  await settle(page);
  if (!page.url().includes(PATH)) { await page.goto(`${BASE}${PATH}`); await settle(page); }
  return page;
}

async function api(page, method, path, body) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, headers: { 'Content-Type': 'application/json', 'X-HQ-Request': '1' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, body]);
}

async function waitText(page, text, msg, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const t = await page.locator('main').innerText().catch(() => '');
    if (t.includes(text)) { ok(msg); return true; }
    await page.waitForTimeout(250);
  }
  fail(`${msg} (no "${text}")`);
  return false;
}

async function noSideways(page, what) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  check(w[0] <= w[1] + 1, `${what}: no sideways scroll (${w[0]} <= ${w[1]})`);
}

async function save(name, take) {
  await mkdir(SHOTS, { recursive: true });
  const file = join(SHOTS, `${name}.png`);
  await take(file);
  if (EXTRA) { await mkdir(EXTRA, { recursive: true }); await copyFile(file, join(EXTRA, `comp-${name}.png`)); }
}

async function download(page, click) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]);
  const p = await d.path();
  return { name: d.suggestedFilename(), body: await readFile(p) };
}

const sheet = (page) => page.locator('[role="dialog"]').last();

async function main() {
  browser = await chromium.launch();
  try {
    // ---- the owner, wide
    console.log('owner at 1440 px');
    const page = await open('owner', 1440);
    await waitText(page, 'Not legal advice. Your treasurer files and is responsible.', 'the not-legal-advice line shows');
    await waitText(page, 'over the limit', 'an over-the-limit gift is listed');
    await waitText(page, 'Missing occupation or employer', 'a gift missing occupation and employer is listed');
    await waitText(page, 'A gift from an LLC', 'the LLC gift is listed');
    await waitText(page, 'in cash', 'cash over the cap is listed');
    await waitText(page, 'Registered Agent', 'the Paid for by line has the registered agent part (Colorado)');
    await noSideways(page, 'owner 1440');
    await save('overview', (f) => page.screenshot({ path: f, fullPage: false }));
    const issue = page.locator('.comp-issue').first();
    await save('issue', (f) => issue.screenshot({ path: f }));

    // ---- switch the rules on the page: Federal, then back to Colorado
    await page.getByRole('button', { name: 'Change' }).click();
    await page.waitForTimeout(300);
    await sheet(page).getByRole('radio', { name: 'Federal (FEC)' }).or(sheet(page).getByRole('button', { name: 'Federal (FEC)' })).first().click();
    await sheet(page).getByRole('button', { name: 'Save' }).click();
    await settle(page, 800);
    await waitText(page, '48-hour notice', 'switching to Federal shows the federal rules');
    let ov = await api(page, 'GET', '/api/finance/compliance');
    check(ov.body && ov.body.rules.key === 'federal', 'the server has the Federal rules');
    check(ov.body && ov.body.issues.some((i) => i.kind === 'llc' && /partnership/.test(i.detail)), 'the LLC note follows the federal rule');
    await page.getByRole('button', { name: 'Change' }).click();
    await page.waitForTimeout(300);
    await sheet(page).getByRole('radio', { name: 'Colorado state office' }).or(sheet(page).getByRole('button', { name: 'Colorado state office' })).first().click();
    await page.waitForTimeout(200);
    await sheet(page).locator('select').first().selectOption({ label: 'Another office (enter limits yourself)' });
    await sheet(page).getByRole('button', { name: 'Save' }).click();
    await settle(page, 800);
    ov = await api(page, 'GET', '/api/finance/compliance');
    check(ov.body && ov.body.rules.key === 'colorado', 'back on the Colorado rules');
    check(ov.body && ov.body.issues.some((i) => i.kind === 'llc' && /each member's own limit/.test(i.detail)), 'the LLC note follows Colorado\'s attribution rule');

    // ---- mark one handled, then open it again
    const before = ov.body.counts.open;
    const first = page.locator('.comp-issue').first();
    await first.getByRole('button', { name: 'Mark handled' }).click();
    await page.waitForTimeout(300);
    const ask = page.locator('[role="alertdialog"]').last();
    await ask.locator('input').first().fill('Refunded the extra by check 1042');
    await ask.getByRole('button', { name: 'Mark handled' }).click();
    await settle(page, 800);
    ov = await api(page, 'GET', '/api/finance/compliance');
    check(ov.body.counts.open === before - 1, `marking one handled leaves ${before - 1} open`);
    const handled = ov.body.issues.find((i) => i.handled);
    check(handled && handled.handled.note === 'Refunded the extra by check 1042' && handled.handled.by_name, 'the note and who are kept');
    await page.getByRole('radio', { name: /Handled/ }).or(page.getByRole('button', { name: /^Handled \(/ })).first().click();
    await waitText(page, 'Refunded the extra by check 1042', 'the handled list shows the note');
    await page.locator('.comp-issue').first().getByRole('button', { name: 'Open again' }).click();
    await settle(page, 800);
    ov = await api(page, 'GET', '/api/finance/compliance');
    check(ov.body.counts.open === before, 'opening it again puts it back');
    await page.getByRole('radio', { name: /Open \(/ }).or(page.getByRole('button', { name: /^Open \(/ })).first().click();
    await settle(page, 300);

    // ---- draft a letter
    const withLetter = page.locator('.comp-issue', { has: page.getByRole('button', { name: 'Draft letter' }) }).first();
    await withLetter.getByRole('button', { name: 'Draft letter' }).click();
    await settle(page, 800);
    const lt = await sheet(page).innerText();
    check(/Before you send it/.test(lt) && /Dear /.test(lt), 'the draft letter opens with what to do first');
    check(/never sends it/.test(lt), 'it says Campaign HQ never sends it');
    const dl = await download(page, () => sheet(page).getByRole('link', { name: 'Download' }).or(sheet(page).getByRole('button', { name: 'Download' })).first().click());
    check(/^letter-.*\.txt$/.test(dl.name) && dl.body.toString().startsWith('DRAFT. Not sent.'), `the letter downloads (${dl.name})`);
    await sheet(page).getByRole('button', { name: 'Close' }).last().click();
    await page.waitForTimeout(300);

    // ---- preview a report and download the spreadsheets
    const fromIso = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const reportCard = page.locator('.hq-card', { hasText: 'Report preview' }).first();
    const dates = reportCard.locator('input[type="date"]');
    await dates.nth(0).fill(fromIso);
    await dates.nth(1).fill(today);
    await reportCard.getByRole('button', { name: 'Preview the report' }).click();
    await settle(page, 1200);
    await waitText(page, 'Cash on hand', 'the report preview shows the totals');
    await waitText(page, 'Itemized money in', 'and the itemized lists');
    await reportCard.scrollIntoViewIfNeeded();
    await save('report', (f) => reportCard.screenshot({ path: f }));
    const csv = await download(page, () => reportCard.getByRole('link', { name: 'Contributions spreadsheet' }).or(reportCard.getByRole('button', { name: 'Contributions spreadsheet' })).first().click());
    const ct = csv.body.toString();
    check(ct.startsWith('Contribution Date,Amount,') && /Morgan Ellis|Ellis/.test(ct), `the Colorado contributions spreadsheet downloads (${csv.name})`);
    check(!/(^|,)[=+@-][A-Za-z(]/m.test(ct), 'no cell starts with a formula character');

    // The federal draft .fec
    let r = await api(page, 'PUT', '/api/finance/compliance/settings', { rule_set: 'federal', office: 'house', fec_committee_id: 'C00123456', treasurer_name: 'Sample Treasurer' });
    check(r.status === 200, 'switched to Federal for the .fec');
    await page.reload(); await settle(page, 800);
    const rc2 = page.locator('.hq-card', { hasText: 'Report preview' }).first();
    await rc2.locator('input[type="date"]').nth(0).fill(fromIso);
    await rc2.locator('input[type="date"]').nth(1).fill(today);
    await rc2.getByRole('button', { name: 'Preview the report' }).click();
    await settle(page, 1200);
    await waitText(page, 'FEC', 'the federal preview runs the FEC format checks');
    const fec = await download(page, () => rc2.getByRole('link', { name: 'Draft .fec file' }).or(rc2.getByRole('button', { name: 'Draft .fec file' })).first().click());
    const ft = fec.body.toString('latin1');
    const lines = ft.split('\r\n').filter(Boolean);
    check(/^DRAFT-form3-.*\.fec$/.test(fec.name), `the .fec downloads (${fec.name})`);
    check(lines[0].startsWith('HDR\x1cFEC\x1c8.3\x1cCampaign HQ'), 'it starts with the FEC header row');
    check(lines[1].startsWith('F3N\x1cC00123456'), 'then the Form 3 summary');
    check(lines.some((l) => l.startsWith('SA11AI\x1c')), 'with Schedule A lines');
    check(!ft.replace(/\r\n/g, '').includes('\n'), 'lines end with CRLF only');
    await api(page, 'PUT', '/api/finance/compliance/settings', { rule_set: 'colorado', office: 'other', custom: { limit_cents: 250000, per: 'election' } });

    // ---- the Paid for by checker warns
    await page.reload(); await settle(page, 800);
    const dcard = page.locator('.hq-card', { hasText: 'Check an ad, email or post' }).first();
    await dcard.locator('textarea').fill('Knock doors with us Saturday!');
    await dcard.getByRole('button', { name: 'Check it' }).click();
    await settle(page, 500);
    check(/Paid for by/.test(await dcard.innerText()), 'the checker warns about a missing Paid for by line');

    // ---- the calendar onto the schedule
    const push = await api(page, 'POST', '/api/finance/compliance/schedule', {});
    check(push.status === 200, `deadlines can be put on the schedule (${push.body && push.body.added} added)`);

    // ---- phone width, every role
    for (const [role, width] of [['owner', 390], ['candidate', 1440], ['candidate', 390], ['viewer', 1440], ['viewer', 390], ['staff', 390]]) {
      console.log(`${role} at ${width} px`);
      const p = await open(role, width);
      await waitText(p, 'Not legal advice', `${role} ${width}: the not-legal-advice line shows`);
      const t = await p.locator('main').innerText();
      if (role === 'candidate' || role === 'viewer') {
        check(!NAMES.some((n) => t.includes(n)), `${role} ${width}: no donor names`);
        check(/Details are for the finance team|Your finance team sees the details/.test(t), `${role} ${width}: counts only`);
      } else {
        check(NAMES.some((n) => t.includes(n)), `${role} ${width}: the finance team sees who gave`);
      }
      await noSideways(p, `${role} ${width}`);
      if (role === 'owner' && width === 390) await save('phone', (f) => p.screenshot({ path: f, fullPage: false }));
      await p.context().close();
    }
    await page.context().close();
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} failed` : '\nAll compliance checks passed');
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
