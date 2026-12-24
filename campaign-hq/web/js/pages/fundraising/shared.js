// Small pieces shared by the Fundraising pages: the date range every report uses, live-update topics, and a few
// display helpers. Data comes from /api/fundraising/* (crates/fundraising).

import { html, useState } from '/js/lib/html.js';
import { rangeFor, Badge, EmptyState, Button } from '/js/ui/index.js';
import { relTime, dateTime, moneyCompact } from '/js/lib/format.js';

/** Topics that change fundraising numbers: new gifts from ActBlue and our own edits. */
export const LIVE = ['actblue.*', 'fundraising.*', 'finance.*']; // checks and cash are typed on Finance

const KEY = 'hq.fundraising.range';

/** The report dates, kept for the browser tab so every Fundraising page shows the same stretch. */
export function useRange() {
  const [range, setRangeState] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (saved && saved.preset) return saved.preset === 'custom' ? saved : { preset: saved.preset, ...rangeFor(saved.preset) };
    } catch { /* ignore */ }
    return { preset: '30d', ...rangeFor('30d') };
  });
  const setRange = (r) => {
    setRangeState(r);
    try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch { /* ignore */ }
  };
  const from = range.from || '2015-01-01';
  const to = range.to;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const by = days <= 62 ? 'day' : days <= 400 ? 'week' : 'month';
  return { range, setRange, params: { from, to }, by, days };
}

/** "No link tag" for an empty code, else the label with the code under it. */
// A readable stand-in for a link tag nobody has named yet: "fb_post_costs" reads "Facebook post costs".
const TAG_WORDS = { fb: 'Facebook', ig: 'Instagram', sms: 'Text', txt: 'Text', em: 'Email', email: 'Email', web: 'Website', website: 'Website',
  yt: 'YouTube', tt: 'TikTok', x: 'X', dm: 'message', qr: 'QR code', bio: 'bio', ad: 'ad', ads: 'ads' };
export function tagGuess(code) {
  if (!code) return '';
  const words = String(code).split(/[_\-\s.]+/).filter(Boolean).map((w) => TAG_WORDS[w.toLowerCase()] || w.toLowerCase());
  const out = words.join(' ');
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : String(code);
}

export function TagName({ label, code, hasLabel = true }) {
  if (!code) return html`<span class="fr-tagname"><strong>No link tag</strong><span class="fr-muted">Gifts from a plain link</span></span>`;
  return html`<span class="fr-tagname"><strong>${hasLabel ? label : tagGuess(code)}</strong>${(hasLabel ? label !== code : tagGuess(code) !== code) && html`<code class="fr-code">${code}</code>`}
    ${!hasLabel && html`<span class="fr-muted">No label yet</span>`}</span>`;
}

export function Ago({ at, empty = 'Never' }) {
  if (!at) return html`<span class="fr-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

/** Change from the period before, as a fraction, or null when there is nothing to compare. */
export function change(cur, prev) {
  if (prev === undefined || prev === null || !Number.isFinite(Number(prev)) || Number(prev) === 0) return null;
  return (Number(cur) - Number(prev)) / Number(prev);
}

export const CHANNELS = [
  { value: 'email', label: 'Email' }, { value: 'sms', label: 'Text message' }, { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' }, { value: 'ads', label: 'Paid ads' }, { value: 'mail', label: 'Mail' },
  { value: 'event', label: 'Event' }, { value: 'door', label: 'Door knocking' }, { value: 'web', label: 'Website' },
  { value: 'dm', label: 'Direct message' }, { value: 'other', label: 'Something else' },
];
const CHANNEL_TONE = { email: 'sky', sms: 'mint', instagram: 'rose', facebook: 'lavender', ads: 'peach', mail: 'butter', event: 'sage', door: 'sand', web: 'slate', dm: 'rose', other: 'slate' };

export function ChannelBadge({ channel }) {
  if (!channel) return html`<span class="fr-muted">Not set</span>`;
  const c = CHANNELS.find((x) => x.value === channel);
  return html`<${Badge} tone=${CHANNEL_TONE[channel] || 'slate'}>${c ? c.label : channel}<//>`;
}

/** Money on a chart axis, from cents. */
export const axisMoney = (v) => moneyCompact(v);

/** A friendly box for a failed load, with a way to try again. */
export function LoadError({ error, reload, what = 'this' }) {
  return html`<${EmptyState} icon="cloud-off" title=${`We could not load ${what}`}
    action=${reload && html`<${Button} icon="refresh-cw" onClick=${() => reload()}>Try again<//>`}>
    ${(error && error.message) || 'Check the connection and try again.'}
  <//>`;
}

/** Turns typed words into a ref code ActBlue accepts: lower case letters, numbers, dashes and underscores. */
export function slugCode(s) {
  return String(s || '').toLowerCase().trim().replace(/[\s.]+/g, '_').replace(/[^a-z0-9_-]/g, '').slice(0, 64);
}

export const STATUS = {
  todo: { label: 'Not called yet', tone: 'slate' },
  reached: { label: 'Talked', tone: 'sky' },
  left_message: { label: 'Left a message', tone: 'butter' },
  no_answer: { label: 'No answer', tone: 'sand' },
  pledged: { label: 'Promised', tone: 'mint' },
  gave: { label: 'Gave', tone: 'good' },
  declined: { label: 'Said no', tone: 'rose' },
  skip: { label: 'Skipped', tone: 'slate' },
};

/** Page header controls: in the top bar on wider screens, in their own row under the title on phones (the top bar has no room there). */
export function headBits(phone, node, bar) {
  // `node`: buttons (the glass top bar on wide screens). `bar`: filters such as the date picker, always in a row under
  // the title, so the top bar never wraps onto two lines.
  if (!node && !bar) return {};
  if (phone) return { toolbar: html`<div class="fr-headbar">${bar}${node}</div>` };
  return { ...(node ? { actions: node } : {}), ...(bar ? { toolbar: html`<div class="fr-headbar">${bar}</div>` } : {}) };
}

// Two-letter state codes to names, for labels people read ("Connecticut", not "CT").
export const STATE_NAMES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
  GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands', AA: 'Armed Forces (Americas)',
  AE: 'Armed Forces (Europe)', AP: 'Armed Forces (Pacific)',
};
export const stateName = (code) => (code && STATE_NAMES[String(code).toUpperCase()]) || code || '';
export const stateCode = (name) => Object.keys(STATE_NAMES).find((k) => STATE_NAMES[k] === name) || name;
