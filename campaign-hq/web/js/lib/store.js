// Shared state: a tiny createStore()/useStore(), and the session (who is signed in, the campaign, what they may do,
// appearance). loadSession() calls /api/bootstrap and handles its three cases: signed in; nobody has an account yet
// (go to /setup); not signed in (go to /login). The session stays fresh on `settings.changed` and `presence.changed`.
//
// /api/bootstrap reply this file reads (missing keys are tolerated):
//   { user: { id, name, email, role, title, tone, simple_view } | null,
//     needs_setup: bool,                          // true when nobody has an account yet
//     campaign: { name, candidate_name, timezone, sample_data, ... },
//     perms: ["view_money", ...],                 // optional; worked out from the role when absent
//     appearance: { theme: "light" | "dark" | "auto", text_size: -1..3 },
//     sample_data: bool, version: "1.2.0", people_online: [{ id, name, tone }] }

import { useState, useEffect, useRef } from '/js/lib/html.js';
import { api, ApiError } from '/js/lib/api.js';
import { onLive } from '/js/lib/live.js';
import { setTimeZone } from '/js/lib/format.js';

// ---- createStore ----

const isPlain = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/**
 * createStore(initial) gives { get, set, subscribe }. `set(fn)` replaces with fn(state); `set(value)` shallow-merges a
 * plain object into a plain-object state and replaces anything else. Subscribers run only when the state changed.
 */
export function createStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get: () => state,
    set(next) {
      const value = typeof next === 'function' ? next(state) : (isPlain(next) && isPlain(state) ? { ...state, ...next } : next);
      if (Object.is(value, state)) return state;
      state = value;
      for (const fn of [...subs]) { try { fn(state); } catch (e) { console.error(e); } }
      return state;
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

/** Re-renders when `selector(state)` changes (compared with Object.is, or `equal`). */
export function useStore(store, selector = (s) => s, equal = Object.is) {
  const sel = useRef(selector);
  sel.current = selector;
  const [value, setValue] = useState(() => selector(store.get()));
  const last = useRef(value);
  useEffect(() => {
    const check = (s) => {
      const v = sel.current(s);
      if (!equal(v, last.current)) { last.current = v; setValue(() => v); }
    };
    check(store.get());
    return store.subscribe(check);
  }, [store]);
  return value;
}

// ---- permissions ----

export const PERMS = ['view_money', 'view_donors', 'export_data', 'edit_fundraising', 'use_call_time', 'edit_finance', 'view_inbox',
  'reply_inbox', 'edit_automations', 'send_broadcasts', 'approve', 'edit_schedule', 'use_team', 'use_ai', 'manage_people',
  'manage_connections', 'manage_settings'];

// The table in ARCHITECTURE.md, used when the server does not send `perms`.
const ROLE_PERMS = {
  owner: PERMS,
  admin: PERMS,
  staff: ['view_money', 'view_donors', 'edit_fundraising', 'use_call_time', 'edit_finance', 'view_inbox', 'reply_inbox',
    'edit_automations', 'send_broadcasts', 'edit_schedule', 'use_team', 'use_ai'],
  candidate: ['view_money', 'view_donors', 'use_call_time', 'view_inbox', 'reply_inbox', 'approve', 'edit_schedule', 'use_team', 'use_ai'],
  viewer: ['view_money'],
};
export function permsForRole(role) { return [...(ROLE_PERMS[role] || [])]; }

function normPerms(perms, role) {
  if (Array.isArray(perms)) return perms.map((p) => String(p).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());
  if (perms && typeof perms === 'object') return Object.keys(perms).filter((k) => perms[k]);
  return permsForRole(role);
}

// ---- appearance ----

const TEXT_SCALE = { '-1': 0.92, 0: 1, 1: 1.08, 2: 1.18, 3: 1.3 };
const TEXT_NAMES = { small: -1, default: 0, normal: 0, large: 1, larger: 2, largest: 3 };
const CACHE_KEY = 'hq.appearance';
let mql = null;
let applied = { theme: 'auto', textSize: 0, simple: false };

function textStep(v) {
  if (typeof v === 'string' && v in TEXT_NAMES) return TEXT_NAMES[v];
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(-1, Math.min(3, n)) : 0;
}

function systemDark() {
  if (!mql && typeof matchMedia === 'function') {
    mql = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (applied.theme === 'auto') applyAppearance(applied); };
    if (mql.addEventListener) mql.addEventListener('change', onChange); else if (mql.addListener) mql.addListener(onChange);
  }
  return !!(mql && mql.matches);
}

/**
 * Put the appearance on <html>: data-theme="light|dark" (auto follows the system; the choice itself is in
 * data-theme-pref), data-simple when the candidate's simple view is on, data-text-size="-1..3" and --text-scale.
 */
export function applyAppearance({ theme = 'auto', textSize = 0, simple = false } = {}) {
  const pref = ['light', 'dark', 'auto'].includes(theme) ? theme : 'auto';
  const step = textStep(textSize);
  applied = { theme: pref, textSize: step, simple: !!simple };
  const root = document.documentElement;
  const resolved = pref === 'auto' ? (systemDark() ? 'dark' : 'light') : pref;
  root.setAttribute('data-theme', 'light');
  root.setAttribute('data-theme-pref', pref);
  root.setAttribute('data-text-size', String(step));
  root.style.setProperty('--text-scale', String(TEXT_SCALE[step]));
  if (simple) root.setAttribute('data-simple', ''); else root.removeAttribute('data-simple');
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(applied)); } catch {}
  return applied;
}

