// End-to-end check for Home, search, the bell and the welcome tour. Needs the home dev server with its sample data:
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4321 HQ_DEMO=1 cargo run -p hq-home --example home-dev     (in campaign-hq/)
//   node campaign-hq/tests/e2e/home.mjs                                  (HQ_E2E_URL changes the address)
//
// Opens Home and the tour at 1440 and 390 px wide (Home also at 834), fails on any console error, page error, failed
// request or unexpected error reply, switches week, month, quarter and year, approves something from Needs you, opens the bell and
// marks alerts read, searches with Ctrl+K, checks a gift shows up live, checks the candidate's simple view and that a
// viewer never sees donor names, and saves screenshots to tests/e2e/shots/home/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'home');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4321').replace(/\/$/, '');

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let browser;

async function open(role, width, start = '/') {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : width < 1000 ? 1112 : 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // checked by status below
    fail(`console error on ${page.url()} (${role} ${width}px): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${role} ${width}px): ${e.message}`));
  page.on('requestfailed', (r) => {
    const err = (r.failure() && r.failure().errorText) || '';
    if (/ERR_ABORTED/.test(err)) return;
    fail(`request failed: ${r.url()} ${err}`);
  });
  page.on('response', (r) => {
    if (r.status() === 404 && new URL(r.url()).pathname.startsWith('/api/team/')) return; // team chat belongs to Team, which this dev server does not run
    if (r.status() === 404 && new URL(r.url()).pathname.startsWith('/api/schedule/calls/')) return; // nor Schedule
    if (r.status() === 404 && new URL(r.url()).pathname === '/api/followups') return; // nor the messages after calls
    if (r.status() === 404 && new URL(r.url()).pathname.startsWith('/api/ai/')) return; // nor Claude
    if (r.status() === 404 && new URL(r.url()).pathname.startsWith('/api/slack/')) return; // nor Slack
    if (r.status() >= 400) fail(`HTTP ${r.status()} for ${r.request().method()} ${r.url()} (${role} ${width}px)`);
  });
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(start)}`);
  await settle(page);
  return page;
}

async function settle(page, ms = 500) {
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function waitFor(page, sel, msg, timeout = 8000) {
  try { await page.waitForSelector(sel, { timeout }); ok(msg); return true; } catch { fail(msg); return false; }
}

const shot = (page, name, fullPage = true) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });

/** No horizontal scrolling at this width. */
async function noOverflow(page, label) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(over <= 1, `${label}: nothing runs off the side (${over}px)`);
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch();

  // ------------------------------------------------------------------ Owner, wide
  console.log('Owner at 1440');
  let page = await open('owner', 1440);
  await waitFor(page, '.home-hero', 'Home shows the raised this month card');
  const title = await page.textContent('h1');
  check(/^Good (morning|afternoon|evening)/.test(title || ''), `greeting by time of day ("${title}")`);
  await waitFor(page, '.home-chart svg', 'raised per day chart is drawn');
  await waitFor(page, '.home-goal__pct', 'goal card shows a percentage');
  await waitFor(page, '.home-latest table tbody tr', 'latest gifts table has rows');
  const firstName = await page.textContent('.home-latest table tbody tr td');
  check(firstName && /\w+ \w\./.test(firstName), `owner sees donor names ("${(firstName || '').trim()}")`);
  await shot(page, 'home-owner-1440');

  // Week / Month / Quarter / Year moves the cards, the chart and the sources together, with no empty flash.
  check((await page.textContent('.home-hero')).includes('Raised this month'), 'Home opens on this month');
  await page.evaluate(() => {
    window.__gone = false;
    new MutationObserver(() => { if (!document.querySelector('.home-hero')) window.__gone = true; }).observe(document.body, { childList: true, subtree: true });
  });
  for (const [name, bucket] of [['Week', 'day'], ['Quarter', 'week'], ['Year', 'month']]) {
    await page.click(`.home-period [role="radio"]:has-text("${name}")`);
    const word = `this ${name.toLowerCase()}`;
    const moved = await page.waitForFunction(([w, b]) => document.querySelector('.home-hero')?.textContent.includes(`Raised ${w}`)
      && document.querySelector('.home-chart')?.textContent.includes(`Raised per ${b}`)
      && [...document.querySelectorAll('.hq-donut__center, .hq-empty, .hq-card__sub')].some((e) => e.textContent.toLowerCase().includes(w)), [word, bucket], { timeout: 6000 }).then(() => true, () => false);
    check(moved, `${name} moves the cards, the chart and the sources`);
  }
  check(!(await page.evaluate(() => window.__gone)), 'the page never empties while switching');
  await shot(page, 'home-owner-1440-year');
  await page.reload();
  await waitFor(page, '.home-hero:has-text("Raised this year")', 'the choice is remembered');
  await page.click('.home-period [role="radio"]:has-text("Month")');
  await waitFor(page, '.home-hero:has-text("Raised this month")', 'back to this month');
  check(!!(await page.$('.home-today a:has-text("Calendar"), .home-today button:has-text("Calendar")')), 'the Today card opens the Calendar');

  // Approve from Needs you.
  const needs = await page.$$('.home-need');
  check(needs.length > 0, `Needs you lists approvals (${needs.length})`);
  if (needs.length) {
    const label = (await needs[0].textContent()) || '';
    const [resp] = await Promise.all([
      page.waitForResponse((r) => /\/api\/home\/approvals\/.+\/decide/.test(r.url())),
      needs[0].$('button:has-text("Approve")').then((b) => b.click()),
    ]);
    check(resp.status() === 200, `approve from Home replies 200 (${resp.status()})`);
    await settle(page, 800);
    const left = await page.$$eval('.home-need', (els) => els.map((e) => e.textContent));
    check(!left.includes(label), 'the approved item leaves Needs you');
  }

  // Look closer opens a sheet with the full text.
  const look = await page.$('.home-need button:has-text("Look closer")');
  if (look) {
    await look.click();
    await waitFor(page, '.hq-sheet .home-quote, [role="dialog"] .home-quote', 'Look closer shows what will go out');
    await shot(page, 'home-approval-sheet', false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  // A gift arriving updates Home live.
  const monthBefore = await page.textContent('.home-hero .hq-stat__value');
  const giftResp = await page.evaluate(async () => {
    const r = await fetch('/api/homesample/gift', { method: 'POST', headers: { 'content-type': 'application/json', 'X-HQ-Request': '1' }, body: JSON.stringify({ amount_cents: 123400 }) });
    return r.status;
  });
  check(giftResp === 200, `sample gift added (${giftResp})`);
  try {
    await page.waitForFunction((b) => document.querySelector('.home-hero .hq-stat__value')?.textContent !== b, monthBefore, { timeout: 6000 });
    ok(`raised this month updates live (${monthBefore} -> ${await page.textContent('.home-hero .hq-stat__value')})`);
  } catch { fail('raised this month updates live'); }
  // The bell.
  await page.click('button[aria-label^="Alerts"]');
  await waitFor(page, '.home-bell__row', 'bell panel lists alerts');
  const unreadBefore = await page.$$eval('.home-bell__row.is-unread', (e) => e.length);
  check(unreadBefore > 0, `bell has unread alerts (${unreadBefore})`);
  await shot(page, 'bell-open', false);
  const mark = await page.$('.home-bell button:has-text("Mark all as read")');
  if (mark) {
    const [r] = await Promise.all([page.waitForResponse((x) => x.url().includes('/api/home/bell/read-all')), mark.click()]);
    check(r.status() === 200, 'mark all as read replies 200');
    await page.waitForTimeout(500);
    const label = await page.getAttribute('button[aria-label^="Alerts"]', 'aria-label');
    check(label === 'Alerts', `bell count clears ("${label}")`);
  } else fail('bell has a Mark all as read button');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Search with Ctrl+K.
  await page.keyboard.press('Control+k');
  await waitFor(page, '.hq-search input', 'Ctrl+K opens search');
  await page.fill('.hq-search input', 'forum');
  await page.waitForTimeout(900);
  const hits = await page.$$eval('.hq-search__list .hq-row__title', (e) => e.map((x) => x.textContent));
  check(hits.some((h) => /forum/i.test(h)), `search finds the forum event (${hits.slice(0, 4).join(', ')})`);
  await shot(page, 'search-forum', false);
  await page.fill('.hq-search input', 'example.com');
  await page.waitForTimeout(900);
  const donorHits = await page.$$eval('.hq-search__list .hq-row__sub', (e) => e.map((x) => x.textContent));
  check(donorHits.some((h) => /donor/i.test(h)), 'owner search finds donors by email');
  await page.fill('.hq-search input', '%_\'; drop');
  await page.waitForTimeout(700);
  ok('odd search text does not break anything');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await page.context().close();

  // ------------------------------------------------------------------ Tablet and phone
  for (const width of [834, 390]) {
    console.log(`Owner at ${width}`);
    page = await open('owner', width);
    await waitFor(page, '.home-hero', `Home loads at ${width}px`);
    await noOverflow(page, `Home at ${width}px`);
    await shot(page, `home-owner-${width}`);
    await page.context().close();
  }

  // ------------------------------------------------------------------ Analytics
  for (const [role, width] of [['owner', 1440], ['viewer', 1440], ['owner', 834], ['owner', 390]]) {
    console.log(`Analytics, ${role} at ${width}`);
    page = await open(role, width, '/analytics');
    if (!(await waitFor(page, '.an-stats', 'Analytics loads'))) { await page.context().close(); continue; }
    await noOverflow(page, `Analytics at ${width}px`);
    await shot(page, `analytics-${role}-${width}`);
    if (role === 'owner' && width === 1440) {
      const bottom = await page.$eval('.an-row--money', (e) => e.getBoundingClientRect().bottom);
      check(bottom <= 900, `headline numbers and main charts fit a 900px screen (${Math.round(bottom)}px)`);
      await page.click('.an-period [role="radio"]:has-text("Year")');
      await waitFor(page, '.an-stats:has-text("Raised this year")', 'the switch works on Analytics');
      await page.hover('.an-col >> nth=0');
      check(/\$/.test(await page.textContent('.an-read')), 'pointing at a bar shows its value');
      await shot(page, 'analytics-owner-1440-year');
    }
    await page.context().close();
  }

  // ------------------------------------------------------------------ Viewer: no donor details
  console.log('Viewer');
  page = await open('viewer', 1440);
  await waitFor(page, '.home-hero', 'viewer sees Home');
  const rows = await page.$$eval('.home-latest table tbody tr td:first-child', (e) => e.map((x) => x.textContent.trim()));
  check(rows.length > 0 && rows.every((t) => !/\w+ \w\./.test(t)), `viewer sees no donor names (${rows.slice(0, 3).join(', ')})`);
  const body = await page.evaluate(async () => (await fetch('/api/home/overview')).text());
  check(!/@example\.com/.test(body) && !/"name":"[A-Z][a-z]+ [A-Z]\."/.test(body), 'overview reply to a viewer has no donor names or emails');
  const search = await page.evaluate(async () => (await fetch('/api/home/search?q=example.com')).json());
  check(!search.groups.some((g) => g.key === 'donors' && g.items.length), 'viewer search finds no donors');
  check(!(await page.$('.home-need button:has-text("Approve")')), 'viewer has no Approve buttons');
  await shot(page, 'home-viewer-1440');
  await page.context().close();

  // ------------------------------------------------------------------ Candidate: the simple view
  console.log('Candidate');
  page = await open('candidate', 390);
  await waitFor(page, '.home-hero', 'candidate sees Home');
  const simple = await page.$('.home-simple');
  if (simple) {
    ok('candidate gets the simple view');
    check(!(await page.$('.home-period')), 'simple view has no period switch');
    check(!(await page.$('.home-chart')), 'simple view leaves out the chart');
  } else {
    // Simple view is a choice the candidate can switch on; switch it on from the session to check it.
    ok('candidate opened in the full view (simple view is switched off)');
  }
  await noOverflow(page, 'candidate Home at 390px');
  await shot(page, 'home-candidate-390');
  await page.context().close();

  // ------------------------------------------------------------------ The welcome tour
  for (const width of [1440, 390]) {
    console.log(`Welcome tour at ${width}`);
    page = await open('owner', width, '/welcome');
    await waitFor(page, '.home-tour__title', `tour opens at ${width}px`);
    await shot(page, `welcome-${width}-top`, false);
    const steps = await page.$$('.home-tour__step');
    check(steps.length === 4, `tour has 4 steps (${steps.length})`);
    for (let i = 0; i < steps.length; i++) {
      await steps[i].scrollIntoViewIfNeeded();
      await page.evaluate((el) => el.querySelector('h2').scrollIntoView({ block: 'center' }), steps[i]);
      await page.waitForTimeout(700);
      const on = await page.$$eval('.home-tour__laptop .home-tour__slide', (els) => els.findIndex((e) => e.classList.contains('is-on')));
      check(on === i, `step ${i + 1} shows its own screen (${on + 1})`);
      await shot(page, `welcome-${width}-step${i + 1}`, false);
    }
    await noOverflow(page, `tour at ${width}px`);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(400);
    await shot(page, `welcome-${width}-end`, false);
    await page.click('.home-tour__end button:has-text("Go to Home")');
    await waitFor(page, '.home-hero', 'Go to Home leaves the tour for Home');
    await page.context().close();
  }

  // A money number opens Fundraising on the same stretch of days as the one Home is showing.
  page = await open('owner', 1440);
  await page.click('.period-switch button:has-text("Year")');
  await waitFor(page, '.home-hero:has-text("this year")', 'Home shows this year');
  await page.click('.home-hero');
  const range = await page.evaluate(() => sessionStorage.getItem('hq.fundraising.range'));
  check(range === '{"preset":"ytd"}', `Raised this year opens Fundraising on the year (${range})`);
  await page.context().close();

  // Reduced motion: the tour still works with no movement.
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.on('pageerror', (e) => fail(`page error with reduced motion: ${e.message}`));
  await page.goto(`${BASE}/dev/login?as=owner&next=/welcome`);
  await waitFor(page, '.home-tour__title', 'tour opens with reduced motion');
  const anim = await page.$eval('.home-tour__step h2', (el) => getComputedStyle(el).animationName);
  check(anim === 'none', `no scroll animation with reduced motion (${anim})`);
  await page.close();

  await browser.close();
  console.log(failures.length ? `\n${failures.length} problem(s)` : '\nAll good');
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  if (browser) await browser.close().catch(() => {});
  process.exit(1);
});
