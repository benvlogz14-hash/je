// Talking to the Campaign HQ server: `api.get/post/patch/put/del/upload` and the `useApi` hook.
// Same-origin cookies, the `X-HQ-Request: 1` header on every request, JSON in and out, `ApiError { status, code, message }`.
// Errors are shown through a pluggable notifier (the kit points it at its toast) unless `{ quiet: true }`.
// A 401 calls a pluggable handler (by default: go to /login?next=<this page>).
//
// Paths: "/api/finance/summary" is used as is; "/finance/summary" is read as "/api/finance/summary".

import { useState, useEffect, useRef, useCallback } from './html.js';
import { onLive, onReconnect } from './live.js';
import { DEMO, demoRequest, appLoc } from './demo.js';

export const NETWORK_MESSAGE = 'We could not reach Campaign HQ. Check your connection and try again.';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const FALLBACK = {
  400: 'That did not work. Check what you entered and try again.',
  401: 'Please sign in again.',
  403: 'You do not have permission to do that.',
  404: 'We could not find that.',
  409: 'Someone else changed this at the same time. Reload and try again.',
  413: 'That file is too big.',
  422: 'Some of the details need fixing.',
  429: 'Too many tries. Wait a moment and try again.',
  502: 'An outside service did not answer. Try again in a moment.',
  503: 'Campaign HQ is busy. Try again in a moment.',
};
const fallbackMessage = (status) => FALLBACK[status] || (status >= 500 ? 'Something went wrong on our side.' : 'That did not work. Try again.');
const fallbackCode = (status) => ({ 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'unprocessable', 429: 'too_many' }[status] || (status >= 500 ? 'server' : 'error'));

// ---- pluggable notifier and 401 handler ----

let notifier = (message) => console.warn(message);
let lastNote = { message: '', at: 0 };
/** `fn(message, { tone: 'bad' })`: how an error is shown (the kit sets this to its toast). */
export function setErrorNotifier(fn) { notifier = typeof fn === 'function' ? fn : notifier; }
function notifyError(message) {
  const now = Date.now();
  if (message === lastNote.message && now - lastNote.at < 2000) return; // one toast for a burst of the same failure
  lastNote = { message, at: now };
  try { notifier(message, { tone: 'bad' }); } catch (e) { console.error(e); }
}

function defaultUnauthorized() {
  if (DEMO) return; // nobody signs in to the demo
  const here = location.pathname + location.search + location.hash;
  if (location.pathname === '/login') return;
  location.assign('/login?next=' + encodeURIComponent(here));
}
let unauthorized = defaultUnauthorized;
/** `fn(error)`: what to do when the server says the person is not signed in. */
export function setUnauthorizedHandler(fn) { unauthorized = typeof fn === 'function' ? fn : defaultUnauthorized; }

// ---- building requests ----

export function apiPath(path) {
  if (/^https?:\/\//.test(path)) return path;
  const p = path.startsWith('/') ? path : '/' + path;
  return p === '/api' || p.startsWith('/api/') ? p : '/api' + p;
}

/** Turns `{ a: 1, tags: ['x','y'], skip: null }` into "a=1&tags=x&tags=y" (empty values are left out). */
export function queryString(params) {
  if (!params) return '';
  const q = new URLSearchParams();
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => x !== undefined && x !== null && q.append(k, String(x)));
    else q.append(k, String(v));
  }
  return q.toString();
}

function withQuery(path, params) {
  const qs = queryString(params);
  if (!qs) return path;
  return path + (path.includes('?') ? '&' : '?') + qs;
}

const isAuthPath = (url) => /^\/api\/(auth\/|bootstrap\b)/.test(url);

function handleFailure(err, url, opts) {
  if (err.status === 401 && !isAuthPath(url) && !opts.noRedirect) {
    try { unauthorized(err); } catch (e) { console.error(e); }
    return;
  }
  if (!opts.quiet) notifyError(err.message);
}

async function readBody(res) {
  if (res.status === 204 || res.status === 205) return null;
  const type = res.headers.get('content-type') || '';
  const text = await res.text();
  if (!text) return null;
  if (type.includes('json')) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return text;
}

function errorFrom(status, body) {
  const e = body && typeof body === 'object' ? (body.error && typeof body.error === 'object' ? body.error : body) : null;
  const message = (e && typeof e.message === 'string' && e.message) || fallbackMessage(status);
  const code = (e && typeof e.code === 'string' && e.code) || fallbackCode(status);
  return new ApiError(status, code, message, e && e.details);
}

/** The core request. `opts`: { quiet, noRedirect, signal, headers }. */
export async function request(method, path, body, opts = {}) {
  const url = apiPath(path);
  if (DEMO) return demoRequest(method, url, body);
  const headers = { 'X-HQ-Request': '1', Accept: 'application/json', ...(opts.headers || {}) };
  let payload;
  if (body !== undefined && body !== null) {
    if (body instanceof FormData || body instanceof Blob || body instanceof URLSearchParams || body instanceof ArrayBuffer) payload = body;
    else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal: opts.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    const err = new ApiError(0, 'network', NETWORK_MESSAGE);
    handleFailure(err, url, opts);
    throw err;
  }
  let data;
  try { data = await readBody(res); } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    data = null;
  }
  if (!res.ok) {
    const err = errorFrom(res.status, data);
    handleFailure(err, url, opts);
    throw err;
  }
  return data;
}

