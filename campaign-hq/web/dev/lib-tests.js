// Browser tests for everything in /js/lib and the page registry, run against a fake fetch, a fake EventSource and a
// fake XMLHttpRequest. Open /dev/lib-tests.html; it prints the pass and fail count and sets window.__results.

import { html, render, h, Fragment, createContext, cloneElement, toChildArray, createRef, useState, useEffect, useLayoutEffect,
  useRef, useMemo, useCallback, useContext, useReducer, useId, useErrorBoundary } from '/js/lib/html.js';
import * as F from '/js/lib/format.js';
import { api, useApi, ApiError, NETWORK_MESSAGE, setErrorNotifier, setUnauthorizedHandler, queryString, apiPath } from '/js/lib/api.js';
import { onLive, onReconnect, useLive, matchTopic, connection, _resetLive, _liveInternals } from '/js/lib/live.js';
import { navigate, useRoute, Link, matchPath, setParamsResolver, currentRoute, useLeaveGuard, setLeaveConfirm, setQuery, setScrollElement } from '/js/lib/router.js';
import { createStore, useStore, loadSession, sessionStore, sessionView, setSimple, applyAppearance, _resetSession, permsForRole, PERMS } from '/js/lib/store.js';
import { loadCss } from '/js/lib/css.js';
import { AREAS, STANDALONE, CONNECTIONS, PHONE_TABS, ROUTES, resolve, visibleAreas, allowed, phoneTabs } from '/js/pages/registry.js';

// ---- harness ----

