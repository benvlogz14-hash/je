// End-to-end check of the AI module: Automations, AI and answers, and Settings, Connections, Claude.
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4320 HQ_DEMO=1 cargo run -p hq-ai --example ai-dev      # in another terminal
//   node tests/e2e/ai.mjs                                            # HQ_E2E_URL overrides the address
//
// The dev server answers Claude calls with a stand-in and adds made-up sample answers, questions and usage. This
// script opens both pages at 1440, 834 and 390 px wide, fails on any console error, failed request or unexpected error
// reply, adds, edits, filters, switches off and deletes an answer, writes an answer for an unanswered question with
// Claude's draft, asks as a supporter (answered and handed off), watches a change made elsewhere arrive live, flips
// the DM replies switch, tests the key, tries a bad key, changes the budget and checks who may see what.
// Screenshots go to tests/e2e/shots/ai/.

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire('/opt/node-tools/node_modules/')('playwright')); }

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'ai');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4320').replace(/\/$/, '');
const stamp = Date.now() % 100000;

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
  const allowed = [/\/api\/home\/bell/, /\/api\/(team\/chat|slack)\/unread$/]; // the bell belongs to Home, which this dev server does not run
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of \d+/.test(m.text())) return;
    fail(`[${role} ${width}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`[${role} ${width}] page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (f && /ERR_ABORTED/.test(f.errorText) && /\/api\/events|\.woff2/.test(r.url())) return;
    fail(`[${role} ${width}] request failed: ${r.url()} ${f ? f.errorText : ''}`);
  });
  page.on('response', (res) => {
    // Other areas' (call time, email, approvals): this dev server does not run them.
    if (res.status() === 404 && ['/api/schedule/calls/now', '/api/mail/account', '/api/team/approvals'].includes(new URL(res.url()).pathname)) return;
    if (res.status() >= 400 && !allowed.some((re) => re.test(res.url()))) fail(`[${role} ${width}] ${res.status()} from ${res.url()}`);
  });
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
    for (const el of document.querySelectorAll('.ai-page *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > w + 1 || r.left < -1) && !el.closest('.hq-table-wrap') && !el.closest('.hq-segmented')) bad.push(`${el.tagName}.${el.className}`.slice(0, 80));
    }
    return { scroll: document.documentElement.scrollWidth > w + 1, bad: bad.slice(0, 5) };
  });
  check(!over.scroll && !over.bad.length, `${label}: something sticks out sideways ${JSON.stringify(over)}`);
}

const post = (ctx, path, data) => ctx.request.post(`${BASE}${path}`, { data, headers: { 'X-HQ-Request': '1' } });

