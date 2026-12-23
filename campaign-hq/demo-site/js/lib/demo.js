// Demo mode (this file exists only in the clickable demo copy, demo-site/). There is no server: GET requests are
// answered from replies recorded from the real Campaign HQ running the made-up sample campaign, and anything that
// would change data answers with a plain success and the note "Demo: changes aren't saved". Pages are addressed with
// hash links (#/fundraising) so any page can be opened or reloaded from whatever folder the demo is served from.

export const DEMO = true;
// Call time opens in the desktop app's floating window here too, with a stand-in where ActBlue goes.
if (typeof window !== 'undefined') window.hqCallPreview = true;
export const ROOT = new URL('../../', import.meta.url);
const APP = 'http://app.local';

/** Where the app is right now, read from the hash: { pathname, search, hash }. */
export function appLoc() {
  const raw = (typeof location !== 'undefined' ? location.hash : '').replace(/^#/, '');
  const u = new URL(raw.startsWith('/') ? raw : '/' + raw, APP);
  return { pathname: u.pathname || '/', search: u.search, hash: u.hash };
}

/** The address to put in the bar for an app path ("/finance" becomes "#/finance"). */
export function hashHref(path) {
  if (!path || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return path;
  return '#' + path;
}

// ---- whose screen it is ----
// Two people are recorded: the campaign's owner (the team's screen) and the candidate (their own simple screen, with
// their private email and morning brief). The pill at the top switches between them.

const VIEW_KEY = 'hq.demo.view';
let view = 'team';
try { if (localStorage.getItem(VIEW_KEY) === 'candidate') view = 'candidate'; } catch { /* no storage: the team's screen */ }
const viewFns = new Set();
export const demoView = () => view;
export function onDemoView(fn) { viewFns.add(fn); return () => viewFns.delete(fn); }
export function setDemoView(v) {
  if (v === view) return;
  view = v;
  indexP = null;
  try { localStorage.setItem(VIEW_KEY, v); } catch { /* fine without */ }
  viewFns.forEach((fn) => fn(v));
}

// ---- the recordings ----

let indexP = null;
function index() {
  if (!indexP) indexP = fetch(new URL('demo-data/index.json', ROOT)).then((r) => r.json()).then((all) => {
    const idx = { files: view === 'candidate' ? all.candidate : all.files };
    const byPath = new Map();
    for (const key of Object.keys(idx.files)) {
      const p = key.split('?')[0];
      if (!byPath.has(p)) byPath.set(p, []);
      byPath.get(p).push(key);
    }
    return { files: idx.files, byPath };
  });
  return indexP;
}
const fileCache = new Map();
function load(file) {
  if (!fileCache.has(file)) fileCache.set(file, fetch(new URL('demo-data/' + file, ROOT)).then((r) => r.json()));
  return fileCache.get(file).then((v) => JSON.parse(JSON.stringify(v)));
}

const params = (key) => new URLSearchParams(key.includes('?') ? key.slice(key.indexOf('?') + 1) : '');
const segs = (p) => p.split('/').filter(Boolean);
const idLike = (s) => /\d/.test(s) && (s.includes('_') || s.length >= 12) || /^(dm|room):/.test(s);

/** The recorded key that best matches a request with the same path but other query values. */
function bestQuery(keys, want) {
  const w = params(want);
  let best = null; let bestScore = -1e9;
  for (const k of keys) {
    const p = params(k);
    let score = 0;
    for (const [name, v] of w) { if (p.get(name) === v) score += 3; else if (p.has(name)) score += 1; else score -= 1; }
    for (const [name] of p) if (!w.has(name)) score -= 0.5;
    if (score > bestScore) { bestScore = score; best = k; }
  }
  return best;
}

/** Arrays emptied, for a search that found nothing in the recordings. */
function emptied(v) {
  if (Array.isArray(v)) return [];
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = emptied(v[k]); return o; }
  if (typeof v === 'number') return 0;
  return v;
}

// The Pastel or Grayscale choice is the one thing the demo remembers, so switching screens keeps it.
const LOOK_KEY = 'hq.demo.look';
let look = null;
try { look = localStorage.getItem(LOOK_KEY); } catch { /* this visit only */ }
function keepLook(theme) { look = theme; try { localStorage.setItem(LOOK_KEY, theme); } catch { /* fine without */ } }

async function answer(key) {
  const idx = await index();
  if (key === '/api/bootstrap' && look && idx.files[key]) {
    const b = await load(idx.files[key]);
    b.appearance = { ...b.appearance, theme: look };
    return b;
  }
  if (idx.files[key]) return load(idx.files[key]);
  const path = key.split('?')[0];
  const q = params(key);

  // The calendar asks for whatever weeks are on screen: one long recording is cut down to them.
  if (path === '/api/schedule/events' && idx.byPath.has(path)) {
    const wide = idx.byPath.get(path).find((k) => k.includes('from=2026-09-01'));
    if (wide) {
      const body = await load(idx.files[wide]);
      const from = q.get('from') || '0000'; const to = q.get('to') || '9999';
      const text = (q.get('q') || '').toLowerCase(); const type = q.get('type');
      body.items = (body.items || []).filter((e) => (e.end_date || e.start_date) >= from && e.start_date <= to
        && (!type || e.type_key === type) && (!text || JSON.stringify(e).toLowerCase().includes(text)));
      body.from = from; body.to = to;
      return body;
    }
  }

  // Call time never takes over by itself in the demo (it was recorded at some hour); Start my calls shows how it goes.
  if (path === '/api/schedule/calls/now') return callsNow();

  // Search: the recorded search that shares the most of what was typed, else an empty answer.
  if (path === '/api/home/search' && idx.byPath.has(path)) {
    const typed = (q.get('q') || '').toLowerCase().trim();
    const keys = idx.byPath.get(path);
    const near = keys.find((k) => { const t = (params(k).get('q') || '').toLowerCase(); return t && typed && (typed.startsWith(t) || t.startsWith(typed)); });
    const body = await load(idx.files[near || keys[0]]);
    return near ? body : emptied(body);
  }

  if (idx.byPath.has(path)) return load(idx.files[bestQuery(idx.byPath.get(path), key)]);

  // A detail page for a record that was not recorded: show a recorded record of the same kind.
  const want = segs(path);
  let sibling = null;
  for (const [p, keys] of idx.byPath) {
    const s = segs(p);
    if (s.length !== want.length) continue;
    if (s.every((x, i) => x === want[i] || (idLike(x) && idLike(want[i])))) { sibling = bestQuery(keys, key); break; }
  }
  if (sibling) return load(idx.files[sibling]);
  return { items: [], total: 0 };
}

// ---- writes ----

let lastNote = 0;
// Only writes that follow a click or a key press get the note (pages also save small things on their own).
let lastGesture = 0;
if (typeof document !== 'undefined') {
  for (const t of ['pointerdown', 'keydown', 'submit']) document.addEventListener(t, () => { lastGesture = Date.now(); }, true);
}
export function demoNote(message = "Demo: changes aren't saved", always = false) {
  const now = Date.now();
  if (!always && now - lastGesture > 4000) return;
  if (now - lastNote < 2500) return;
  lastNote = now;
  import('../ui/index.js').then((ui) => ui.toast && ui.toast(message, { icon: 'flask-conical' })).catch(() => {});
}

const plain = (b) => b && typeof b === 'object' && !(b instanceof FormData) && !(b instanceof Blob) && !Array.isArray(b);
const newId = () => 'demo_' + Math.random().toString(36).slice(2, 10);
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** The recorded GET reply for a path (any query), or null. */
async function recorded(path) {
  const idx = await index();
  const keys = idx.byPath.get(path);
  return keys && keys.length ? load(idx.files[keys[0]]) : null;
}

// Call time in the demo: started and finished in this visit only.
let calling = null;
const callsNow = () => ({ on: true, url: 'https://secure.actblue.com/', url_set: false, show: calling ? 'calling' : null, session: calling,
  block: { event_id: 'demo_calls', date: todayKey(), start: '10:00 AM', end: '12:00 PM' } });

// A few writes whose answer the page reads closely.
const SPECIAL = [
  [/^\/api\/schedule\/quick$/, (body) => {
    const ev = { title: String(body.text || 'New event').slice(0, 80), start_date: todayKey(), end_date: todayKey(), start_time: '13:00', end_time: '14:00',
      all_day: false, location: null, type_key: 'meeting', type_label: 'Meeting' };
    return body.preview ? { preview: ev } : { event: { ...ev, id: newId() } };
  }],
  [/^\/api\/flows\/[^/]+\/graph$/, (body) => ({ draft_rev: (Number(body.base_rev) || 0) + 1, problems: { problems: [] } })],
  [/^\/api\/schedule\/calls\/start$/, () => { calling = { id: newId() }; return callsNow(); }],
  [/^\/api\/schedule\/calls\/(finish|skip|later)$/, () => { calling = null; return callsNow(); }],
  [/^\/api\/home\/bell\/read(-all)?$/, () => ({ unread: 0 })],
  [/^\/api\/fundraising\/links\/build$/, (body) => ({ url: `https://secure.actblue.com/donate/jacque-howard-campaign${body.refcode ? `?refcode=${encodeURIComponent(body.refcode)}` : ''}` })],
  [/^\/api\/inbox\/audience\/count$/, () => ({ count: 128 })],
  // A new mass message opens the sample draft; the count is a plain example.
  [/^\/api\/outreach\/blasts$/, async (b) => { const all = ((await recorded('/api/outreach/blasts')) || {}).items || []; const d = all.find((x) => x.status === 'draft') || all[0] || {}; return { ...d, ...b, id: d.id }; }],
  [/^\/api\/outreach\/audience$/, () => ({ matched: 260, reach: 234, landlines: 14, not_agreed: 9, stopped: 1, no_address: 2, unchecked: 0 })],
  [/^\/api\/outreach\/threads\/[^/]+$/, () => ({ ok: true, practice: true })],
  [/^\/api\/ai\/(ask|draft)$/, () => ({ outcome: 'answered', answer: 'In the real app, the assistant answers here from the approved answers. This demo has no AI connected.', text: 'In the real app, a draft written by the assistant shows here. This demo has no AI connected.', sources: [] })],
];

/** A believable answer for a write: the record it changed, the thing it made, or a plain success. */
async function believable(method, path, body) {
  const b = plain(body) ? body : {};
  for (const [re, fn] of SPECIAL) if (re.test(path)) return fn(b);
  if (method === 'PATCH' || method === 'PUT') {
    const before = await recorded(path);
    if (before && typeof before === 'object' && !Array.isArray(before)) return { ...before, ...b };
    return { ok: true, id: path.split('/').pop(), ...b };
  }
  if (method === 'POST') {
    // Posting to a list (a new message, task, event, flow): shaped like one already there.
    const list = await recorded(path);
    const items = list && Array.isArray(list.items) ? list.items : Array.isArray(list) ? list : null;
    if (items && items.length) {
      const boot = await recorded('/api/bootstrap');
      const me = boot && boot.user ? boot.user.id : null;
      const tpl = items.slice().reverse().find((i) => me && JSON.stringify(i).includes(me)) || items[items.length - 1];
      const now = new Date().toISOString();
      const out = { ...tpl, ...b, id: newId() };
      for (const k of ['at', 'created_at', 'updated_at', 'sent_at']) if (k in tpl) out[k] = now;
      if ('text' in tpl && typeof b.body === 'string' && !('text' in b)) out.text = b.body;
      return out;
    }
  }
  return { ok: true, id: newId(), ...b };
}

// Background writes the page makes on its own (marking things read) are answered without the note.
const QUIET = /\/(read|read-all|seen|preview|count|build|audience)$/;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Answers what api.js would have asked the server. `url` is "/api/...". */
export async function demoRequest(method, url, body) {
  const u = new URL(url, APP);
  const key = u.pathname + u.search;
  await pause(60 + Math.random() * 120);
  if (method === 'GET') return answer(key);
  if (u.pathname === '/api/settings/appearance' && body && body.theme) { keepLook(body.theme === 'gray' ? 'gray' : 'light'); return believable(method, u.pathname, body); }
  if (!QUIET.test(u.pathname) && !(body && body.preview)) demoNote();
  return believable(method, u.pathname, body);
}

/** In-app links: plain left clicks on "/..." addresses go through the router; server addresses say why they don't work. */
export function installDemoLinks(navigate) {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || (a.target && a.target !== '_self')) return;
    const href = a.getAttribute('href') || '';
    if (/^\/(api|hooks|oauth|l|files|dev|auth|legal|p)(\/|$)/.test(href)) {
      e.preventDefault();
      demoNote('Demo: downloads and outside sign-ins work in the real app, not in this demo', true);
      return;
    }
    if (href.startsWith('/') && !href.startsWith('//')) { e.preventDefault(); navigate(href); }
  });
}
