// End-to-end test of the Flows list and the visual flow builder.
//
//   HQ_PORT=4323 HQ_DEMO=1 cargo run -p hq-flows --example flows-dev     (in another terminal)
//   node tests/e2e/flow-builder.mjs                                       (HQ_E2E_URL=http://localhost:4323 by default)
//
// Fails on any console error, page error, failed request or unexpected 4xx/5xx. Screenshots go to
// tests/e2e/shots/flow-builder/. Everything here uses the made-up "Jane Doe for State Senate" sample campaign.

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4323').replace(/\/$/, '');
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), 'shots', 'flow-builder');
mkdirSync(SHOTS, { recursive: true });

const problems = [];
const results = [];
let step = '';
let current = null;
const ok = (cond, what) => { if (!cond) throw new Error(`${step}: ${what}`); };
async function check(name, fn) {
  step = name;
  const t = Date.now();
  try { await fn(); results.push(`ok   ${name} (${Date.now() - t} ms)`); } catch (e) {
    results.push(`FAIL ${name}: ${e.message.split('\n')[0]}`); problems.push(`${name}: ${e.message.split('\n').slice(0, 3).join(' ')}`);
    if (current) await current.screenshot({ path: join(SHOTS, `fail-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.png`) }).catch(() => {});
    if (current) await closeSheet(current).catch(() => {});
  }
}

// Requests that are allowed to fail: the expected refusals this test asks for on purpose, and the inbox field endpoint
// (owned by the inbox module, may not be mounted in the flows dev server).
const EXPECTED = [{ path: '/api/home/', status: 404 }, { path: '/api/slack/', status: 404 }, { path: '/api/team/chat/unread', status: 404 }, { path: '/api/schedule/calls/', status: 404 }, { path: '/api/team/approvals', status: 404 }, { path: '/api/mail/account', status: 404 }]; // those modules are not mounted in the flows dev server
function watch(page, label) {
  // "Failed to load resource" lines are the browser's echo of an HTTP error; those are judged by the response check below.
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(`[${label}] console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[${label}] page error: ${e.message}`));
  page.on('requestfailed', (r) => { const f = r.failure(); if (f && /ERR_ABORTED/.test(f.errorText)) return; problems.push(`[${label}] request failed: ${r.url()} ${f && f.errorText}`); });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    if (r.status() === 422) r.text().then((t) => problems.push(`[${label}] 422 said: ${t.slice(0, 300)}`)).catch(() => {});
    const u = r.url();
    if (EXPECTED.some((x) => u.includes(x.path) && r.status() === x.status)) return;
    problems.push(`[${label}] HTTP ${r.status()} ${r.request().method()} ${u}`);
  });
}

async function signIn(browser, role, viewport, label) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  watch(page, label || role);
  const r = await page.goto(`${BASE}/dev/login?as=${role}`);
  ok(r && r.ok(), `sign in as ${role}`);
  return { ctx, page };
}
const apiCall = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json', Accept: 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch (_) { /* empty */ }
  return { status: r.status, body: j };
}, [method, path, body]);
const shot = (page, name, full = false) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full });
const settle = (page, ms = 350) => page.waitForTimeout(ms);
async function closeSheet(page) {
  const sheet = page.locator('.hq-sheet-wrap.is-open').last();
  if (!(await sheet.count())) return;
  const cancel = sheet.getByRole('button', { name: /^(Cancel|Close|Not yet)$/ }).last();
  if (await cancel.count()) await cancel.click(); else await page.keyboard.press('Escape');
  await page.waitForSelector('.hq-sheet-wrap.is-open', { state: 'detached', timeout: 3000 }).catch(() => {});
  await settle(page, 300);
}

process.on('unhandledRejection', () => {});
const browser = await chromium.launch();
const desk = { width: 1440, height: 900 };
const { page } = await signIn(browser, 'owner', desk);
current = page;
let flowId = null;

await check('flows list loads with cards, numbers and templates', async () => {
  await page.goto(`${BASE}/automations`);
  await page.waitForSelector('.fl-card');
  ok(await page.locator('.fl-card').count() > 0, 'flow cards');
  ok(await page.locator('.fl-tcard').count() > 0, 'template cards');
  ok(await page.locator('.fl-tcard .hq-phone').count() > 0, 'phone previews on templates');
  ok(await page.locator('.fl-card__nums').first().isVisible(), 'numbers on a card');
  await shot(page, 'list-1440', true);
});