// ---- the session ----

const empty = {
  status: 'loading',   // loading | ready | setup | login | error
  user: null, campaign: null, perms: [], simple: false, sampleData: false, version: '', peopleOnline: [],
  appearance: { theme: 'auto', textSize: 0 }, error: null,
};
export const sessionStore = createStore({ ...empty });

function fromBootstrap(b) {
  const user = b.user || null;
  const campaign = b.campaign || {};
  const ap = b.appearance || {};
  const appearance = { theme: ap.theme || 'auto', textSize: textStep(ap.text_size ?? ap.textSize ?? 0) };
  const simple = !!(user && (user.simple_view === true || user.simple_view === 1));
  const online = b.people_online ?? b.peopleOnline ?? [];
  return {
    status: user ? 'ready' : (b.needs_setup || b.setup_needed || b.setup ? 'setup' : 'login'),
    user,
    campaign,
    perms: user ? normPerms(b.perms, user.role) : [],
    simple,
    sampleData: !!(b.sample_data ?? campaign.sample_data),
    setupCodeRequired: b.setup_code_required === true,
    version: b.version || '',
    peopleOnline: Array.isArray(online) ? online : [],
    appearance,
    error: null,
  };
}

const PUBLIC = /^\/(login|setup|invite|walk)(\/|$)/;
let liveHooked = false;
let refreshTimer = null;

function go(path) {
  // Imported lazily so this file has no hard dependency on the router (and tests can stub it).
  return import('/js/lib/router.js').then((r) => r.navigate(path, { replace: true }));
}

/**
 * Load who is signed in. With `redirect` (default true) it sends the person to /setup or /login as needed, and away
 * from those pages once signed in. Resolves to the session state; status tells which case happened.
 */
export async function loadSession({ redirect = true } = {}) {
  let b;
  try {
    b = await api.get('/api/bootstrap', null, { quiet: true, noRedirect: true });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) b = { user: null, needs_setup: false };
    else {
      sessionStore.set({ status: 'error', error: e });
      return sessionStore.get();
    }
  }
  const next = fromBootstrap(b || {});
  sessionStore.set(next);
  if (next.campaign && next.campaign.timezone) setTimeZone(next.campaign.timezone);
  applyAppearance({ ...next.appearance, simple: next.simple });
  if (redirect) await redirectFor(next.status);
  if (next.status === 'ready') hookLive();
  return sessionStore.get();
}

function redirectFor(status) {
  const path = location.pathname;
  const params = new URLSearchParams(location.search);
  if (status === 'setup' && path !== '/setup') return go('/setup');
  if (status === 'login' && !PUBLIC.test(path)) {
    return go('/login?next=' + encodeURIComponent(path + location.search + location.hash));
  }
  if (status === 'login' && path === '/setup') return go('/login');
  if (status === 'ready' && (path === '/login' || path === '/setup')) {
    const n = params.get('next');
    return go(n && n.startsWith('/') && !n.startsWith('//') ? n : '/');
  }
  return null;
}

function hookLive() {
  if (liveHooked) return;
  liveHooked = true;
  onLive(['settings.changed', 'presence.changed'], () => {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; loadSession({ redirect: false }); }, 300);
  });
}

/** Turn the candidate's simple view on or off for the signed-in person (saved on the server). */
export async function setSimple(on) {
  const s = sessionStore.get();
  const before = s.simple;
  sessionStore.set({ simple: !!on, user: s.user ? { ...s.user, simple_view: !!on } : s.user });
  applyAppearance({ ...s.appearance, simple: !!on });
  try {
    await api.patch('/api/settings/appearance', { simple_view: !!on });
  } catch (e) {
    const cur = sessionStore.get();
    sessionStore.set({ simple: before, user: cur.user ? { ...cur.user, simple_view: before } : cur.user });
    applyAppearance({ ...cur.appearance, simple: before });
    throw e;
  }
}

/** Change the theme or text size right away (pages save it with PATCH /api/settings/appearance themselves). */
export function setAppearance(patch) {
  const s = sessionStore.get();
  const appearance = { ...s.appearance, ...patch };
  sessionStore.set({ appearance });
  applyAppearance({ ...appearance, simple: s.simple });
}

function canFor(perms) { return (perm) => !perm || perms.includes(perm); }

/** The session for pages: { user, campaign, perms, can(perm), simple, sampleData, version, peopleOnline, setSimple(bool) }. */
export function useSession() {
  const s = useStore(sessionStore);
  return sessionView(s);
}

const viewCache = new WeakMap();
/** The same object useSession gives, from a state value (for code outside components). */
export function sessionView(s = sessionStore.get()) {
  let v = viewCache.get(s);
  if (!v) {
    v = {
      status: s.status, user: s.user, campaign: s.campaign, perms: s.perms, can: canFor(s.perms), simple: s.simple,
      sampleData: s.sampleData, setupCodeRequired: !!s.setupCodeRequired, version: s.version, peopleOnline: s.peopleOnline, appearance: s.appearance, error: s.error,
      setSimple, setAppearance,
    };
    viewCache.set(s, v);
  }
  return v;
}

/** For tests: back to the start. */
export function _resetSession() {
  sessionStore.set(() => ({ ...empty }));
  liveHooked = false;
  clearTimeout(refreshTimer); refreshTimer = null;
}
