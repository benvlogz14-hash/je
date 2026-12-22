// Live updates: one shared EventSource on /api/events, opened on first use. Pages subscribe to topic patterns
// ("finance.*", "actblue.contribution.new", "*") with onLive or useLive. Reconnects with a growing delay, exposes a
// `connection` signal ('online' | 'reconnecting') for the shell, and closes while the tab has been hidden a while.
//
// Wire format: each SSE message's data is JSON `{ "topic": "...", "data": {...}, "at": "..." }` (unnamed messages).
// Named SSE events (`event: <topic>`) for the known topics are accepted too. Handlers get `{ topic, data, at }`.

import { useEffect, useRef, useState } from './html.js';
import { DEMO } from './demo.js';

const URL_EVENTS = '/api/events';
let hiddenCloseMs = 3 * 60 * 1000;
const DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];

// Topics from ARCHITECTURE.md, listened to by name in case the server sends named events.
export const KNOWN_TOPICS = [
  'actblue.contribution.new', 'actblue.import.progress', 'fundraising.goal.changed', 'finance.transaction.added',
  'inbox.message.new', 'inbox.conversation.changed', 'flows.flow.changed', 'flows.run.changed', 'broadcasts.broadcast.changed',
  'schedule.event.changed', 'team.chat.new', 'team.task.changed', 'team.approval.changed', 'team.activity.new',
  'team.note.changed', 'team.note.arranged', 'home.announcement.changed',
  'notify.new', 'jobs.progress', 'settings.changed', 'presence.changed',
];

const subs = new Set();          // { test, fn }
const reconnectSubs = new Set(); // fn()
const connSubs = new Set();      // fn(state)
let source = null;
let state = 'online';
let attempt = 0;
let retryTimer = null;
let hiddenTimer = null;
let closedForHidden = false;
let everOpened = false;
let started = false;

/** True when `topic` matches one of `patterns` ("*", "finance.*", "finance.transaction.*", exact names). */
export function matchTopic(patterns, topic) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  for (const p of list) {
    if (!p) continue;
    if (p === '*' || p === topic) return true;
    if (p.endsWith('.*') && topic.startsWith(p.slice(0, -1))) return true;
    if (p.endsWith('*') && !p.endsWith('.*') && topic.startsWith(p.slice(0, -1))) return true;
  }
  return false;
}

function setState(next) {
  if (state === next) return;
  state = next;
  for (const fn of [...connSubs]) { try { fn(state); } catch (e) { console.error(e); } }
}

/** The connection signal: `connection.value`, `connection.subscribe(fn)` (returns an unsubscribe function). */
export const connection = {
  get value() { return state; },
  subscribe(fn) { connSubs.add(fn); return () => connSubs.delete(fn); },
};

/** Hook for the shell: 'online' or 'reconnecting'. */
export function useConnection() {
  const [v, setV] = useState(state);
  useEffect(() => { setV(state); return connection.subscribe(setV); }, []);
  return v;
}

function deliver(topic, data, at) {
  if (!topic) return;
  const ev = { topic, data: data ?? {}, at: at || new Date().toISOString() };
  for (const s of [...subs]) {
    if (!subs.has(s)) continue;
    if (matchTopic(s.patterns, topic)) {
      try { s.fn(ev); } catch (e) { console.error('A live update handler failed', e); }
    }
  }
}

function onMessage(e, namedTopic) {
  let body = null;
  try { body = e.data ? JSON.parse(e.data) : null; } catch { body = null; }
  if (namedTopic) {
    const inner = body && typeof body === 'object' && 'data' in body && ('topic' in body) ? body.data : body;
    deliver(namedTopic, inner, body && body.at);
    return;
  }
  if (!body || typeof body !== 'object') return;
  const topic = body.topic || body.type || body.event;
  deliver(topic, 'data' in body ? body.data : body.payload, body.at);
}

function open() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (source) return;
  const ES = globalThis.EventSource;
  if (!ES) return;
  let es;
  try { es = new ES(URL_EVENTS); } catch (e) { scheduleRetry(); return; }
  source = es;
  es.onopen = () => {
    if (source !== es) return;
    const wasDown = state !== 'online' || closedForHidden;
    attempt = 0;
    closedForHidden = false;
    setState('online');
    if (everOpened && wasDown) for (const fn of [...reconnectSubs]) { try { fn(); } catch (err) { console.error(err); } }
    everOpened = true;
  };
  es.onmessage = (e) => { if (source === es) onMessage(e, null); };
  for (const t of KNOWN_TOPICS) es.addEventListener(t, (e) => { if (source === es) onMessage(e, t); });
  es.onerror = () => {
    if (source !== es) return;
    // We manage reconnects ourselves so the delay grows and a closed stream (for example after a 401) is retried.
    try { es.close(); } catch {}
    source = null;
    setState('reconnecting');
    scheduleRetry();
  };
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  if (closedForHidden) return;
  const delay = DELAYS[Math.min(attempt, DELAYS.length - 1)];
  attempt++;
  retryTimer = setTimeout(open, delay);
}

function closeForHidden() {
  closedForHidden = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  if (source) { try { source.close(); } catch {} source = null; }
}

function onVisibility() {
  if (document.visibilityState === 'hidden') {
    clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(closeForHidden, hiddenCloseMs);
  } else {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
    if (closedForHidden) { attempt = 0; open(); }
  }
}

function ensureStarted() {
  if (started) return;
  if (DEMO) { started = true; return; } // the demo has no server to listen to
  started = true;
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  open();
}

/** Subscribe to topics. Returns a function that unsubscribes. Opens the shared stream on first use. */
export function onLive(patterns, fn) {
  const s = { patterns: Array.isArray(patterns) ? patterns : [patterns], fn };
  subs.add(s);
  ensureStarted();
  return () => subs.delete(s);
}

/** Called after the stream comes back from a drop (events may have been missed: reload what you show). */
export function onReconnect(fn) {
  reconnectSubs.add(fn);
  ensureStarted();
  return () => reconnectSubs.delete(fn);
}

/** Hook form of onLive. The latest `fn` is always called; it re-subscribes only when the patterns change. */
export function useLive(patterns, fn) {
  const ref = useRef(fn);
  ref.current = fn;
  const key = (Array.isArray(patterns) ? patterns : [patterns]).filter(Boolean).join('|');
  useEffect(() => {
    if (!key) return undefined;
    return onLive(key.split('|'), (ev) => ref.current && ref.current(ev));
  }, [key]);
}

/** Open the stream now (the shell may call this once signed in). */
export function startLive() { ensureStarted(); }

/** For tests: forget the stream and every subscriber. */
export function _resetLive() {
  if (source) { try { source.close(); } catch {} }
  source = null;
  clearTimeout(retryTimer); clearTimeout(hiddenTimer);
  retryTimer = hiddenTimer = null;
  subs.clear(); reconnectSubs.clear(); connSubs.clear();
  state = 'online'; attempt = 0; closedForHidden = false; everOpened = false;
  if (started && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  started = false;
}

/** For tests: the delays used between reconnect attempts, and the internal state. */
export const _liveInternals = {
  DELAYS,
  get hiddenCloseMs() { return hiddenCloseMs; },
  set hiddenCloseMs(v) { hiddenCloseMs = v; },
  get source() { return source; },
  get attempt() { return attempt; },
  get closedForHidden() { return closedForHidden; },
  closeForHidden, onVisibility,
};
