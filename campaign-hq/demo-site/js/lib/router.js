// History API routing: navigate(), useRoute(), <Link>, matchPath(), scroll restore (back returns to where you were,
// a new page starts at the top) and useLeaveGuard() which asks before leaving a page with unsaved work
// (in-app links, the back button and closing the tab).

import { html, useState, useEffect, useRef } from './html.js';
import { appLoc, hashHref } from './demo.js';
const APP = 'http://app.local'; // demo: pages live after the # so any folder and any reload work

const subs = new Set();
const guards = new Set();          // { ref: { when, message } }
const scrolls = new Map();         // history entry key -> { x, y }
let paramsResolver = () => ({});
let scrollEl = null;
let leaveConfirm = (message) => window.confirm(message);
let ignorePops = 0;
let pending = null;                // { target: 'top' | {x,y} | {hash}, at }
let snapshot = null;

const newKey = () => Math.random().toString(36).slice(2, 10);

function hq() { return (history.state && history.state.hq) || null; }
function ensureEntry() {
  if (!hq()) history.replaceState({ ...(history.state || {}), hq: { key: newKey(), idx: 0 } }, '');
}
if (typeof history !== 'undefined') {
  try { history.scrollRestoration = 'manual'; } catch {}
  ensureEntry();
}

// ---- matching ----

const trim = (p) => (p.length > 1 && p.endsWith('/') ? p.replace(/\/+$/, '') || '/' : p);

/** matchPath('/donors/:id', '/donors/don_1') gives { id: 'don_1' }; a trailing '*' takes the rest; no match gives null. */
export function matchPath(pattern, path) {
  const ps = trim(pattern).split('/').filter(Boolean);
  const xs = trim((path || '/').split(/[?#]/)[0]).split('/').filter(Boolean);
  const params = {};
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p === '*' && i === ps.length - 1) {
      params['*'] = xs.slice(i).map(safeDecode).join('/');
      return params;
    }
    if (i >= xs.length) return null;
    if (p.startsWith(':')) {
      const v = safeDecode(xs[i]);
      if (!v) return null;
      params[p.slice(1)] = v;
    } else if (p !== xs[i]) return null;
  }
  return xs.length === ps.length ? params : null;
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

// ---- the current route ----

function parseQuery(search) {
  const q = {};
  new URLSearchParams(search).forEach((v, k) => { q[k] = v; });
  return q;
}

function compute() {
  const L = appLoc();
  const path = trim(L.pathname) || '/';
  let params = {};
  try { params = paramsResolver(path) || {}; } catch { params = {}; }
  return { path, params, query: parseQuery(L.search), hash: L.hash ? safeDecode(L.hash.slice(1)) : '', search: L.search };
}

/** The route right now: { path, params, query, hash }. */
export function currentRoute() {
  if (!snapshot) snapshot = compute();
  return snapshot;
}

function notify() {
  snapshot = compute();
  for (const fn of [...subs]) { try { fn(snapshot); } catch (e) { console.error(e); } }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => restoreScroll());
}

/** Subscribe to route changes; returns an unsubscribe function. */
export function onRoute(fn) { subs.add(fn); return () => subs.delete(fn); }

/** How `params` are worked out for useRoute (main.js points this at the registry). */
export function setParamsResolver(fn) { paramsResolver = fn || (() => ({})); snapshot = null; }

/** Hook: { path, params, query, hash }, re-rendering on every change. */
export function useRoute() {
  const [r, setR] = useState(currentRoute);
  useEffect(() => { setR(currentRoute()); return onRoute(setR); }, []);
  return r;
}

// ---- scroll ----

/** The element that scrolls pages (default: the document). The shell may set its own scroll container. */
export function setScrollElement(el) { scrollEl = el; }
function scroller() {
  const el = typeof scrollEl === 'function' ? scrollEl() : scrollEl;
  return el || document.scrollingElement || document.documentElement;
}
function saveScroll() {
  const e = hq();
  if (!e) return;
  const el = scroller();
  scrolls.set(e.key, { x: el.scrollLeft, y: el.scrollTop });
}
/** Apply the scroll position the last navigation asked for (top for a new page, the saved spot when going back). */
export function restoreScroll() {
  if (!pending || Date.now() - pending.at > 3000) return;
  const el = scroller();
  const t = pending.target;
  if (t === 'top') { el.scrollTop = 0; el.scrollLeft = 0; return; }
  if (t.hash) {
    const node = document.getElementById(t.hash);
    if (node) node.scrollIntoView();
    return;
  }
  el.scrollLeft = t.x; el.scrollTop = t.y;
}
/** For tests: the saved spot for the current entry. */
export function _savedScroll() { const e = hq(); return e ? scrolls.get(e.key) : undefined; }

// ---- leaving ----

function activeGuard() {
  for (const g of guards) if (g.ref.when) return g.ref;
  return null;
}
/** How a leave guard asks (`fn(message)` gives a boolean or a promise of one). Default: the browser's confirm. */
export function setLeaveConfirm(fn) { leaveConfirm = fn || ((m) => window.confirm(m)); }

function ask(cont) {
  const g = activeGuard();
  if (!g) return cont(true);
  const answer = leaveConfirm(g.message);
  if (answer && typeof answer.then === 'function') return answer.then((ok) => cont(!!ok));
  return cont(!!answer);
}

function onBeforeUnload(e) {
  const g = activeGuard();
  if (!g) return undefined;
  e.preventDefault();
  e.returnValue = g.message;
  return g.message;
}

/** Ask before leaving this page while `when` is true. */
export function useLeaveGuard(when, message = 'You have changes that are not saved. Leave this page anyway?') {
  const ref = useRef({ when, message });
  ref.current.when = !!when;
  ref.current.message = message;
  useEffect(() => {
    const g = { ref: ref.current };
    guards.add(g);
    if (guards.size === 1) window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      guards.delete(g);
      if (guards.size === 0) window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);
}

// ---- moving around ----

/**
 * Go to `to` ("/finance/ledger?from=2026-12-01"). `{ replace }` swaps the current history entry.
 * Returns a promise of true (moved) or false (the person chose to stay); the move itself happens right away
 * unless a leave guard has to wait for an answer.
 */
export function navigate(to, opts = {}) {
  const L0 = appLoc();
  const raw = String(to);
  const url = new URL(raw.startsWith('#/') ? raw.slice(1) : raw, APP + L0.pathname + L0.search);
  if (url.origin !== APP) { window.open(url.href, '_blank', 'noopener'); return Promise.resolve(true); }
  const next = url.pathname + url.search + url.hash;
  const here = L0.pathname + L0.search + L0.hash;
  const pathChanges = trim(url.pathname) !== trim(L0.pathname);
  const go = (ok) => {
    if (!ok) return false;
    saveScroll();
    const cur = hq() || { idx: 0 };
    if (opts.replace || next === here) {
      history.replaceState({ ...(opts.state || {}), hq: { key: cur.key || newKey(), idx: cur.idx } }, '', '#' + next);
      if (pathChanges) pending = { target: 'top', at: Date.now() };
    } else {
      history.pushState({ ...(opts.state || {}), hq: { key: newKey(), idx: cur.idx + 1 } }, '', '#' + next);
      pending = { target: url.hash && !pathChanges ? { hash: safeDecode(url.hash.slice(1)) } : 'top', at: Date.now() };
    }
    notify();
    return true;
  };
  const res = pathChanges ? ask(go) : go(true);
  return Promise.resolve(res);
}

/** Change some of the query string (null removes a key). Replaces the history entry by default. */
export function setQuery(patch, opts = { replace: true }) {
  const L = appLoc();
  const q = new URLSearchParams(L.search);
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null || v === undefined || v === '') q.delete(k); else q.set(k, String(v));
  }
  const s = q.toString();
  return navigate(L.pathname + (s ? '?' + s : '') + L.hash, opts);
}

