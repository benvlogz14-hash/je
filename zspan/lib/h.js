// Shared helpers for every page template. Keep this small.
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const url = {
  home: () => '/',
  story: (a) => `/story/${a.slug}/`,
  section: (id) => `/section/${id}/`,
  video: (v) => `/video/${v.id}/`,
  videos: () => '/video/',
  live: () => '/live/',
  latest: () => '/latest/',
  event: (e) => `/live-updates/${e.slug}/`,
  topic: (t) => `/topic/${t.slug || t}/`,
  events: () => '/live-updates/',
};

const d = (iso) => new Date(iso);
const fmtDate = (iso) => d(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
const fmtTime = (iso) => d(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
// <time> that js/time.js turns into "12 min ago" in the browser.
const time = (iso, cls = '') => (iso && !isNaN(d(iso)) ? `<time class="${cls}" datetime="${esc(iso)}" data-ago>${esc(fmtTime(iso))} ET · ${esc(fmtDate(iso))}</time>` : '');
// "3 min read", AP style.
const readTime = (a) => (a.readMins ? `<span class="read">${a.readMins} min read</span>` : '');
const dur = (sec) => { sec = Math.round(sec || 0); const m = Math.floor(sec / 60); return `${m}:${String(sec % 60).padStart(2, '0')}`; };

// Picture for a story or video. With no image yet it draws a labelled lavender block,
// so pages never show a broken picture. ratio: '16x9' | '4x3' | '1x1' | '9x16'
function art(item, { ratio = '16x9', label = '', eager = false } = {}) {
  const img = item.image || item.poster;
  const inner = img
    ? `<img src="${esc(img)}" alt="${esc(item.imageAlt || item.posterAlt || '')}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`
    : `<span class="art-ph" aria-hidden="true">${esc(label || item.section || 'zspan')}</span>`;
  return `<span class="art r-${ratio}">${inner}</span>`;
}

const sectionName = (site, id) => (site.sections.find((s) => s.id === id) || { name: id }).name;
const kicker = (site, id) => id ? `<a class="kicker" href="${url.section(id)}">${esc(sectionName(site, id))}</a>` : '';

// The one story card used across the site. variant: 'lead' | 'std' | 'row' | 'text'
function storyCard(site, a, variant = 'std', opt = {}) {
  const pic = variant === 'text' ? '' : `<a class="card-art" href="${url.story(a)}" tabindex="-1" aria-hidden="true">${art(a, { ratio: opt.ratio || (variant === 'row' ? '4x3' : '16x9'), eager: variant === 'lead' })}</a>`;
  const H = variant === 'lead' ? 'h2' : 'h3';
  return `<article class="card card-${variant}">${pic}<div class="card-body">${kicker(site, a.section)}<${H} class="card-title"><a href="${url.story(a)}">${esc(a.title)}</a></${H}>${(variant === 'lead' || opt.dek) && a.dek ? `<p class="card-dek">${esc(a.dek)}</p>` : ''}<p class="card-meta">${readTime(a)}${time(a.updated || a.published)}</p></div></article>`;
}

// Video card with a play badge and the length. variant: 'std' | 'short' (9:16)
function videoCard(site, v, variant = 'std') {
  return `<article class="vcard vcard-${variant}"><a class="vcard-art" href="${url.video(v)}" tabindex="-1" aria-hidden="true">${art(v, { ratio: variant === 'short' ? '9x16' : '16x9', label: 'video' })}<span class="play" aria-hidden="true"></span><span class="vdur">${esc(dur(v.duration))}</span></a><div class="card-body">${kicker(site, v.section)}<h3 class="card-title"><a href="${url.video(v)}">${esc(v.title)}</a></h3></div></article>`;
}

// One line of the live updates feed (AP style: time and topic on top, then a short brief).
// js/ticker.js builds the same markup in the browser when new briefs arrive: keep the two in step.
function briefItem(site, b) {
  const text = b.link ? `<a href="${esc(b.link)}">${esc(b.text)}</a>` : esc(b.text);
  const sec = b.section ? `<a class="brief-sec" href="${url.section(b.section)}">${esc(sectionName(site, b.section))}</a>` : '';
  return `<li class="brief${b.breaking ? ' is-breaking' : ''}" id="b-${esc(b.id)}"><p class="brief-top">${time(b.time, 'brief-time')}${sec}</p><p class="brief-text">${b.breaking ? '<b class="tag-breaking">Breaking</b> ' : ''}${text}</p></li>`;
}

const sectionHead = (title, href, more = 'See all') => `<header class="sec-head"><h2>${esc(title)}</h2>${href ? `<a class="more" href="${esc(href)}">${esc(more)} <span aria-hidden="true">→</span></a>` : ''}</header>`;

module.exports = { esc, url, fmtDate, fmtTime, time, dur, readTime, art, sectionName, kicker, storyCard, videoCard, briefItem, sectionHead };