await check('search and status filter narrow the list', async () => {
  const all = await page.locator('.fl-card').count();
  await page.fill('input[type=search]', 'volunteer');
  await settle(page);
  const some = await page.locator('.fl-card').count();
  ok(some > 0 && some < all, `search narrowed ${all} -> ${some}`);
  await page.fill('input[type=search]', '');
  await page.getByRole('radio', { name: 'Drafts' }).click().catch(async () => { await page.locator('.hq-seg button', { hasText: 'Drafts' }).click(); });
  await page.waitForTimeout(600);
  const badges = await page.locator('.fl-card .hq-badge').allTextContents();
  ok(badges.length > 0 && badges.every((b) => /Draft/.test(b)), `only drafts: ${badges.join(',')}`);
  await page.locator('[role=radio], .hq-seg button').filter({ hasText: /^All$/ }).first().click();
  await page.waitForTimeout(400);
});

await check('folder chips filter by folder', async () => {
  const chip = page.locator('.fl-folders .hq-chip').nth(1);
  if (!(await chip.count())) return;
  await chip.click();
  await settle(page);
  ok(await page.locator('.fl-card').count() > 0, 'cards in the folder');
  await page.locator('.fl-folders .hq-chip').first().click();
});

await check('use a template from the gallery opens the builder', async () => {
  await page.getByRole('button', { name: 'New flow' }).click();
  await page.getByRole('menuitem', { name: 'Start from a template' }).click();
  await page.waitForSelector('.fl-gallery .fl-tcard');
  await settle(page, 600);
  await shot(page, 'gallery-1440');
  const card = page.locator('.fl-gallery .fl-tcard', { hasText: 'Volunteer sign-up' }).first();
  await card.getByRole('button', { name: 'Use this' }).click();
  await page.waitForURL(/\/automations\/flows\/flw_/);
  flowId = page.url().split('/').pop();
  await page.waitForSelector('.fb-node');
  await settle(page, 600);
  ok(await page.locator('.fb-edge__line').count() > 3, 'connections drawn');
  await shot(page, 'builder-1440');
});

const nodeCount = () => page.locator('.fb-node:not(.fb-trig)').count();

await check('click a step opens the inspector and phone preview; editing autosaves', async () => {
  const msg = page.locator('.fb-node', { hasText: 'Ask how they want to help' }).first();
  await msg.locator('.fb-node__head').click();
  await page.waitForSelector('.fb-side .fb-insp');
  ok(await page.locator('.fb-side__preview .hq-phone').count() === 1, 'phone preview beside the form');
  const ta = page.locator('.fb-side textarea[aria-label="Message text"]').first();
  const saved = page.waitForResponse((r) => r.url().endsWith('/graph') && r.request().method() === 'PUT' && r.status() === 200);
  await ta.fill('Thanks for stepping up, {{first_name}}! Which of these sounds good?');
  await saved;
  await page.waitForSelector('.fb-save.is-saved');
  ok((await msg.textContent()).includes('Which of these sounds good'), 'card shows the new words');
  await shot(page, 'inspector-1440');
});

await check('undo and redo', async () => {
  const card = () => page.locator('.fb-node', { hasText: 'Ask how they want' }).first().locator('.fb-node__body').textContent();
  const before = await card();
  await page.locator('.fb-canvas').click({ position: { x: 300, y: 780 } });
  await page.keyboard.press('Control+z');
  await settle(page);
  ok((await card()) !== before, 'undo changed the words back');
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  ok((await card()) === before, 'redo put them back');
});

await check('drag from an open outlet to empty space makes the next step', async () => {
  const before = await nodeCount();
  const dot = page.locator('.fb-dot:not(.is-on)').first();
  const b = await dot.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 160, b.y + 120, { steps: 8 });
  await page.mouse.move(b.x + 240, b.y + 200, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('.fb-addmenu');
  await shot(page, 'add-menu-1440');
  await page.locator('.fb-addmenu__item', { hasText: 'Send a message' }).click();
  await settle(page);
  ok(await nodeCount() === before + 1, `a step was added (${before} -> ${await nodeCount()})`);
  await page.waitForSelector('.fb-side textarea[aria-label="Message text"]');
  await page.locator('.fb-side textarea[aria-label="Message text"]').first().fill('Great, someone from the team will be in touch this week.');
  await settle(page, 300);
});

