// One connected story through the whole program, against the real server started with --demo:
//
//   HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server                     (in campaign-hq/, prints one-time sign-in links)
//   HQ_E2E_URL=http://localhost:4300 HQ_E2E_LINK=<owner or admin link> node tests/e2e/story.mjs
//
// A sample supporter (Marcus Lee) comments VOLUNTEER on the simulator's canvass post. The sample "Volunteer sign-up"
// flow answers under the comment and sends the first DM through the real Sender (the simulator channel, so nothing
// leaves this computer). Then the conversation is opened in the Inbox. Fails on console errors and failed requests.
// Screenshots go to tests/e2e/shots/story/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'story');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4300').replace(/\/$/, '');
const LINK = process.env.HQ_E2E_LINK;
const problems = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) problems.push(msg); };

async function main() {
  if (!LINK) throw new Error('Set HQ_E2E_LINK to one of the sign-in links the server printed.');
  await mkdir(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) check(false, `console error: ${m.text()}`); });
  page.on('pageerror', (e) => check(false, `page error: ${e.message}`));
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && r.status() >= 400) check(false, `${r.status()} from ${u.pathname}`); });
  try {
    await page.goto(LINK);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/auth/link/')), page.click('button[type=submit]')]);
    check(true, 'signed in');

    await page.goto(`${BASE}/simulator`, { waitUntil: 'networkidle' });
    await page.getByRole('radio', { name: /Marcus Lee/ }).click();
    const post = page.locator('article.chn-post', { hasText: 'Comment VOLUNTEER' });
    await post.locator('input').fill('VOLUNTEER');
    await post.getByRole('button', { name: 'Post' }).click();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS, '1-simulator.png') });
    const thread = await page.evaluate(async () => (await fetch('/api/channels/simulator/thread?supporter=sim_u3')).json());
    const outs = thread.messages.filter((m) => m.direction === 'out');
    check(outs.length > 0, `the flow sent a DM (${outs.length} message(s): ${outs.map((m) => `"${(m.text || '').slice(0, 40)}" ${m.status}`).join(', ')})`);
    check(thread.comments.some((c) => c.public_reply), 'a public reply went under the comment');
    check(await page.getByText('Amazing, thank you!').first().isVisible().catch(() => false), 'the DM shows in the simulator phone');

    // Meta allows one message after a private reply until the person writes back, so the flow's question waits.
    // Marcus answers in the DM; the flow carries on with its next question.
    await page.getByRole('radio', { name: 'Messages' }).click();
    const box = page.getByRole('textbox', { name: /Message as Marcus/ });
    const say = async (text) => { await box.fill(text); await box.press('Enter'); await page.waitForTimeout(2500); };
    const outsNow = async () => (await page.evaluate(async () => (await fetch('/api/channels/simulator/thread?supporter=sim_u3')).json()))
      .messages.filter((m) => m.direction === 'out' && m.status !== 'blocked' && m.status !== 'failed');
    await say('Hi! Count me in');
    check((await outsNow()).some((m) => /best email/i.test(m.text || '')), 'once Marcus wrote back, the waiting question went out');
    await say('marcus.lee@example.com');
    await page.screenshot({ path: join(SHOTS, '1b-simulator-reply.png') });
    const sent = await outsNow();
    check(sent.some((m) => /ZIP/i.test(m.text || '')), `after his email the flow asked the next question (${sent.map((m) => `"${(m.text || '').slice(0, 30)}"`).join(', ')})`);

    await page.goto(`${BASE}/inbox/${encodeURIComponent(thread.contact_id)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, '2-inbox-conversation.png') });
    const main = await page.locator('main').innerText();
    check(/Marcus Lee/.test(main), 'the Inbox conversation shows Marcus Lee');
    check(/Amazing, thank you!/.test(main), 'the Inbox shows the flow\'s DM');

    // Conversations the automation is handling are under All (Open is what waits for the team).
    await page.goto(`${BASE}/inbox?view=all`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS, '3-inbox.png') });
    check(/Marcus Lee/.test(await page.locator('main').innerText()), 'Marcus Lee is in the Inbox list (All)');
  } finally {
    await browser.close();
  }
  console.log(`\n${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
