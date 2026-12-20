// /latest/: the live updates page (AP style). The wire feed: every brief, newest first, grouped by day.
// The page carries the newest PAGE briefs; js/latest.js loads older ones on demand from /data/briefs.json
// and adds the section filter, "N new updates", copy link and the jump to #b-<id>.
const fs = require('fs');
const path = require('path');
const { esc, url, time, fmtTime, sectionName, storyCard, sectionHead } = require('../lib/h');

// Live coverage cards come from lib/event.js (eventCard) when it and its look are there; a plain list is used when not.
// The cards' look is in another stylesheet (classes lv-ev-ecard...): without it they would come out as bare text.
let eventCard = null;
try {
  const cssDir = path.join(__dirname, '..', 'css');
  const styled = fs.readdirSync(cssDir).some((f) => f.endsWith('.css') && fs.readFileSync(path.join(cssDir, f), 'utf8').includes('.lv-ev-ecard'));
  if (styled) eventCard = require('../lib/event').eventCard || null;
} catch (e) { eventCard = null; }

const PAGE = 30;        // briefs in the page itself, and how many "Show older updates" adds
const COVERAGE = 4;     // live coverage events in the side column (live ones first)
const TOP = 4;          // top stories in the side column

const TZ = 'America/New_York';
const okTime = (iso) => Boolean(iso) && !isNaN(new Date(iso));
const dayKey = (iso) => (okTime(iso) ? new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) : '');
// "Sunday" + "December 20". js/latest.js turns the newest two into Today and Yesterday in the reader's browser.
const dayParts = (key) => {
  if (!key) return ['Earlier', ''];
  const d = new Date(key + 'T12:00:00Z');
  return [d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }), d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })];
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
<p class="brief-text lt-text">${b.breaking ? '<b class="tag-breaking">Breaking</b> ' : ''}${esc(b.text)}</p>
<p class="lt-acts">${link ? `<a class="lt-more" href="${esc(link)}">Read more <span aria-hidden="true">→</span></a>` : ''}<a class="lt-copy" href="#b-${esc(b.id)}" aria-label="Copy a link to this update">Copy link</a></p>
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
<p class="lt-ev-top">${live ? '<span class="lt-ev-tag is-live"><i aria-hidden="true"></i>Live</span>' : '<span class="lt-ev-tag">Ended</span>'}${e.section ? `<span class="brief-sec">${esc(sectionName(site, e.section))}</span>` : ''}</p>
<h3 class="lt-ev-title"><a href="${url.event(e)}">${esc(e.title)}</a></h3>
<p class="lt-ev-meta">${okTime(when) ? `<span>${live ? 'Updated' : 'Ended'} ${time(when)}</span>` : ''}${n ? `<span>${n} ${n === 1 ? 'update' : 'updates'}</span>` : ''}</p>
</article>`;
  };
  const card = (e) => {
    let html = '';
    if (eventCard) { try { html = eventCard(site, e) || ''; } catch (err) { html = ''; } }
    return html || plain(e);
  };
  return `<section class="lt-cov" aria-label="Live coverage">
${sectionHead('Live coverage', typeof url.events === 'function' ? url.events() : '', 'All')}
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
  const tabs = `<button class="lt-tab" type="button" data-section="" aria-pressed="true">All</button>` +
    site.sections.map((s) => `<button class="lt-tab" type="button" data-section="${esc(s.id)}" aria-pressed="false"${used.has(s.id) ? '' : ' hidden'}>${esc(s.name)}</button>`).join('');
  const top = (site.front || site.articles || []).slice(0, TOP);
  const live = site.live || {};
  const older = all.length - shown.length;

  const body = `<div class="wrap lt">
<div class="lt-main">
<header class="lt-head">
<h1 class="lt-title"><i aria-hidden="true"></i>Live updates</h1>
<p class="lt-sub"><span class="lt-sub-long">Short, confirmed updates as the news comes in. This page refreshes by itself.</span><span class="lt-sub-short">Refreshes by itself.</span> <span class="lt-checked" data-lt-checked></span></p>
</header>
<div class="lt-tabs" role="group" aria-label="Show one section" data-lt-tabs hidden>${tabs}</div>
<div class="lt-new-wrap" aria-live="polite"><button class="btn lt-new" type="button" data-lt-new hidden></button></div>
<div class="lt-feed" data-lt-feed data-page="${PAGE}">${feed}</div>
<p class="lt-none" data-lt-none${all.length ? ' hidden' : ''}>${all.length ? 'No updates in this section yet.' : 'No updates yet. Check back soon.'}</p>
<div class="lt-older" data-lt-older${older > 0 ? '' : ' hidden'}>
<button class="btn lt-older-btn" type="button" data-lt-older-btn>Show older updates</button>
<p class="lt-older-note" data-lt-older-note role="status"></p>
</div>
${older > 0 ? `<noscript><p class="lt-older-note">These are the newest ${PAGE} updates. Older ones load with JavaScript switched on.</p></noscript>` : ''}
<p class="lt-end" data-lt-end${all.length && older <= 0 ? '' : ' hidden'}>You are all caught up.</p>
</div>
<aside class="lt-side" aria-label="More from ${esc(site.name)}">
${coverage(site)}
<a class="lt-watch" href="${url.live()}"><span class="lt-watch-tag${live.on ? ' is-on' : ''}"><i aria-hidden="true"></i>${live.on ? 'Live now' : 'Live TV'}</span><b class="lt-watch-name">${esc(live.title || `${site.name} Live`)}</b><span class="lt-watch-go">${live.on ? 'Watch' : 'Open'} <span aria-hidden="true">→</span></span></a>
${top.length ? `<section class="lt-top-wrap" aria-label="Top stories">${sectionHead('Top stories', url.home(), 'Home')}<div class="lt-top-list">${top.map((a) => storyCard(site, a, 'text')).join('')}</div></section>` : ''}
</aside>
</div>`;

  return [{
    path: 'latest/index.html',
    html: layout(site, {
      title: 'Live updates',
      description: `The latest from ${site.name}, minute by minute: short, confirmed updates that refresh by themselves.`,
      path: '/latest/',
      body,
      scripts: ['latest.js'],
    }),
  }];
};
