// Shared helpers for every page template. Keep this small.
// Words go through t() (lib/i18n.js), so the Spanish edition (zspañol, under /es/) prints them in Spanish.
const i18n = require('./i18n');
const { t } = i18n;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Every page link starts with the edition: "/story/x/" in English, "/es/story/x/" in Spanish.
const B = () => i18n.base();
const url = {
  home: () => `${B()}/`,
  story: (a) => `${B()}/story/${a.slug}/`,
  section: (id) => `${B()}/section/${id}/`,
  video: (v) => `${B()}/video/${v.id}/`,
  videos: () => `${B()}/video/`,
  live: () => `${B()}/live/`,
  latest: () => `${B()}/latest/`,
  event: (e) => `${B()}/live-updates/${e.slug}/`,
  topic: (t) => `${B()}/topic/${t.slug || t}/`,
  events: () => `${B()}/live-updates/`,
};
// Any other link to one of our pages ("/about/", "/search/"), in the edition being built.
const href = (p) => i18n.href(p);

const d = (iso) => new Date(iso);
const fmtDate = (iso) => d(iso).toLocaleDateString(i18n.locale(), { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
const fmtTime = (iso) => d(iso).toLocaleTimeString(i18n.locale(), { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
// <time> that js/time.js turns into "12 min ago" in the browser.
const time = (iso, cls = '') => (iso && !isNaN(d(iso)) ? `<time class="${cls}" datetime="${esc(iso)}" data-ago>${esc(fmtTime(iso))} ET · ${esc(fmtDate(iso))}</time>` : '');
// "3 min read", AP style.
const readTime = (a) => (a.readMins ? `<span class="read"${a.readSecs ? ` title="${esc(t('About {n} words', { n: num(a.words || 0) }))}"` : ''}>${esc(t('{n} min read', { n: a.readMins }))}</span>` : '');
// 1,240 in English, 1240 / 12.400 in Spanish: numbers written the way the edition's readers write them.
const num = (x) => new Intl.NumberFormat(i18n.locale ? i18n.locale() : 'en-US').format(x);
const dur = (sec) => { sec = Math.round(sec || 0); const m = Math.floor(sec / 60); return `${m}:${String(sec % 60).padStart(2, '0')}`; };

const sectionName = (site, id) => (site.sections.find((s) => s.id === id) || { name: id }).name;

// Picture for a story or video. With no image yet it draws a labelled lavender block,
// so pages never show a broken picture. ratio: '16x9' | '4x3' | '1x1' | '9x16'
function art(item, { ratio = '16x9', label = '', eager = false } = {}) {
  const img = item.image || item.poster;
  // No picture yet: a "Photo here" template (a camera and the words), or "Video here" for a video with no poster.
  const words = label === 'video' ? t('Video here') : t('Photo here');
  const icon = label === 'video'
    ? '<svg class="art-ph-i" viewBox="0 0 48 48" aria-hidden="true"><rect x="5" y="11" width="38" height="26" fill="none" stroke="currentColor" stroke-width="3"/><path d="M20 18v12l10-6z" fill="currentColor"/></svg>'
    : '<svg class="art-ph-i" viewBox="0 0 48 48" aria-hidden="true"><path d="M5 15h9l3-5h14l3 5h9v23H5z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="miter"/><circle cx="24" cy="26" r="7" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
  const inner = img
    ? `<img src="${esc(img)}" alt="${esc(item.imageAlt || item.posterAlt || '')}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`
    : `<span class="art-ph" aria-hidden="true">${icon}<span class="art-ph-t">${esc(words)}</span></span>`;
  return `<span class="art r-${ratio}">${inner}</span>`;
}

const kicker = (site, id) => id ? `<a class="kicker" href="${url.section(id)}">${esc(sectionName(site, id))}</a>` : '';

// zspañol: a story with no Spanish version yet shows in English, with a small "En inglés" label (lang="en" for screen readers).
const inEnglish = (x) => !!(x && x.inEnglish);
const lang = (x) => (inEnglish(x) ? ' lang="en"' : '');
const enTag = (x) => (inEnglish(x) ? `<span class="en-tag">${esc(t('In English'))}</span>` : '');

// Save: keeps a story in the reader's own list, in this browser (js/saved.js, the Saved page). `small`: just the ribbon, on cards.
function saveButton(site, a, small) {
  const es = i18n.current() === 'es';
  const story = { id: (es ? 'es:' : '') + a.slug, title: a.title, section: a.section ? sectionName(site, a.section) : '', image: a.image || '', author: a.author || '', published: a.published || '', updated: a.updated || '', url: url.story(a), lang: es && !inEnglish(a) ? 'es' : 'en', site: site.name };
  const icon = '<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2.4" stroke-linejoin="miter" aria-hidden="true"><path d="M6 3h12v18l-6-5-6 5z"/></svg>';
  const label = small ? ` aria-label="${esc(t('Save: {title}', { title: a.title }))}"` : '';
  return `<button type="button" class="${small ? 'sav-mini' : 'btn btn-ghost st-btn sav-btn'}" data-save="${esc(JSON.stringify(story))}" aria-pressed="false"${label}>${icon}${small ? '' : `<span data-save-label>${t('Save')}</span>`}</button>`;
}

// The one story card used across the site. variant: 'lead' | 'std' | 'row' | 'text'
function storyCard(site, a, variant = 'std', opt = {}) {
  const pic = variant === 'text' ? '' : `<a class="card-art" href="${url.story(a)}" tabindex="-1" aria-hidden="true">${art(a, { ratio: opt.ratio || (variant === 'row' ? '4x3' : '16x9'), eager: variant === 'lead' })}</a>`;
  const H = variant === 'lead' ? 'h2' : 'h3';
  return `<article class="card card-${variant}">${pic}<div class="card-body">${kicker(site, a.section)}<${H} class="card-title"><a href="${url.story(a)}"${lang(a)}>${esc(a.title)}</a></${H}>${(variant === 'lead' || opt.dek) && a.dek ? `<p class="card-dek"${lang(a)}>${esc(a.dek)}</p>` : ''}<p class="card-meta">${enTag(a)}${readTime(a)}${time(a.updated || a.published)}${variant === 'text' ? '' : saveButton(site, a, true)}</p></div></article>`;
}

// Video card with a play badge and the length. variant: 'std' | 'short' (9:16)
function videoCard(site, v, variant = 'std') {
  return `<article class="vcard vcard-${variant}"><a class="vcard-art" href="${url.video(v)}" tabindex="-1" aria-hidden="true">${art(v, { ratio: variant === 'short' ? '9x16' : '16x9', label: 'video' })}<span class="play" aria-hidden="true"></span><span class="vdur">${esc(dur(v.duration))}</span></a><div class="card-body">${kicker(site, v.section)}<h3 class="card-title"><a href="${url.video(v)}"${lang(v)}>${esc(v.title)}</a></h3></div></article>`;
}

// One line of the live updates feed (AP style: time and topic on top, then a short brief).
// js/ticker.js builds the same markup in the browser when new briefs arrive: keep the two in step.
function briefItem(site, b) {
  const text = b.link ? `<a href="${esc(b.link)}">${esc(b.text)}</a>` : esc(b.text);
  const sec = b.section ? `<a class="brief-sec" href="${url.section(b.section)}">${esc(sectionName(site, b.section))}</a>` : '';
  return `<li class="brief${b.breaking ? ' is-breaking' : ''}" id="b-${esc(b.id)}"><p class="brief-top">${time(b.time, 'brief-time')}${sec}</p><p class="brief-text"${lang(b)}>${b.breaking ? `<b class="tag-breaking">${esc(t('Breaking'))}</b> ` : ''}${text}</p></li>`;
}

const sectionHead = (title, href, more = t('See all')) => `<header class="sec-head"><h2>${esc(title)}</h2>${href ? `<a class="more" href="${esc(href)}">${esc(more)} <span aria-hidden="true">→</span></a>` : ''}</header>`;

module.exports = { esc, url, href, fmtDate, fmtTime, time, dur, readTime, num, art, sectionName, kicker, saveButton, storyCard, videoCard, briefItem, sectionHead, t, n: i18n.n, inEnglish, lang, enTag, brand: i18n.brand };