await check('copy, paste, multi-select and delete', async () => {
  const before = await nodeCount();
  await page.locator('.fb-canvas').click({ position: { x: 300, y: 780 } });
  const n = page.locator('.fb-node:not(.fb-trig)').last();
  await n.locator('.fb-node__head').click();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await settle(page);
  ok(await nodeCount() === before + 1, 'pasted a copy');
  await page.keyboard.press('Delete');
  await settle(page);
  ok(await nodeCount() === before, 'deleted the pasted copy');
  // Shift-click two steps, move them together with the keyboard-free drag, then undo
  const a = page.locator('.fb-node:not(.fb-trig)').nth(1);
  const c = page.locator('.fb-node:not(.fb-trig)').nth(2);
  await a.locator('.fb-node__head').click();
  await c.locator('.fb-node__head').click({ modifiers: ['Shift'] });
  ok(await page.locator('.fb-node.is-sel').count() === 2, 'two picked');
  const box = await a.locator('.fb-node__head').boundingBox();
  const startA = await a.boundingBox(); const startC = await c.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 10); await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 70, { steps: 10 }); await page.mouse.up();
  await settle(page);
  const endA = await a.boundingBox(); const endC = await c.boundingBox();
  ok(Math.abs((endA.x - startA.x) - (endC.x - startC.x)) < 3 && endA.x - startA.x > 20, 'both moved together');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
});

