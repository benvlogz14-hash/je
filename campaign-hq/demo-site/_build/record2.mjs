// Second pass: detail endpoints that sheets open. Adds to rec.json.
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
const require = createRequire('/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');
const [BASE, LINK, OUT] = process.argv.slice(2);
const rec = JSON.parse(await readFile(OUT, 'utf8'));
const b = await chromium.launch(); const ctx = await b.newContext(); const page = await ctx.newPage();
await page.goto(LINK); if (LINK.includes('/auth/link/')) await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/auth/link/')), page.click('button[type=submit]')]);
async function get(path) {
  const v = await page.evaluate(async (p) => {
    const r = await fetch(p, { credentials: 'same-origin', headers: { 'X-HQ-Request': '1', Accept: 'application/json' } });
    const t = r.headers.get('content-type') || '';
    return { status: r.status, body: t.includes('json') ? await r.json().catch(() => undefined) : undefined };
  }, path);
  if (v.body !== undefined && v.status < 400) rec[path] = v; else console.log('skip', v.status, path);
  return v.status < 400 ? v.body : null;
}
const items = (x) => (x && (x.items || x.threads || x.notes || x.briefs || x.lists || x.voters || x.issues || x.batches || (Array.isArray(x) ? x : null))) || [];
const evs = await get('/api/schedule/events?from=2026-09-01&to=2027-06-30');
for (const e of items(evs)) { await get(`/api/schedule/events/${e.id}`); await get(`/api/schedule/events/${e.id}/history`); }
await get('/api/schedule/call-sheets');
const flows = await get('/api/flows');
for (const f of items(flows)) for (const d of [7, 30, 90]) { await get(`/api/flows/${f.id}/stats/nodes?days=${d}`); await get(`/api/flows/${f.id}/stats?days=${d}`); }
for (const f of items(flows)) await get(`/api/flows/${f.id}/versions`);
const ch = await get('/api/channels');
for (const c of items(ch)) await get(`/api/channels/${encodeURIComponent(c.id)}/posts`);
const tx = await get('/api/finance/transactions?dir=desc&limit=50&sort=date');
for (const t of items(tx).slice(0, 50)) await get(`/api/finance/transactions/${t.id}`);
await get('/api/finance/recurring');
for (const q of ['a', 's', 'c', 'p', 'm']) await get(`/api/finance/vendors?q=${q}`);
const imps = await get('/api/actblue/imports?limit=15');
for (const i of items(imps)) await get(`/api/actblue/imports/${encodeURIComponent(i.id)}`);
await get('/api/team/chat/unread');
await get('/api/fundraising/calltime/suggest');
// Notes, email, briefs, walk lists, voters, compliance letters, imports and donor timelines.
for (const n of items(await get('/api/team/notes'))) await get(`/api/team/notes/${n.id}`);
for (const k of Object.keys(rec).filter((k) => /^\/api\/mail\/(threads|shared)(\?|$)/.test(k))) for (const t of items(rec[k].body)) await get(`${k.split('?')[0]}/${t.id || t.thread_id}`);
for (const k of Object.keys(rec).filter((k) => /^\/api\/brief(\?|\/history|$)/.test(k))) for (const t of items(rec[k].body)) await get(`/api/brief/${t.id}`);
for (const l of items(await get('/api/field/lists'))) { await get(`/api/field/lists/${l.id}`); await get(`/api/field/lists/${l.id}/shares`); }
for (const v of items(await get('/api/field/voters')).slice(0, 25)) await get(`/api/field/voters/${v.id}`);
for (const i of items(await get('/api/finance/compliance')).slice(0, 40)) await get(`/api/finance/compliance/letter?key=${encodeURIComponent(i.key)}`);
for (const i of items(await get('/api/imports/batches'))) await get(`/api/imports/batches/${i.id}`);
// People, lists, pathways, texts and mass messages; Home and Analytics for each stretch of time.
for (const w of ['week', 'month', 'quarter', 'year']) { await get(`/api/home/overview?period=${w}`); await get(`/api/home/analytics?period=${w}`); }
const people = new Set();
for (const k of Object.keys(rec).filter((k) => /^\/api\/people(\?|$)/.test(k))) for (const x of items(rec[k].body).slice(0, 12)) people.add(x.id);
for (const x of items(await get('/api/people/paths'))) { const d = await get(`/api/people/paths/${x.id}`); for (const c of (d && d.cards) || []) people.add(c.person_id); }
for (const x of items(await get('/api/outreach/threads'))) { people.add(x.id); await get(`/api/outreach/threads/${x.id}`); }
for (const x of items(await get('/api/people/lists'))) { const d = await get(`/api/people?list=${x.id}&limit=60`); for (const y of items(d).slice(0, 8)) people.add(y.id); }
for (const id of [...people].filter(Boolean).slice(0, 160)) await get(`/api/people/${id}`);
for (const x of items(await get('/api/outreach/blasts'))) { await get(`/api/outreach/blasts/${x.id}`); await get(`/api/outreach/blasts/${x.id}/preview`); }
await writeFile(OUT, JSON.stringify(rec));
console.log('now', Object.keys(rec).length);
await b.close();
