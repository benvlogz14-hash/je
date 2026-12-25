// Small pieces shared by the Finance pages: live-update topics, month helpers, a friendly load error, and the
// category and account lists most forms need. Data comes from /api/finance/* (crates/finance).

import { html } from '/js/lib/html.js';
import { useApi } from '/js/lib/api.js';
import { EmptyState, Button, Badge, Sheet, CopyButton } from '/js/ui/index.js';
import { money, moneyCompact, todayKey } from '/js/lib/format.js';

/** Topics that change finance numbers: our own edits and new ActBlue gifts. */
export const LIVE = ['finance.*', 'actblue.*'];

/** Money on a chart axis, from cents. */
export const axisMoney = (v) => moneyCompact(v);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12" to "December 2026" (or "Dec 2026" when short). */
export function monthName(ym, short = false) {
  if (!ym) return '';
  const [y, m] = String(ym).split('-').map(Number);
  const name = MONTHS[(m || 1) - 1] || '';
  return `${short ? name.slice(0, 3) : name} ${y}`;
}

/** The month of a "YYYY-MM-DD" date, "YYYY-MM"; this month in the campaign's time zone when left out. */
export function monthKey(d = todayKey()) {
  return String(d).slice(0, 7);
}

/** Adds n months to a "YYYY-MM" key. */
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** First and last day of a "YYYY-MM" month. */
export function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}

/** "Dec 14" from "2026-12-14", without time zone drift. */
export function shortDay(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1].slice(0, 3)} ${d}${y !== Number(todayKey().slice(0, 4)) ? `, ${y}` : ''}`;
}

/** "Dec 14, 2026" from "2026-12-14": always with the year, for ranges that cross years. */
export function dayWithYear(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1].slice(0, 3)} ${d}, ${y}`;
}

/** A friendly box for a failed load, with a way to try again. */
export function LoadError({ error, reload, what = 'this' }) {
  return html`<${EmptyState} icon="cloud-off" title=${`We could not load ${what}`}
    action=${reload && html`<${Button} icon="refresh-cw" onClick=${() => reload()}>Try again<//>`}>
    ${(error && error.message) || 'Check the connection and try again.'}
  <//>`;
}

/** Categories and accounts, for pickers. Reloads when either list changes. */
export function useLists() {
  const cats = useApi('/api/finance/categories', { live: ['finance.category.*'] });
  const accts = useApi('/api/finance/accounts', { live: ['finance.account.*', 'finance.transaction.*'] });
  const all = (cats.data && cats.data.items) || [];
  const accounts = (accts.data && accts.data.items) || [];
  return {
    loading: !cats.data || !accts.data,
    categories: all,
    catIn: all.filter((c) => c.direction === 'in' && !c.archived),
    catOut: all.filter((c) => c.direction === 'out' && !c.archived),
    accounts,
    openAccounts: accounts.filter((a) => !a.archived),
    reloadCats: cats.reload,
    reloadAccounts: accts.reload,
  };
}

export const METHODS = [
  { value: 'card', label: 'Card' }, { value: 'check', label: 'Check' }, { value: 'ach', label: 'Bank transfer' },
  { value: 'cash', label: 'Cash' }, { value: 'in_kind', label: 'Goods or services' }, { value: 'other', label: 'Something else' },
];
export const methodLabel = (m) => (METHODS.find((x) => x.value === m) || { label: m || 'Not set' }).label;

export const CONTRIBUTOR_TYPES = [
  { value: 'individual', label: 'A person' }, { value: 'pac', label: 'A PAC or committee' }, { value: 'party', label: 'A party' },
  { value: 'candidate', label: 'The candidate' }, { value: 'other', label: 'Something else' },
];

export const CADENCES = [
  { value: 'weekly', label: 'Every week' }, { value: 'monthly', label: 'Every month' },
  { value: 'quarterly', label: 'Every 3 months' }, { value: 'yearly', label: 'Every year' },
];

export const TONE_OPTIONS = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];

/** A category name with its colour dot. */
export function CatName({ name, tone }) {
  if (!name) return html`<${Badge} tone="rose">No category yet<//>`;
  return html`<span class="fin-cat"><span class="fin-dot" data-tone=${tone || 'slate'}></span><span>${name}</span></span>`;
}

/** Signed money with colour: money in green-ish, out plain. */
export function Signed({ cents, dir, fmt }) {
  return html`<span class=${`fin-amt fin-amt--${dir}`}>${dir === 'in' ? '+' : '\u2212'}${fmt(cents)}</span>`;
}

/** Plain-words "in 3 days", "today", "5 days ago". */
export function daysWords(n) {
  if (n === null || n === undefined) return '';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** Keeps a query string tidy: drops empty values. */
export function cleanParams(p) {
  const out = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}

/** A link that downloads a CSV from our server (same origin, cookies sent). */
export function csvHref(path, params) {
  const q = new URLSearchParams(cleanParams(params || {})).toString();
  return `${path}${q ? `?${q}` : ''}`;
}

/** A thank-you draft for one gift. Campaign HQ never sends it: the person copies it. */
export function ThankYouSheet({ name, cents, date, onClose }) {
  const l = useApi('/api/finance/compliance/thank-you', { params: { name, cents, date } });
  const text = l.data ? `Subject: ${l.data.subject}\n\n${l.data.body}` : '';
  return html`<${Sheet} open onClose=${onClose} title="Thank-you note" subtitle="A draft. Campaign HQ never sends it. Copy it into your email or print it." size="md"
    footer=${html`<${Button} onClick=${onClose}>Close<//>${l.data && html`<${CopyButton} text=${text} label="Copy the note" variant="primary" size="md" />`}`}>
    ${l.error ? html`<${LoadError} error=${l.error} reload=${l.reload} what="the note" />` : html`<p style="white-space:pre-wrap">${l.data ? l.data.body : 'Loading'}</p>`}
  <//>`;
}

/** "Over $200", or "$20 or more" for a figure kept as $19.99. */
export function overWords(cents, cap) {
  const w = cents % 100 === 99 ? `${money(cents + 1)} or more` : `over ${money(cents)}`;
  return cap ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}