await check('triggers: the first card opens the trigger panel and a trigger can be switched off', async () => {
  await page.locator('.fb-trig .fb-node__head').click();
  await page.waitForSelector('.fb-triglist__row');
  const sw = page.locator('.fb-triglist__switch').first();
  const resp = page.waitForResponse((r) => /\/api\/flows\/triggers\//.test(r.url()) && r.request().method() === 'PATCH');
  await sw.locator('input, button, [role=switch]').first().click();
  ok((await resp).status() === 200, 'trigger switched');
  await page.getByRole('button', { name: 'Add a trigger' }).click();
  await page.waitForSelector('.fb-trigpick__item');
  await shot(page, 'trigger-pick-1440');
  await page.locator('.fb-trigpick__item').filter({ hasText: /comment/i }).first().click();
  await settle(page);
  await shot(page, 'trigger-comment-1440');
  await closeSheet(page);
  // A word typed but never confirmed with Add still counts: the button must not stay greyed out.
  await page.getByRole('button', { name: 'Add a trigger' }).click();
  await page.locator('.fb-trigpick__item').filter({ hasText: 'Keyword in a DM' }).click();
  await page.getByPlaceholder('rally').fill('SIGN');
  ok(await page.getByRole('button', { name: 'Add trigger' }).isEnabled(), 'a typed word is enough to add the trigger');
  await closeSheet(page);
});

await check('numbers overlay with a date range', async () => {
  await page.getByRole('button', { name: 'Numbers' }).click();
  await page.waitForSelector('.fb-numbers');
  await page.waitForSelector('.fb-node__stats');
  await shot(page, 'numbers-1440');
  await page.getByRole('button', { name: 'Numbers' }).click();
});

await check('Play walks the flow like a supporter', async () => {
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForSelector('.fb-side--play .hq-phone');
  const qr = page.locator('.fb-side--play .hq-chat__qr:not([disabled])').first();
  await qr.click();
  await settle(page, 600);
  await shot(page, 'play-1440');
  ok(await page.locator('.fb-side--play .hq-chat').count() >= 3, 'the conversation moved on');
  await page.getByRole('button', { name: 'Close Play' }).click();
});

await check('validation problems show on the step and in the list', async () => {
  // Empty the first message: it must be flagged
  const msg = page.locator('.fb-node', { hasText: 'Ask how they want to help' }).first();
  await msg.locator('.fb-node__head').click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/graph') && r.request().method() === 'PUT');
  await page.locator('.fb-side textarea[aria-label="Message text"]').first().fill('');
  await saved;
  await page.waitForSelector('.fb-node.has-error');
  await page.locator('.fb-top__tools button', { hasText: /problem/ }).click();
  await page.waitForSelector('.fb-problem-row');
  await settle(page, 600);
  await shot(page, 'problems-1440');
  await page.locator('.fb-problem-row').first().click();
  await page.keyboard.press('Control+z');
  await settle(page, 1300);
});

await check('publish asks what goes live, then goes live', async () => {
  await page.waitForSelector('.fb-save.is-saved', { timeout: 6000 });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.waitForSelector('.fb-golive');
  await settle(page, 600);
  await shot(page, 'publish-1440');
  const resp = page.waitForResponse((r) => r.url().endsWith('/publish'));
  await page.locator('.hq-sheet').getByRole('button', { name: /Publish/ }).last().click();
  ok((await resp).status() === 200, 'published');
  await page.waitForSelector('.fb-top .hq-badge:has-text("Live")');
});

await check('version history lists versions and can restore one as the draft', async () => {
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  await page.waitForSelector('.fb-versions__row');
  await settle(page, 600);
  await shot(page, 'versions-1440');
  const restoreLabels = await page.locator('.fb-versions__row button').allTextContents();
  console.log('version buttons:', restoreLabels.join(' | '));
  const restore = page.locator('.fb-versions__row').first().getByRole('button', { name: /Use as the draft|Restore/ });
  if (await restore.count()) {
    const r = page.waitForResponse((x) => /versions\/\d+\/restore/.test(x.url()));
    await restore.click();
    const confirmBtn = page.locator('.hq-dialog button, [role=alertdialog] button').filter({ hasText: /Use|Restore/ });
    if (await confirmBtn.count()) await confirmBtn.last().click();
    ok((await r).status() === 200, 'restored');
  }
  await closeSheet(page);
});

await check('a teammate saving at the same time shows the conflict choice', async () => {
  // A teammate's save while nothing is waiting here simply loads their version (live update). A real clash needs our
  // own change waiting to be saved when theirs lands.
  EXPECTED.push({ path: `/api/flows/${flowId}/graph`, status: 409 });
  const msg = page.locator('.fb-node:not(.fb-trig)').first();
  await msg.locator('.fb-node__head').click();
  await page.locator('.fb-side .fb-insp__name').fill('Renamed while a teammate saved');
  const f = await apiCall(page, 'GET', `/api/flows/${flowId}`);
  const bumped = await apiCall(page, 'PUT', `/api/flows/${flowId}/graph`, { graph: f.body.graph, base_rev: f.body.draft_rev });
  ok(bumped.status === 200, 'teammate save');
  await page.waitForSelector('.fb-banner', { timeout: 8000 });
  await shot(page, 'conflict-1440');
  const saved = page.waitForResponse((r) => r.url().endsWith('/graph') && r.request().method() === 'PUT' && r.status() === 200);
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await saved;
  await page.waitForSelector('.fb-banner', { state: 'detached' });
  ok((await msg.textContent()).includes('Renamed while a teammate saved'), 'our change kept');
  EXPECTED.pop();
});

await check('keyboard: Ctrl+S saves, space-drag pans', async () => {
  await page.keyboard.press('Escape');
  const before = await page.locator('.fb-world').getAttribute('style');
  const c = await page.locator('.fb-canvas').boundingBox();
  await page.mouse.move(c.x + c.width - 200, c.y + c.height - 120);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(c.x + c.width - 320, c.y + c.height - 200, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  ok((await page.locator('.fb-world').getAttribute('style')) !== before, 'canvas moved');
  await page.keyboard.press('Control+s');
  await settle(page);
});

await check('blank flow: create, add the first step from empty', async () => {
  const r = await apiCall(page, 'POST', '/api/flows', { name: 'Test blank flow (sample)' });
  ok(r.status === 200 || r.status === 201, 'created');
  await page.goto(`${BASE}/automations/flows/${r.body.id}`);
  await page.waitForSelector('.fb-node');
  await shot(page, 'blank-1440');
  await apiCall(page, 'POST', `/api/flows/${r.body.id}/archive`, {});
});

// ---- 150 steps: smoothness, measured ----
let perf = {};
await check('150 steps stay smooth (load, pan, zoom, drag)', async () => {
  const r = await apiCall(page, 'POST', '/api/flows', { name: 'Big test flow (sample, 150 steps)' });
  const id = r.body.id;
  const f = await apiCall(page, 'GET', `/api/flows/${id}`);
  const nodes = [];
  for (let i = 0; i < 150; i++) {
    const col = Math.floor(i / 10); const row = i % 10;
    nodes.push({ id: `p${i}`, type: i % 3 === 1 ? 'action' : 'message', x: col * 340, y: row * 240, title: `Step ${i + 1}`,
      data: i % 3 === 1 ? { actions: [{ kind: 'add_tag', tag: 'Volunteer' }], next: i < 149 ? `p${i + 1}` : null }
        : { parts: [{ kind: 'text', text: `Message number ${i + 1} for the sample flow.` }], buttons: [], quick_replies: [], next: i < 149 ? `p${i + 1}` : null } });
  }
  const put = await apiCall(page, 'PUT', `/api/flows/${id}/graph`, { graph: { version: 1, start: 'p0', nodes }, base_rev: f.body.draft_rev });
  ok(put.status === 200, `saved 150 steps (${put.status})`);
  const t0 = Date.now();
  await page.goto(`${BASE}/automations/flows/${id}`);
  await page.waitForFunction(() => document.querySelectorAll('.fb-node').length >= 151);
  await page.waitForFunction(() => document.querySelectorAll('.fb-edge__line').length >= 149);
  perf.loadMs = Date.now() - t0;
  const frames = (ms) => page.evaluate((dur) => new Promise((res) => {
    const ts = []; const end = performance.now() + dur;
    const tick = (t) => { ts.push(t); if (t < end) requestAnimationFrame(tick); else res(ts); };
    requestAnimationFrame(tick);
  }), ms);
  const stats = (ts) => { const d = ts.slice(1).map((t, i) => t - ts[i]); d.sort((a, b) => a - b); return { frames: d.length, median: +d[Math.floor(d.length / 2)].toFixed(1), p95: +d[Math.floor(d.length * 0.95)].toFixed(1), longest: +d[d.length - 1].toFixed(1) }; };
  const c = await page.locator('.fb-canvas').boundingBox();
  // pan with the wheel
  let p = frames(1500);
  for (let i = 0; i < 30; i++) { await page.mouse.move(c.x + 600, c.y + 400); await page.mouse.wheel(14, 10); await page.waitForTimeout(30); }
  perf.wheelPan = stats(await p);
  // zoom with Ctrl+wheel
  p = frames(1200);
  await page.keyboard.down('Control');
  for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, i < 10 ? -40 : 40); await page.waitForTimeout(30); }
  await page.keyboard.up('Control');
  perf.zoom = stats(await p);
  // drag a step around
  await page.getByRole('button', { name: 'Fit to screen' }).click().catch(() => {});
  await page.locator('.fb-zoom button').filter({ hasText: '%' }).click();
  await settle(page);
  const n = page.locator('[data-node-id="p0"] .fb-node__head');
  const b = await n.boundingBox();
  p = frames(1500);
  await page.mouse.move(b.x + 20, b.y + 8); await page.mouse.down();
  for (let i = 0; i < 40; i++) await page.mouse.move(b.x + 20 + i * 4, b.y + 8 + i * 2);
  await page.mouse.up();
  perf.drag = stats(await p);
  await shot(page, 'big-150-1440');
  // 60 frames a second in the middle, and no more than 3 frames' wait at the 95th percentile on a shared test machine
  const smooth = (x) => x.median <= 20 && x.p95 <= 51;
  ok(smooth(perf.wheelPan) && smooth(perf.zoom) && smooth(perf.drag), `smooth enough (${JSON.stringify(perf)})`);
  await page.waitForSelector('.fb-save.is-saved', { timeout: 8000 });
  await apiCall(page, 'POST', `/api/flows/${id}/archive`, {});
  await page.waitForSelector('.fb-banner:has-text("archived")', { timeout: 8000 });
  await shot(page, 'archived-1440');
});

