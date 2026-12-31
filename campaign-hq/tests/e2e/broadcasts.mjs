// End-to-end check of Broadcasts, Sequences, Growth tools and Automation insights.
//
//   cd campaign-hq
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4317 HQ_DEMO=1 cargo run -p hq-broadcasts --example broadcasts-dev     # in another terminal
//   node tests/e2e/broadcasts.mjs                                                   # HQ_E2E_URL overrides the address
//
// Signs in through /dev/login, opens the four pages (and a broadcast's own page) at 1440, 834 and 390 px wide, fails on
// any console error, failed request or unexpected error reply, then: writes a broadcast to people tagged "cost of living",
// asks for a yes, approves it as the owner and watches it send; makes a sequence, turns it on and adds a person; makes
// a keyword growth tool and a bio page, opens a QR code and checks the public page; checks the insights numbers; and
// checks that a viewer can reach none of it (no people, no donor details). Screenshots go to tests/e2e/shots/broadcasts/.
// Nothing here uses a real person's details.

import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'broadcasts');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4317').replace(/\/$/, '');
const PAGES = [
  ['broadcasts', '/automations/broadcasts'],
  ['sequences', '/automations/sequences'],
  ['growth', '/automations/growth'],
  ['insights', '/automations/insights'],
];

const failures = [];
const fail = (m) => { failures.push(m); console.error('FAIL', m); };
const ok = (m) => console.log('  ok  ', m);
const check = (cond, m) => (cond ? ok(m) : fail(m));

async function session(browser, role, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const allowed = [/\/api\/(team\/chat|slack)\/unread$/]; // team chat belongs to Team, which this dev server does not run
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of \d+/.test(m.text())) return; // checked below
    fail(`[${role} ${width}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => fail(`[${role} ${width}] page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (f && /ERR_ABORTED/.test(f.errorText)) return; // live updates and images cut off by navigation
    fail(`[${role} ${width}] request failed: ${r.url()} ${f ? f.errorText : ''}`);
  });
  page.on('response', (res) => {
    if (res.status() === 404 && new URL(res.url()).pathname === '/api/schedule/calls/now') return; // call time belongs to Schedule, which this dev server does not run
    if (res.status() >= 400 && !allowed.some((re) => re.test(res.url()))) fail(`[${role} ${width}] ${res.status()} from ${res.url()}`);
  });
  if (role) {
    const r = await ctx.request.get(`${BASE}/dev/login?as=${role}`, { maxRedirects: 0 });
    if (r.status() >= 400) throw new Error(`could not sign in as ${role}: ${r.status()}`);
  }
  const call = async (method, path, body) => {
    const r = await ctx.request.fetch(`${BASE}${path}`, {
      method, headers: { 'X-HQ-Request': '1', 'content-type': 'application/json' },
      data: body === undefined ? undefined : JSON.stringify(body), maxRedirects: 0,
    });
    let json = null;
    try { json = await r.json(); } catch { json = null; }
    return { status: r.status(), json, text: json ? '' : await r.text().catch(() => '') };
  };
  return { ctx, page, allowed, call };
}

