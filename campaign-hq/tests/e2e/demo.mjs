// End-to-end check of the sample campaign: every page in web/js/pages/registry.js, signed in, with sample data.
//
//   export CARGO_TARGET_DIR=$PWD/target/overnight
//   HQ_PORT=4322 HQ_DEMO=1 cargo run -p hq-demo --example demo-dev        (in campaign-hq/)
//   node campaign-hq/tests/e2e/demo.mjs                                (HQ_E2E_URL changes the address)
//
// Against the real server (`HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server`, no dev mode), pass one of the one-time
// sign-in links it prints: HQ_E2E_URL=http://localhost:4300 HQ_E2E_LINK=<owner link> node tests/e2e/demo.mjs
// HQ_E2E_ALL_PHONE=1 checks every page at 390 px too, not only the main ones.
//
// Signs in as the owner through /dev/login, reads the route list from the app's own registry, fills in the detail
// pages (:id) with real sample ids from the API, and opens each at 1440 px wide (and the main pages at 390 px). Fails
// on any console error, page error or failed API request, and on any empty state (.hq-empty) shown with sample data.
// A page whose module is not built yet (it shows "This part is being built") is listed, not failed.
// Screenshots go to tests/e2e/shots/demo/.

import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots', 'demo');
const BASE = (process.env.HQ_E2E_URL || 'http://localhost:4322').replace(/\/$/, '');

const failures = [];
const notBuilt = [];
const fail = (msg) => { failures.push(msg); console.log(`  FAIL ${msg}`); };
const ok = (msg) => console.log(`  ok   ${msg}`);

// Signed-out pages are not part of the signed-in walk.
const SKIP = new Set(['/login', '/setup', '/invite/:token']);
// Empty states that are good news, not missing data (nothing failed, nothing waiting).
const GOOD_NEWS = /^(nothing has failed|nothing needs you|all caught up|you're all caught up|no problems)/i;
// Prompts that are a page's normal resting state, not missing data: the inbox's right pane before a conversation is
// picked, and the phone simulator before the tester types as a sample supporter.
const PROMPTS = { '/inbox': /^pick a conversation/i, '/simulator': /^nothing yet/i };
// Main pages also checked at phone width.
const PHONE = ['/', '/fundraising', '/finance', '/inbox', '/automations', '/schedule', '/team'];

async function api(page, path) {
  return page.evaluate(async (p) => {
    const r = await fetch(p, { credentials: 'same-origin' });
    if (!r.ok) return null;
    return r.json().catch(() => null);
  }, path);
}

const first = (body, ...keys) => {
  const items = body && (body.items || body.conversations || body.contacts || body.sheets || body.donors || (Array.isArray(body) ? body : null));
  const it = items && items[0];
  if (!it) return null;
  for (const k of keys) if (it[k]) return it[k];
  return null;
};

// Real sample ids for the detail pages; null = nothing to open (its list endpoint is not built yet).
async function idsFor(page) {
  const donors = await api(page, '/api/fundraising/donors?limit=5');
  const sheets = await api(page, '/api/fundraising/calltime/sheets');
  const convs = await api(page, '/api/inbox/conversations?limit=5');
  const contacts = await api(page, '/api/inbox/contacts?limit=5');
  const flows = await api(page, '/api/flows');
  const bcs = await api(page, '/api/broadcasts');
  const channels = (await api(page, '/api/channels')) || (await api(page, '/api/inbox/channels'));
  const people = await api(page, '/api/people?limit=1');
  const paths = await api(page, '/api/people/paths');
  const blasts = await api(page, '/api/outreach/blasts');
  const contact = first(convs, 'contact_id', 'id') || first(contacts, 'id');
  return {
    '/fundraising/donors/:id': first(donors, 'id'),
    '/fundraising/calltime/:id': first(sheets, 'id'),
    '/inbox/:contactId': contact,
    '/automations/people/:id': first(contacts, 'id') || contact,
    '/automations/flows/:id': first(flows, 'id'),
    '/automations/broadcasts/:id': first(bcs, 'id'),
    '/settings/connections/:id': 'actblue',
    '/people/:id': first(people, 'id'),
    '/pathways/:id': first(paths, 'id'),
    '/outreach/:id': first(blasts, 'id'),
  };
}

let browser;
let storage = null; // the signed-in cookies, so a one-time link is only used once

async function signedIn(width) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 1000 }, deviceScaleFactor: 1, ...(storage ? { storageState: storage } : {}) });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) return; // checked through responses below
    fail(`console error on ${page.url()} (${width}px): ${t}`);
  });
  page.on('pageerror', (e) => fail(`page error on ${page.url()} (${width}px): ${e.message}`));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/') || r.status() < 400) return;
    fail(`${r.status()} from ${u.pathname} on ${page.url()} (${width}px)`);
  });
  if (storage) return { ctx, page };
  const link = process.env.HQ_E2E_LINK;
  const r = await page.goto(link || `${BASE}/dev/login?as=owner`, { waitUntil: 'networkidle' });
  if (!r || r.status() >= 400) throw new Error(link ? 'the sign-in link did not work (each link works once)' : `could not sign in at ${BASE}/dev/login (is the dev server running?)`);
  if (link) {
    // The link page asks for one press, so a link preview cannot use it up.
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/auth/link/'), { timeout: 15000 }), page.click('button[type=submit]')]);
    await page.waitForLoadState('networkidle');
  }
  storage = await ctx.storageState();
  return { ctx, page };
}