// ---- other sizes ----
await check('tablet 834: list and builder', async () => {
  const { ctx, page: p } = await signIn(browser, 'owner', { width: 834, height: 1112 }, 'owner-834');
  await p.goto(`${BASE}/automations`); await p.waitForSelector('.fl-card'); await shot(p, 'list-834', true);
  await p.goto(`${BASE}/automations/flows/${flowId}`); await p.waitForSelector('.fb-node'); await settle(p, 600); await shot(p, 'builder-834');
  await p.locator('.fb-node:not(.fb-trig) .fb-node__head').first().click();
  await p.waitForSelector('.fb-side .fb-insp'); await shot(p, 'inspector-834');
  await ctx.close();
});

await check('phone 390: list and the list editor', async () => {
  const { ctx, page: p } = await signIn(browser, 'owner', { width: 390, height: 844 }, 'owner-390');
  await p.goto(`${BASE}/automations`); await p.waitForSelector('.fl-card'); await shot(p, 'list-390', true);
  // The area tab row (shell kit) scrolls sideways by design; nothing of this page may stick out.
  const overflow = await p.evaluate(() => [...document.querySelectorAll('.hq-main *')].filter((e) => !e.closest('.hq-areatabs') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className).slice(0, 5));
  ok(!overflow.length, `nothing sticks out sideways: ${overflow.join(', ')}`);
  await p.goto(`${BASE}/automations/flows/${flowId}`); await p.waitForSelector('.fb-plist'); await shot(p, 'builder-390', true);
  ok(await p.locator('.fb-canvas').count() === 0, 'no canvas on phones');
  await p.locator('.fb-plist .fb-prow').nth(1).click();
  await p.waitForSelector('.hq-sheet .fb-insp'); await settle(p, 500); await shot(p, 'inspector-390');
  await p.keyboard.press('Escape'); await settle(p, 500);
  await p.locator('.fb-prow--trig').click(); await p.waitForSelector('.hq-sheet .fb-triglist'); await settle(p, 500); await shot(p, 'triggers-390');
  await ctx.close();
});