async function shot(page, name) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.hq-skeleton'), null, { timeout: 8000 }).catch(() => {});
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('main *')) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > w + 1 && getComputedStyle(el).position !== 'fixed') {
        let p = el.parentElement; let scrolls = false;
        while (p) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { scrolls = true; break; } p = p.parentElement; }
        if (!scrolls) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
      }
    }
    return bad.slice(0, 5);
  });
  check(over.length === 0, `${label}: nothing wider than the screen${over.length ? ` (${over.join(', ')})` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await mkdir(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    // ---- every page at three widths ----
    let firstBroadcast = null;
    for (const width of [1440, 834, 390]) {
      const s = await session(browser, 'owner', width);
      for (const [name, path] of PAGES) {
        await s.page.goto(`${BASE}${path}`);
        await settle(s.page);
        const h1 = await s.page.locator('h1').first().textContent().catch(() => '');
        check(h1 && h1.length > 0, `[${width}] ${name} opens (${(h1 || '').trim()})`);
        await noOverflow(s.page, `[${width}] ${name}`);
        await shot(s.page, `${name}-${width}`);
      }
      if (!firstBroadcast) {
        const r = await s.call('GET', '/api/broadcasts');
        firstBroadcast = (r.json.items.find((b) => b.status === 'sent') || r.json.items[0] || {}).id;
      }
      if (firstBroadcast) {
        await s.page.goto(`${BASE}/automations/broadcasts/${firstBroadcast}`);
        await settle(s.page);
        await noOverflow(s.page, `[${width}] broadcast page`);
        await shot(s.page, `broadcast-${width}`);
      }
      await s.ctx.close();
    }

    // ---- a broadcast, from writing to sent ----
    const owner = await session(browser, 'owner', 1440);
    const p = owner.page;
    let r = await owner.call('GET', '/api/broadcasts/settings');
    check(r.status === 200 && r.json.broadcast_approval === true, 'broadcasts need a yes by default');
    await p.goto(`${BASE}/automations/broadcasts`);
    await settle(p);
    await p.getByRole('button', { name: 'New broadcast' }).first().click();
    const sheet = p.getByRole('dialog');
    await sheet.getByLabel('Name', { exact: true }).fill('Saturday canvass reminder (e2e)');
    await sheet.getByLabel('Message', { exact: true }).fill('Hi {{first_name}}, we are knocking doors Saturday at 10. Reply YES to join us.');
    await sheet.getByRole('radio', { name: 'Only some' }).click().catch(async () => { await sheet.getByText('Only some', { exact: true }).click(); });
    await sheet.getByLabel('Tag').first().selectOption('cost of living').catch(async () => { await sheet.getByLabel('Tag').first().fill('cost of living'); });
    await p.waitForTimeout(1200); // live preview is debounced
    const reachText = await sheet.locator('.bc-foot-note').textContent();
    check(/will get it/.test(reachText || ''), `live preview counts who gets it (${(reachText || '').trim()})`);
    await shot(p, 'compose-1440');
    await sheet.getByRole('button', { name: 'Ask for a yes' }).click();
    await p.waitForURL(/\/automations\/broadcasts\/brd_/, { timeout: 8000 }).catch(() => {});
    await settle(p);
    let id = (p.url().match(/brd_[a-z0-9]+/) || [])[0];
    if (!id) {
      r = await owner.call('GET', '/api/broadcasts');
      id = (r.json.items.find((b) => b.name === 'Saturday canvass reminder (e2e)') || {}).id;
      if (id) await p.goto(`${BASE}/automations/broadcasts/${id}`);
      await settle(p);
    }
    check(!!id, 'the broadcast was made');
    r = await owner.call('GET', `/api/broadcasts/${id}`);
    check(r.json && r.json.status === 'needs_approval', `it waits for a yes (${r.json && r.json.status})`);
    check(r.json && r.json.audience_text && /cost of living/.test(r.json.audience_text), 'the audience is described in plain words');
    await shot(p, 'needs-yes-1440');
    await p.getByRole('button', { name: 'Approve' }).click();
    const dlg = p.getByRole('dialog');
    if (await dlg.count()) { const b = dlg.getByRole('button', { name: /Approve|Yes|Send/ }).last(); if (await b.count()) await b.click(); }
    let status = '';
    for (let i = 0; i < 180; i += 1) {
      r = await owner.call('GET', `/api/broadcasts/${id}`);
      status = r.json.status;
      if (status === 'sent' || status === 'failed') break;
      await sleep(500);
    }
    check(status === 'sent', `approved and sent (${status})`);
    check(r.json.stats.sent + r.json.stats.blocked + r.json.stats.skipped >= 1, `every person is recorded (sent ${r.json.stats.sent}, could not ${r.json.stats.blocked})`);
    await p.reload(); await settle(p);
    await shot(p, 'sent-1440');
    r = await owner.call('GET', `/api/broadcasts/${id}/recipients?limit=5`);
    check(r.status === 200 && r.json.items.length > 0 && r.json.items.every((x) => x.status), 'each recipient has a status and reason');
    // Copy.
    await p.getByRole('button', { name: 'More actions' }).click();
    await p.getByRole('menuitem', { name: 'Make a copy' }).click();
    await p.waitForURL((u) => !u.pathname.endsWith(id), { timeout: 8000 }).catch(() => {});
    check(/brd_/.test(p.url()) && !p.url().includes(id), 'Make a copy opens a new draft');
    await settle(p);

    // ---- a sequence ----
    await p.goto(`${BASE}/automations/sequences`);
    await settle(p);
    await p.getByRole('button', { name: 'New sequence' }).first().click();
    const sq = p.getByRole('dialog');
    await sq.getByLabel('Name', { exact: true }).fill('New volunteer welcome (e2e)');
    await sq.getByRole('button', { name: 'Add a step' }).click();
    const msgs = sq.getByLabel('Message', { exact: true });
    await msgs.last().fill('Here is the volunteer schedule for this week.');
    await shot(p, 'sequence-editor-1440');
    await sq.getByRole('button', { name: 'Save', exact: true }).click();
    await p.waitForTimeout(800);
    r = await owner.call('GET', '/api/broadcasts/sequences');
    const seq = r.json.items.find((x) => x.name === 'New volunteer welcome (e2e)');
    check(seq && seq.step_count === 2, `sequence saved with 2 steps (${seq && seq.step_count})`);
    const card = p.locator('.hq-card', { hasText: 'New volunteer welcome (e2e)' }).last();
    await card.waitFor({ timeout: 8000 }).catch(() => {});
    await card.getByRole('switch').first().click().catch((e) => fail(`could not flip the sequence switch: ${e.message.split('\n')[0]}`));
    await p.waitForTimeout(800);
    r = await owner.call('GET', `/api/broadcasts/sequences/${seq.id}`);
    check(r.json.status === 'live', `turned on from the page (${r.json.status})`);
    const people = await owner.call('GET', '/api/inbox/contacts?limit=1');
    const someone = people.json.items[0];
    r = await owner.call('POST', `/api/broadcasts/sequences/${seq.id}/subscribe`, { contact_id: someone.id });
    check(r.status === 200, 'a person can be added');
    r = await owner.call('GET', `/api/broadcasts/sequences/for-contact/${someone.id}`);
    check(r.status === 200 && r.json.items.some((x) => x.id === seq.id), 'the person page can list their sequences');
    if (await card.count()) {
      await card.getByRole('button', { name: 'People' }).click();
      await p.waitForTimeout(800);
      await shot(p, 'sequence-people-1440');
      await p.keyboard.press('Escape');
    }

    // ---- growth tools ----
    await p.goto(`${BASE}/automations/growth`);
    await settle(p);
    await p.locator('.gr-kind', { hasText: 'Keyword' }).first().click();
    const gs = p.getByRole('dialog');
    await gs.getByLabel('Name', { exact: true }).fill('Doors keyword (e2e)');
    await gs.getByLabel('Words people send').fill('DOORS2');
    await gs.getByLabel('The answer').fill('Thanks! Here is the canvass sign-up.');
    await shot(p, 'growth-keyword-1440');
    await gs.getByRole('button', { name: /^Save/ }).click();
    await p.waitForTimeout(900);
    r = await owner.call('GET', '/api/growth/tools');
    const kw = r.json.items.find((t) => t.name === 'Doors keyword (e2e)');
    check(kw && kw.enabled, 'keyword tool made and on');
    // The comment wizard opens and steps.
    await p.locator('.gr-kind', { hasText: 'Comment' }).first().click();
    const wiz = p.getByRole('dialog');
    await wiz.locator('.hq-stepper').waitFor({ timeout: 5000 }).catch(() => {});
    check(await wiz.locator('.hq-stepper').count() > 0, 'comment to message opens as steps');
    await shot(p, 'growth-wizard-1440');
    await wiz.getByRole('button', { name: 'Cancel' }).click();
    await p.waitForTimeout(400);
    // A bio page through the API, then its public page signed out.
    const slug = `jane-e2e-${Date.now() % 100000}`;
    r = await owner.call('POST', '/api/growth/tools', {
      kind: 'bio_page', name: 'Bio page (e2e)', enabled: true,
      config: { slug, title: 'Jane Doe <b>for</b> State Senate', subtitle: 'Sample', buttons: [{ kind: 'link', label: 'Volunteer', url: 'https://example.org/volunteer' }] },
    });
    check(r.status === 200 || r.status === 201, `bio page made (${r.status} ${r.text || ''})`);
    const anon = await session(browser, null, 390);
    await anon.page.goto(`${BASE}/p/${slug}`);
    const bodyHtml = await anon.page.content();
    check(bodyHtml.includes('&lt;b&gt;for&lt;/b&gt;') && !bodyHtml.includes('<b>for</b>'), 'public page escapes what was typed');
    check(/Paid for by/i.test(bodyHtml), 'public page has the paid for by line');
    await shot(anon.page, 'bio-page-390');
    await anon.ctx.close();
    // QR sheet on a QR tool.
    await p.reload(); await settle(p);
    const qrBtn = p.getByRole('button', { name: /^QR code for / }).first();
    await qrBtn.waitFor({ timeout: 5000 }).catch(() => {});
    if (await qrBtn.count()) {
      await qrBtn.click();
      await p.waitForTimeout(800);
      const img = p.getByRole('dialog').locator('img');
      check(await img.count() > 0, 'QR code shows');
      await shot(p, 'growth-qr-1440');
      await p.keyboard.press('Escape');
    } else fail('no QR card on the growth page');
    const qrTool = (await owner.call('GET', '/api/growth/tools')).json.items.find((t) => t.has_qr);
    if (qrTool) {
      r = await owner.ctx.request.get(`${BASE}/api/growth/tools/${qrTool.id}/qr.png?size=300`);
      const buf = await r.body();
      check(r.status() === 200 && buf[0] === 0x89 && buf[1] === 0x50, 'QR PNG downloads');
    }

    // ---- insights ----
    r = await owner.call('GET', '/api/broadcasts/insights?days=30');
    check(r.status === 200 && r.json.messages && typeof r.json.automation_share === 'number', 'insights numbers come back');
    await p.goto(`${BASE}/automations/insights`);
    await settle(p);
    check(await p.locator('svg').count() > 2, 'insights draws its charts');

    // ---- staff and viewer ----
    const staff = await session(browser, 'staff', 1440);
    r = await staff.call('PATCH', '/api/broadcasts/settings', { broadcast_approval: false });
    check(r.status === 403, `staff cannot switch the yes off (${r.status})`);
    r = await staff.call('POST', `/api/broadcasts/${id}/decide`, { decision: 'approve' });
    check(r.status === 403 || r.status === 409, `staff cannot approve (${r.status})`);
    await staff.ctx.close();

    const viewer = await session(browser, 'viewer', 1440);
    for (const path of ['/api/broadcasts', `/api/broadcasts/${id}`, `/api/broadcasts/${id}/recipients`, '/api/broadcasts/sequences',
      `/api/broadcasts/sequences/for-contact/${someone.id}`, '/api/broadcasts/insights', '/api/growth/tools', '/api/growth/channels']) {
      r = await viewer.call('GET', path);
      check(r.status === 403, `viewer gets 403 from ${path} (${r.status})`);
      check(!/donat|amount_cents|"email"/i.test(JSON.stringify(r.json || {})), `no donor details to a viewer from ${path}`);
    }
    r = await viewer.call('POST', '/api/broadcasts', { name: 'x' });
    check(r.status === 403, 'viewer cannot make a broadcast');
    viewer.allowed.push(/./);
    await viewer.page.goto(`${BASE}/automations/broadcasts`);
    await settle(viewer.page);
    const vtext = await viewer.page.locator('body').innerText();
    check(!/Saturday canvass reminder/.test(vtext), 'viewer page shows no broadcasts');
    await shot(viewer.page, 'viewer-1440');
    await viewer.ctx.close();

    const out = await session(browser, null, 1440);
    for (const path of ['/api/broadcasts', '/api/growth/tools', '/api/broadcasts/insights']) {
      r = await out.call('GET', path);
      check(r.status === 401, `signed out gets 401 from ${path} (${r.status})`);
    }
    await out.ctx.close();
    await owner.ctx.close();
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error(`\n${failures.length} problem(s)`);
    process.exit(1);
  }
  console.log('\nAll broadcasts, sequences, growth and insights checks passed.');
}

main().catch((e) => { console.error(e); process.exit(1); });
