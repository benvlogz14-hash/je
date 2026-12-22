// The lock in front of the editor ("the vault"): three dials (1 to 100), an 8-digit number
// and two passwords.
//
// Shared by the Netlify Function that checks a combination (netlify/functions/vault-open.mjs) and the
// Edge Function that keeps /admin/ shut until the vault is opened (netlify/edge-functions/vault-gate.js).
// It runs on Node 18+ and on Deno (Netlify's edge) with Web Crypto only: no packages.
//
// Nothing secret lives in this file or anywhere in the site. The combination is stored only as a slow,
// salted hash (PBKDF2-SHA512, 300,000 rounds) in three Netlify environment variables, made on the
// founders' own computer with tools/vault-setup.html:
//   VAULT_SALT  random bytes mixed into the hash (32)
//   VAULT_HASH  "pbkdf2-sha512-n8.<rounds>.<hash>" of the whole combination (n8: with the 8-digit number; codes
//               made before it was added are refused as "not set up", so make new ones)
//   VAULT_KEY   random key that signs the "vault is open" cookie (64 bytes)
//
// The second lock, "website access" (/admin/site/: pages, menus, wording, settings): six passwords, all right at once.
// It can only be tried by someone who has already opened the vault, and after 2 wrong guesses
// from one connection it is shut to that connection for 24 hours (never to everyone: an intruder could then keep the founders out). Its own two variables: SITE_SALT and SITE_HASH ("pbkdf2-sha512-s6...."); it opens for an hour.
//
// Post-quantum: nothing here uses public-key cryptography (RSA, elliptic curves), the part a quantum computer
// would break. Everything is hashing and HMAC with secret keys, which a quantum computer only weakens by half
// at best (Grover's search): HMAC-SHA512 with a 512-bit key and a 512-bit SHA-512 hash keep 256-bit strength
// against one, the level NIST asks of its strongest post-quantum category (5). The weakest part is the
// combination itself: with two of the setup page's suggested passwords (six words each) it is about 155 bits,
// about 77 against a quantum search, with every single guess costing 300,000 rounds of SHA-512. Online, only
// 5 tries are allowed every 15 minutes, which no computer, quantum or not, can speed up.
// The browser never decides whether an answer is right; only the server does, and it never says which
// part was wrong. tools/vault-setup.html has its own copy of normalizePassword/encodeCombination/the hash:
// keep the two in step (the tests check that the setup page makes codes this file accepts).

export const COOKIE = '__Host-zspan-vault';   // __Host-: only this exact site can set it, over HTTPS, for the whole site
export const OPEN_SECONDS = 8 * 60 * 60;      // how long the vault stays open on a computer
export const ITERATIONS = 300000;             // PBKDF2-SHA512 rounds for new codes (OWASP asks 210,000 or more)
export const MIN_ITERATIONS = 210000;         // a code with fewer rounds is refused as "not set up"
const HASH_BYTES = 64;
export const MAX_ITERATIONS = 5000000;
export const MAX_TRIES = 5;                   // wrong tries in a row from one connection...
export const LOCK_MS = 15 * 60 * 1000;        // ...then that connection is refused for 15 minutes
export const SITE_COOKIE = '__Host-zspan-site';
export const SITE_OPEN_SECONDS = 60 * 60;     // website access stays open for an hour
export const SITE_PASSWORDS = 6;
export const SITE_TRIES = 2;                  // wrong guesses from one connection...
export const SITE_LOCK_MS = 24 * 60 * 60 * 1000; // ...then that connection can't try for 24 hours
export const FLOOR_MS = 1500;                 // every try takes at least this long, right or wrong
export const DIAL_MIN = 1;
export const DIAL_MAX = 100;
export const MAX_PASSWORD = 512;              // characters, after tidying
const VERSION = 'zspan-vault-n8';             // part of the combination's encoding: never changes (or every code stops working)
const SIGN = 'zspan-vault-2';                 // part of every signature: version 2 = HMAC-SHA512 (changing it signs everyone out once)
const enc = new TextEncoder();

const subtle = () => {
  if (!globalThis.crypto || !globalThis.crypto.subtle) throw new Error('Web Crypto is not available in this runtime.');
  return globalThis.crypto.subtle;
};