/** Upload a file (or a ready FormData) with progress. `opts`: { onProgress(fraction, loaded, total), fields, field, method, quiet, signal }. */
export function upload(path, fileOrFormData, opts = {}) {
  const url = apiPath(path);
  if (DEMO) { if (opts.onProgress) opts.onProgress(1, 1, 1); return demoRequest('POST', url, null); }
  let form;
  if (fileOrFormData instanceof FormData) form = fileOrFormData;
  else {
    form = new FormData();
    if (fileOrFormData) form.append(opts.field || 'file', fileOrFormData, fileOrFormData.name || 'file');
  }
  for (const [k, v] of Object.entries(opts.fields || {})) if (v !== undefined && v !== null) form.append(k, typeof v === 'object' && !(v instanceof Blob) ? JSON.stringify(v) : v);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method || 'POST', url, true);
    xhr.withCredentials = false; // same-origin requests send cookies anyway
    xhr.setRequestHeader('X-HQ-Request', '1');
    xhr.setRequestHeader('Accept', 'application/json');
    if (opts.onProgress && xhr.upload) {
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) opts.onProgress(e.total ? e.loaded / e.total : 0, e.loaded, e.total); };
    }
    if (opts.signal) {
      if (opts.signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      opts.signal.addEventListener('abort', () => xhr.abort());
    }
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    xhr.onerror = () => {
      const err = new ApiError(0, 'network', NETWORK_MESSAGE);
      handleFailure(err, url, opts);
      reject(err);
    };
    xhr.onload = () => {
      let data = null;
      const text = xhr.responseText;
      if (text) {
        const type = xhr.getResponseHeader('content-type') || '';
        if (type.includes('json')) { try { data = JSON.parse(text); } catch { data = text; } } else data = text;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (opts.onProgress) opts.onProgress(1, 1, 1);
        resolve(data);
      } else {
        const err = errorFrom(xhr.status, data);
        handleFailure(err, url, opts);
        reject(err);
      }
    };
    xhr.send(form);
  });
}

export const api = {
  get: (path, params, opts) => request('GET', withQuery(path, params), undefined, opts),
  post: (path, body, opts) => request('POST', path, body ?? {}, opts),
  patch: (path, body, opts) => request('PATCH', path, body ?? {}, opts),
  put: (path, body, opts) => request('PUT', path, body ?? {}, opts),
  del: (path, params, opts) => request('DELETE', withQuery(path, params), undefined, opts),
  upload,
  request,
};

// ---- useApi ----

function stableKey(path, params) {
  return path + '?' + queryString(params);
}

export const LIVE_THROTTLE_MS = 250;

/**
 * `useApi(path, { params, live, skip, quiet })` gives `{ data, loading, error, reload, set }`.
 * Refetches when the path or params change, ignores answers that arrive out of order, keeps showing the old data
 * while reloading, and reloads on matching live events at most every 250 ms (a throttle with a trailing call).
 * A failed background reload (from a live event) never shows a toast; the first load and `reload()` do unless `quiet`.
 */
export function useApi(path, opts = {}) {
  const { params, live, skip = false, quiet = false } = opts;
  const key = path ? stableKey(path, params) : '';
  const [st, setSt] = useState(() => ({ data: undefined, loading: !skip && !!path, error: null }));
  const r = useRef({ seq: 0, applied: 0, key: '', inflight: 0, mounted: true, lastRun: 0, timer: null });
  const cur = r.current;
  const latest = useRef({ path, params, quiet });
  latest.current = { path, params, quiet };

  const run = useCallback((background) => {
    const { path: p, params: ps, quiet: q } = latest.current;
    if (!p) return Promise.resolve(undefined);
    const k = stableKey(p, ps);
    const seq = ++cur.seq;
    cur.inflight++;
    cur.lastRun = Date.now();
    setSt((s) => (s.loading ? s : { ...s, loading: true }));
    return api.get(p, ps, { quiet: q || background }).then(
      (data) => {
        cur.inflight--;
        if (!cur.mounted || k !== cur.key || seq <= cur.applied) return data;
        cur.applied = seq;
        setSt({ data, loading: cur.inflight > 0 && cur.seq > seq, error: null });
        return data;
      },
      (error) => {
        cur.inflight--;
        if (!cur.mounted || k !== cur.key || seq <= cur.applied) return undefined;
        cur.applied = seq;
        setSt((s) => ({ data: s.data, loading: cur.inflight > 0 && cur.seq > seq, error }));
        return undefined;
      },
    );
  }, []);

  useEffect(() => {
    cur.key = key;
    cur.applied = cur.seq; // anything already in flight belongs to an older path or params
    clearTimeout(cur.timer); cur.timer = null;
    if (skip || !path) { setSt((s) => (s.loading ? { ...s, loading: false } : s)); return; }
    run(false);
  }, [key, skip]);

  const liveKey = (live || []).join('|');
  useEffect(() => {
    if (!liveKey || skip || !path) return undefined;
    const trigger = () => {
      if (cur.timer) return; // a trailing call is already planned
      const wait = LIVE_THROTTLE_MS - (Date.now() - cur.lastRun);
      if (wait <= 0) run(true);
      else cur.timer = setTimeout(() => { cur.timer = null; run(true); }, wait);
    };
    const off1 = onLive(liveKey.split('|'), trigger);
    const off2 = onReconnect(trigger);
    return () => { off1(); off2(); clearTimeout(cur.timer); cur.timer = null; };
  }, [liveKey, key, skip]);

  useEffect(() => () => { cur.mounted = false; clearTimeout(cur.timer); }, []);

  const reload = useCallback(() => run(false), []);
  const set = useCallback((next) => setSt((s) => ({ ...s, data: typeof next === 'function' ? next(s.data) : next })), []);
  return { data: st.data, loading: st.loading, error: st.error, reload, set };
}
