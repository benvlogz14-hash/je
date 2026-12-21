// Turns data into words people read: money (integer cents), numbers, percents, dates and times in the campaign's
// time zone, relative times, plurals, durations, lists, phone numbers and file sizes. Formatters are built once and reused.
// Missing values (null, undefined, NaN) format as an empty string so a page can decide what to show instead.

const LOCALE = 'en-US';
let zone = 'America/New_York';
let cache = new Map();

/** The campaign's IANA time zone (set from the session). Unknown zones are ignored. */
export function setTimeZone(tz) {
  if (!tz || tz === zone) return zone;
  try {
    new Intl.DateTimeFormat(LOCALE, { timeZone: tz });
  } catch {
    return zone;
  }
  zone = tz;
  cache = new Map();
  return zone;
}
export function getTimeZone() { return zone; }

function nf(key, opts) {
  const k = 'n:' + key;
  let f = cache.get(k);
  if (!f) { f = new Intl.NumberFormat(LOCALE, opts); cache.set(k, f); }
  return f;
}
// Newer browsers put a narrow no-break space before AM/PM; plain spaces keep text predictable for every page.
const SPACES = /[\u202f\u2009\u00a0]/g;
function df(key, opts, utc) {
  const k = (utc ? 'u:' : 'd:') + key;
  let f = cache.get(k);
  if (!f) {
    const raw = new Intl.DateTimeFormat(LOCALE, { ...opts, timeZone: utc ? 'UTC' : zone });
    f = {
      format: (d) => raw.format(d).replace(SPACES, ' '),
      formatToParts: (d) => raw.formatToParts(d).map((p) => ({ type: p.type, value: p.value.replace(SPACES, ' ') })),
    };
    cache.set(k, f);
  }
  return f;
}

const missing = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));

// Cents may come as a number, a numeric string or a BigInt (amounts past Number's safe range stay exact).
function toCents(v) {
  if (missing(v)) return null;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^-?\d+$/.test(s)) { const n = Number(s); return Number.isFinite(n) ? Math.round(n) : null; }
    const b = BigInt(s);
    return b <= BigInt(Number.MAX_SAFE_INTEGER) && b >= -BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : b;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