async function visit(page, path, width) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const state = await page.evaluate(() => ({
    building: !!document.querySelector('.hq-building'),
    empties: [...document.querySelectorAll('.hq-empty')]
      .filter((e) => e.offsetParent !== null)
      .map((e) => (e.querySelector('.hq-empty__title') || e).textContent.trim().slice(0, 80)),
    text: (document.querySelector('main') || document.body).innerText.trim().length,
    wide: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  const name = `${path === '/' ? 'home' : path.slice(1).replace(/[/:]/g, '_')}-${width}.png`;
  await page.screenshot({ path: join(SHOTS, name), fullPage: false });
  if (state.building) {
    notBuilt.push(path);
    console.log(`  --   ${path} (${width}px): not built yet`);
    return;
  }
  state.empties = state.empties.filter((t) => !GOOD_NEWS.test(t) && !(PROMPTS[path] && PROMPTS[path].test(t)));
  if (state.empties.length) fail(`${path} (${width}px) shows an empty state with sample data: ${state.empties.join(' | ')}`);
  else if (state.text < 40) fail(`${path} (${width}px) looks blank`);
  else ok(`${path} (${width}px)`);
  if (state.wide) fail(`${path} (${width}px) scrolls sideways`);
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch();
  try {
    const { ctx, page } = await signedIn(1440);
    const boot = await api(page, '/api/bootstrap');
    if (!boot || !(boot.sample_data || (boot.campaign && boot.campaign.sample_data))) fail('the sample data label is not on (start the server with HQ_DEMO=1)');
    else ok('signed in, sample data on');
    const routes = await page.evaluate(async () => {
      const m = await import('/js/pages/registry.js');
      return m.ROUTES.map((r) => r.path);
    });
    const ids = await idsFor(page);
    const paths = [];
    for (const p of [...new Set(routes)]) {
      if (SKIP.has(p)) continue;
      if (p.includes(':')) {
        if (!ids[p]) { notBuilt.push(p); console.log(`  --   ${p}: no sample id to open (list not built yet)`); continue; }
        paths.push(p.replace(/:[A-Za-z]+/, encodeURIComponent(ids[p])));
      } else paths.push(p);
    }
    console.log(`1440 px: ${paths.length} pages`);
    for (const p of paths) await visit(page, p, 1440);
    await ctx.close();

    const all = process.env.HQ_E2E_ALL_PHONE === '1';
    console.log(all ? '390 px: every page' : '390 px: main pages');
    const phone = await signedIn(390);
    for (const p of (all ? paths : PHONE)) await visit(phone.page, p, 390);
    await phone.ctx.close();
  } finally {
    await browser.close();
  }
  console.log(`\n${failures.length} problem(s); not built yet: ${notBuilt.length ? notBuilt.join(', ') : 'none'}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
