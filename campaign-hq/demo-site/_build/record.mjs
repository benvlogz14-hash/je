// Walks the real Campaign HQ (signed in as the owner, or as the candidate) and records every GET /api/... JSON reply, keyed by path+query.
//   node record.mjs <base> <sign-in link: owner or candidate> <out.json>
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const require = createRequire('/opt/node22/lib/node_modules/');
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const [BASE, LINK, OUT] = process.argv.slice(2);
const rec = {};
const keyOf = (u) => u.pathname + u.search;


const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.route('**/api/events*', (r) => r.fulfill({ status: 204, body: '' }));
// Nothing the walk clicks may change the sample data: every write gets a plain success without reaching the server.
let blockWrites = false;
await ctx.route('**/api/**', (r) => {
  if (blockWrites && r.request().method() !== 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  return r.fallback();
});
const page = await ctx.newPage();
ctx.on('response', async (r) => {
  try {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/') || r.request().method() !== 'GET') return;
    if (u.pathname === '/api/events') return;
    const type = r.headers()['content-type'] || '';
    if (!type.includes('json')) return;
    const body = await r.json().catch(() => undefined);
    if (body === undefined) return;
    rec[keyOf(u)] = { status: r.status(), body };
  } catch {}
});

await page.goto(LINK);
if (LINK.includes('/auth/link/')) await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/auth/link/')), page.click('button[type=submit]')]);
console.log('signed in');
blockWrites = true;
const ROUTES = await page.evaluate(async () => (await import('/js/pages/registry.js')).ROUTES);

async function get(path) {
  const v = await page.evaluate(async (p) => {
    const r = await fetch(p, { credentials: 'same-origin', headers: { 'X-HQ-Request': '1', Accept: 'application/json' } });
    const t = r.headers.get('content-type') || '';
    if (!t.includes('json')) return { status: r.status, body: undefined };
    return { status: r.status, body: await r.json().catch(() => undefined) };
  }, path);
  if (v.body !== undefined) rec[path] = v;
  return v.status < 400 ? v.body : null;
}
const items = (b) => (b && (b.items || b.conversations || b.contacts || b.sheets || b.donors || b.tools || b.tasks || b.rooms || b.answers || b.flows || b.broadcasts || b.sequences || b.refcodes || b.codes || b.lists || b.voters || b.threads || b.notes || b.briefs || b.issues || b.batches || b.connectors || b.routines || (Array.isArray(b) ? b : null))) || [];
const ids = (b, n = 6, ...keys) => items(b).slice(0, n).map((it) => { for (const k of keys.length ? keys : ['id']) if (it && it[k] != null) return it[k]; return null; }).filter((x) => x != null);

const donors = await get('/api/fundraising/donors?limit=5');
const sheets = await get('/api/fundraising/calltime/sheets');
const convs = await get('/api/inbox/conversations?limit=5');
const contacts = await get('/api/inbox/contacts?limit=5');
const flows = await get('/api/flows');
const bcs = await get('/api/broadcasts');
const walks = await get('/api/field/lists');
const voters = await get('/api/field/voters');

const fill = {
  '/fundraising/donors/:id': ids(donors, 4),
  '/fundraising/calltime/:id': ids(sheets, 3),
  '/inbox/:contactId': ids(convs, 5, 'contact_id', 'id'),
  '/automations/people/:id': ids(contacts, 4),
  '/automations/flows/:id': ids(flows, 20),
  '/automations/broadcasts/:id': ids(bcs, 6),
  '/people/:id': ids(await get('/api/people?limit=6'), 3),
  '/pathways/:id': ids(await get('/api/people/paths'), 6),
  '/outreach/:id': ids(await get('/api/outreach/blasts'), 8),
  '/settings/connections/:id': ['actblue', 'meta', 'google', 'ai', ...ids(await get('/api/connections'), 40)],
  '/field/lists/:id': ids(walks, 4),
  '/field/canvass/:id': ids(walks, 4),
  '/field/voters/:id': ids(voters, 6),
};
console.log('ids', JSON.stringify(fill));

const SKIP = new Set(['/login', '/setup', '/invite/:token', '/walk/:token']);
const routes = (ROUTES || []).map((r) => r.path).filter((p) => !SKIP.has(p));
const visits = [];
for (const p of routes) {
  if (p.includes(':')) for (const id of fill[p] || []) visits.push(p.replace(/:[a-zA-Z]+/, encodeURIComponent(id)));
  else visits.push(p);
}

async function settle(page, ms = 900) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function clickAll(page, selector, limit = 12, deep = false) {
  const n = await page.locator(selector).count();
  for (let i = 0; i < Math.min(n, limit); i++) {
    const el = page.locator(selector).nth(i);
    try {
      if (!(await el.isVisible())) continue;
      const before = new URL(page.url()).pathname;
      await el.click({ timeout: 1500 });
      await settle(page, 400);
      if (new URL(page.url()).pathname !== before) { await page.goBack().catch(() => {}); await settle(page, 300); }
      if (deep) await clickAll(page, selector, 8, false);
    } catch {}
  }
}

// Every page at laptop and phone width, a few browser tabs at a time.
const jobs = [1440, 390].flatMap((width) => visits.map((v) => [width, v]));
await Promise.all(Array.from({ length: 4 }, async () => {
  const tab = await ctx.newPage();
  while (jobs.length) {
    const [width, v] = jobs.shift();
    try {
      await tab.setViewportSize({ width, height: width > 500 ? 1000 : 844 });
      await tab.goto(BASE + v, { waitUntil: 'domcontentloaded' });
      await settle(tab);
      // In-page tabs and segmented choices (no writes): they ask for other views of the same data.
      await clickAll(tab, 'main [role=tab]', 12, width > 500);
      await clickAll(tab, 'main [role=radio]', 10, width > 500);
      console.log(width, v, Object.keys(rec).length);
    } catch (e) { console.log('problem', v, e.message); }
  }
  await tab.close();
}));

// Detail endpoints the pages open in sheets.
const more = async (list, fn) => { for (const x of list) await get(fn(x)); };
const refs = await get('/api/fundraising/refcodes');
await more(ids(refs, 10, 'code', 'refcode', 'id'), (c) => `/api/fundraising/refcodes/${encodeURIComponent(c)}`);
const tasks = await get('/api/team/tasks');
await more(ids(tasks, 20), (t) => `/api/team/tasks/${encodeURIComponent(t)}`);
const tools = await get('/api/growth/tools');
await more(ids(tools, 20), (t) => `/api/growth/tools/${t}`);
const answers = await get('/api/ai/answers');
await more(ids(answers, 20), (t) => `/api/ai/answers/${t}`);
const allDonors = await get('/api/fundraising/donors');
await more(ids(allDonors, 25), (d) => `/api/fundraising/donors/${encodeURIComponent(d)}`);
const allConvs = await get('/api/inbox/conversations');
await more(ids(allConvs, 25), (c) => `/api/inbox/conversations/${c}`);
const allContacts = await get('/api/inbox/contacts');
await more(ids(allContacts, 25), (c) => `/api/inbox/contacts/${c}`);
for (const b of ids(bcs, 10)) { await get(`/api/broadcasts/${b}`); await get(`/api/broadcasts/${b}/recipients`); }
for (const f of ids(flows, 20)) { await get(`/api/flows/${f}`); }
const seqs = await get('/api/broadcasts/sequences');
await more(ids(seqs, 10), (s) => `/api/broadcasts/sequences/${s}/subscribers`);
await more(ids(sheets, 10), (s) => `/api/fundraising/calltime/sheets/${encodeURIComponent(s)}`);
for (const q of ['jacque', 'jane', 'marcus', 'lee', 'rally', 'school', 'volunteer', 'a', 'do']) await get(`/api/home/search?q=${q}`);
await get('/api/home/bell?limit=30');
const sim = await get('/api/channels/simulator');
for (const u of (sim && sim.supporters) || []) await get(`/api/channels/simulator/thread?supporter=${u.id}`);
const rooms = await get('/api/team/chat/rooms');
for (const r of items(rooms)) await get(`/api/team/chat/rooms/${encodeURIComponent(r.room)}/messages?limit=50`);
await get('/api/schedule/events?from=2026-09-01&to=2027-06-30');
await get('/api/fundraising/calltime/sheets?archived=1');
console.log('simulator keys', sim && Object.keys(sim));

await writeFile(OUT, JSON.stringify(rec));
console.log('recorded', Object.keys(rec).length);
await browser.close();
