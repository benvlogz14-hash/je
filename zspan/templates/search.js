// /search/ plus the small index it reads (data/search.json). js/search.js does the searching in the browser.
const { esc, url, sectionName, briefItem, sectionHead, t, href } = require('../lib/h');
const i18n = require('../lib/i18n');

const SIDE_BRIEFS = 6; // live updates in the side column (js/ticker.js keeps them fresh)

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') : s; };
const list = (x) => (Array.isArray(x) ? x : []);
const { plain } = require('../lib/rich');
const parts = require('../lib/parts');
// The words of a story body or a live update: paragraphs, subheads, quotes and list items.
const words = (body) => list(typeof body === 'string' ? [body] : body).map((p) => (typeof p === 'string' ? plain(p) : p && [...parts.words(p), p.p, p.h, p.quote, p.text, ...list(p.list)].filter((x) => typeof x === 'string').map(plain).join(' '))).filter(Boolean).join(' ');

module.exports = function (site, layout) {
  const es = i18n.current() === 'es';
  const sec = (id) => (id ? sectionName(site, id) : '');
  // Short keys keep the file small: t title, d dek, s section, k extra words (tags, author), b body text,
  // at time, u address, n a number (video length in seconds, stories in a topic), x 1 for live or breaking.
  const index = {
    stories: list(site.articles).filter((a) => a && a.title && a.slug).map((a) => ({
      t: a.title, d: a.dek || '', s: sec(a.section), k: [].concat(a.tags || [], a.author || [], es ? list(a.topics).map((tp) => tp.name) : []).join(' '),
      b: clip(plain(list(a.keyPoints).join(' ')) + ' ' + words(a.body), 600), at: a.updated || a.published || '', u: url.story(a), ...(a.inEnglish ? { l: 'en' } : {}),
    })),
    // Live coverage: pages that follow one event (/live-updates/<name>/).
    events: (typeof url.event === 'function' ? list(site.events) : []).filter((e) => e && e.title && e.slug).map((e) => ({
      t: e.title, d: e.dek || '', s: sec(e.section), k: e.shortTitle || e.short || '', at: e.updated || e.started || '', u: url.event(e), x: e.status === 'live' ? 1 : 0,
      b: clip([...list(e.summary), ...list(e.entries).map((x) => (x && x.title) || '')].filter((x) => typeof x === 'string' && x).join(' ') + ' ' + list(e.entries).map((x) => words(x && x.body)).join(' '), 600),
    })),
    topics: (typeof url.topic === 'function' ? Object.values(site.topics || {}) : []).filter((t) => t && t.name && t.slug).map((t) => ({
      t: t.name, k: String(t.slug).replace(/-/g, ' '), u: url.topic(t), n: list(t.articles).length,
    })),
    videos: list(site.videos).filter((v) => v && v.title && v.id).map((v) => ({
      t: v.title, d: v.dek || '', s: sec(v.section), k: v.kind === 'short' ? t('short shorts') : '', at: v.published || '', u: url.video(v), n: Math.round(v.duration || 0),
    })),
    briefs: list(site.briefs).filter((b) => b && b.text && b.id != null).map((b) => ({
      t: b.text, s: sec(b.section), at: b.time || '', u: `${url.latest()}#b-${encodeURIComponent(b.id)}`, x: b.breaking ? 1 : 0,
    })),
  };

  // What to offer before anything is typed: what is live and trending, then every section. Plain links in a row.
  const link = (href, label, live) => `<a${live ? ' class="is-lead"' : ''} href="${esc(href)}">${live ? '<i aria-hidden="true"></i>' : ''}${esc(label)}</a>`;
  // Like the header's trending line: anything live first, in bold with the red marker, then the picked topics.
  const trending = [
    ...list(site.liveEvents).filter((e) => e && e.title && e.slug && typeof url.event === 'function').map((e) => link(url.event(e), t('Live: {name}', { name: e.shortTitle || e.short || e.title }), true)),
    ...list(site.trending).filter((t) => t && t.label && t.href).map((t) => link(t.href, t.label)),
  ].join('');
  const browse = site.sections.map((s) => link(url.section(s.id), s.name)).join('') + link(url.videos(), t('Video')) + link(url.latest(), t('Live updates'))
    + (typeof url.events === 'function' && list(site.events).length ? link(url.events(), t('Live coverage')) : '');

  // Side column: the newest live updates, kept fresh while the page is open, so there is news here before anything is typed.
  const latest = list(site.briefs).filter((b) => b && b.text && b.id != null).slice(0, SIDE_BRIEFS);
  const side = latest.length ? `<aside class="sr-side" aria-label="${esc(t('Latest updates'))}">
${sectionHead(t('Latest updates'), url.latest(), t('See all'))}
<ol class="briefs sr-briefs" data-briefs data-limit="${SIDE_BRIEFS}">${latest.map((b) => briefItem(site, b)).join('')}</ol>
</aside>` : '';

  const body = `<div class="wrap sr${side ? ' has-side' : ''}">
<div class="sr-main">
<h1 class="sr-title">${t('Search')}</h1>
<form class="sr-form" role="search" action="${href('/search/')}" method="get" data-sr-form>
<label class="sr-label" for="sr-q">${esc(t('Search {site}', { site: site.name }))}</label>
<div class="sr-box">
<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>
<input class="sr-input" id="sr-q" name="q" type="search" placeholder="${esc(t('Search the news'))}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" autofocus>
<button class="sr-clear" type="button" data-sr-clear aria-label="${esc(t('Clear the search'))}" hidden></button>
</div>
</form>
<p class="sr-status" data-sr-status role="status" aria-live="polite"></p>
<div class="sr-results" data-sr-results></div>
<div class="sr-idle" data-sr-idle>
<p class="sr-hint" data-sr-hint>${t('Type a word or two. Results show up as you type.')}</p>
<noscript><p class="sr-hint">${t('Search needs JavaScript switched on. You can still browse by section below.')}</p></noscript>
${trending ? `<nav class="sr-row" aria-label="${esc(t('Trending'))}"><span class="sr-row-h">${t('Trending')}</span>${trending}</nav>` : ''}
<nav class="sr-row" aria-label="${esc(t('Sections'))}"><span class="sr-row-h">${t('Browse')}</span>${browse}</nav>
</div>
</div>
${side}
</div>`;

  return [
    { path: 'search/index.html', html: layout(site, { title: t('Search'), description: t('Search {site} stories, live coverage, topics, video and live updates.', { site: site.name }), path: href('/search/'), body, scripts: ['search.js'], head: '<meta name="robots" content="noindex">' }) },
    { path: 'data/search.json', html: JSON.stringify(index) },
  ];
};
