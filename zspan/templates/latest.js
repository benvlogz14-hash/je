// /latest/: the live updates page (AP style). Every brief, newest first, grouped by day.
// js/latest.js adds the section filter, "N new updates", copy link and the jump to #b-<id>.
const { esc, url, time, fmtTime, sectionName, storyCard, sectionHead } = require('../lib/h');

const dayKey = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); };
const dayName = (key) => key ? new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }) : 'Earlier';
const okLink = (l) => (typeof l === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(l) ? l : '');

function item(site, b) {
  const known = b.section && site.sections.some((s) => s.id === b.section);
  const link = okLink(b.link);
  const valid = !isNaN(new Date(b.time));
  return `<li class="brief lt-item${b.breaking ? ' is-breaking' : ''}" id="b-${esc(b.id)}" data-section="${esc(b.section || '')}">
<div class="lt-when">${valid ? `<span class="lt-clock">${esc(fmtTime(b.time))} ET</span>${time(b.time, 'lt-ago')}` : ''}</div>
<div class="lt-body">${b.section ? `<p class="lt-kick">${known ? `<a class="kicker" href="${url.section(b.section)}">${esc(sectionName(site, b.section))}</a>` : `<span class="kicker">${esc(b.section)}</span>`}</p>` : ''}
<p class="brief-text lt-text">${b.breaking ? '<b class="tag-breaking">Breaking</b> ' : ''}${esc(b.text)}</p>
<p class="lt-acts">${link ? `<a class="lt-more" href="${esc(link)}">Read more <span aria-hidden="true">→</span></a>` : ''}<a class="lt-copy" href="#b-${esc(b.id)}" aria-label="Copy a link to this update">Copy link</a></p></div>
</li>`;
}

module.exports = function (site, layout) {
  const briefs = (site.briefs || []).filter((b) => b && b.id != null && b.text);
  const days = [];
  for (const b of briefs) {
    const key = dayKey(b.time);
    let day = days.find((x) => x.key === key);
    if (!day) days.push(day = { key, items: [] });
    day.items.push(b);
  }
  const feed = days.map((day) => `<section class="lt-day" data-day="${esc(day.key)}"><h2 class="lt-day-h">${esc(dayName(day.key))}</h2><ol class="briefs lt-list">${day.items.map((b) => item(site, b)).join('')}</ol></section>`).join('');
  const used = new Set(briefs.map((b) => b.section));
  const chips = `<button class="lt-chip" type="button" data-section="" aria-pressed="true">All</button>` +
    site.sections.map((s) => `<button class="lt-chip" type="button" data-section="${esc(s.id)}" aria-pressed="false"${used.has(s.id) ? '' : ' hidden'}>${esc(s.name)}</button>`).join('');
  const top = (site.front || site.articles || []).slice(0, 4);
  const live = site.live || {};

  const body = `<div class="wrap lt">
<div class="lt-main">
<header class="lt-head">
<h1 class="lt-title"><i aria-hidden="true"></i>Live updates</h1>
<p class="lt-sub">Short, confirmed updates as the news comes in. This page refreshes by itself. <span class="lt-checked" data-lt-checked></span></p>
</header>
<div class="lt-chips" role="group" aria-label="Show one section" data-lt-chips hidden>${chips}</div>
<div class="lt-new-wrap" aria-live="polite"><button class="lt-new" type="button" data-lt-new hidden></button></div>
<div class="lt-feed" data-lt-feed>${feed}</div>
<p class="lt-none" data-lt-none${briefs.length ? ' hidden' : ''}>${briefs.length ? 'No updates in this section yet.' : 'No updates yet. Check back soon.'}</p>
</div>
<aside class="lt-side" aria-label="More from zspan">
<a class="lt-watch" href="${url.live()}"><i aria-hidden="true"></i><span><b>${live.on ? 'Watch live now' : 'zspan Live'}</b><small>${esc(live.on && live.title ? live.title : 'Our 24/7 stream')}</small></span><span aria-hidden="true">→</span></a>
${top.length ? `${sectionHead('Top stories', url.home(), 'Home')}<div class="lt-top">${top.map((a) => storyCard(site, a, 'text')).join('')}</div>` : ''}
</aside>
</div>`;

  return [{
    path: 'latest/index.html',
    html: layout(site, {
      title: 'Live updates',
      description: 'The latest from zspan, minute by minute: short, confirmed updates that refresh by themselves.',
      path: '/latest/',
      body,
      scripts: ['latest.js'],
    }),
  }];
};