const results = [];
const out = document.getElementById('out');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => sleep(30);
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
function eq(a, b, msg) {
  const A = JSON.stringify(a); const B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg || 'not equal'}: got ${A}, expected ${B}`);
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected true'); }
async function rejects(p, check) {
  try { await p; } catch (e) { if (check) check(e); return; }
  throw new Error('expected a rejection');
}
async function test(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    results.push({ name, ok: false, error: String((e && e.stack) || e) });
  }
}
async function until(cond, ms = 2000, msg = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return; await sleep(10); }
  throw new Error('timed out waiting for ' + msg);
}

// ---- fakes ----

const realFetch = window.fetch.bind(window);
const fetchLog = [];
let fetchHandler = () => jsonRes(200, {});
window.fetch = (url, init = {}) => {
  const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body, credentials: init.credentials, at: Date.now() };
  if (call.url.startsWith('/dev/') || call.url.startsWith('/js/') || call.url.startsWith('/css/')) return realFetch(url, init);
  fetchLog.push(call);
  return Promise.resolve().then(() => fetchHandler(call));
};
function jsonRes(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function deferred() { let res; let rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; }

class FakeES {
  static all = [];
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; this.at = Date.now(); FakeES.all.push(this); }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  close() { this.closed = true; }
  open() { this.onopen && this.onopen({}); }
  send(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
  sendNamed(t, obj) { (this.listeners[t] || []).forEach((f) => f({ data: JSON.stringify(obj) })); }
  fail() { this.onerror && this.onerror({}); }
}
window.EventSource = FakeES;
const lastES = () => FakeES.all[FakeES.all.length - 1];

const notes = [];
setErrorNotifier((m, o) => notes.push({ m, o }));
let unauth = [];
setUnauthorizedHandler((e) => unauth.push(e));
const confirmCalls = [];

const startUrl = location.pathname + location.search;
const mount = document.createElement('div');
document.body.appendChild(mount);
function show(vnode) { render(vnode, mount); }
function clear() { render(null, mount); }

// =====================================================================================================================
// html.js
await test('html.js exports Preact, htm and every hook', async () => {
  for (const [n, v] of Object.entries({ h, render, Fragment, createContext, cloneElement, toChildArray, createRef, html, useState, useEffect,
    useLayoutEffect, useRef, useMemo, useCallback, useContext, useReducer, useId, useErrorBoundary })) ok(typeof v === 'function' || typeof v === 'object', n + ' missing');
  function Hello({ name }) { const [n] = useState(name); return html`<p class="x">Hello ${n} ${'<b>'}</p>`; }
  show(html`<${Hello} name="Ryan" />`);
  await tick();
  eq(mount.querySelector('.x').textContent, 'Hello Ryan <b>');
  ok(!mount.querySelector('b'), 'text is escaped');
  clear();
});

// =====================================================================================================================
// format.js
const Y = new Date().getFullYear();
await test('format: money rounds to whole dollars and signs negatives', () => {
  eq(F.money(123456), '$1,235');
  eq(F.money(123449), '$1,234');
  eq(F.money(0), '$0');
  eq(F.money(-0), '$0');
  eq(F.money(-1250), '-$13');
  eq(F.money(-40), '$0');
  eq(F.money('250000'), '$2,500');
  eq(F.money(123456789012345), '$1,234,567,890,123');
  eq(F.money(900719925474099312n), '$9,007,199,254,740,993');
  eq(F.money(null), ''); eq(F.money(undefined), ''); eq(F.money(NaN), '');
});
await test('format: moneyExact is exact for any integer amount', () => {
  eq(F.moneyExact(123456), '$1,234.56');
  eq(F.moneyExact(-1250), '-$12.50');
  eq(F.moneyExact(5), '$0.05');
  eq(F.moneyExact(-5), '-$0.05');
  eq(F.moneyExact(100), '$1.00');
  eq(F.moneyExact(900719925474099312n), '$9,007,199,254,740,993.12');
  eq(F.moneyExact('12345678901234567890'), '$123,456,789,012,345,678.90');
  eq(F.moneyExact(Number.MAX_SAFE_INTEGER), '$90,071,992,547,409.91');
});
await test('format: moneyCompact', () => {
  eq(F.moneyCompact(4820000), '$48.2K');
  eq(F.moneyCompact(120000000), '$1.2M');
  eq(F.moneyCompact(95000), '$950');
  eq(F.moneyCompact(-340000), '-$3.4K');
  eq(F.moneyCompact(99999), '$1K');
  eq(F.moneyCompact(250000000000), '$2.5B');
  eq(F.moneyCompact(-1250), '-$13');
});
await test('format: num, pct and delta', () => {
  eq(F.num(1234), '1,234'); eq(F.num(1234.56), '1,234.6'); eq(F.num(3.14159, 2), '3.14'); eq(F.num(-0), '0');
  eq(F.num(1e15), '1,000,000,000,000,000'); eq(F.num(null), '');
  eq(F.pct(0.183), '18%'); eq(F.pct(0.1834, 1), '18.3%'); eq(F.pct(-0.001), '0%'); eq(F.pct(1), '100%');
  eq(F.delta(0.18), '+18%'); eq(F.delta(-0.05), '-5%'); eq(F.delta(0), '0%'); eq(F.delta(0.0004), '0%');
});
await test('format: dates follow the campaign time zone across the day boundary', () => {
  F.setTimeZone('America/New_York');
  eq(F.getTimeZone(), 'America/New_York');
  eq(F.date(`${Y}-06-15T03:30:00Z`), 'Jun 14');
  eq(F.dayKey(`${Y}-06-15T03:30:00Z`), `${Y}-06-14`);
  eq(F.time(`${Y}-06-15T18:30:00Z`), '2:30 PM');
  eq(F.time(`${Y}-12-15T18:30:00Z`), '1:30 PM');
  eq(F.dateTime(`${Y}-06-15T03:30:00Z`), 'Jun 14, 11:30 PM');
  F.setTimeZone('Europe/London');
  eq(F.date(`${Y}-06-15T03:30:00Z`), 'Jun 15');
  eq(F.time(`${Y}-06-15T18:30:00Z`), '7:30 PM');
  F.setTimeZone('Not/AZone');
  eq(F.getTimeZone(), 'Europe/London', 'an unknown zone is ignored');
  F.setTimeZone('America/New_York');
});
await test('format: calendar dates never shift, other years show the year', () => {
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York']) {
    F.setTimeZone(tz);
    eq(F.date(`${Y}-12-20`), 'Dec 20', tz);
    eq(F.dayKey(`${Y}-12-20`), `${Y}-12-20`, tz);
  }
  F.setTimeZone('America/New_York');
  eq(F.date('2020-03-05T12:00:00Z'), 'Mar 5, 2020');
  eq(F.dateLong('2026-12-20'), 'Sunday, December 20, 2026');
  eq(F.dateTime('2026-12-20'), Y === 2026 ? 'Dec 20' : 'Dec 20, 2026');
  eq(F.date(''), ''); eq(F.date('nonsense'), ''); eq(F.time(null), '');
});
await test('format: relTime', () => {
  F.setTimeZone('America/New_York');
  const now = new Date(`${Y}-06-15T14:00:00Z`); // 10:00 AM in New York
  const ago = (ms) => new Date(now.getTime() - ms).toISOString();
  eq(F.relTime(ago(20e3), now), 'just now');
  eq(F.relTime(ago(3 * 60e3 + 5e3), now), '3 min ago');
  eq(F.relTime(ago(2 * 3600e3 + 60e3), now), '2 hr ago');
  eq(F.relTime(`${Y}-06-14T23:00:00Z`, now), 'yesterday'); // 7 PM the day before
  eq(F.relTime(`${Y}-06-12T14:00:00Z`, now), 'Jun 12');
  eq(F.relTime(new Date(now.getTime() + 3 * 60e3).toISOString(), now), 'in 3 min');
  eq(F.relTime(`${Y}-06-16T15:00:00Z`, now), 'tomorrow');
  // Four hours ago but across midnight: still "4 hr ago"; fifteen hours across midnight: "yesterday".
  const lateNight = new Date(`${Y}-06-15T05:00:00Z`); // 1 AM New York
  eq(F.relTime(`${Y}-06-15T01:00:00Z`, lateNight), '4 hr ago');
  F.setTimeZone('Europe/London');
  eq(F.relTime(`${Y}-06-14T23:00:00Z`, new Date(`${Y}-06-15T14:00:00Z`)), '15 hr ago', 'midnight in London is the same day');
  F.setTimeZone('America/New_York');
  eq(F.relTime(`${Y}-06-14`, now), 'yesterday');
  eq(F.relTime(`${Y}-06-15`, now), 'today');
});
await test('format: timeRange and duration', () => {
  F.setTimeZone('America/New_York');
  eq(F.timeRange(`${Y}-06-15T13:00:00Z`, `${Y}-06-15T14:30:00Z`), '9:00 to 10:30 AM');
  eq(F.timeRange(`${Y}-06-15T15:00:00Z`, `${Y}-06-15T17:00:00Z`), '11:00 AM to 1:00 PM');
  eq(F.timeRange(`${Y}-06-16T03:00:00Z`, `${Y}-06-16T05:00:00Z`), 'Jun 15, 11:00 PM to Jun 16, 1:00 AM');
  eq(F.timeRange(`${Y}-06-15T13:00:00Z`, null), '9:00 AM');
  eq(F.duration(90), '1 hr 30 min'); eq(F.duration(45), '45 min'); eq(F.duration(60), '1 hr'); eq(F.duration(0), '0 min');
  eq(F.duration(-30), '-30 min'); eq(F.duration(1500), '25 hr'); eq(F.duration(89.6), '1 hr 30 min');
});
await test('format: plural, list, initials, phone, bytes', () => {
  eq(F.plural(1, 'donor'), '1 donor'); eq(F.plural(2, 'donor'), '2 donors'); eq(F.plural(0, 'donor'), '0 donors');
  eq(F.plural(3, 'city'), '3 cities'); eq(F.plural(2, 'match'), '2 matches'); eq(F.plural(2, 'day'), '2 days');
  eq(F.plural(1234, 'gift'), '1,234 gifts'); eq(F.plural(2, 'person', 'people'), '2 people');
  eq(F.list([]), ''); eq(F.list(['a']), 'a'); eq(F.list(['a', 'b']), 'a and b'); eq(F.list(['a', 'b', 'c']), 'a, b and c');
  eq(F.list(['a', 'b'], 'or'), 'a or b');
  eq(F.initials('Ryan Rosario'), 'RR'); eq(F.initials('Cher'), 'C'); eq(F.initials('  ben  m  gingold '), 'BG'); eq(F.initials(''), '');
  eq(F.phone('2035550142'), '(203) 555-0142'); eq(F.phone('+1 203-555-0142'), '(203) 555-0142');
  eq(F.phone('1 (203) 555 0142 x12'), '(203) 555-0142 ext. 12'); eq(F.phone('+44 20 7946 0958'), '+44 20 7946 0958'); eq(F.phone(null), '');
  eq(F.bytes(0), '0 B'); eq(F.bytes(512), '512 B'); eq(F.bytes(1500), '1.5 KB'); eq(F.bytes(2300000), '2.3 MB');
  eq(F.bytes(999999), '1 MB'); eq(F.bytes(150000), '150 KB'); eq(F.bytes(4.2e9), '4.2 GB');
});

// =====================================================================================================================
// router.js
await test('router: matchPath', () => {
  eq(matchPath('/', '/'), {}); eq(matchPath('/', '/x'), null);
  eq(matchPath('/fundraising/donors/:id', '/fundraising/donors/don_1'), { id: 'don_1' });
  eq(matchPath('/fundraising/donors/:id', '/fundraising/donors'), null);
  eq(matchPath('/fundraising/donors/:id', '/fundraising/donors/don_1/more'), null);
  eq(matchPath('/inbox/:contactId', '/inbox/con%20x'), { contactId: 'con x' });
  eq(matchPath('/a/:x/b/:y', '/a/1/b/2'), { x: '1', y: '2' });
  eq(matchPath('/files/*', '/files/a/b.png'), { '*': 'a/b.png' });
  eq(matchPath('/files/*', '/files'), { '*': '' });
  eq(matchPath('/finance', '/finance/'), {});
  eq(matchPath('/finance', '/finance?x=1#y'), {});
  eq(matchPath('/finance', '/financial'), null);
});

await test('router: navigate, query, hash, params and useRoute', async () => {
  setParamsResolver((p) => (resolve(p) || {}).params || {});
  let renders = 0; let seen = null;
  function Show() { const r = useRoute(); renders++; seen = r; return html`<i>${r.path}</i>`; }
  show(html`<${Show} />`);
  await tick();
  const moved = await navigate('/finance/ledger?from=2026-12-01&to=2026-12-31#top');
  eq(moved, true);
  eq(location.pathname, '/finance/ledger');
  await tick();
  eq(seen.path, '/finance/ledger'); eq(seen.query, { from: '2026-12-01', to: '2026-12-31' }); eq(seen.hash, 'top');
  await navigate('/fundraising/donors/don_42');
  await tick();
  eq(seen.params, { id: 'don_42' });
  eq(currentRoute().params, { id: 'don_42' });
  await setQuery({ q: 'smith', page: null });
  await tick();
  eq(location.search, '?q=smith'); eq(seen.query, { q: 'smith' });
  ok(renders >= 4, 'useRoute re-rendered');
  clear();
});

await test('router: back goes back, scroll resets on a new page and comes back on back', async () => {
  const tall = document.createElement('div'); tall.style.height = '6000px'; document.body.appendChild(tall);
  const el = document.scrollingElement;
  await navigate('/schedule');
  await frame();
  el.scrollTop = 1200;
  await navigate('/schedule/requests');
  await frame();
  eq(el.scrollTop, 0, 'new page starts at the top');
  el.scrollTop = 300;
  const popped = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
  history.back();
  await popped; await frame();
  eq(location.pathname, '/schedule');
  eq(el.scrollTop, 1200, 'back restores the old spot');
  const popped2 = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
  history.forward();
  await popped2; await frame();
  eq(location.pathname, '/schedule/requests');
  eq(el.scrollTop, 300, 'forward restores too');
  tall.remove();
  el.scrollTop = 0;
});

await test('router: Link only intercepts plain left clicks on app addresses', async () => {
  const log = [];
  const stopper = (e) => { log.push(e.defaultPrevented); e.preventDefault(); };
  document.addEventListener('click', stopper);
  show(html`<div>
    <${Link} id="l1" href="/team/tasks" class="k">Tasks<//>
    <${Link} id="l2" href="https://example.com/x">Out<//>
    <${Link} id="l3" href="/team" target="_blank">New tab<//>
    <${Link} id="l4" href="/api/export.csv">File<//>
    <${Link} id="l5" href="/team/activity" replace=${true}>Replace<//>
  </div>`);
  await tick();
  ok(mount.querySelector('#l1').classList.contains('k'), 'passes props to the anchor');
  eq(mount.querySelector('#l1').getAttribute('href'), '/team/tasks', 'a real anchor');
  const click = (id, init = {}) => mount.querySelector(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  click('#l1');
  eq(location.pathname, '/team/tasks'); eq(log.pop(), true);
  await navigate('/team');
  click('#l1', { ctrlKey: true }); eq(log.pop(), false, 'ctrl click left alone'); eq(location.pathname, '/team');
  click('#l1', { metaKey: true }); eq(log.pop(), false, 'cmd click left alone');
  click('#l1', { shiftKey: true }); eq(log.pop(), false, 'shift click left alone');
  click('#l1', { button: 1 }); eq(log.pop(), false, 'middle click left alone');
  click('#l2'); eq(log.pop(), false, 'other sites left alone');
  click('#l3'); eq(log.pop(), false, 'target blank left alone');
  click('#l4'); eq(log.pop(), false, 'server files left alone');
  const len = history.length;
  click('#l5'); eq(log.pop(), true); eq(location.pathname, '/team/activity'); eq(history.length, len, 'replace adds no entry');
  document.removeEventListener('click', stopper);
  clear();
});

await test('router: leave guard asks on links, the back button and closing the tab', async () => {
  await navigate('/team');
  await navigate('/team/tasks');
  let dirty = true;
  function Editor() { useLeaveGuard(dirty, 'Leave without saving?'); return html`<b>editing</b>`; }
  show(html`<${Editor} />`);
  await tick();
  setLeaveConfirm((m) => { confirmCalls.push(m); return false; });
  eq(await navigate('/finance'), false, 'stayed');
  eq(location.pathname, '/team/tasks');
  eq(confirmCalls.pop(), 'Leave without saving?');
  // The back button: refused, the address goes back to where it was.
  const pops = [];
  const onPop = () => pops.push(location.pathname);
  window.addEventListener('popstate', onPop);
  history.back();
  await until(() => pops.length >= 2, 2000, 'two popstates');
  await sleep(50);
  eq(location.pathname, '/team/tasks', 'back was undone');
  eq(confirmCalls.pop(), 'Leave without saving?');
  eq(await navigate('/team/tasks?tab=mine', { replace: true }), true, 'query changes do not ask');
  eq(confirmCalls.length, 0);
  // Closing the tab.
  const ev = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev);
  eq(ev.defaultPrevented, true, 'beforeunload is stopped');
  // A promise answer that says yes.
  setLeaveConfirm(() => Promise.resolve(true));
  eq(await navigate('/finance'), true); eq(location.pathname, '/finance');
  // When nothing is unsaved it never asks.
  dirty = false; show(html`<${Editor} key="2" />`); await tick();
  setLeaveConfirm(() => { throw new Error('should not ask'); });
  eq(await navigate('/finance/budget'), true);
  clear(); await tick();
  const ev2 = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev2);
  eq(ev2.defaultPrevented, false, 'no guard after unmount');
  window.removeEventListener('popstate', onPop);
  setLeaveConfirm((m) => window.confirm(m));
});

// =====================================================================================================================
// api.js
await test('api: paths, query strings, header, cookies and JSON', async () => {
  eq(apiPath('/finance/summary'), '/api/finance/summary'); eq(apiPath('/api/x'), '/api/x'); eq(apiPath('team/people'), '/api/team/people');
  eq(queryString({ b: 2, a: 1, tags: ['x', 'y'], skip: null, empty: '' }), 'a=1&b=2&tags=x&tags=y');
  fetchLog.length = 0;
  fetchHandler = () => jsonRes(200, { raised_cents: 100 });
  const data = await api.get('/finance/summary', { from: '2026-12-01', to: '2026-12-20' });
  eq(data, { raised_cents: 100 });
  const c = fetchLog.pop();
  eq(c.url, '/api/finance/summary?from=2026-12-01&to=2026-12-20'); eq(c.method, 'GET');
  eq(c.headers['X-HQ-Request'], '1'); eq(c.credentials, 'same-origin');
  await api.post('/api/finance/transactions', { amount_cents: 500 });
  const p = fetchLog.pop();
  eq(p.method, 'POST'); eq(p.headers['Content-Type'], 'application/json'); eq(JSON.parse(p.body), { amount_cents: 500 }); eq(p.headers['X-HQ-Request'], '1');
  for (const [m, fn] of [['PATCH', api.patch], ['PUT', api.put]]) { await fn('/x', { a: 1 }); eq(fetchLog.pop().method, m); }
  fetchHandler = () => new Response(null, { status: 204 });
  eq(await api.del('/api/x/1'), null); eq(fetchLog.pop().method, 'DELETE');
});

await test('api: errors become ApiError and go to the notifier unless quiet', async () => {
  notes.length = 0;
  fetchHandler = () => jsonRes(404, { error: { code: 'not_found', message: 'We could not find that flow.' } });
  await rejects(api.get('/api/flows/x'), (e) => {
    ok(e instanceof ApiError); eq(e.status, 404); eq(e.code, 'not_found'); eq(e.message, 'We could not find that flow.');
  });
  eq(notes.pop().m, 'We could not find that flow.');
  await rejects(api.get('/api/flows/y', null, { quiet: true }));
  eq(notes.length, 0, 'quiet');
  fetchHandler = () => new Response('<html>oops</html>', { status: 500, headers: { 'content-type': 'text/html' } });
  await rejects(api.post('/api/x', {}, { quiet: true }), (e) => { eq(e.status, 500); eq(e.message, 'Something went wrong on our side.'); eq(e.code, 'server'); });
  fetchHandler = () => jsonRes(422, { error: { code: 'unprocessable', message: 'Add an amount.' } });
  await rejects(api.post('/api/x', {}), (e) => eq(e.message, 'Add an amount.'));
  eq(notes.pop().o.tone, 'bad');
});

await test('api: a network failure gives the plain message; the same toast is not repeated in a burst', async () => {
  notes.length = 0;
  fetchHandler = () => Promise.reject(new TypeError('Failed to fetch'));
  await rejects(api.get('/api/a'), (e) => { eq(e.status, 0); eq(e.code, 'network'); eq(e.message, NETWORK_MESSAGE); });
  await rejects(api.get('/api/b'));
  eq(notes.length, 1, 'one toast for a burst');
  eq(notes[0].m, 'We could not reach Campaign HQ. Check your connection and try again.');
});

await test('api: a 401 calls the sign-in handler (but not for sign-in requests)', async () => {
  notes.length = 0; unauth = [];
  fetchHandler = () => jsonRes(401, { error: { code: 'unauthorized', message: 'Please sign in.' } });
  await rejects(api.get('/api/finance/summary'));
  eq(unauth.length, 1); eq(notes.length, 0, 'no toast for a redirect');
  await rejects(api.post('/api/auth/login', { email: 'a', password: 'b' }), (e) => eq(e.status, 401));
  eq(unauth.length, 1, 'login failures do not redirect'); eq(notes.length, 1);
});

class FakeXHR {
  static last = null;
  static mode = 'ok';
  constructor() { this.headers = {}; this.upload = {}; FakeXHR.last = this; }
  open(m, u) { this.method = m; this.url = u; }
  setRequestHeader(k, v) { this.headers[k] = v; }
  getResponseHeader() { return 'application/json'; }
  abort() { this.onabort && this.onabort(); }
  send(body) {
    this.body = body;
    setTimeout(() => {
      if (FakeXHR.mode === 'down') { this.onerror(); return; }
      this.upload.onprogress && this.upload.onprogress({ lengthComputable: true, loaded: 50, total: 100 });
      this.status = FakeXHR.mode === 'bad' ? 413 : 200;
      this.responseText = FakeXHR.mode === 'bad' ? '{"error":{"code":"too_big","message":"That file is over 20 MB."}}' : '{"id":"fil_1"}';
      this.onload();
    }, 5);
  }
}
await test('api: upload sends the file with fields, the header and progress', async () => {
  const Real = window.XMLHttpRequest;
  window.XMLHttpRequest = FakeXHR;
  try {
    const progress = [];
    const file = new File(['a,b\n1,2'], 'gifts.csv', { type: 'text/csv' });
    const r = await api.upload('/actblue/import', file, { fields: { source: 'csv' }, onProgress: (f) => progress.push(f) });
    eq(r, { id: 'fil_1' });
    const x = FakeXHR.last;
    eq(x.method, 'POST'); eq(x.url, '/api/actblue/import'); eq(x.headers['X-HQ-Request'], '1');
    eq(x.body.get('file').name, 'gifts.csv'); eq(x.body.get('source'), 'csv');
    eq(progress, [0.5, 1]);
    const fd = new FormData(); fd.append('receipt', file);
    await api.upload('/api/files', fd);
    eq(FakeXHR.last.body.get('receipt').name, 'gifts.csv');
    notes.length = 0;
    FakeXHR.mode = 'bad';
    await rejects(api.upload('/api/files', file), (e) => { eq(e.status, 413); eq(e.message, 'That file is over 20 MB.'); });
    eq(notes.pop().m, 'That file is over 20 MB.');
    FakeXHR.mode = 'down';
    await rejects(api.upload('/api/files', file, { quiet: true }), (e) => eq(e.message, NETWORK_MESSAGE));
  } finally { window.XMLHttpRequest = Real; FakeXHR.mode = 'ok'; }
});

// =====================================================================================================================
// live.js
await test('live: topic patterns', () => {
  ok(matchTopic(['*'], 'anything.at.all'));
  ok(matchTopic(['finance.*'], 'finance.transaction.added'));
  ok(!matchTopic(['finance.*'], 'financex.a'));
  ok(!matchTopic(['finance.*'], 'finance'));
  ok(matchTopic(['actblue.contribution.new'], 'actblue.contribution.new'));
  ok(!matchTopic(['actblue.contribution.new'], 'actblue.contribution.newer'));
  ok(matchTopic(['team.*', 'inbox.message.*'], 'inbox.message.new'));
  ok(matchTopic('settings.changed', 'settings.changed'));
  ok(!matchTopic([], 'x'));
});

await test('live: one shared stream, messages reach matching subscribers, unsubscribe stops them', async () => {
  _resetLive(); FakeES.all.length = 0;
  const a = []; const b = []; const c = [];
  const offA = onLive(['finance.*'], (e) => a.push(e));
  onLive('*', (e) => b.push(e.topic));
  onLive(['actblue.contribution.new'], (e) => c.push(e.data.id));
  eq(FakeES.all.length, 1, 'one EventSource'); eq(lastES().url, '/api/events');
  const es = lastES(); es.open();
  es.send({ topic: 'finance.transaction.added', data: { id: 'txn_1' }, at: '2026-12-20T08:00:00Z' });
  es.send({ topic: 'actblue.contribution.new', data: { id: 'ab_9' } });
  es.sendNamed('inbox.message.new', { id: 'msg_3' });
  eq(a.length, 1); eq(a[0].data, { id: 'txn_1' }); eq(a[0].at, '2026-12-20T08:00:00Z');
  eq(b, ['finance.transaction.added', 'actblue.contribution.new', 'inbox.message.new']);
  eq(c, ['ab_9']);
  offA();
  es.send({ topic: 'finance.transaction.added', data: {} });
  eq(a.length, 1, 'unsubscribed');
  es.onmessage({ data: 'not json' }); // ignored without throwing
});

await test('live: reconnects with a growing delay and reports the connection', async () => {
  _resetLive(); FakeES.all.length = 0;
  const D = _liveInternals.DELAYS; const saved = [...D];
  D.splice(0, D.length, 40, 120, 240);
  try {
    const states = []; const back = [];
    connection.subscribe((s) => states.push(s));
    onLive('*', () => {});
    onReconnect(() => back.push(1));
    const first = lastES(); first.open();
    eq(connection.value, 'online');
    const t0 = Date.now();
    first.fail();
    ok(first.closed, 'the broken stream is closed');
    eq(connection.value, 'reconnecting');
    await until(() => FakeES.all.length === 2, 1000, 'retry 1');
    const d1 = FakeES.all[1].at - t0;
    const t1 = Date.now();
    FakeES.all[1].fail();
    await until(() => FakeES.all.length === 3, 1000, 'retry 2');
    const d2 = FakeES.all[2].at - t1;
    ok(d1 >= 35 && d2 >= 110 && d2 > d1, `growing delays ${d1} then ${d2}`);
    FakeES.all[2].open();
    eq(connection.value, 'online');
    eq(states, ['reconnecting', 'online']);
    eq(back.length, 1, 'onReconnect after coming back');
  } finally { D.splice(0, D.length, ...saved); }
});

await test('live: closes while the tab is hidden for a while and reopens when shown', async () => {
  _resetLive(); FakeES.all.length = 0;
  _liveInternals.hiddenCloseMs = 60;
  let vis = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
  try {
    onLive('*', () => {});
    const es = lastES(); es.open();
    vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
    await sleep(30);
    ok(!es.closed, 'still open shortly after hiding');
    await sleep(80);
    ok(es.closed, 'closed after the hidden time');
    eq(FakeES.all.length, 1, 'no reconnect while hidden');
    vis = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
    eq(FakeES.all.length, 2, 'reopened when shown');
    // Hidden briefly: nothing closes.
    const es2 = lastES(); es2.open();
    vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
    await sleep(20);
    vis = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
    await sleep(80);
    ok(!es2.closed, 'a short hide keeps the stream');
  } finally {
    delete document.visibilityState;
    _liveInternals.hiddenCloseMs = 3 * 60 * 1000;
  }
});

await test('live: useLive calls the newest handler and unsubscribes on unmount', async () => {
  _resetLive(); FakeES.all.length = 0;
  const got = [];
  function L({ tag }) { useLive(['team.*'], (e) => got.push(tag + ':' + e.topic)); return null; }
  show(html`<${L} tag="a" />`); await tick();
  show(html`<${L} tag="b" />`); await tick();
  lastES().send({ topic: 'team.chat.new', data: {} });
  eq(got, ['b:team.chat.new']);
  clear(); await tick();
  lastES().send({ topic: 'team.chat.new', data: {} });
  eq(got.length, 1);
});

// =====================================================================================================================
// useApi
function Probe({ path, params, live, skip, quiet, sink }) {
  const r = useApi(path, { params, live, skip, quiet });
  sink.r = r;
  sink.history.push({ data: r.data, loading: r.loading });
  return null;
}
const newSink = () => ({ r: null, history: [] });

await test('useApi: loads, sends the header, reports loading and data', async () => {
  fetchLog.length = 0;
  fetchHandler = (c) => jsonRes(200, { url: c.url });
  const s = newSink();
  show(html`<${Probe} path="/api/home/overview" sink=${s} />`);
  eq(s.r.loading, true);
  await until(() => s.r.data, 1000, 'data');
  eq(s.r.data, { url: '/api/home/overview' }); eq(s.r.loading, false); eq(s.r.error, null);
  eq(fetchLog[0].headers['X-HQ-Request'], '1');
  s.r.set((d) => ({ ...d, edited: true }));
  await tick();
  eq(s.r.data.edited, true, 'set updates local data');
  clear();
});

await test('useApi: refetches on new params, keeps old data meanwhile, ignores answers out of order', async () => {
  const waits = {};
  fetchHandler = (c) => { const d = deferred(); waits[c.url] = d; return d.p; };
  const s = newSink();
  show(html`<${Probe} path="/api/fundraising/summary" params=${{ from: '2026-12-01' }} sink=${s} />`);
  await until(() => waits['/api/fundraising/summary?from=2026-12-01'], 1000, 'req 1');
  waits['/api/fundraising/summary?from=2026-12-01'].res(jsonRes(200, { v: 1 }));
  await until(() => s.r.data && s.r.data.v === 1, 1000, 'v1');
  show(html`<${Probe} path="/api/fundraising/summary" params=${{ from: '2026-12-02' }} sink=${s} />`);
  await until(() => waits['/api/fundraising/summary?from=2026-12-02'], 1000, 'req 2');
  show(html`<${Probe} path="/api/fundraising/summary" params=${{ from: '2026-12-03' }} sink=${s} />`);
  await until(() => waits['/api/fundraising/summary?from=2026-12-03'], 1000, 'req 3');
  await tick();
  eq(s.r.data, { v: 1 }, 'old data stays while reloading'); eq(s.r.loading, true);
  waits['/api/fundraising/summary?from=2026-12-03'].res(jsonRes(200, { v: 3 }));
  await until(() => s.r.data.v === 3, 1000, 'v3');
  waits['/api/fundraising/summary?from=2026-12-02'].res(jsonRes(200, { v: 2 }));
  await sleep(50);
  eq(s.r.data, { v: 3 }, 'a late answer for old params is ignored');
  eq(s.r.loading, false);
  // Same params, two reloads: the slow first one must not overwrite the second.
  const order = [];
  fetchHandler = () => { const d = deferred(); order.push(d); return d.p; };
  s.r.reload(); s.r.reload();
  await until(() => order.length === 2, 1000, 'two reloads');
  order[1].res(jsonRes(200, { v: 'second' }));
  await until(() => s.r.data.v === 'second', 1000, 'second');
  order[0].res(jsonRes(200, { v: 'first' }));
  await sleep(50);
  eq(s.r.data.v, 'second', 'out of order reload ignored');
  clear();
});

await test('useApi: errors keep the old data; skip does not fetch', async () => {
  notes.length = 0;
  fetchHandler = () => jsonRes(200, { v: 1 });
  const s = newSink();
  show(html`<${Probe} path="/api/x" sink=${s} />`);
  await until(() => s.r.data, 1000, 'data');
  fetchHandler = () => jsonRes(500, { error: { code: 'internal', message: 'Something went wrong on our side.' } });
  await s.r.reload();
  await tick();
  eq(s.r.data, { v: 1 }); eq(s.r.error && s.r.error.status, 500); eq(notes.length, 1);
  fetchHandler = () => jsonRes(200, { v: 2 });
  await s.r.reload(); await tick();
  eq(s.r.error, null, 'error clears on success');
  clear();
  fetchLog.length = 0;
  const k = newSink();
  show(html`<${Probe} path="/api/y" skip=${true} sink=${k} />`);
  await sleep(60);
  eq(fetchLog.length, 0); eq(k.r.loading, false); eq(k.r.data, undefined);
  show(html`<${Probe} path="/api/y" skip=${false} sink=${k} />`);
  await until(() => k.r.data, 1000, 'loads when skip turns off');
  clear();
});

await test('useApi: live events reload at most every 250 ms with a trailing call', async () => {
  _resetLive(); FakeES.all.length = 0;
  fetchLog.length = 0;
  let n = 0;
  fetchHandler = () => jsonRes(200, { n: ++n });
  const s = newSink();
  show(html`<${Probe} path="/api/finance/summary" live=${['finance.*']} sink=${s} />`);
  await until(() => s.r.data, 1000, 'first load');
  await sleep(300);
  const es = lastES(); es.open();
  const startCount = fetchLog.length;
  es.send({ topic: 'inbox.message.new', data: {} });
  await sleep(40);
  eq(fetchLog.length, startCount, 'other topics do not reload');
  const t0 = Date.now();
  let lastEvent = 0;
  while (Date.now() - t0 < 1000) { es.send({ topic: 'finance.transaction.added', data: {} }); lastEvent = Date.now(); await sleep(25); }
  await sleep(400);
  const calls = fetchLog.slice(startCount).map((c) => c.at);
  ok(calls.length >= 4 && calls.length <= 6, `reloads during 1 s of events: ${calls.length}`);
  for (let i = 1; i < calls.length; i++) ok(calls[i] - calls[i - 1] >= 240, `gap ${calls[i] - calls[i - 1]} ms`);
  ok(calls[calls.length - 1] >= lastEvent, 'a trailing reload after the last event');
  ok(calls[0] - t0 < 60, 'the first event reloads at once');
  await until(() => s.r.data.n === n, 1000, 'shows the newest answer');
  clear();
});

// =====================================================================================================================
// store.js
await test('store: createStore and useStore', async () => {
  const st = createStore({ a: 1, b: { x: 1 } });
  const seen = [];
  const off = st.subscribe((v) => seen.push(v));
  st.set({ a: 2 });
  eq(st.get(), { a: 2, b: { x: 1 } }, 'merges plain objects');
  st.set((v) => ({ ...v, a: 3 }));
  eq(st.get().a, 3);
  const same = st.get(); st.set(() => same);
  eq(seen.length, 2, 'no call when nothing changed');
  off(); st.set({ a: 4 }); eq(seen.length, 2);
  const list = createStore([1, 2]); list.set([3]); eq(list.get(), [3], 'arrays are replaced');
  let renders = 0; let shown = null;
  function S() { const a = useStore(st, (v) => v.a); renders++; shown = a; return null; }
  show(html`<${S} />`); await tick();
  const r0 = renders;
  st.set({ b: { x: 2 } }); await tick();
  eq(renders, r0, 'unrelated change does not re-render');
  st.set({ a: 9 }); await tick();
  eq(shown, 9); eq(renders, r0 + 1);
  clear();
});

const BOOT_OK = {
  user: { id: 'usr_1', name: 'Ryan Rosario', email: 'r@example.org', role: 'staff', tone: 'mint', simple_view: false },
  campaign: { name: 'Lee for Senate', timezone: 'America/Chicago', sample_data: true },
  appearance: { theme: 'dark', text_size: 2 },
  version: '0.1.0', people_online: [{ id: 'usr_2', name: 'Ben' }],
};
async function boot(at, reply) {
  history.replaceState(history.state, '', at);
  fetchHandler = (c) => (c.url === '/api/bootstrap' ? (typeof reply === 'function' ? reply() : jsonRes(200, reply)) : jsonRes(200, {}));
  _resetSession();
  return loadSession();
}

await test('store: loadSession signed in fills the session and the appearance', async () => {
  _resetLive(); FakeES.all.length = 0;
  const s = await boot('/finance', BOOT_OK);
  eq(s.status, 'ready'); eq(location.pathname, '/finance', 'stays put');
  const v = sessionView();
  eq(v.user.name, 'Ryan Rosario'); eq(v.campaign.name, 'Lee for Senate'); eq(v.sampleData, true); eq(v.version, '0.1.0');
  eq(v.peopleOnline.length, 1); eq(v.simple, false);
  ok(v.can('edit_finance') && v.can('view_donors'), 'staff perms from the role');
  ok(!v.can('manage_settings') && !v.can('approve'), 'staff cannot manage or approve');
  ok(v.can(null), 'no permission needed');
  eq(F.getTimeZone(), 'America/Chicago', 'campaign zone set for formatting');
  const root = document.documentElement;
  eq(root.getAttribute('data-theme'), 'dark'); eq(root.getAttribute('data-text-size'), '2');
  eq(root.style.getPropertyValue('--text-scale'), '1.18'); ok(!root.hasAttribute('data-simple'));
  // Server-sent perms win over the role.
  const s2 = await boot('/finance', { ...BOOT_OK, perms: ['view_money', 'ManageSettings'] });
  eq(s2.perms, ['view_money', 'manage_settings']);
  F.setTimeZone('America/New_York');
});

await test('store: nobody has an account yet goes to /setup; signed out goes to /login with next', async () => {
  await boot('/finance/ledger?from=2026-12-01', { user: null, needs_setup: true });
  eq(location.pathname, '/setup'); eq(sessionStore.get().status, 'setup');
  await boot('/finance/ledger?from=2026-12-01', { user: null, needs_setup: false });
  eq(location.pathname, '/login'); eq(new URLSearchParams(location.search).get('next'), '/finance/ledger?from=2026-12-01');
  await boot('/team', () => jsonRes(401, { error: { code: 'unauthorized', message: 'Please sign in.' } }));
  eq(location.pathname, '/login'); eq(sessionStore.get().status, 'login');
  await boot('/invite/abc123', { user: null });
  eq(location.pathname, '/invite/abc123', 'invite pages work signed out');
  await boot('/login?next=%2Fschedule%2Fday', BOOT_OK);
  eq(location.pathname, '/schedule/day', 'signed in at /login goes to next');
  await boot('/login?next=https%3A%2F%2Fevil.example', BOOT_OK);
  eq(location.pathname, '/', 'next must be a path in this app');
  await boot('/setup', { user: null, needs_setup: false });
  eq(location.pathname, '/login', 'setup is done, so sign in');
  const e = await boot('/team', () => Promise.reject(new TypeError('offline')));
  eq(e.status, 'error'); eq(location.pathname, '/team');
});

await test('store: candidate simple view, setSimple saves and rolls back on failure', async () => {
  await boot('/', { ...BOOT_OK, user: { ...BOOT_OK.user, role: 'candidate', simple_view: 1 } });
  const v = sessionView();
  eq(v.simple, true); ok(document.documentElement.hasAttribute('data-simple'));
  ok(v.can('approve') && !v.can('edit_finance'), 'candidate perms');
  fetchLog.length = 0;
  fetchHandler = () => jsonRes(200, {});
  await setSimple(false);
  const c = fetchLog.pop();
  eq(c.method, 'PATCH'); eq(c.url, '/api/settings/appearance'); eq(JSON.parse(c.body), { simple_view: false });
  eq(sessionView().simple, false); ok(!document.documentElement.hasAttribute('data-simple'));
  fetchHandler = () => jsonRes(500, {});
  notes.length = 0;
  await rejects(setSimple(true));
  eq(sessionView().simple, false, 'rolled back'); ok(!document.documentElement.hasAttribute('data-simple'));
});

await test('store: the session refreshes on settings.changed and presence.changed', async () => {
  _resetLive(); FakeES.all.length = 0;
  await boot('/', BOOT_OK);
  const es = lastES(); es.open();
  let boots = 0;
  fetchHandler = (c) => { if (c.url === '/api/bootstrap') { boots++; return jsonRes(200, { ...BOOT_OK, campaign: { ...BOOT_OK.campaign, name: 'Renamed ' + boots } }); } return jsonRes(200, {}); };
  es.send({ topic: 'settings.changed', data: { key: 'campaign' } });
  es.send({ topic: 'presence.changed', data: {} });
  es.send({ topic: 'finance.transaction.added', data: {} });
  await until(() => boots === 1, 1500, 'one refresh');
  await sleep(400);
  eq(boots, 1, 'a burst gives one refresh');
  eq(sessionView().campaign.name, 'Renamed 1');
  F.setTimeZone('America/New_York');
});

await test('store: appearance auto follows the system; permsForRole matches the table', () => {
  applyAppearance({ theme: 'auto', textSize: 'large' });
  const sys = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  eq(document.documentElement.getAttribute('data-theme'), sys);
  eq(document.documentElement.getAttribute('data-theme-pref'), 'auto');
  eq(document.documentElement.getAttribute('data-text-size'), '1');
  eq(JSON.parse(localStorage.getItem('hq.appearance')).textSize, 1, 'cached for the next load');
  applyAppearance({ theme: 'light', textSize: 9 });
  eq(document.documentElement.getAttribute('data-text-size'), '3', 'clamped');
  eq(permsForRole('owner').length, PERMS.length);
  eq(permsForRole('viewer'), ['view_money']);
  ok(permsForRole('candidate').includes('use_call_time') && !permsForRole('candidate').includes('export_data'));
  ok(!permsForRole('staff').includes('approve') && permsForRole('staff').includes('send_broadcasts'));
  eq(permsForRole('nobody'), []);
  applyAppearance({ theme: 'light', textSize: 0 });
});

// =====================================================================================================================
// css.js
await test('css: loadCss adds a stylesheet once and resolves when loaded', async () => {
  const a = loadCss('/dev/lib-tests.css');
  const b = loadCss('/dev/lib-tests.css');
  ok(a === b, 'same promise');
  await a;
  eq(document.querySelectorAll('link[href="/dev/lib-tests.css"]').length, 1);
  eq(getComputedStyle(document.getElementById('out')).getPropertyValue('--lib-tests-loaded').trim(), '1');
  await rejects(loadCss('/dev/missing-file.css'));
  eq(document.querySelectorAll('link[href="/dev/missing-file.css"]').length, 0, 'a failed sheet is removed');
});

// =====================================================================================================================
// registry.js
const EXPECT = [
  ['/', 'home', 'home', '/js/pages/home/home.js'],
  ['/fundraising', 'fundraising', 'overview', '/js/pages/fundraising/overview.js'],
  ['/fundraising/refcodes', 'fundraising', 'refcodes', '/js/pages/fundraising/refcodes.js'],
  ['/fundraising/donors', 'fundraising', 'donors', '/js/pages/fundraising/donors.js'],
  ['/fundraising/donors/don_1', 'fundraising', 'donors', '/js/pages/fundraising/donor.js', { id: 'don_1' }],
  ['/fundraising/recurring', 'fundraising', 'recurring', '/js/pages/fundraising/recurring.js'],
  ['/fundraising/forms', 'fundraising', 'forms', '/js/pages/fundraising/forms.js'],
  ['/fundraising/map', 'fundraising', 'map', '/js/pages/fundraising/map.js'],
  ['/fundraising/calltime', 'fundraising', 'calltime', '/js/pages/fundraising/calltime.js'],
  ['/fundraising/calltime/ct_1', 'fundraising', 'calltime', '/js/pages/fundraising/calltime-detail.js', { id: 'ct_1' }],
  ['/fundraising/data', 'fundraising', 'data', '/js/pages/fundraising/data.js'],
  ['/finance', 'finance', 'overview', '/js/pages/finance/overview.js'],
  ['/finance/ledger', 'finance', 'ledger', '/js/pages/finance/ledger.js'],
  ['/finance/budget', 'finance', 'budget', '/js/pages/finance/budget.js'],
  ['/finance/reports', 'finance', 'reports', '/js/pages/finance/reports.js'],
  ['/finance/limits', 'finance', 'limits', '/js/pages/finance/limits.js'],
  ['/finance/forecast', 'finance', 'forecast', '/js/pages/finance/forecast.js'],
  ['/inbox', 'inbox', 'inbox', '/js/pages/inbox/inbox.js'],
  ['/inbox/con_7', 'inbox', 'inbox', '/js/pages/inbox/conversation.js', { contactId: 'con_7' }],
  ['/automations', 'automations', 'flows', '/js/pages/automations/flows.js'],
  ['/automations/flows/flw_1', 'automations', 'flows', '/js/pages/automations/flow-builder.js', { id: 'flw_1' }],
  ['/automations/growth', 'automations', 'growth', '/js/pages/automations/growth.js'],
  ['/automations/broadcasts', 'automations', 'broadcasts', '/js/pages/automations/broadcasts.js'],
  ['/automations/broadcasts/brd_1', 'automations', 'broadcasts', '/js/pages/automations/broadcast.js', { id: 'brd_1' }],
  ['/automations/sequences', 'automations', 'sequences', '/js/pages/automations/sequences.js'],
  ['/automations/people', 'automations', 'people', '/js/pages/automations/people.js'],
  ['/automations/people/con_1', 'automations', 'people', '/js/pages/automations/person.js', { id: 'con_1' }],
  ['/automations/insights', 'automations', 'insights', '/js/pages/automations/insights.js'],
  ['/automations/answers', 'automations', 'answers', '/js/pages/automations/answers.js'],
  ['/schedule', 'schedule', 'calendar', '/js/pages/schedule/calendar.js'],
  ['/schedule/requests', 'schedule', 'requests', '/js/pages/schedule/requests.js'],
  ['/schedule/day', 'schedule', 'day', '/js/pages/schedule/day.js'],
  ['/team', 'team', 'chat', '/js/pages/team/chat.js'],
  ['/team/tasks', 'team', 'tasks', '/js/pages/team/tasks.js'],
  ['/team/approvals', 'team', 'approvals', '/js/pages/team/approvals.js'],
  ['/team/activity', 'team', 'activity', '/js/pages/team/activity.js'],
  ['/settings', 'settings', 'campaign', '/js/pages/settings/campaign.js'],
  ['/settings/people', 'settings', 'people', '/js/pages/settings/people.js'],
  ['/settings/connections', 'settings', 'connections', '/js/pages/settings/connections.js'],
  ['/settings/connections/actblue', 'settings', 'connections', '/js/pages/settings/connection.js', { id: 'actblue' }],
  ['/settings/appearance', 'settings', 'appearance', '/js/pages/settings/appearance.js'],
  ['/settings/data', 'settings', 'data', '/js/pages/settings/data.js'],
];
await test('registry: every listed route resolves to its area, tab, page file and params', () => {
  for (const [path, area, tabId, file, params] of EXPECT) {
    const r = resolve(path);
    ok(r, 'no match for ' + path);
    eq([r.area.id, r.tab.id, r.file], [area, tabId, file], path);
    eq(r.params, params || {}, path + ' params');
    ok(typeof r.load === 'function', path + ' load');
    ok(!r.standalone, path);
  }
  eq(resolve('/automations/flows/flw_1').full, true, 'the flow builder is full screen');
  eq(resolve('/automations').full, false);
  eq(resolve('/finance/').tab.id, 'overview', 'trailing slash');
  eq(resolve('/finance/ledger?from=2026-12-01#x').tab.id, 'ledger', 'query and hash ignored');
  eq(ROUTES.filter((r) => !r.standalone).length, EXPECT.length, 'nothing extra in the shell');
});
await test('registry: standalone routes and unknown paths', () => {
  for (const [path, file, pub] of [['/login', '/js/pages/auth/login.js', true], ['/setup', '/js/pages/auth/setup.js', true],
    ['/invite/tok_1', '/js/pages/auth/invite.js', true], ['/welcome', '/js/pages/welcome/welcome.js', false], ['/simulator', '/js/pages/simulator/simulator.js', false]]) {
    const r = resolve(path);
    ok(r && r.standalone, path); eq(r.file, file); eq(r.public, pub, path); eq(r.area, null);
  }
  eq(resolve('/invite/tok_1').params, { token: 'tok_1' });
  for (const bad of ['/nope', '/fundraising/nope', '/fundraising/donors/1/extra', '/finances', '/inbox/a/b', '/api/bootstrap', '/invite', '/settings/connections/a/b']) {
    eq(resolve(bad), null, bad);
  }
});
await test('registry: areas in order with tones, icons, labels; simple view; connections; phone tabs', () => {
  eq(AREAS.map((a) => [a.id, a.href, a.tone, a.icon]), [
    ['home', '/', 'sky', 'house'], ['fundraising', '/fundraising', 'mint', 'hand-coins'], ['finance', '/finance', 'sage', 'landmark'],
    ['inbox', '/inbox', 'peach', 'messages-square'], ['automations', '/automations', 'lavender', 'workflow'],
    ['schedule', '/schedule', 'rose', 'calendar-days'], ['team', '/team', 'butter', 'users'], ['settings', '/settings', 'slate', 'settings']]);
  eq(AREAS[1].short, 'Money');
  eq(AREAS[1].tabs.map((t) => t.label), ['Overview', 'Ref codes', 'Donors', 'Recurring', 'Forms and tests', 'Map', 'Call time', 'ActBlue data']);
  const simple = ROUTES.filter((r) => r.simple).map((r) => r.path).sort();
  eq(simple, ['/', '/fundraising/calltime', '/fundraising/calltime/:id', '/schedule', '/schedule/day', '/team', '/team/approvals'].sort());
  for (const r of ROUTES) ok(r.perm === null || r.perm === undefined || PERMS.includes(r.perm), 'unknown permission ' + r.perm);
  eq(CONNECTIONS.map((c) => [c.id, c.file]), [['actblue', '/js/pages/settings/connections/actblue.js'], ['meta', '/js/pages/settings/connections/meta.js'],
    ['google', '/js/pages/settings/connections/google.js'], ['ai', '/js/pages/settings/connections/ai.js']]);
  ok(CONNECTIONS.every((c) => c.label && c.tone && c.icon));
  eq(PHONE_TABS.map((t) => t.label), ['Home', 'Money', 'Inbox', 'Schedule', 'More']);
  eq(STANDALONE.map((s) => s.path), ['/login', '/setup', '/invite/:token', '/welcome', '/simulator']);
});
await test('registry: hides areas and tabs a person may not see', () => {
  const can = (role) => (p) => !p || permsForRole(role).includes(p);
  const ids = (list) => list.map((a) => a.id + ':' + a.tabs.map((t) => t.id).join(','));
  eq(ids(visibleAreas(can('viewer'))), ['home:home', 'fundraising:overview,refcodes,forms,map', 'finance:overview,ledger,budget,reports,limits,forecast',
    'schedule:calendar,requests,day', 'settings:appearance']);
  eq(visibleAreas(can('viewer')).find((a) => a.id === 'settings').href, '/settings/appearance', 'href is the first visible tab');
  eq(ids(visibleAreas(can('candidate'), true)), ['home:home', 'fundraising:calltime', 'schedule:calendar,day', 'team:chat,approvals']);
  eq(visibleAreas(can('owner')).length, 8);
  ok(!allowed(resolve('/fundraising/donors'), can('viewer')), 'viewers never see donors');
  ok(allowed(resolve('/fundraising'), can('viewer')));
  ok(!allowed(resolve('/settings/people'), can('staff')));
  ok(!allowed(null, can('owner')));
  eq(phoneTabs(can('owner')).map((t) => t.label), ['Home', 'Money', 'Inbox', 'Schedule', 'More']);
  eq(phoneTabs(can('owner')).pop().areas.map((a) => a.id), ['finance', 'automations', 'team', 'settings']);
  eq(phoneTabs(can('viewer')).map((t) => t.label), ['Home', 'Money', 'Schedule', 'More'], 'no inbox for viewers');
});
await test('registry: load() imports the page module and can retry after a failure', async () => {
  const r = resolve('/nothing-here');
  eq(r, null);
  const home = resolve('/');
  await rejects(home.load(), () => {});       // the page file is made by another builder; here it is missing
  await rejects(home.load(true), () => {});   // a retry imports again instead of reusing the failure
});

// =====================================================================================================================
history.replaceState(history.state, '', startUrl);
clear();
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
window.__results = { pass, fail, results };
out.innerHTML = '';
const head = document.createElement('h1');
head.textContent = `${pass} passed, ${fail} failed`;
head.className = fail ? 'bad' : 'good';
out.appendChild(head);
for (const r of results) {
  const li = document.createElement('div');
  li.className = r.ok ? 'good' : 'bad';
  li.textContent = (r.ok ? 'Pass  ' : 'Fail  ') + r.name + (r.ok ? `  (${r.ms} ms)` : '');
  out.appendChild(li);
  if (!r.ok) { const pre = document.createElement('pre'); pre.textContent = r.error; out.appendChild(pre); }
}