// ---------------------------------------------------------------------------------------------------------------

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  // --- both pages at every width ---
  for (const width of [1440, 834, 390]) {
    step(`pages at ${width}`);
    const { page, ctx } = await newPage(browser, 'owner', width);
    await page.goto(`${BASE}/automations/answers`);
    await page.getByRole('heading', { name: 'AI and answers' }).first().waitFor();
    await page.getByText('How do I get a yard sign?').first().waitFor();
    await page.getByText('Ask as a supporter').first().waitFor();
    await noOverflow(page, `answers at ${width}`);
    await shot(page, `answers-${width}`);
    await page.goto(`${BASE}/settings/connections/ai`);
    await page.getByText('Your Anthropic key').first().waitFor();
    await page.getByText('Spending by day').first().waitFor();
    await page.getByText('Latest calls').first().waitFor();
    await noOverflow(page, `claude card at ${width}`);
    await shot(page, `claude-${width}`);
    await ctx.close();
  }

  // --- answers: add, filter, edit, switch off, delete (staff manages automations) ---
  {
    step('answers crud');
    const { page, ctx } = await newPage(browser, 'staff', 1440);
    await page.goto(`${BASE}/automations/answers`);
    await page.getByText('How do I get a yard sign?').first().waitFor();
    const title = `Can I bring my dog ${stamp} to the rally?`;
    await page.getByRole('button', { name: 'New answer' }).first().click();
    const sheet = page.getByRole('dialog');
    await sheet.getByPlaceholder('Where is the campaign office?').fill(title);
    await sheet.getByPlaceholder('The office at 12 Main Street').fill('Dogs on a leash are welcome at outdoor rallies.');
    await sheet.getByPlaceholder('office, volunteer').fill(`pets${stamp}, events`);
    await sheet.getByRole('button', { name: 'Add answer' }).click();
    await page.getByRole('button', { name: title }).waitFor();
    await shot(page, 'answer-added');

    step('filters');
    await page.getByPlaceholder('Search answers').fill('yard');
    await page.waitForTimeout(600);
    check(await page.getByRole('button', { name: 'How do I get a yard sign?' }).count() === 1, 'search finds the yard sign answer');
    check(await page.getByRole('button', { name: title }).count() === 0, 'search hides other answers');
    await page.getByPlaceholder('Search answers').fill('');
    await page.getByRole('button', { name: new RegExp(`^pets${stamp}`) }).click();
    await page.waitForTimeout(600);
    check(await page.getByRole('button', { name: title }).count() === 1, 'the tag chip shows the new answer');
    check(await page.getByRole('button', { name: 'How do I get a yard sign?' }).count() === 0, 'the tag chip hides the rest');
    await page.getByRole('button', { name: new RegExp(`^pets${stamp}`) }).click();

    step('edit');
    await page.getByRole('button', { name: title }).click();
    await sheet.getByPlaceholder('The office at 12 Main Street').fill('Dogs on a leash are welcome at outdoor rallies. Please bring water.');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Please bring water.').first().waitFor();

    step('switch off');
    await page.getByRole('switch', { name: `Use this answer: ${title}` }).click();
    await page.getByText('Switched off').first().waitFor();
    await page.getByRole('radio', { name: 'Off' }).or(page.getByRole('button', { name: 'Off', exact: true })).first().click();
    await page.waitForTimeout(600);
    check(await page.getByRole('button', { name: title }).count() === 1, 'the Off filter shows the switched-off answer');
    await page.getByRole('radio', { name: 'All' }).or(page.getByRole('button', { name: 'All', exact: true })).first().click();

    step('live update');
    const other = `Is there a sign language interpreter ${stamp}?`;
    const r = await post(ctx, '/api/ai/answers', { title: other, body: 'Yes, at every town hall.', tags: [] });
    check(r.ok(), `adding an answer from elsewhere worked (${r.status()})`);
    await page.getByRole('button', { name: other }).waitFor({ timeout: 5000 });

    step('delete');
    await page.getByRole('button', { name: title }).click();
    await sheet.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').or(page.getByRole('dialog').last()).getByRole('button', { name: 'Delete' }).last().click();
    await page.getByText('Answer deleted').first().waitFor();
    await page.waitForTimeout(500);
    check(await page.getByRole('button', { name: title }).count() === 0, 'the deleted answer is gone');
    await ctx.close();
  }

  // --- a question nobody answered, written with Claude's draft ---
  {
    step('gaps');
    const { page, ctx } = await newPage(browser, 'staff', 1440);
    await page.goto(`${BASE}/automations/answers`);
    await page.getByText('How do I get a yard sign?').first().waitFor();
    await page.getByRole('radio', { name: /Not answered yet/ }).or(page.getByRole('button', { name: /Not answered yet/ })).first().click();
    // A fresh made-up question from the dev server, so every run has one to answer.
    await ctx.request.post(`${BASE}/dev-ai/sample-question`);
    await page.locator('.ai-gap').first().waitFor({ timeout: 8000 });
    await shot(page, 'gaps-1440');
    const row = page.locator('.ai-gap').first();
    const question = (await row.locator('.ai-gap__q').textContent()).trim();
    await row.getByRole('button', { name: 'Write an answer' }).click();
    const sheet = page.getByRole('dialog');
    check(await sheet.getByPlaceholder('Where is the campaign office?').inputValue() === question, 'the question is filled in');
    await sheet.getByRole('button', { name: /Have Claude draft it/ }).click();
    await page.waitForFunction(() => {
      const t = document.querySelector('[role="dialog"] textarea');
      return t && t.value.length > 10;
    });
    await shot(page, 'gap-draft');
    await sheet.getByRole('button', { name: 'Add answer' }).click();
    await page.getByText('Answer added').first().waitFor();
    await page.waitForTimeout(800);
    check(await page.locator('.ai-gap__q', { hasText: question }).count() === 0, 'the answered question leaves the waiting list');
    await ctx.close();
  }

  // --- ask as a supporter, the DM switch and the summary (owner) ---
  {
    step('ask');
    const { page, ctx } = await newPage(browser, 'owner', 1440);
    await page.goto(`${BASE}/automations/answers`);
    await page.getByText('How do I get a yard sign?').first().waitFor();
    const box = page.getByPlaceholder('When is the office open?');
    await box.fill('Can I get a yard sign for my lawn?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.getByText('Answered from approved answers').first().waitFor();
    check(await page.locator('.ai-chat').getByText(/Yard signs are free/).count() > 0, 'the reply uses the approved answer');
    check(await page.locator('.ai-used').getByRole('button', { name: 'How do I get a yard sign?' }).count() === 1, 'the answer used is listed');
    await shot(page, 'ask-answered');
    await box.fill('What does Jane think about zoning reform?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.getByText('Handed to the team').first().waitFor();
    await shot(page, 'ask-handoff');

    step('dm switch');
    await page.getByRole('switch', { name: /Reply to DMs/ }).click();
    await page.getByRole('button', { name: 'Switch on' }).click();
    await page.getByText('The assistant is answering DMs').first().waitFor();
    await page.getByRole('switch', { name: /Reply to DMs/ }).click();
    await page.getByText('The assistant is not answering DMs').first().waitFor();

    step('summary');
    await page.getByRole('button', { name: /Write it again|Write it now/ }).click();
    await page.getByText('Summary written').first().waitFor();
    await ctx.close();
  }

  // --- the Claude card (owner) ---
  {
    step('claude card');
    const { page, ctx, allowed } = await newPage(browser, 'owner', 1440);
    await page.goto(`${BASE}/settings/connections/ai`);
    await page.getByText('Your Anthropic key').first().waitFor();
    await page.getByRole('button', { name: 'Test the connection' }).click();
    await page.getByText(/Claude answered/).first().waitFor();

    step('bad key');
    allowed.push(/\/api\/ai\/key/);
    await page.getByRole('button', { name: 'Use a different key' }).click();
    await page.getByPlaceholder('sk-ant-...').fill('sk-ant-bad-000000000000000000000');
    await page.getByRole('button', { name: 'Save and test' }).click();
    await page.getByText(/did not accept the key/i).first().waitFor();
    check(await page.locator('.hq-callout, [role="alert"]').count() > 0, 'a bad key shows why');
    const kept = await (await ctx.request.get(`${BASE}/api/ai/settings`)).json();
    check(kept.has_key && kept.last_test && kept.last_test.ok === true, 'a refused key leaves the saved key and its last check alone');
    await shot(page, 'bad-key');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText('ends in 0042').first().waitFor();

    step('budget');
    const before = await (await ctx.request.get(`${BASE}/api/ai/settings`)).json();
    const limit = before.dm_daily_limit === 20 ? 21 : 20;
    await page.getByLabel(/Replies a day to one person/).or(page.locator('input[type="number"]')).first().fill(String(limit));
    await page.getByRole('button', { name: 'Save budget' }).click();
    await page.getByText('Budget saved').first().waitFor();
    const s = await (await ctx.request.get(`${BASE}/api/ai/settings`)).json();
    check(s.dm_daily_limit === limit, 'the daily limit was saved');
    check(!JSON.stringify(s).includes('sk-ant-dev'), 'the key never comes back from the server');

    step('usage range');
    await page.getByRole('radio', { name: '7 days' }).or(page.getByRole('button', { name: '7 days' })).first().click();
    await page.waitForTimeout(600);
    await shot(page, 'usage-7');
    await ctx.close();
  }

  // --- who may see what ---
  step('permissions');
  for (const role of ['viewer']) {
    const { page, ctx, allowed } = await newPage(browser, role, 1440);
    allowed.push(/\/api\/ai\//);
    for (const p of ['answers', 'gaps', 'settings', 'usage', 'summary']) {
      const r = await page.request.get(`${BASE}/api/ai/${p}`);
      check(r.status() === 403, `${role} gets 403 from /api/ai/${p} (got ${r.status()})`);
      check(!/Main Street|raised|\$/.test(await r.text()), `${role} sees nothing from ${p}`);
    }
    const a = await post(ctx, '/api/ai/ask', { question: 'Where is the office?' });
    check(a.status() === 403, `${role} cannot ask`);
    await page.goto(`${BASE}/automations/answers`);
    await page.waitForTimeout(1500);
    check(await page.getByText('How do I get a yard sign?').count() === 0, `${role} does not see the answers`);
    await shot(page, `blocked-${role}`);
    await ctx.close();
  }
  for (const role of ['candidate', 'staff']) {
    const { page, ctx, allowed } = await newPage(browser, role, 1440);
    allowed.push(/\/api\/ai\/(settings|usage|key)/);
    const r = await page.request.get(`${BASE}/api/ai/settings`);
    check(r.status() === 403, `${role} cannot open the Claude settings`);
    const k = await ctx.request.put(`${BASE}/api/ai/key`, { data: { key: 'sk-ant-x-0000000000000000000' }, headers: { 'X-HQ-Request': '1' } });
    check(k.status() === 403, `${role} cannot change the key`);
    await page.goto(`${BASE}/settings/connections/ai`);
    await page.waitForTimeout(1500);
    check(await page.getByText('Spending by day').count() === 0, `${role} does not see the Claude card`);
    await ctx.close();
  }
  const anon = await fetch(`${BASE}/api/ai/status`);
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
console.log(`AI e2e passed. Screenshots in ${SHOTS}`);
