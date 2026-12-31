// End-to-end check of the Channels module: the phone simulator (/simulator) and Settings, Connections, Instagram and
// Facebook (/settings/connections/meta).
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4314 HQ_DEMO=1 cargo run -p hq-channels --example channels-dev     # in another terminal
//   node tests/e2e/channels.mjs                                        # HQ_E2E_URL overrides the address
//
// The dev server adds a small sample bot that stands in for the Flows module (comment TOWNHALL, say hi, mention the
// account). This script opens both pages at 1440, 834 and 390 px wide, fails on any console error, failed request or
// unexpected error reply, comments as a made-up supporter, watches the private and public replies arrive live, taps a
// quick reply, says STOP and checks that nothing more can be sent, saves the Meta app details, checks the webhook
// handshake and that a tampered webhook is refused, and checks that viewers and staff cannot reach what they should
// not. Screenshots go to tests/e2e/shots/channels/.

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'channels');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4314').replace(/\/$/, '');
const APP_ID = '1234567890';
const APP_SECRET = 'sampleappsecret0000000000dev0001';

const failures = [];
let at = 'start';
let lastPage = null;
const step = (m) => { at = m; if (process.env.E2E_VERBOSE) console.log('..', m); };
const fail = (m) => { failures.push(m); console.error('FAIL', m); };
const check = (cond, m) => { if (!cond) fail(m); };

async function newPage(browser, role, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  lastPage = page;
  const allowed = [/\/api\/(team\/chat|slack)\/unread$/]; // team chat belongs to Team, which this dev server does not run
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of \d+/.test(m.text())) return; // checked below
    fail(`[${role} ${width}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`[${role} ${width}] page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (f && /ERR_ABORTED/.test(f.errorText) && /\/api\/events/.test(r.url())) return;
    fail(`[${role} ${width}] request failed: ${r.url()} ${f ? f.errorText : ''}`);
  });
  page.on('response', (res) => {
    if (res.status() === 404 && new URL(res.url()).pathname === '/api/schedule/calls/now') return; // call time belongs to Schedule, which this dev server does not run
    if (res.status() >= 400 && !allowed.some((re) => re.test(res.url()))) fail(`[${role} ${width}] ${res.status()} from ${res.url()}`);
  });
  // Settings, Connections, <card> is drawn by another module's page (settings/connection.js). Until it exists, a
  // two-line stand-in that shows the Meta card stands in for it in this test only.
  if (!existsSync(join(HERE, '..', '..', 'web', 'js', 'pages', 'settings', 'connection.js'))) {
    await page.route('**/js/pages/settings/connection.js', (route) => route.fulfill({
      contentType: 'text/javascript', body: "export { default } from '/js/pages/settings/connections/meta.js';\n",
    }));
  }
  const r = await ctx.request.get(`${BASE}/dev/login?as=${role}`, { maxRedirects: 0 });
  if (r.status() >= 400) throw new Error(`could not sign in as ${role}: ${r.status()}`);
  return { ctx, page, allowed };
}

async function shot(page, name) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function noOverflow(page, scope, label) {
  const over = await page.evaluate((sel) => {
    const w = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll(`${sel} *`)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > w + 1 || r.left < -1)) bad.push(`${el.tagName}.${el.className}`.slice(0, 80));
    }
    return { scroll: document.documentElement.scrollWidth > w + 1, bad: bad.slice(0, 5) };
  }, scope);
  check(!over.scroll && !over.bad.length, `${label}: something sticks out sideways ${JSON.stringify(over)}`);
}

const post = (ctx, path, body) => ctx.request.post(`${BASE}${path}`, { data: body || {}, headers: { 'x-hq-request': '1' } });

