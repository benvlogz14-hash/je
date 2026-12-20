// /latest/: the live updates page (AP style). The wire feed: every brief, newest first, grouped by day.
// The page carries the newest PAGE briefs; js/latest.js loads older ones on demand from /data/briefs.json
// and adds the section filter, "N new updates", copy link and the jump to #b-<id>.
const { esc, url, time, fmtTime, sectionName, storyCard, sectionHead, t, n: plural } = require('../lib/h');
const i18n = require('../lib/i18n');

// Live coverage cards are the shared eventCard from lib/event.js (its look is in css/50-event.css).
// If that file is missing or a card cannot be drawn, the side column falls back to a plain card of its own.
let eventCard = null;
try { eventCard = require('../lib/event').eventCard || null; } catch (e) { eventCard = null; }
if (typeof eventCard !== 'function') eventCard = null;

const PAGE = 30;        // briefs in the page itself, and how many "Show older updates" adds
const COVERAGE = 4;     // live coverage events in the side column (live ones first)
const TOP = 4;          // top stories in the side column

const TZ = 'America/New_York';
const okTime = (iso) => Boolean(iso) && !isNaN(new Date(iso));
const dayKey = (iso) => (okTime(iso) ? new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) : '');
// "Sunday" + "December 20". js/latest.js turns the newest two into Today and Yesterday in the reader's browser.
// Spanish day names are lower case in a sentence; at the start of a heading they take a capital.
const cap = (s) => (i18n.current() === 'es' ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const dayParts = (key) => {
  if (!key) return [t('Earlier'), ''];
  const d = new Date(key + 'T12:00:00Z');
  return [cap(d.toLocaleDateString(i18n.locale(), { weekday: 'long', timeZone: 'UTC' })), d.toLocaleDateString(i18n.locale(), { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })];
};
const okLink = (l) => (typeof l === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(l) ? l : '');

// One entry. js/latest.js builds the same markup for briefs that arrive later: keep the two in step.
function item(site, b) {
  const known = b.section && site.sections.some((s) => s.id === b.section);
  const link = okLink(b.link);
  const sec = !b.section ? '' : known
    ? `<a class="brief-sec lt-sec" href="${url.section(b.section)}">${esc(sectionName(site, b.section))}</a>`
    : `<span class="brief-sec lt-sec">${esc(b.section)}</span>`;
  const when = okTime(b.time) ? `<span class="lt-clock">${esc(fmtTime(b.time))} ET</span>${time(b.time, 'brief-time lt-ago')}` : '';
  return `<li class="brief lt-item${b.breaking ? ' is-breaking' : ''}" id="b-${esc(b.id)}" data-section="${esc(b.section || '')}">
<p class="brief-top lt-top">${when}${sec}</p>
<p class="brief-text lt-text"${b.inEnglish ? ' lang="en"' : ''}>${b.breaking ? `<b class="tag-breaking">${t('Breaking')}</b> ` : ''}${esc(b.text)}</p>
<p class="lt-acts">${link ? `<a class="lt-more" href="${esc(link)}">${t('Read more')} <span aria-hidden="true">→</span></a>` : ''}<a class="lt-copy" href="#b-${esc(b.id)}" aria-label="${esc(t('Copy a link to this update'))}">${t('Copy link')}</a></p>
</li>`;
}

// Side column: events with live coverage, live ones first, then the ones that ended most recently.
function coverage(site) {
  const events = (Array.isArray(site.events) ? site.events : []).filter((e) => e && e.title && e.slug && typeof url.event === 'function')
    .sort((a, b) => (b.status === 'live') - (a.status === 'live') || new Date(b.updated || b.started || 0) - new Date(a.updated || a.started || 0))
    .slice(0, COVERAGE);
  if (!events.length) return '';
  const plain = (e) => {
    const live = e.status === 'live';
    const when = e.updated || e.started;
    const n = Array.isArray(e.entries) ? e.entries.length : 0;
    return `<article class="lt-ev${live ? ' is-live' : ''}">
<p class="lt-ev-top">${live ? `<span class="lt-ev-tag is-live"><i aria-hidden="true"></i>${t('Live')}</span>` : `<span class="lt-ev-tag">${t('Ended|badge')}</span>`}${e.section ? `<span class="brief-sec">${esc(sectionName(site, e.section))}</span>` : ''}</p>
<h3 class="lt-ev-title"><a href="${url.event(e)}">${esc(e.title)}</a></h3>
<p class="lt-ev-meta">${okTime(when) ? `<span>${live ? t('Updated') : t('Ended')} ${time(when)}</span>` : ''}${n ? `<span>${plural(n, '{n} update', '{n} updates')}</span>` : ''}</p>
</article>`;
  };
  const card = (e) => {
    let html = '';
    if (eventCard) { try { html = eventCard(site, e) || ''; } catch (err) { html = ''; } }
    return html || plain(e);
  };
  return `<section class="lt-cov" aria-label="${esc(t('Live coverage'))}">
${sectionHead(t('Live coverage'), typeof url.events === 'function' ? url.events() : '', t('All'))}
<div class="lt-cov-list">${events.map(card).join('')}</div>
</section>`;
}

module.exports = function (site, layout) {
  const all = (site.briefs || []).filter((b) => b && b.id != null && b.text);
  const shown = all.slice(0, PAGE);
  const days = [];
  for (const b of shown) {
    const key = dayKey(b.time);
    let day = days.find((x) => x.key === key);
    if (!day) days.push(day = { key, items: [] });
    day.items.push(b);
  }
  const feed = days.map((day) => {
    const [name, date] = dayParts(day.key);
    return `<section class="lt-day" data-day="${esc(day.key)}"><h2 class="lt-day-h"><span class="lt-day-name">${esc(name)}</span>${date ? ` <span class="lt-day-date">${esc(date)}</span>` : ''}</h2><ol class="briefs lt-list">${day.items.map((b) => item(site, b)).join('')}</ol></section>`;
  }).join('');
  // The filter: a text tab for every section; the ones with no briefs at all stay hidden until one arrives.
  const used = new Set(all.map((b) => b.section));
  const tabs = `<button class="lt-tab" type="button" data-section="" aria-pressed="true">${t('All')}</button>` +
    site.sections.map((s) => `<button class="lt-tab" type="button" data-section="${esc(s.id)}" aria-pressed="false"${used.has(s.id) ? '' : ' hidden'}>${esc(s.name)}</button>`).join('');
  const top = (site.front || site.articles || []).slice(0, TOP);
  const live = site.live || {};
  const older = all.length - shown.length;

  const body = `<div class="wrap lt">
<div class="lt-main">
<header class="lt-head">
<h1 class="lt-title"><i aria-hidden="true"></i>${t('Live updates')}</h1>
<p class="lt-sub"><span class="lt-sub-long">${t('Short, confirmed updates as the news comes in. This page refreshes by itself.')}</span><span class="lt-sub-short">${t('Refreshes by itself.')}</span> <span class="lt-checked" data-lt-checked></span></p>
</header>
<div class="lt-tabs" role="group" aria-label="${esc(t('Show one section'))}" data-lt-tabs hidden>${tabs}</div>
<div class="lt-new-wrap" aria-live="polite"><button class="btn lt-new" type="button" data-lt-new hidden></button></div>
<div class="lt-feed" data-lt-feed data-page="${PAGE}">${feed}</div>
<p class="lt-none" data-lt-none${all.length ? ' hidden' : ''}>${all.length ? t('No updates in this section yet.') : t('No updates yet. Check back soon.')}</p>
<div class="lt-older" data-lt-older${older > 0 ? '' : ' hidden'}>
<button class="btn lt-older-btn" type="button" data-lt-older-btn>${t('Show older updates')}</button>
<p class="lt-older-note" data-lt-older-note role="status"></p>
</div>
${older > 0 ? `<noscript><p class="lt-older-note">${t('These are the newest {n} updates. Older ones load with JavaScript switched on.', { n: PAGE })}</p></noscript>` : ''}
<p class="lt-end" data-lt-end${all.length && older <= 0 ? '' : ' hidden'}>${t('You are all caught up')}</p>
</div>
<aside class="lt-side" aria-label="${esc(t('More from {site}', { site: site.name }))}">
${coverage(site)}
<a class="lt-watch" href="${url.live()}"><span class="lt-watch-tag${live.on ? ' is-on' : ''}"><i aria-hidden="true"></i>${live.on ? t('Live now') : t('Live TV')}</span><b class="lt-watch-name">${esc(live.title || t('{name} Live', { name: site.name }))}</b><span class="lt-watch-go">${live.on ? t('Watch') : t('Open')} <span aria-hidden="true">→</span></span></a>
${top.length ? `<section class="lt-top-wrap" aria-label="${esc(t('Top stories'))}">${sectionHead(t('Top stories'), url.home(), t('Home'))}<div class="lt-top-list">${top.map((a) => storyCard(site, a, 'text')).join('')}</div></section>` : ''}
</aside>
</div>`;

  return [{
    path: 'latest/index.html',
    html: layout(site, {
      title: t('Live updates'),
      description: t('The latest from {site}, minute by minute: short, confirmed updates that refresh by themselves.', { site: site.name }),
      path: url.latest(),
      body,
      scripts: ['latest.js'],
    }),
  }];
};