// ---------------------------------------------------------------- bytes and text

export function toB64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

// Same length and same bytes, always looking at every byte (no early exit that would leak timing).
export function equalBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const randomId = (n = 6) => toB64url(globalThis.crypto.getRandomValues(new Uint8Array(n)));

// ---------------------------------------------------------------- the combination

// Passwords are compared after tidying, so copy-and-paste and phone keyboards do not get in the way:
// one form for accented letters, invisible characters removed, any run of spaces, tabs or line breaks
// counts as one space, and spaces at the start and end are ignored. Capital letters still count.
export function normalizePassword(value) {
  return String(value == null ? '' : value)
    .normalize('NFC')
    .replace(/[\u00AD\u180E\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[\s\u0000-\u001F\u007F-\u009F]+/g, ' ')
    .trim();
}

export const validDial = (d) => Number.isInteger(d) && d >= DIAL_MIN && d <= DIAL_MAX;

// The number is text, not a sum: 00412377 keeps its zeros. Spaces and dashes typed to group it are ignored.
export const normalizeNumber = (v) => String(v == null ? '' : v).replace(/[\s-]+/g, '');
export const validNumber = (v) => /^[0-9]{8}$/.test(v);

// All six parts become one piece of text, hashed together. JSON keeps it unambiguous: no two different
// combinations can ever produce the same text, whatever characters the passwords contain.
export function encodeCombination(dials, number, passwords) {
  return JSON.stringify([VERSION, dials[0], dials[1], dials[2], normalizeNumber(number), normalizePassword(passwords[0]), normalizePassword(passwords[1])]);
}

// A submitted answer, or null when it is not three whole numbers from 1 to 100, eight digits and two passwords.
export function readAnswer(data) {
  if (!data || typeof data !== 'object') return null;
  const { dials, number, passwords } = data;
  if (!Array.isArray(dials) || dials.length !== 3 || !dials.every(validDial)) return null;
  if (typeof number !== 'string' || number.length > 40 || !validNumber(normalizeNumber(number))) return null;
  if (!Array.isArray(passwords) || passwords.length !== 2 || !passwords.every((p) => typeof p === 'string')) return null;
  const tidy = passwords.map(normalizePassword);
  if (tidy.some((p) => !p || p.length > MAX_PASSWORD)) return null;
  return { dials: dials.slice(), number: normalizeNumber(number), passwords: tidy };
}

// The six passwords of the second lock, in their order.
export function readSiteAnswer(data) {
  const p = data && typeof data === 'object' ? data.passwords : null;
  if (!Array.isArray(p) || p.length !== SITE_PASSWORDS || !p.every((x) => typeof x === 'string')) return null;
  const tidy = p.map(normalizePassword);
  return tidy.some((x) => !x || x.length > MAX_PASSWORD) ? null : { passwords: tidy };
}
export const encodeSite = (passwords) => JSON.stringify(['zspan-site-s6', ...passwords.map(normalizePassword)]);
export const hashSite = (passwords, salt, iterations = ITERATIONS) => slowHash(encodeSite(passwords), salt, iterations);

export const hashCombination = (dials, number, passwords, salt, iterations = ITERATIONS) => slowHash(encodeCombination(dials, number, passwords), salt, iterations);

async function slowHash(text, salt, iterations) {
  const key = await subtle().importKey('raw', enc.encode(text), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt, iterations }, key, HASH_BYTES * 8);
  return new Uint8Array(bits);
}

export const hashText = (hash, iterations = ITERATIONS) => `pbkdf2-sha512-n8.${iterations}.${toB64url(hash)}`;

// ---------------------------------------------------------------- settings (Netlify environment variables)