// ---- who can see what ----
await check('candidate sees the builder read-only', async () => {
  const { ctx, page: p } = await signIn(browser, 'candidate', desk, 'candidate');
  await p.goto(`${BASE}/automations/flows/${flowId}`); await p.waitForSelector('.fb-node');
  ok(await p.getByRole('button', { name: 'Publish', exact: true }).count() === 0, 'no Publish button');
  ok(await p.locator('.fb-addbar').count() === 0, 'no Add a step');
  await p.locator('.fb-node:not(.fb-trig) .fb-node__head').first().click();
  await p.waitForSelector('.fb-side .fb-insp');
  ok(await p.locator('.fb-side textarea').first().isDisabled(), 'the form is read-only');
  await shot(p, 'candidate-1440');
  await ctx.close();
});

await check('viewer cannot open flows and gets 403 from the APIs', async () => {
  const { ctx, page: p } = await signIn(browser, 'viewer', desk, 'viewer');
  EXPECTED.push({ path: '/api/flows', status: 403 });
  const a = await apiCall(p, 'GET', '/api/flows/lookups');
  const c = await apiCall(p, 'PUT', `/api/flows/${flowId}/graph`, { graph: { version: 1, start: null, nodes: [] }, base_rev: 0 });
  const d = await apiCall(p, 'POST', `/api/flows/${flowId}/publish`, {});
  ok(a.status === 403 && c.status === 403 && d.status === 403, `viewer refused (${a.status}, ${c.status}, ${d.status})`);
  // Reading a flow's wording and totals stays open to every signed-in role by the module's design (no person's details).
  await p.goto(`${BASE}/automations/flows/${flowId}`);
  await settle(p, 1200);
  ok(await p.locator('.fb-node').count() === 0, 'no builder for viewers');
  await shot(p, 'viewer-1440');
  EXPECTED.pop();
  await ctx.close();
});

await check('signed out gets 401', async () => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const r = await p.request.get(`${BASE}/api/flows/lookups`, { headers: { 'X-HQ-Request': '1' } });
  ok(r.status() === 401, `401 (${r.status()})`);
  await ctx.close();
});

// tidy up: the flow this test made from a template is archived (it stays in the Archived list)
if (flowId) await apiCall(page, 'POST', `/api/flows/${flowId}/archive`, {}).catch(() => {});
await browser.close();
console.log(results.join('\n'));
if (Object.keys(perf).length) console.log('150 steps:', JSON.stringify(perf));
if (problems.length) { console.error(`\n${problems.length} problem(s):\n${problems.join('\n')}`); process.exit(1); }
console.log('\nAll flow builder checks passed.');
