'use strict';
/**
 * HAL's watch: while Euclidean is open he keeps reading the live internet for you, like the old HAL did all day.
 * Every `hal.watch.everyMin` minutes (default 60) he pulls the news on what you care about (your watch topics, your
 * clients, the people you're talking to) and looks for new leads (Dec 21: people running for higher office, new NGOs
 * and nonprofits, AI safety groups and researchers; Connecticut politics is dropped), through the free news feeds and web search, plus the founders' own Grok login when it's logged in (the
 * JEV link). Anything new lands as one message in his panel with real links. Leads are never added on their own: the
 * message carries a Confirm button that puts them in Politics → New prospects for you to wave through.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const web = require('./web');

const S = (k, d) => ctx.setting(`hal.watch.${k}`, d);
let busy = false;

const seen = () => new Set(ctx.store.settings._halSeen || []);
function remember(keys) { const all = [...(ctx.store.settings._halSeen || []), ...keys]; ctx.store.settings._halSeen = all.slice(-3000); ctx.store.touch(); }
const keyOf = (it) => String(it.url || it.t || '').replace(/[?#].*$/, '').toLowerCase() || String(it.t).toLowerCase();

const DEFAULT_TOPICS = 'urban exploration YouTube\nAI safety research\nnew nonprofit launch New York\nU.S. Senate race New York\nLong Island small business';
const LEAD_QUERIES = [
  '("announces run" OR "launches campaign" OR "running for" OR "exploratory committee") ("U.S. Senate" OR Senate OR Congress OR "congressional seat" OR governor OR "attorney general") ("New York" OR "Long Island" OR "New Jersey")',
  '("launches" OR "founded" OR "new nonprofit" OR "new organization" OR "starts nonprofit") (nonprofit OR NGO OR foundation OR guild) ("New York" OR "Long Island")',
  '("AI safety" OR "AI alignment" OR "AI research") (launches OR founded OR "new lab" OR raises OR "new institute")',
];

/** Topics to follow: the watch list, active clients, and politicians already in conversation with us. */
function topics() {
  const list = String(S('topics', DEFAULT_TOPICS) || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const clients = ctx.store.all('clients', (c) => c.status === 'active').map((c) => c.name);
  const people = ctx.store.all('prospects', (p) => ['contacted', 'replied', 'meeting', 'proposal', 'won'].includes(p.stage)).map((p) => p.name);
  // Rotate through people so a long list is covered over the day, a few per run.
  const i = Number(ctx.store.settings._halWatchI || 0); ctx.store.settings._halWatchI = i + 4;
  const rot = people.length ? Array.from({ length: Math.min(4, people.length) }, (_, k) => people[(i + k) % people.length]) : [];
  return { list, clients, people: rot };
}

/** Names of winners in headlines (the AI reads only the headline; a name must appear in it word for word). */
async function leadsFrom(items) {
  if (!items.length || !require('../integrations/ai').anyConnected()) return [];
  try {
    const r = await require('./brain').think({ json: true, maxTokens: 700, system: 'You read REAL news headlines and list possible clients for a media agency: (a) people announcing or running a campaign for higher office (U.S. Senate, Congress, governor, statewide), kind "candidate"; (b) people or groups launching a nonprofit, NGO, foundation or guild, kind "organization"; (c) AI research or AI safety labs, institutes and their leads, kind "ai". Use only the headline text. Skip local races, judges and anyone who lost or dropped out. Return JSON {"leads":[{"i":<headline number>,"name":"exact person or group name as written","office":"office, group or role as written, or empty","kind":"candidate|organization|ai"}]}.', messages: [{ role: 'user', content: items.slice(0, 20).map((it, i) => `${i}. ${it.t}${it.b ? ` :: ${it.b}` : ''}`).join('\n') }] });
    const out = [];
    for (const l of r.json?.leads || []) {
      const it = items[Number(l.i)]; const name = String(l.name || '').trim();
      if (!it || name.split(/\s+/).length < 2 || !`${it.t} ${it.b}`.includes(name)) continue; // never a name the headline doesn't carry
      if (/judge|justice/i.test(String(l.office || ''))) continue;
      const kind = ['candidate', 'organization', 'ai'].includes(l.kind) ? l.kind : 'candidate';
      out.push({ name, kind, office: String(l.office || '').slice(0, 80), headline: it.t, url: it.url });
    }
    return out;
  } catch { return []; }
}

/** One pass. Returns { stories, leads } that were new. `force` runs it now (from HAL's panel). */
async function run({ force = false } = {}) {
  if (busy) return { stories: [], leads: [], busy: true };
  if (!force && (!S('on', true) || Date.now() - Number(ctx.store.settings._halWatchAt || 0) < Math.max(15, Number(S('everyMin', 60))) * 60000)) return null;
  busy = true; ctx.store.settings._halWatchAt = Date.now(); ctx.store.touch();
  try {
    const have = seen(); const added = [];
    const fresh = (arr) => arr.filter((it) => { if (!it?.url || have.has(keyOf(it))) return false; have.add(keyOf(it)); added.push(keyOf(it)); return true; });
    const t = topics();
    const stories = [];
    for (const q of t.list) stories.push(...(await web.newsFor(`when:1d ${q}`, 4)).map((x) => ({ ...x, about: q })));
    for (const c of t.clients) stories.push(...(await web.newsFor(`when:2d "${c}"`, 2)).map((x) => ({ ...x, about: c })));
    for (const n of t.people) stories.push(...(await web.newsAbout(n, 2)).map((x) => ({ ...x, about: n })));
    const leadHeads = [];
    for (const q of LEAD_QUERIES) leadHeads.push(...await web.newsFor(`when:2d ${q}`, 8));
    // The JEV link: the founders' Grok login browses the web live (a few times an hour at most).
    let via = '';
    if (S('useGrok', true)) {
      try { const g = await web.live('List today\'s most important news about: people announcing runs for U.S. Senate, Congress or statewide office in New York; new nonprofits and NGOs launching in New York; AI safety research labs and researchers; big urban exploration YouTube channels.'); if (g) { via = g.via; stories.push(...g.items.map((x) => ({ ...x, about: 'live web' }))); leadHeads.push(...g.items); } } catch { /* not available */ }
    }
    const newStories = fresh(stories).slice(0, Number(S('maxStories', 8)));
    const known = new Set(ctx.store.all('prospects').map((p) => String(p.name || '').toLowerCase()));
    const newLeads = [];
    for (const l of await leadsFrom(fresh(leadHeads))) { const k = l.name.toLowerCase(); if (!known.has(k) && !newLeads.some((x) => x.name.toLowerCase() === k) && !require('../outreach/guide').isRyans(l)) newLeads.push(l); }
    remember(added);
    if (newStories.length || newLeads.length) post(newStories, newLeads, via);
    ctx.store.settings._halWatchLast = { at: new Date().toISOString(), stories: newStories.length, leads: newLeads.length, via }; ctx.store.touch();
    return { stories: newStories, leads: newLeads };
  } finally { busy = false; }
}

/** One message in HAL's panel, links on their own lines; leads come with a Confirm button. */
function post(stories, leads, via) {
  // Into the notebook: each story with its link (kept 45 days), each possible lead (90 days).
  try {
    const mem = require('./memory');
    for (const s of stories) mem.add({ text: `News${s.about && s.about !== 'live web' ? ` on ${s.about}` : ''}: ${s.t}`, about: s.about && s.about !== 'live web' ? [s.about] : [], kind: 'news', source: via ? `watch (${via})` : 'watch', link: s.url, ttlDays: 45 });
    for (const l of leads) mem.add({ text: `Possible lead from the news: ${l.name}${l.office ? `, ${l.office}` : ''} (${l.headline || 'headline'}).`, about: [l.name], kind: 'news', source: 'watch', link: l.url, ttlDays: 90 });
  } catch { /* notebook */ }
  const lines = [];
  if (stories.length) lines.push(`While you were working, ${stories.length} new stor${stories.length === 1 ? 'y' : 'ies'}${via ? ` (live web through ${via})` : ''}:`, ...stories.map((s) => `- ${s.t}${s.about && s.about !== 'live web' ? ` [${s.about}]` : ''}\n${s.url}`));
  if (leads.length) lines.push('', `${leads.length} possible lead${leads.length === 1 ? '' : 's'}, straight from the headlines (not added yet):`, ...leads.map((l) => `- ${l.name}${l.office ? `, ${l.office}` : ''}: ${l.headline}\n${l.url}`));
  const id = `ok_w${Date.now().toString(36)}`;
  const m = ctx.store.insert('halMessages', { who: 'hal', text: lines.join('\n'), by: 'watch', watch: true, confirm: leads.length ? { id, label: `Add ${leads.length} to New prospects`, action: { type: 'addLeads', leads } } : null });
  const all = ctx.store.all('halMessages'); for (const x of all.slice(0, Math.max(0, all.length - 300))) ctx.store.remove('halMessages', x.id);
  events.publish('hal', { id: m.id });
  events.publish('notify', { title: `HAL: ${[stories.length && `${stories.length} new stor${stories.length === 1 ? 'y' : 'ies'}`, leads.length && `${leads.length} possible lead${leads.length === 1 ? '' : 's'}`].filter(Boolean).join(', ')}`, body: (leads[0] ? `${leads[0].name}: ${leads[0].headline}` : stories[0]?.t || '').slice(0, 140), route: '' });
}

/** Confirmed by a person: the leads go to Politics → New prospects (waiting for approval, like scout finds). */
function addLeads(leads, actor) {
  let added = 0;
  for (const l of leads || []) {
    if (ctx.store.find('prospects', (p) => String(p.name || '').toLowerCase() === String(l.name).toLowerCase())) continue;
    ctx.store.insert('prospects', { name: l.name, type: l.kind === 'organization' ? 'organization' : l.kind === 'ai' ? 'ai' : 'political', office: l.office || '', location: l.office || '', why: `${l.headline} (${l.url})`, newsUrl: l.url, stage: 'new', triage: 'pending', source: 'hal-watch', verified: false, platforms: [], handle: '', publicContact: '' });
    added++;
  }
  audit.log(actor, 'hal.leads_added', { added });
  events.publish('prospects', {});
  return { text: added ? `${added} added to New prospects. Say "email" and a name when you want the outreach drafted.` : 'They were already on the board.', navigate: leads.every((l) => !l.kind || l.kind === 'candidate') ? '/politics' : '/growth' };
}

function refocus() {
  if (ctx.store.settings._halFocusV2) return;
  const cur = String(ctx.setting('hal.watch.topics', '') || '');
  if (!cur || /connecticut politics/i.test(cur)) ctx.store.setSettings({ hal: { watch: { topics: cur ? cur.split(/\r?\n/).filter((x) => !/connecticut/i.test(x) && !/^new york politics$/i.test(x.trim())).concat(DEFAULT_TOPICS.split('\n')).filter((x, i, a) => x.trim() && a.indexOf(x) === i).join('\n') : DEFAULT_TOPICS } } });
  ctx.store.settings._halFocusV2 = true; ctx.store.touch();
}
function tick() { if (!ctx.store) return; try { refocus(); } catch { /* settings */ } run().catch((e) => audit.log('system', 'hal.watch_error', { error: e.message }, 'warn')); }
const status = () => ({ on: !!S('on', true), everyMin: Number(S('everyMin', 60)), topics: S('topics', ''), useGrok: !!S('useGrok', true), grok: web.grokReady(), last: ctx.store.settings._halWatchLast || null });

module.exports = { run, tick, addLeads, status };