/** "$1,234" (whole dollars, rounded). Negative: "-$1,234". */
export function money(cents) {
  const c = toCents(cents);
  if (c === null) return '';
  if (typeof c === 'bigint') {
    const neg = c < 0n;
    const abs = neg ? -c : c;
    const dollars = abs / 100n + (abs % 100n >= 50n ? 1n : 0n);
    return (neg && dollars > 0n ? '-' : '') + nf('usd0', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(dollars);
  }
  const neg = c < 0;
  const dollars = Math.round(Math.abs(c) / 100);
  return (neg && dollars > 0 ? '-' : '') + nf('usd0', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(dollars);
}

/** "$1,234.56", always two decimals, exact for any integer amount. Negative: "-$12.50". */
export function moneyExact(cents) {
  const c = toCents(cents);
  if (c === null) return '';
  const big = typeof c === 'bigint' ? c : BigInt(c);
  const neg = big < 0n;
  const abs = neg ? -big : big;
  const dollars = abs / 100n;
  const rest = String(abs % 100n).padStart(2, '0');
  return (neg ? '-' : '') + nf('usd0', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(dollars) + '.' + rest;
}

/** "$48.2K", "$1.2M", "$950". Negative: "-$3.4K". */
export function moneyCompact(cents) {
  const c = toCents(cents);
  if (c === null) return '';
  const dollars = Number(c) / 100;
  const abs = Math.abs(dollars);
  if (Math.round(abs) < 1000) return money(c);
  const s = nf('usdc', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(abs);
  return (dollars < 0 ? '-' : '') + s;
}

/** "1,234". Whole numbers by default; pass `digits` for up to that many decimals. */
export function num(n, digits) {
  if (missing(n)) return '';
  if (typeof n === 'bigint') return nf('int', { maximumFractionDigits: 0 }).format(n);
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  const d = digits ?? (Number.isInteger(v) ? 0 : 1);
  const s = nf('num' + d, { maximumFractionDigits: d }).format(v);
  return s === '-0' ? '0' : s;
}

/** 0.183 gives "18%"; pct(0.183, 1) gives "18.3%". */
export function pct(fraction, digits = 0) {
  if (missing(fraction)) return '';
  const s = nf('pct' + digits, { style: 'percent', maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(Number(fraction));
  return s === '-0%' ? '0%' : s;
}

/** A change as a signed percent: 0.18 gives "+18%", -0.05 gives "-5%", 0 gives "0%". */
export function delta(fraction, digits = 0) {
  if (missing(fraction)) return '';
  return nf('dl' + digits, { style: 'percent', maximumFractionDigits: digits, signDisplay: 'exceptZero' }).format(Number(fraction));
}

// ---- dates and times ------------------------------------------------------------------------------------------

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

// A calendar date ("2026-12-20") is a day, not a moment: it is shown as written, never shifted by a time zone.
function parse(iso) {
  if (missing(iso)) return null;
  if (iso instanceof Date) return Number.isNaN(iso.getTime()) ? null : { d: iso, utc: false };
  if (typeof iso === 'number') return { d: new Date(iso), utc: false };
  const m = DATE_ONLY.exec(String(iso));
  if (m) return { d: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)), utc: true };
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : { d, utc: false };
}

function partsOf(d, utc) {
  const out = {};
  for (const p of df('parts', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, utc).formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** "2026-12-20": the calendar day of a moment in the campaign's time zone (or a date string as is). */
export function dayKey(iso) {
  const p = parse(iso);
  if (!p) return '';
  const o = partsOf(p.d, p.utc);
  return `${o.year}-${o.month}-${o.day}`;
}
/** Today in the campaign's time zone, "2026-12-20". */
export function todayKey(now = new Date()) { return dayKey(now); }

function yearOf(p) { return partsOf(p.d, p.utc).year; }
function sameYear(p, now = new Date()) { return yearOf(p) === partsOf(now, false).year; }

/** "Dec 20" (the year is added when it is not this year: "Dec 20, 2025"). */
export function date(iso) {
  const p = parse(iso);
  if (!p) return '';
  return sameYear(p)
    ? df('md', { month: 'short', day: 'numeric' }, p.utc).format(p.d)
    : df('mdy', { month: 'short', day: 'numeric', year: 'numeric' }, p.utc).format(p.d);
}

/** "Sunday, December 20, 2026". */
export function dateLong(iso) {
  const p = parse(iso);
  if (!p) return '';
  return df('long', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, p.utc).format(p.d);
}

/** "2:30 PM". */
export function time(iso) {
  const p = parse(iso);
  if (!p) return '';
  return df('t', { hour: 'numeric', minute: '2-digit' }, p.utc).format(p.d);
}

/** "Dec 20, 2:30 PM" (with the year when it is not this year). */
export function dateTime(iso) {
  const p = parse(iso);
  if (!p) return '';
  if (p.utc) return date(iso);
  return date(iso) + ', ' + time(iso);
}

function dayNumber(key) {
  const m = DATE_ONLY.exec(key);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
}

/** "just now", "3 min ago", "2 hr ago", "yesterday", then the date. Future times read "in 3 min", "in 2 hr", "tomorrow". */
export function relTime(iso, now = new Date()) {
  const p = parse(iso);
  if (!p) return '';
  if (p.utc) {
    const days = dayNumber(dayKey(iso)) - dayNumber(dayKey(now));
    if (days === 0) return 'today';
    if (days === -1) return 'yesterday';
    if (days === 1) return 'tomorrow';
    return date(iso);
  }
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const diff = nowMs - p.d.getTime();
  const abs = Math.abs(diff);
  const future = diff < 0;
  if (abs < 60_000) return 'just now';
  if (abs < 3_600_000) {
    const m = Math.floor(abs / 60_000);
    return future ? `in ${m} min` : `${m} min ago`;
  }
  const days = dayNumber(dayKey(p.d)) - dayNumber(dayKey(new Date(nowMs)));
  if (abs < 6 * 3_600_000 || (days === 0 && abs < 86_400_000)) {
    const hr = Math.floor(abs / 3_600_000);
    return future ? `in ${hr} hr` : `${hr} hr ago`;
  }
  if (days === -1) return 'yesterday';
  if (days === 1) return 'tomorrow';
  return date(iso);
}

/** "9:00 to 10:30 AM", "11:00 AM to 1:00 PM"; across days "Dec 20, 11:00 PM to Dec 21, 1:00 AM". */
export function timeRange(startIso, endIso) {
  const a = parse(startIso);
  const b = parse(endIso);
  if (!a) return '';
  if (!b) return time(startIso);
  if (dayKey(startIso) !== dayKey(endIso)) return dateTime(startIso) + ' to ' + dateTime(endIso);
  const fa = df('tp', { hour: 'numeric', minute: '2-digit' }, false).formatToParts(a.d);
  const fb = df('tp', { hour: 'numeric', minute: '2-digit' }, false).formatToParts(b.d);
  const mer = (parts) => (parts.find((x) => x.type === 'dayPeriod') || {}).value;
  const clock = (parts) => parts.filter((x) => x.type !== 'dayPeriod').map((x) => x.value).join('').trim();
  if (mer(fa) && mer(fa) === mer(fb)) return clock(fa) + ' to ' + time(endIso);
  return time(startIso) + ' to ' + time(endIso);
}

/** 90 gives "1 hr 30 min"; 45 gives "45 min"; 120 gives "2 hr". */
export function duration(minutes) {
  if (missing(minutes)) return '';
  const total = Math.round(Math.abs(Number(minutes)));
  const sign = Number(minutes) < 0 && total > 0 ? '-' : '';
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${sign}${m} min`;
  return sign + num(h) + ' hr' + (m ? ` ${m} min` : '');
}

// ---- words ----------------------------------------------------------------------------------------------------

function pluralWord(word) {
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  if (/(s|x|z|ch|sh)$/i.test(word)) return word + 'es';
  return word + 's';
}

/** plural(1, 'donor') gives "1 donor"; plural(2, 'donor') gives "2 donors"; plural(2, 'person', 'people') gives "2 people". */
export function plural(n, word, many) {
  const v = Number(n) || 0;
  return `${num(v)} ${v === 1 ? word : (many || pluralWord(word))}`;
}

/** list(['a', 'b', 'c']) gives "a, b and c". */
export function list(items, joiner = 'and') {
  const a = (items || []).filter((x) => !missing(x)).map(String);
  if (a.length <= 1) return a[0] || '';
  return a.slice(0, -1).join(', ') + ` ${joiner} ` + a[a.length - 1];
}

/** "Ryan Rosario" gives "RR"; "Cher" gives "C". */
export function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const first = (w) => (Array.from(w)[0] || '').toUpperCase();
  return words.length === 1 ? first(words[0]) : first(words[0]) + first(words[words.length - 1]);
}

/** US numbers as "(203) 555-0142" ("+1" dropped); anything else is returned tidied but unchanged. */
export function phone(str) {
  if (missing(str)) return '';
  const raw = String(str).trim();
  const ext = /(?:\s*(?:x|ext\.?)\s*(\d+))$/i.exec(raw);
  const main = ext ? raw.slice(0, ext.index) : raw;
  let d = main.replace(/\D/g, '');
  const plusOther = main.startsWith('+') && !main.startsWith('+1');
  if (!plusOther && d.length === 11 && d[0] === '1') d = d.slice(1);
  if (!plusOther && d.length === 10) {
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` + (ext ? ` ext. ${ext[1]}` : '');
  }
  return raw.replace(/\s+/g, ' ');
}

/** 1500 gives "1.5 KB"; 2300000 gives "2.3 MB". */
export function bytes(n) {
  if (missing(n)) return '';
  let v = Math.max(0, Number(n));
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (v >= (i === 0 ? 1000 : 999.5) && i < units.length - 1) { v /= 1000; i++; }
  if (i === 0) return `${Math.round(v)} B`;
  return `${num(v >= 100 ? Math.round(v) : Math.round(v * 10) / 10, 1)} ${units[i]}`;
}
