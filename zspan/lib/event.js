// Live coverage of one event (content/events/<url-name>.json): the pieces shared by templates/event.js
// and by any other page that wants to point at a live event.
//
// Three helpers for other templates. Each returns an HTML string, or '' when there is nothing to show:
//   liveStrip(site)      the lavender band for the home page while an event is live:
//                        LIVE badge, the event's title, its newest three updates
//   eventCard(site, e)   a compact card (badge, title, updated time, newest update) for lists and rails
//   tickerChip(site)     a small red "LIVE: <short name>" link for the ticker bar
// Their look is in css/50-event.css. Every class starts with lv-ev- (the live channel page owns the rest of lv-).
const { esc, url, time, fmtTime, fmtDate, sectionName, t } = require('./h');
const i18n = require('./i18n');

const TZ = 'America/New_York';
const list = (x) => (Array.isArray(x) ? x : []);
const has = (v) => (typeof v === 'string' ? v.trim() !== '' : v != null && v !== false);
const okDate = (iso) => has(iso) && !isNaN(new Date(iso));
// A link we are willing to print: one of our own pages, or an ordinary web address.
const okLink = (u) => typeof u === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(u);
const isLive = (e) => !!e && e.status === 'live';
// "3 updates" ("3 actualizaciones" in Spanish: lib/i18n.js has the words as "{n} update" / "{n} updates").
const plural = (n, one, many) => t(n === 1 ? `{n} ${one}` : `{n} ${many || one + 's'}`, { n });

