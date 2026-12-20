// Live coverage of one event (content/events/<url-name>.json): the pieces shared by templates/event.js
// and by any other page that wants to point at a live event.
//
// Three helpers for other templates. Each returns an HTML string, or '' when there is nothing to show:
//   liveStrip(site)      a full-width band for the top of the home page while an event is live
//   eventCard(site, e)   a compact card (badge, title, updated time, newest update) for lists and rails
//   tickerChip(site)     a small red "LIVE: <short title>" link for the ticker bar
// Their look is in css/50-event.css. Every class starts with lv-ev- (the live channel page owns the rest of lv-).
const { esc, url, time, fmtTime, fmtDate, sectionName } = require('./h');

const TZ = 'America/New_York';
const list = (x) => (Array.isArray(x) ? x : []);
const has = (v) => (typeof v === 'string' ? v.trim() !== '' : v != null && v !== false);
const okDate = (iso) => has(iso) && !isNaN(new Date(iso));
const isLive = (e) => !!e && e.status === 'live';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

// An update's body as a list of blocks: a string (paragraph), { quote, by }, { list: [] } or { video: id }.
const blocks = (x) => (Array.isArray(x && x.body) ? x.body : typeof (x && x.body) === 'string' ? x.body.split(/\n\s*\n/) : []);
const kindOf = (x) => (x.kind === 'key' ? 'key' : x.kind === 'correction' ? 'fix' : '');
const clip = (s, n) => {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '').replace(/[.,;:!?]+$/, '') + '\u2026';
};
// The words of an update, without markup.
function text(x) {
  return blocks(x).map((b) => {
    if (typeof b === 'string') return b;
    if (!b || typeof b !== 'object') return '';
    if (has(b.quote)) return `"${b.quote}"${has(b.by) ? ` (${b.by})` : ''}`;
    if (Array.isArray(b.list)) return b.list.filter(has).join(' ');
    return '';
  }).filter(has).join(' ').replace(/\s+/g, ' ').trim();
}
// One line that stands for an update: its headline, or else its first words. js/event.js has the same rule.
function line(x, n = 110) {
  if (has(x.title)) return clip(x.title, n);
  for (const b of blocks(x)) {
    const t = typeof b === 'string' ? b : b && has(b.quote) ? b.quote : b && Array.isArray(b.list) ? b.list.filter(has)[0] : '';
    if (has(t)) return clip(t, n);
  }
  return '';
}
// A short fingerprint of an update. The page compares it with the one js/event.js works out from
// /data/events/<name>.json to spot an update that was edited after it was posted. Keep the two in step.
function sig(x) {
  const s = JSON.stringify([String(x.id), x.time || '', x.title || '', x.kind || 'update', x.by || '', blocks(x).map((b) => {
    if (typeof b === 'string') return b;
    if (!b || typeof b !== 'object') return 0;
    if (has(b.quote)) return ['q', b.quote, b.by || ''];
    if (Array.isArray(b.list)) return ['l'].concat(b.list);
    if (has(b.video)) return ['v', b.video];
    return 0;
  })]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const clock = (iso) => `${fmtTime(iso)} ET`;
const dayKey = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-CA', { timeZone: TZ }); };
const dayName = (key) => (key ? new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }) : 'Earlier');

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
const shortTitle = (e) => (has(e.shortTitle) ? e.shortTitle : clip(e.title, 48));
const entryUrl = (e, x) => `${url.event(e)}#e-${encodeURIComponent(x.id)}`;

// The badge: red with a pulsing dot while live, grey once coverage has ended.
function badge(e, { short = false } = {}) {
  return isLive(e)
    ? '<span class="lv-ev-badge is-live"><i aria-hidden="true"></i>Live</span>'
    : `<span class="lv-ev-badge is-ended">${short ? 'Ended' : 'Coverage ended'}</span>`;
}
const kick = (site, e) => (has(e.section) ? `<span class="kicker">${esc(sectionName(site, e.section))}</span>` : '');

// Home page band, shown only while at least one event is live:
// the badge, the event's title, and its newest three updates side by side (a swipe row on phones).
function liveStrip(site) {
  prepare(site);
  const live = list(site && site.liveEvents).filter((e) => e && has(e.title));
  if (!live.length) return '';
  const e = live[0];
  const newest = entries(e).slice(0, 3);
  const more = live.length - 1;
  const items = newest.map((x) => `<li><a class="lv-ev-strip-item" href="${esc(entryUrl(e, x))}">${time(x.time, 'lv-ev-strip-time')}<span class="lv-ev-strip-line">${esc(line(x, 120))}</span></a></li>`).join('');
  return `<section class="lv-ev-strip" aria-label="Live coverage">
<div class="wrap lv-ev-strip-in">
<div class="lv-ev-strip-main">
<p class="lv-ev-strip-top">${badge(e)}${e.updated ? `<span class="lv-ev-strip-upd">Updated ${time(e.updated)}</span>` : ''}</p>
<h2 class="lv-ev-strip-title"><a href="${url.event(e)}">${esc(e.title)}</a></h2>
<p class="lv-ev-strip-links"><a class="more" href="${url.event(e)}">Follow live <span aria-hidden="true">→</span></a>${more > 0 ? `<a class="lv-ev-strip-also" href="${url.events()}">${more} more live</a>` : ''}</p>
</div>
${items ? `<ol class="lv-ev-strip-list" role="list" aria-label="Newest updates">${items}</ol>` : ''}
</div>
</section>`;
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
<p class="lv-ev-ecard-top">${badge(e, { short: true })}${kick(site, e)}</p>
<${H} class="lv-ev-ecard-title"><a href="${url.event(e)}">${esc(e.title)}</a></${H}>
<p class="lv-ev-ecard-meta">${e.updated ? `<span>${live ? 'Updated' : 'Ended'} ${time(e.updated)}</span>` : ''}${all.length ? `<span>${plural(all.length, 'update')}</span>` : ''}</p>
${newest ? `<p class="lv-ev-ecard-line">${live ? time(newest.time, 'lv-ev-ecard-time') : ''}<span>${esc(line(newest, 120))}</span></p>` : ''}
</article>`;
}

// The small red link for the ticker bar: "LIVE: <short title>".
function tickerChip(site) {
  prepare(site);
  const e = list(site && site.liveEvents).filter((e) => e && has(e.title))[0];
  if (!e) return '';
  return `<a class="lv-ev-tchip" href="${url.event(e)}"><i aria-hidden="true"></i><b>Live:</b> <span>${esc(shortTitle(e))}</span></a>`;
}

module.exports = {
  liveStrip, eventCard, tickerChip,
  // shared with templates/event.js
  prepare, entries, blocks, kindOf, text, line, clip, sig, badge, shortTitle, entryUrl, isLive, has, list, okDate, plural, clock, dayKey, dayName, fmtDate,
};
