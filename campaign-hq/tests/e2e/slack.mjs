// End-to-end check for Slack, against the full server with the sample campaign and the local stand-in Slack
// (all.mjs starts one):
//
//   HQ_PORT=4841 HQ_CONNECTIONS_STANDIN=1 HQ_SLACK_STANDIN_PORT=4899 $CARGO_TARGET_DIR/release/campaign-hq --dev --demo
//   HQ_E2E_URL=http://localhost:4841 node tests/e2e/slack.mjs
//
// With the sample data: the two made-up channels are rooms in Team chat, the candidate (simple view) writes in one
// as practice, at 1366 and 390 px. Then the sample data is switched off and the owner connects with stand-in keys
// (swapped keys first), shows a channel, turns a post on, reads and writes messages both ways and disconnects.
// Screenshots go to tests/e2e/shots/slack/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'slack');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4841').replace(/\/$/, '');
const SLACK = `http://127.0.0.1:${process.env.HQ_SLACK_STANDIN_PORT || '4899'}`;
const PAGE = '/settings/connections/slack';

const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
let browser;

function watch(page, who) {
  page.on('console', (m) => {
    if (m.type() !== 'error' || /Failed to load resource/.test(m.text())) return;
    fail(`console error on ${page.url()} (${who}): ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${who}): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400 && u.pathname.startsWith('/api/') && !page.__expect4xx) fail(`HTTP ${r.status()} for ${r.request().method()} ${u.pathname} (${who})`);
  });
}
const settle = async (page, ms = 600) => { await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {}); await page.waitForTimeout(ms); };

async function open(role, width, path) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 768 } });
  const page = await ctx.newPage();
  watch(page, `${role} ${width}px`);
  await page.goto(`${BASE}/dev/login?as=${role}&next=${encodeURIComponent(path)}`);
  await settle(page);
  if (!page.url().includes(path)) { await page.goto(`${BASE}${path}`); await settle(page); }
  return page;
}
const go = async (page, path) => { await page.goto(`${BASE}${path}`); await settle(page); };

async function waitText(page, text, msg, timeout = 15000, where = 'main') {
  const until = Date.now() + timeout;
  let seen = '';
  while (Date.now() < until) {
    seen = await page.locator(where).first().innerText().catch(() => '');
    if (seen.includes(text)) { ok(msg); return true; }
    await page.waitForTimeout(250);
  }
  fail(`${msg} (no "${text}"; saw: ${seen.replace(/\s+/g, ' ').slice(0, 300)})`);
  return false;
}
async function noSideways(page, what) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  check(w[0] <= w[1] + 1, `${what}: no sideways scroll (${w[0]} <= ${w[1]})`);
}
const shot = async (page, name) => { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const composer = (page) => page.locator('main textarea').last();
async function write(page, words) { await composer(page).fill(words); await composer(page).press('Enter'); await settle(page); }

async function main() {
  browser = await chromium.launch();
  try {
    console.log('the sample campaign');
    for (const [role, width] of [['candidate', 1366], ['candidate', 390], ['owner', 1366], ['owner', 390]]) {
      const page = await open(role, width, '/team?room=slack:C5AMP1EFIELD');
      await waitText(page, '# field-team', `${role} ${width}: the Slack channel is a room`);
      await waitText(page, 'Sample', `${role} ${width}: labelled Sample`);
      await noSideways(page, `${role} ${width} chat`);
      await shot(page, `${role}-chat-${width}`);
      if (width === 1366 && role === 'candidate') {
        await write(page, 'Practice: see you Saturday');
        await waitText(page, 'Practice: see you Saturday', 'writing works as practice');
        await shot(page, `${role}-practice-${width}`);
      }
      await page.context().close();
    }

    console.log('connecting');
    const page = await open('owner', 1366, PAGE);
    await waitText(page, 'sample campaign', 'the screen says it is the sample');
    await shot(page, 'owner-setup-sample-1366');
    await page.evaluate(() => fetch('/api/team/data/sample', { method: 'POST', headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json' }, body: '{"on":false}' }));
    await go(page, `/dev/login?as=owner&next=${PAGE}`);
    await waitText(page, 'Make the Slack app', 'three steps to connect');
    const link = await page.getByRole('link', { name: 'Make the Slack app' }).getAttribute('href');
    check(link.startsWith('https://api.slack.com/apps?new_app=1&manifest_json='), 'the button opens Slack with the app filled in');
    await shot(page, 'owner-setup-1366');
    const boxes = page.locator('main input[type="password"]');
    await boxes.nth(0).fill('xapp-e2e-k3y4app');
    await boxes.nth(1).fill('xoxb-e2e-k3y4bot');
    page.__expect4xx = true;
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await waitText(page, 'Swap them', 'swapped keys are explained');
    page.__expect4xx = false;
    await boxes.nth(0).fill('xoxb-e2e-k3y4bot');
    await boxes.nth(1).fill('xapp-e2e-k3y4app');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await waitText(page, 'saved, ends in 4bot', 'connected, only the last four shown');
    check(!(await page.content()).includes('k3y'), 'the keys are nowhere on the page');
    await waitText(page, 'Live', 'the live connection is up');
    await page.getByLabel('Who sees field-team').selectOption('team');
    await settle(page, 1200);
    await page.getByLabel('Post in this channel').selectOption({ label: '# field-team' });
    await settle(page);
    await page.getByRole('switch', { name: /A big gift comes in/ }).click();
    await settle(page);
    check((await page.getByRole('switch', { name: /A big gift comes in/ }).getAttribute('aria-checked')) === 'true', 'a post can be switched on');
    await noSideways(page, 'setup 1366');
    await page.screenshot({ path: join(SHOTS, 'owner-connected-1366.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await noSideways(page, 'setup 390');
    await page.screenshot({ path: join(SHOTS, 'owner-connected-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });

    console.log('messages');
    await go(page, '/team?room=slack:C0FIELD');
    await waitText(page, '# field-team', 'the real channel is a room');
    const say = (body) => fetch(`${SLACK}/_test/e2e/say`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await say({ channel: 'C0FIELD', user: 'U0SAM', text: '*Signs* are in &lt;img src=x&gt; :tada: <https://example.test/list|the list>' });
    await waitText(page, 'Signs are in <img src=x>', 'a Slack message arrives live, as text');
    check(await page.locator('main img[src="x"]').count() === 0, 'and never as a page element');
    await write(page, 'Thank you, on my way');
    await page.waitForTimeout(1000);
    const n = await page.locator('main .team-msg__text', { hasText: 'Thank you, on my way' }).count();
    check(n === 1, `what is written here shows once (${n})`);
    await noSideways(page, 'chat 1366');
    await shot(page, 'owner-live-1366');

    console.log('a send that fails');
    const refuse = (body) => fetch(`${SLACK}/_test/e2e/refuse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await refuse({ method: 'chat.postMessage', error: 'is_archived' });
    await write(page, 'This one will not go');
    await waitText(page, 'Not sent to Slack', 'a failed send is kept and says why');
    await refuse({});
    await page.getByRole('button', { name: 'Try again' }).click();
    await settle(page);
    check(await page.getByRole('button', { name: 'Try again' }).count() === 0, 'Try again sends it');

    console.log('the floating chat box');
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, '/');
    await page.setViewportSize({ width: 1366, height: 768 });
    await settle(page);
    await page.locator('.hq-topbar__chat').first().click();
    await page.locator('.team-dock-drawer .team-dock__room, .team-dock__room').last().click();
    await page.getByRole('menuitem', { name: /field-team \(Slack\)/ }).or(page.getByRole('menuitemcheckbox', { name: /field-team \(Slack\)/ })).or(page.getByRole('menuitemradio', { name: /field-team \(Slack\)/ })).first().click();
    await settle(page);
    await waitText(page, 'Thank you, on my way', 'the Slack channel opens in the chat box', 10000, '.team-dock >> nth=-1');
    await shot(page, 'owner-dock-1366');

    console.log('disconnect');
    await go(page, PAGE);
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.locator('[role="alertdialog"], [role="dialog"]').last().getByRole('button', { name: 'Disconnect' }).click();
    await waitText(page, 'Connect your Slack', 'disconnected');
  } finally {
    await browser.close();
  }
  if (failures.length) { console.log(`\n${failures.length} failure(s)`); process.exit(1); }
  console.log('\nall slack checks passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