// ---------------------------------------------------------------------------------------------------------------

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  // Start from an empty simulator.
  {
    const { ctx } = await newPage(browser, 'owner', 1440);
    const r = await post(ctx, '/api/channels/simulator/reset');
    check(r.status() === 200, `reset the simulator: ${r.status()}`);
    await ctx.close();
  }

  // --- the simulator, empty, at every width ---
  for (const width of [1440, 834, 390]) {
    step(`simulator ${width}`);
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/simulator`);
    await page.getByRole('heading', { name: 'Phone simulator' }).waitFor();
    if (width === 390) {
      await page.getByRole('group', { name: /Instagram preview/ }).first().waitFor();
      await noOverflow(page, '.chn-sim', `simulator at ${width}`);
      await shot(page, `simulator-empty-${width}`);
      await page.getByRole('radio', { name: 'Be someone' }).click();
      await page.getByText('Be a supporter').waitFor();
      await shot(page, `simulator-be-someone-${width}`);
      await page.getByRole('radio', { name: 'What happened' }).click();
      await page.getByText('Nothing yet').waitFor();
      await shot(page, `simulator-log-empty-${width}`);
    } else {
      await page.getByText('Be a supporter').waitFor();
      await page.getByText('Nothing yet').waitFor();
      await noOverflow(page, '.chn-sim', `simulator at ${width}`);
      await shot(page, `simulator-empty-${width}`);
    }
    await ctx.close();
  }

  // --- a whole conversation, as the owner at 1440 ---
  {
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    await page.goto(`${BASE}/simulator`);
    await page.getByText('Be a supporter').waitFor();

    step('pick a supporter');
    await page.getByRole('radio', { name: /Sam Rivera/ }).click();

    step('comment TOWNHALL');
    const box = page.getByRole('textbox', { name: 'Comment on the post' }).first();
    await box.fill('TOWNHALL');
    await box.press('Enter');
    await page.locator('.chn-comment__reply').getByText('Just sent you a message!').waitFor({ timeout: 10000 });
    await page.getByText('Sent a private message').first().waitFor();
    await page.locator('.chn-steps').getByText(/commented/).first().waitFor();
    await shot(page, 'simulator-comment-1440');

    step('open the messages');
    await page.getByRole('radio', { name: 'Messages' }).click();
    await page.locator('.hq-phone').getByText(/Thanks for asking about the town hall/).first().waitFor();
    step('tap a quick reply');
    await page.getByRole('button', { name: 'Remind me' }).click();
    await page.locator('.hq-phone').getByText('Done. We will remind you on Thursday morning.').first().waitFor({ timeout: 10000 });
    check(await page.getByText('Automated').count() > 0, 'automated replies are labelled');

    step('say hi');
    const msg = page.getByRole('textbox', { name: 'Message as Sam Rivera' });
    await msg.fill('hi');
    await msg.press('Enter');
    await page.locator('.hq-phone').getByText(/Thanks for writing to Jane Doe for State Senate/).first().waitFor({ timeout: 10000 });
    await shot(page, 'simulator-thread-1440');

    step('STOP');
    await msg.fill('STOP');
    await msg.press('Enter');
    await page.locator('.chn-steps').getByText(/asked us to stop|opted out|STOP/i).first().waitFor({ timeout: 10000 });
    await page.getByRole('radio', { name: /Sam Rivera/ }).getByText('Stopped').waitFor();
    step('a reply after STOP is refused');
    const reply = page.getByRole('textbox', { name: 'Reply as the campaign' });
    await reply.fill('Are you still coming?');
    await reply.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'They asked us to stop messaging them.' }).waitFor({ timeout: 10000 });
    await shot(page, 'simulator-stop-1440');

    step('another supporter mentions the account');
    await page.getByRole('radio', { name: /Priya Patel/ }).click();
    await page.getByRole('button', { name: 'Mention the account in a story' }).click();
    await page.locator('.hq-phone').getByText('Thank you for sharing! It means a lot to the whole team.').first().waitFor({ timeout: 10000 });
    await shot(page, 'simulator-mention-1440');
    await ctx.close();
  }

  // --- the same conversation shown on a phone and a tablet ---
  for (const width of [834, 390]) {
    step(`simulator busy ${width}`);
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/simulator`);
    await page.getByRole('heading', { name: 'Phone simulator' }).waitFor();
    if (width === 390) await page.getByRole('radio', { name: 'Be someone' }).click();
    await page.getByRole('radio', { name: /Sam Rivera/ }).click();
    if (width === 390) await page.getByRole('radio', { name: 'Phone' }).click();
    await page.getByRole('radio', { name: 'Messages' }).click();
    await page.locator('.hq-phone').getByText(/Thanks for asking about the town hall/).first().waitFor();
    await noOverflow(page, '.chn-sim', `busy simulator at ${width}`);
    await shot(page, `simulator-thread-${width}`);
    if (width === 390) {
      await page.getByRole('radio', { name: 'What happened' }).click();
      await page.locator('.chn-steps').waitFor();
      await shot(page, `simulator-log-${width}`);
    }
    await ctx.close();
  }

  // --- the Meta card ---
  let verifyToken = '';
  {
    step('meta card save');
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    await post(ctx, '/api/channels/meta/setup', { clear: true });
    await page.goto(`${BASE}/settings/connections/meta`);
    await page.getByRole('heading', { name: 'Instagram and Facebook' }).first().waitFor();
    await page.getByText('1. Your Meta app').waitFor();
    await shot(page, 'meta-empty-1440');
    await page.getByLabel('App ID').fill(APP_ID);
    await page.getByLabel('App secret').fill(APP_SECRET);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('App details saved').waitFor({ timeout: 10000 });
    const html = await page.content();
    check(!html.includes(APP_SECRET), 'the app secret is never shown on the page');
    const r = await ctx.request.get(`${BASE}/api/channels/meta/setup`);
    const setup = await r.json();
    check(!JSON.stringify(setup).includes(APP_SECRET), 'the app secret is never sent back');
    verifyToken = setup.verify_token;
    check(/^hq-/.test(verifyToken), 'a verify token was made');
    await page.getByRole('button', { name: /Connect a Facebook Page/ }).waitFor();
    check(await page.getByRole('button', { name: /Connect a Facebook Page/ }).isEnabled(), 'connect is offered once the app is saved');
    await shot(page, 'meta-saved-1440');

    step('starter questions on the simulator are not offered (no Meta account)');
    await ctx.close();
  }
  for (const width of [834, 390]) {
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/settings/connections/meta`);
    await page.getByText('App details saved').waitFor();
    await noOverflow(page, '.chn-page', `meta card at ${width}`);
    await shot(page, `meta-${width}`);
    await ctx.close();
  }

  // --- the webhook from outside ---
  step('webhook handshake');
  {
    const good = await fetch(`${BASE}/hooks/meta?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=777`);
    check(good.status === 200 && (await good.text()) === '777', 'Meta\'s handshake with the right token is answered');
    const bad = await fetch(`${BASE}/hooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=777`);
    check(bad.status === 403, 'a wrong verify token is refused');
    const body = JSON.stringify({ object: 'page', entry: [{ id: '1', time: 1, messaging: [] }] });
    const sig = 'sha256=' + createHmac('sha256', APP_SECRET).update(body).digest('hex');
    const ok = await fetch(`${BASE}/hooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body });
    check(ok.status === 200, `a signed webhook is accepted: ${ok.status}`);
    const tampered = await fetch(`${BASE}/hooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: body.replace('"1"', '"2"') });
    check(tampered.status === 403, `a tampered webhook is refused: ${tampered.status}`);
  }

  // --- who may see what ---
  step('viewer');
  {
    const { page, ctx, allowed } = await newPage(browser, 'viewer', 1440);
    allowed.push(/\/api\/channels\/(simulator|meta)/);
    await page.goto(`${BASE}/simulator`);
    await page.getByText('The simulator is for the messaging team').waitFor();
    await shot(page, 'blocked-viewer-simulator-1440');
    await page.goto(`${BASE}/settings/connections/meta`);
    await page.waitForTimeout(1200);
    check(await page.getByText('1. Your Meta app').count() === 0, 'a viewer does not see the Meta settings');
    await shot(page, 'blocked-viewer-meta-1440');
    for (const p of ['/api/channels/simulator', '/api/channels/meta/setup', '/api/channels/simulator/thread?supporter=sim_u1']) {
      const r = await ctx.request.get(`${BASE}${p}`);
      check(r.status() === 403, `viewer gets 403 from ${p}`);
    }
    const list = await ctx.request.get(`${BASE}/api/channels`);
    const t = await list.text();
    check(list.status() === 200 && !/@example\.(com|org)|donat|amount/i.test(t), 'the channel list shows a viewer no donor details');
    const act = await post(ctx, '/api/channels/simulator/comment', { supporter: 'sim_u1', post: 'sim_post_townhall', text: 'hi' });
    check(act.status() === 403, 'a viewer cannot act in the simulator');
    await ctx.close();
  }
  {
    const { ctx } = await newPage(browser, 'staff', 1440);
    const r = await ctx.request.get(`${BASE}/api/channels/meta/setup`);
    check(r.status() === 403, 'staff cannot open the Meta settings');
    const s = await ctx.request.get(`${BASE}/api/channels/simulator`);
    check(s.status() === 200, 'staff can use the simulator');
    await ctx.close();
  }
  const anon = await fetch(`${BASE}/api/channels`);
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
console.log(`Channels e2e passed. Screenshots in ${SHOTS}`);