/** One step back in history (or to `fallback` when this is the first page). */
export function back(fallback = '/') {
  const e = hq();
  if (e && e.idx > 0) history.back(); else navigate(fallback, { replace: true });
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (ev) => {
    if (ignorePops > 0) { ignorePops--; return; }
    const to = (ev.state && ev.state.hq) || null;
    const prev = snapshot || compute();
    const pathChanges = trim(appLoc().pathname) !== prev.path;
    const finish = (ok) => {
      if (!ok) {
        // Put the address back where it was: go the same number of steps the other way.
        const delta = to && typeof to.idx === 'number' && prevIdx !== null ? prevIdx - to.idx : 1;
        if (delta) { ignorePops++; history.go(delta); }
        return false;
      }
      if (prevKey) scrolls.set(prevKey, prevScroll);
      if (!to) ensureEntry();
      const key = (hq() || {}).key;
      const saved = key && scrolls.get(key);
      pending = { target: saved || 'top', at: Date.now() };
      notify();
      return true;
    };
    const prevIdx = lastEntry ? lastEntry.idx : null;
    const prevKey = lastEntry ? lastEntry.key : null;
    const el = scroller();
    const prevScroll = { x: el.scrollLeft, y: el.scrollTop };
    if (pathChanges) ask(finish); else finish(true);
  });
}

// The entry we are on, kept so popstate knows where it came from.
let lastEntry = typeof history !== 'undefined' ? hq() : null;
onRoute(() => { lastEntry = hq(); });

/** A real anchor that only takes over plain left clicks on addresses inside the app. */
export function Link({ href, replace, children, onClick, target, ...rest }) {
  const handle = (e) => {
    if (onClick) onClick(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (target && target !== '_self') return;
    if (rest.download !== undefined && rest.download !== false) return;
    if (!href) return;
    let url;
    const L = appLoc();
    try { url = new URL(String(href).replace(/^#(?=\/)/, ''), APP + L.pathname + L.search); } catch { return; }
    if (url.origin !== APP) return;
    if (/^\/(api|hooks|oauth|l|files|dev|auth|legal)(\/|$)/.test(url.pathname)) return; // server pages, not app pages
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash, { replace });
  };
  return html`<a href=${hashHref(href)} target=${target} onClick=${handle} ...${rest}>${children}</a>`;
}