// Values pasted into Netlify often pick up a space, a line break or quotes: allow for that.
const tidyValue = (v) => String(v == null ? '' : v).trim().replace(/^(['"])(.*)\1$/s, '$2').trim();

// { ready: true, salt, hash, iterations, key, ... } or { ready: false, problem } (then nobody gets in).
export function readConfig(env) {
  const get = (k) => tidyValue(typeof env === 'function' ? env(k) : env && env[k]);
  const saltText = get('VAULT_SALT');
  const hashTextValue = get('VAULT_HASH');
  const keyText = get('VAULT_KEY');
  const missing = [['VAULT_SALT', saltText], ['VAULT_HASH', hashTextValue], ['VAULT_KEY', keyText]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return { ready: false, problem: 'missing', missing };
  const salt = fromB64url(saltText);
  if (!salt || salt.length < 16 || salt.length > 64) return { ready: false, problem: 'VAULT_SALT' };
  const key = fromB64url(keyText);
  if (!key || key.length < 32 || key.length > 128) return { ready: false, problem: 'VAULT_KEY' };
  const m = /^pbkdf2-sha512-n8\.(\d{6,7})\.([A-Za-z0-9_-]{86})$/.exec(hashTextValue);
  const iterations = m ? Number(m[1]) : 0;
  const hash = m ? fromB64url(m[2]) : null;
  if (!hash || hash.length !== HASH_BYTES || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) return { ready: false, problem: 'VAULT_HASH' };
  return { ready: true, salt, saltText, hash, hashText: hashTextValue, iterations, key, keyText };
}

// The second lock's settings, on top of the vault's own (it signs with VAULT_KEY too).
export function readSiteConfig(env, cfg = readConfig(env)) {
  if (!cfg.ready) return { ready: false, problem: 'vault' };
  const get = (k) => tidyValue(typeof env === 'function' ? env(k) : env && env[k]);
  const saltText = get('SITE_SALT'), text = get('SITE_HASH');
  if (!saltText || !text) return { ready: false, problem: 'missing' };
  const salt = fromB64url(saltText);
  if (!salt || salt.length < 16 || salt.length > 64) return { ready: false, problem: 'SITE_SALT' };
  const m = /^pbkdf2-sha512-s6\.(\d{6,7})\.([A-Za-z0-9_-]{86})$/.exec(text);
  const hash = m ? fromB64url(m[2]) : null, iterations = m ? Number(m[1]) : 0;
  if (!hash || hash.length !== HASH_BYTES || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) return { ready: false, problem: 'SITE_HASH' };
  // Signed with the vault's key and both locks' codes: changing either lock closes website access everywhere.
  return { ready: true, salt, saltText: `site|${cfg.saltText}|${saltText}`, hash, hashText: `${cfg.hashText}|${text}`, iterations, key: cfg.key, seconds: SITE_OPEN_SECONDS, cookie: SITE_COOKIE };
}

// ---------------------------------------------------------------- the "vault is open" cookie

async function hmac(keyBytes, text) {
  const key = await subtle().importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', key, enc.encode(text)));
}

// The signing key is made from VAULT_KEY and the combination's codes, so changing any of the three
// values (a new combination) closes the vault on every computer at once.
const sessionKey = (cfg) => hmac(cfg.key, `${SIGN}|session|${cfg.saltText}|${cfg.hashText}`);
const sessionMac = async (cfg, exp) => hmac(await sessionKey(cfg), `${SIGN}|open-until|${exp}`);

// The cookie holds only when it stops working, signed: "<expiry in ms>.<signature>".
export async function signSession(cfg, now = Date.now()) {
  const exp = now + (cfg.seconds || OPEN_SECONDS) * 1000;
  return `${exp}.${toB64url(await sessionMac(cfg, exp))}`;
}

// The expiry time when the value is genuine and still valid, otherwise null.
export async function verifySession(cfg, value, now = Date.now()) {
  if (!cfg || !cfg.ready) return null;
  const m = /^(\d{13,15})\.([A-Za-z0-9_-]{86})$/.exec(String(value || '')); // an HMAC-SHA512 signature
  if (!m) return null;
  const exp = Number(m[1]);
  const genuine = equalBytes(await sessionMac(cfg, exp), fromB64url(m[2]));
  if (!genuine || exp <= now || exp > now + (cfg.seconds || OPEN_SECONDS) * 1000 + 60000) return null;
  return exp;
}

export const sessionCookie = (value, name = COOKIE, seconds = OPEN_SECONDS) => `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
export const clearCookie = (name = COOKIE) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

export function readCookies(header, name = COOKIE) {
  const out = [];
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim());
  }
  return out;
}

// The expiry of a valid vault cookie on this request, or null.
export async function sessionOf(cfg, request, now = Date.now()) {
  for (const value of readCookies(request.headers.get('cookie'), cfg.cookie || COOKIE).slice(0, 4)) {
    const exp = await verifySession(cfg, value, now);
    if (exp) return exp;
  }
  return null;
}

// ---------------------------------------------------------------- wrong tries, per connection

// Which connection a try comes from. IPv6 users get a whole block of addresses (a /64), so tries are
// counted per block, or a guesser could simply step to the next address.
export function ipBucket(ip) {
  let s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return 'v4:' + v4[1];
  if (s.includes(':')) {
    const g = expandIPv6(s);
    if (g) {
      if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return 'v4:' + [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.');
      return 'v6:' + g.slice(0, 4).map((x) => x.toString(16)).join(':') + '::/64';
    }
  }
  return 'other:' + s.slice(0, 80);
}

function expandIPv6(s) {
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s); // an IPv4 address written at the end
  if (tail) {
    const n = tail[1].split('.').map(Number);
    if (n.some((x) => x > 255)) return null;
    s = s.slice(0, -tail[1].length) + ((n[0] << 8) | n[1]).toString(16) + ':' + ((n[2] << 8) | n[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const all = [...left, ...Array(fill).fill('0'), ...right];
  if (all.length !== 8 || !all.every((x) => /^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

// The connection's name in the store: a keyed hash, so no IP address is ever stored.
export const tryKey = async (cfg, ip) => toB64url((await hmac(cfg.key, `${SIGN}|ip|${ipBucket(ip)}`)).slice(0, 16));

// Each try is written as its own new entry ("tries/<connection>/<time>-<random>") BEFORE the answer is
// checked, then the connection's entries are listed. Nothing is ever read, changed and written back, so
// tries sent at the same moment cannot slip past the count: at most 5 can be checked in any window.
// A right answer clears the connection's entries; the count also starts again 15 minutes after the
// last wrong try. Store: { set(key, value), list({ prefix }) -> { blobs: [{ key }] }, delete(key) }.
export async function beginTry(store, who, now, { tries = MAX_TRIES, lockMs = LOCK_MS } = {}) {
  const prefix = `tries/${who}/`;
  const mine = `${prefix}${now}-${randomId()}`;
  await store.set(mine, '1');
  const { blobs = [] } = (await store.list({ prefix })) || {};
  let others = [];
  for (const b of blobs) {
    if (!b || typeof b.key !== 'string' || b.key === mine || !b.key.startsWith(prefix)) continue;
    const t = Number(b.key.slice(prefix.length).split('-')[0]);
    if (Number.isFinite(t)) others.push({ key: b.key, t });
  }
  const newest = others.reduce((m, x) => Math.max(m, x.t), 0);
  if (others.length && now - newest >= lockMs) {
    await Promise.all(others.map((x) => store.delete(x.key).catch(() => {})));
    others = [];
  }
  if (others.length >= tries) {
    await store.delete(mine).catch(() => {});
    return { locked: true, until: newest + lockMs };
  }
  return { locked: false, mine, others, at: now, tries, lockMs };
}

// After the answer was checked. The lock runs from the moment the fifth wrong try was recorded.
export async function endTry(store, attempt, right) {
  if (right) {
    await Promise.all([attempt.mine, ...attempt.others.map((x) => x.key)].map((k) => store.delete(k).catch(() => {})));
    return { left: attempt.tries, until: null };
  }
  const count = attempt.others.length + 1;
  return { left: Math.max(0, attempt.tries - count), until: count >= attempt.tries ? attempt.at + attempt.lockMs : null };
}

// A store kept in the memory of one server. Netlify Functions use Netlify Blobs (shared by every server);
// this is the stand-in when Blobs is not there (local tests) or briefly fails.
export function memoryStore(limit = 20000) {
  const map = new Map();
  return {
    async set(k, v) {
      if (map.size >= limit) { // forget the oldest entries rather than grow without end
        const cut = Date.now() - SITE_LOCK_MS;
        for (const key of map.keys()) if (Number(key.split('/').pop().split('-')[0]) < cut) map.delete(key);
        while (map.size >= limit) map.delete(map.keys().next().value);
      }
      map.set(k, v);
    },
    async delete(k) { map.delete(k); },
    async list({ prefix = '' } = {}) { return { blobs: [...map.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), directories: [] }; },
    get size() { return map.size; },
  };
}

// Uses the shared store, and switches to the backup for the rest of a request if the shared one fails.
export function withBackup(primary, backup, warn = () => {}) {
  let use = primary || backup;
  const call = (op) => async (...args) => {
    if (use !== backup) {
      try { return await use[op](...args); } catch (e) { warn(e); use = backup; }
    }
    return backup[op](...args);
  };
  return { set: call('set'), list: call('list'), delete: call('delete') };
}

// ---------------------------------------------------------------- answering requests

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };
const reply = (status, data, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
const seeOther = (location, extra = {}) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...extra } });

// A try must come from the vault page itself. Browsers mark every request with where it came from
// (Sec-Fetch-Site, Origin); another website cannot make a visitor's browser send guesses for it.
// Programs that are not browsers send neither and are counted against their own address like anyone.
export function sameOrigin(request) {
  const h = request.headers;
  const site = h.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = h.get('origin');
  if (!origin) return true;
  let host;
  try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
  const own = [h.get('host'), h.get('x-forwarded-host')].filter(Boolean).map((v) => v.split(',')[0].trim().toLowerCase());
  try { own.push(new URL(request.url).host.toLowerCase()); } catch {}
  return own.includes(host);
}

async function readJson(request, max = 8192) {
  try {
    const text = await request.text();
    return text.length > max ? null : JSON.parse(text);
  } catch { return null; }
}

// POST /vault/open with {"dials":[n,n,n],"number":"12345678","passwords":["...","..."]}.
// deps: { env: name => value, ip, store, now, sleep, floorMs }
// Answers (all with HTTP 200, so the page's console stays clean): {status:"open", until} with the cookie,
// {status:"wrong", left[, retryAfter]}, {status:"locked", retryAfter} (and a Retry-After header), or {status:"setup"}
// when the environment variables are missing. Requests not sent by the vault page get 403, 405 or 415.
export const handleOpen = (request, deps = {}) => handleTry(request, deps, async () => {
  const cfg = readConfig(deps.env);
  return {
    cfg,
    read: readAnswer,
    who: () => tryKey(cfg, deps.ip),
    limits: {},
    hash: (a) => hashCombination(a.dials, a.number, a.passwords, cfg.salt, cfg.iterations),
  };
});

// POST /vault/site with {"passwords":["1".."6"]}: website access. Only for someone who has the vault open.
// Wrong guesses are counted per connection: counted all together, anyone who got through the vault could guess wrong
// twice on purpose, every day, and keep the founders out of their own website editor.
export const handleSite = (request, deps = {}) => handleTry(request, deps, async () => {
  const vault = readConfig(deps.env);
  if (!vault.ready || !(await sessionOf(vault, request, (deps.now || Date.now)()))) return { closed: true };
  const cfg = readSiteConfig(deps.env, vault);
  return {
    cfg,
    read: readSiteAnswer,
    who: async () => 'site-' + toB64url((await hmac(cfg.key, `${SIGN}|site|${cfg.hashText}|${ipBucket(deps.ip)}`)).slice(0, 12)),
    limits: { tries: SITE_TRIES, lockMs: SITE_LOCK_MS },
    hash: (a) => hashSite(a.passwords, cfg.salt, cfg.iterations),
  };
});

async function handleTry(request, deps, lockOf) {
  const now = deps.now || Date.now;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const started = now();
  const floor = async () => {
    const wait = started + (deps.floorMs == null ? FLOOR_MS : deps.floorMs) - now();
    if (wait > 0) await sleep(wait);
  };
  if (request.method !== 'POST') return reply(405, { status: 'method' }, { allow: 'POST' });
  if (!sameOrigin(request)) return reply(403, { status: 'forbidden' });
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { status: 'format' });
  const lock = await lockOf();
  if (lock.closed) return reply(200, { status: 'closed' }); // the vault itself is not open
  const { cfg } = lock;
  if (!cfg.ready) { await floor(); return reply(200, { status: 'setup' }); }

  const answer = lock.read(await readJson(request));
  const store = deps.store || fallbackMemory;
  const attempt = await beginTry(store, await lock.who(), started, lock.limits);
  if (attempt.locked) {
    await floor();
    const retryAfter = Math.max(1, Math.ceil((attempt.until - now()) / 1000));
    return reply(200, { status: 'locked', retryAfter }, { 'retry-after': String(retryAfter) });
  }
  // A malformed answer counts as a wrong try and gets the same reply.
  const right = answer ? equalBytes(await lock.hash(answer), cfg.hash) : false;
  const result = await endTry(store, attempt, right);
  await floor();
  if (right) {
    const value = await signSession(cfg, now());
    const until = new Date(Number(value.split('.')[0])).toISOString();
    return reply(200, { status: 'open', until }, { 'set-cookie': sessionCookie(value, cfg.cookie, cfg.seconds) });
  }
  const data = { status: 'wrong', left: result.left };
  if (result.until) data.retryAfter = Math.max(1, Math.ceil((result.until - now()) / 1000));
  return reply(200, data);
}
const fallbackMemory = memoryStore();

// The path as a server might understand it: decoded, without "." and ".." parts, in lower case. Used to
// decide whether a request is for the editor, so /ADMIN/, /%61dmin/ or //admin/ cannot get around the lock.
export function canonicalPath(pathname) {
  let p = String(pathname || '/');
  for (let i = 0; i < 4; i++) {
    let d;
    try { d = decodeURIComponent(p); } catch { break; }
    if (d === p) break;
    p = d;
  }
  const parts = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  const trailing = /[/\\]$/.test(p) && parts.length > 0;
  return ('/' + parts.join('/') + (trailing ? '/' : '')).toLowerCase();
}

const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const EDITOR_HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'SAMEORIGIN' };

// What the edge does with a request. Returns { response } to answer it, { next: headers } to let it
// through with extra headers, or {} when it is not a vault or editor path.
//   /admin and everything under it: only with a valid vault cookie, otherwise to /vault/
//   /admin/site and everything under it: the second lock's cookie too, otherwise to /admin/access/
//   /vault/?lock=1: clears the cookie, then back to /vault/?locked=1
//   /vault/status: { ready, open, until, site: { ready, open } } for the vault page (the cookie cannot be read by scripts)
export async function gate(request, deps = {}) {
  const now = (deps.now || Date.now)();
  const url = new URL(request.url);
  const path = canonicalPath(url.pathname);
  const method = request.method;
  if (path === '/admin' || path.startsWith('/admin/')) {
    const cfg = readConfig(deps.env);
    if (cfg.ready && (await sessionOf(cfg, request, now))) {
      if (path !== '/admin/site' && !path.startsWith('/admin/site/')) return { next: EDITOR_HEADERS };
      // Website access: the second lock as well.
      const site = readSiteConfig(deps.env, cfg);
      if (site.ready && (await sessionOf(site, request, now))) return { next: EDITOR_HEADERS };
      if (method === 'GET' || method === 'HEAD') return { response: seeOther('/admin/access/') };
      return { response: reply(403, { status: 'closed' }) };
    }
    if (method === 'GET' || method === 'HEAD') return { response: seeOther('/vault/') };
    return { response: reply(403, { status: 'closed' }) };
  }
  if (path === '/vault/status') {
    if (method !== 'GET' && method !== 'HEAD') return { response: reply(405, { status: 'method' }, { allow: 'GET' }) };
    const cfg = readConfig(deps.env);
    const exp = cfg.ready ? await sessionOf(cfg, request, now) : null;
    const site = readSiteConfig(deps.env, cfg);
    const siteExp = exp && site.ready ? await sessionOf(site, request, now) : null;
    return { response: reply(200, { ready: cfg.ready, open: Boolean(exp), until: exp ? new Date(exp).toISOString() : null, ...(exp ? { site: { ready: site.ready, open: Boolean(siteExp) } } : {}) }) };
  }
  if (path === '/vault' || path === '/vault/' || path === '/vault/index.html') {
    if (url.searchParams.has('lock')) {
      const res = seeOther('/vault/?locked=1', { 'set-cookie': clearCookie() });
      res.headers.append('set-cookie', clearCookie(SITE_COOKIE));
      return { response: res };
    }
    return { next: PAGE_HEADERS };
  }
  return {};
}