// An update's body as a list of blocks, the same kinds a story has: a string (paragraph), { h }, { quote, by },
// { list: [] }, { video: id }, { image, alt, caption, credit }, { youtube }, { vimeo }, { embed }.
// (build.js turns the browser editor's typed blocks into these before the templates run.)
const blocks = (x) => (Array.isArray(x && x.body) ? x.body : typeof (x && x.body) === 'string' ? x.body.split(/\n\s*\n/) : []);
// kind in the file -> the short name used in class names: 'key', 'catchup', 'fix' (a correction) or ''.
const kindOf = (x) => (x.kind === 'key' ? 'key' : x.kind === 'catchup' ? 'catchup' : x.kind === 'correction' ? 'fix' : '');
const KIND_LABEL = { key: 'Key moment', catchup: 'Catch up', fix: 'Correction' }; // pass through t() when printed
const clip = (s, n) => {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '').replace(/[.,;:!?]+$/, '') + '\u2026';
};
// The words of an update, without markup.
function text(x) {
  return blocks(x).map((b) => {
    if (typeof b === 'string') return b;
    if (!b || typeof b !== 'object') return '';
    if (has(b.h)) return b.h;
    if (has(b.quote)) return `"${b.quote}"${has(b.by) ? ` (${b.by})` : ''}`;
    if (Array.isArray(b.list)) return b.list.filter(has).join(' ');
    return '';
  }).filter(has).join(' ').replace(/\s+/g, ' ').trim();
}
// The words a block stands for in line(). js/event.js has the same rule.
function words(b) {
  if (typeof b === 'string') return b;
  if (!b || typeof b !== 'object') return '';
  if (has(b.h)) return b.h;
  if (has(b.quote)) return b.quote;
  if (Array.isArray(b.list)) return b.list.filter(has)[0] || '';
  return '';
}
// One line that stands for an update: its headline, or else its first words. js/event.js has the same rule.
function line(x, n = 110) {
  if (has(x.title)) return clip(x.title, n);
  for (const b of blocks(x)) if (has(words(b))) return clip(words(b), n);
  return '';
}
// A short fingerprint of an update. The page compares it with the one js/event.js works out from
// /data/events/<name>.json to spot an update that was edited after it was posted. Keep the two in step.
function part(b) {
  if (typeof b === 'string') return b;
  if (!b || typeof b !== 'object') return 0;
  if (has(b.h)) return ['h', b.h];
  if (has(b.quote)) return ['q', b.quote, b.by || ''];
  if (Array.isArray(b.list)) return ['l'].concat(b.list);
  if (has(b.video)) return ['v', b.video];
  if (has(b.image)) return ['i', b.image, b.alt || '', b.caption || '', b.credit || ''];
  if (has(b.youtube)) return ['y', b.youtube, b.caption || ''];
  if (has(b.vimeo)) return ['m', b.vimeo, b.caption || ''];
  if (has(b.embed)) return ['e', b.embed, b.caption || ''];
  return 0;
}
function sig(x) {
  const s = JSON.stringify([String(x.id), x.time || '', x.title || '', x.kind || 'update', x.by || '', blocks(x).map(part)]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// YouTube and Vimeo ids, from the id itself or a pasted link (the same rules as the story pages and js/event.js).
function ytId(v) {
  const s = String(v == null ? '' : v).trim();
  const ok = (x) => (/^[\w-]{6,20}$/.test(x || '') ? x : '');
  if (ok(s)) return s;
  try {
    const u = new URL(s), host = u.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return ok(u.pathname.split('/')[1]);
    if (/^youtube(-nocookie)?\.com$/.test(host)) return ok(u.searchParams.get('v')) || ok((u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1]);
  } catch (e) { /* not a link */ }
  return '';
}
function vimeoId(v) {
  const s = String(v == null ? '' : v).trim();
  if (/^\d{4,12}$/.test(s)) return s;
  try { const u = new URL(s); if (/(^|\.)vimeo\.com$/.test(u.hostname)) return (u.pathname.match(/\/(\d{4,12})(?:\/|$)/) || [])[1] || ''; } catch (e) { /* not a link */ }
  return '';
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const SOCIAL = [[/(^|\.)(x|twitter)\.com$/, 'Post on X'], [/(^|\.)tiktok\.com$/, 'Video on TikTok'], [/(^|\.)instagram\.com$/, 'Post on Instagram'],
  [/(^|\.)threads\.(net|com)$/, 'Post on Threads'], [/(^|\.)bsky\.app$/, 'Post on Bluesky'], [/(^|\.)facebook\.com$/, 'Post on Facebook'], [/(^|\.)reddit\.com$/, 'Post on Reddit']];

const clock = (iso) => `${fmtTime(iso)} ET`;
// The day in New York as YYYY-MM-DD, built from its parts so every browser writes it the same way.
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (iso) => {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = Object.fromEntries(dayFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
const dayName = (key) => { if (!key) return t('Earlier'); const s = new Date(key + 'T12:00:00Z').toLocaleDateString(i18n.locale(), { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }); return i18n.current() === 'es' ? s.charAt(0).toUpperCase() + s.slice(1) : s; };

// Makes every event safe to draw. It runs once per build, before the first event is shown anywhere:
//  - drops updates that cannot be placed (no time, or nothing to read) and says so in the build log
//  - gives an update with no id one made from its time, and renames a repeated id ("u7" twice -> "u7-2"),
//    so a copy-paste slip never breaks the page or the links to single updates
//  - notes the title and length of each video an update points at (videoInfo), so the open page can draw
//    a video that arrives later. build.js writes these same objects to /data/events/<name>.json afterwards.
const tidied = new WeakSet();
function prepare(site) {
  if (!site || tidied.has(site)) return site;
  tidied.add(site);
  for (const e of list(site.events)) {
    const where = `content/events/${e.slug}.json`;
    const kept = [];
    for (const x of list(e.entries)) {
      if (!x || typeof x !== 'object') continue;
      if (!okDate(x.time)) { console.warn(`${where}: an update has no valid "time", so it is left out (${JSON.stringify(clip(line(x) || x.id || '', 60))}).`); continue; }
      if (!has(x.title) && !blocks(x).some(has)) { console.warn(`${where}: the update at ${x.time} has no words, so it is left out.`); continue; }
      kept.push(x);
    }
    kept.sort((a, b) => new Date(b.time) - new Date(a.time)); // newest first; two in the same minute keep the file's order
    const used = new Set();
    for (let i = kept.length - 1; i >= 0; i--) { // oldest first: the first update to use an id keeps it
      const x = kept[i];
      const asked = has(x.id) ? String(x.id).trim() : '';
      const base = asked.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 't' + new Date(x.time).toISOString().slice(8, 16).replace(/\D/g, '');
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      if (asked && id !== asked) console.warn(`${where}: the update id "${asked}" ${used.has(base) ? 'is used twice' : 'has characters that cannot go in a link'}. This one is now "${id}".`);
      used.add(id);
      x.id = id;
    }
    e.entries = kept;
    if (!okDate(e.started)) e.started = kept.length ? kept[kept.length - 1].time : e.updated;
    e.updated = kept.length ? kept[0].time : (okDate(e.updated) ? e.updated : e.started);
    const info = {};
    const note = (id) => {
      const v = has(id) && list(site.videos).find((v) => v && v.id === id);
      if (v) info[v.id] = { title: v.title || '', duration: Math.round(v.duration || 0), poster: v.poster || '' };
    };
    note(e.videoId);
    for (const x of kept) for (const b of blocks(x)) if (b && typeof b === 'object') note(b.video);
    e.videoInfo = info;
  }
  return site;
}

const entries = (e) => list(e && e.entries);
// Two or three words for tight places (the trending line in the header uses the same field).
const shortName = (e) => (has(e.short) ? e.short : clip(e.title, 40));
const entryUrl = (e, x) => `${url.event(e)}#e-${encodeURIComponent(x.id)}`;

// The badge: red with a pulsing dot while live, grey once coverage has ended.
function badge(e, { short = false } = {}) {
  return isLive(e)
    ? `<span class="lv-ev-badge is-live"><i aria-hidden="true"></i>${t('Live')}</span>`
    : `<span class="lv-ev-badge is-ended">${short ? t('Ended|badge') : t('Coverage ended')}</span>`;
}

// The lavender band for one live event: the badge and the title in heavy white, then its newest three
// updates on white cards (a swipe row on phones). block: a rounded block inside the page (the Live
// coverage page uses it) instead of a band across the whole width.
function band(site, e, { block = false, h = 'h2', more = 0 } = {}) {
  const newest = entries(e).slice(0, 3);
  const items = newest.map((x) => {
    const kind = kindOf(x);
    return `<li><a class="lv-ev-strip-item" href="${esc(entryUrl(e, x))}"><span class="lv-ev-strip-when">${time(x.time, 'lv-ev-strip-time')}${kind === 'key' || kind === 'catchup' ? `<span class="lv-ev-strip-kind">${t(KIND_LABEL[kind])}</span>` : ''}</span><span class="lv-ev-strip-line">${esc(line(x, 120))}</span></a></li>`;
  }).join('');
  return `<section class="lv-ev-strip${block ? ' is-block' : ''}" aria-label="${esc(t('Live coverage: {name}', { name: shortName(e) }))}">
<div class="${block ? '' : 'wrap '}lv-ev-strip-in">
<div class="lv-ev-strip-main">
<p class="lv-ev-strip-top">${badge(e)}</p>
<${h} class="lv-ev-strip-title"><a href="${url.event(e)}"><span class="lv-ev-strip-full">${esc(e.title)}</span><span class="lv-ev-strip-short" aria-hidden="true">${esc(shortName(e))}</span></a></${h}>
<p class="lv-ev-strip-go"><a class="lv-ev-strip-btn" href="${url.event(e)}">${t('Follow live')} <span aria-hidden="true">→</span></a>${more > 0 ? `<a class="lv-ev-strip-btn is-quiet" href="${url.events()}">${t('{n} more live', { n: more })}</a>` : ''}</p>
</div>
${items ? `<ol class="lv-ev-strip-list" role="list" aria-label="${esc(t('Newest updates'))}">${items}</ol>` : ''}
</div>
</section>`;
}

// Home page band, shown only while at least one event is live.
function liveStrip(site) {
  prepare(site);
  const live = list(site && site.liveEvents).filter((e) => e && has(e.title) && has(e.slug));
  return live.length ? band(site, live[0], { more: live.length - 1 }) : '';
}

// A compact card for lists and rails. opt.h: the heading tag (h3 unless told otherwise).
function eventCard(site, e, opt = {}) {
  prepare(site);
  if (!e || !has(e.title) || !has(e.slug)) return '';
  const H = /^h[2-6]$/.test(opt.h || '') ? opt.h : 'h3';
  const all = entries(e);
  const newest = all[0];
  const live = isLive(e);
  return `<article class="lv-ev-ecard${live ? ' is-live' : ''}">
<p class="lv-ev-ecard-top">${badge(e, { short: true })}${has(e.section) ? `<span class="kicker">${esc(sectionName(site, e.section))}</span>` : ''}</p>
<${H} class="lv-ev-ecard-title"><a href="${url.event(e)}">${esc(e.title)}</a></${H}>
<p class="lv-ev-ecard-meta">${e.updated ? `<span>${live ? t('Updated') : t('Ended')} ${time(e.updated)}</span>` : ''}${all.length ? `<span>${plural(all.length, 'update')}</span>` : ''}</p>
${newest ? `<p class="lv-ev-ecard-line">${live ? time(newest.time, 'lv-ev-ecard-time') : ''}<span>${esc(line(newest, 120))}</span></p>` : ''}
</article>`;
}

// The small red link for the ticker bar: "LIVE: <short name>".
function tickerChip(site) {
  prepare(site);
  const e = list(site && site.liveEvents).filter((e) => e && has(e.title) && has(e.slug))[0];
  if (!e) return '';
  return `<a class="lv-ev-tchip" href="${url.event(e)}"><i aria-hidden="true"></i><b>${t('Live:')}</b> <span>${esc(shortName(e))}</span></a>`;
}

module.exports = {
  liveStrip, eventCard, tickerChip,
  // shared with templates/event.js
  prepare, band, entries, blocks, kindOf, KIND_LABEL, text, line, clip, sig, badge, shortName, entryUrl, isLive, has, list, okDate, okLink, plural, clock, dayKey, dayName, fmtDate,
  ytId, vimeoId, hostOf, SOCIAL,
};
