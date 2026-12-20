// The front page, built from the same pieces as the section pages (templates/section.js), so they look alike:
//   1. "Top stories": the title row (big italic name, topics beside it), the lead package (headline beside the picture,
//      "More coverage" under both), more top stories as a grid, and the side column (live updates, one ad slot)
//   2. live coverage strip (when an event is live)
//   3. the Watch band (lavender)
//   4. one package per section, the same way: big italic section name with its topics, headline beside the picture,
//      "More coverage", with Most read and an ad slot in a rail beside them
// On phones it reads headline first: a low wide lead picture, More coverage, three live updates, then the rest.
const h = require('../lib/h');
const sectionKit = require('./section'); // topRow, pack, rail: shared with the section pages
const { esc, url, time, storyCard, videoCard, t } = h;

const SHOW_AD_SLOT = true; // the grey "Advertisement" box in the side rail. Set to false to take it off the page.

const BRIEFS = 6;         // newest briefs in the live updates feed (phones show the first three)
const MORE = 4;           // "More coverage" headlines under the lead (phones show three)
const GRID = 6;           // picture stories under the lead package (two rows of three)
const PKG_MORE = 4;       // "More coverage" headlines in a section package (phones show two)
const MOST_READ = 5;      // headlines in the "Most read" list
const FULL = 4;           // full-length videos in the stand-in Watch band (the first one is shown big)
const SHORTS = 12;        // shorts in the stand-in Watch band's scrolling row
const PHONE_SECTIONS = 4; // on phones, sections after this many sit behind "Show more sections"

const list = (x) => (Array.isArray(x) ? x : []);
const arrow = '<span aria-hidden="true">→</span>';

// Parts other people own (live coverage, the Watch band). The page works without them.
function optional(name) {
  try { return require(name); } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(name.replace('../', ''))) console.warn(`home: could not load ${name}: ${e.message}`);
    return {};
  }
}
// Runs another part's drawing. '' means it had nothing to show; null means it failed (the page then uses its stand-in).
function attempt(what, fn) {
  try { return fn() || ''; } catch (e) { console.warn(`home: ${what} failed: ${e.message}`); return null; }
}
const eventLib = optional('../lib/event');
const watchLib = optional('../lib/watch');

const sectionOf = (site, id) => list(site.sections).find((s) => s.id === id) || null;
// A small text link with room for a thumb around it.
const go = (cls, href, words) => `<a class="hm-go ${cls}" href="${esc(href)}"><span class="more">${words} ${arrow}</span></a>`;
// The heading of a titled block (Top stories, Most read): a heavy rule and the title in the logo's italic.
const blockHead = (id, title) => `<header class="hm-head"><h2 id="${esc(id)}">${esc(title)}</h2></header>`;

const topicLinks = (topics, skip = '') => { const seen = new Set([skip]); return list(topics).filter((t) => t && t.slug && !seen.has(t.slug) && seen.add(t.slug)).map((t) => ({ label: t.name, href: url.topic(t) })); };

// Stories about the same thing: sharing a topic first, then the same section.
function relatedTo(site, a, max) {
  const seen = new Set([a.slug]), out = [];
  const add = (x) => { if (x && x.slug && !seen.has(x.slug)) { seen.add(x.slug); out.push(x); } };
  for (const t of list(a.topics)) list(t.articles).forEach(add);
  list(site.articles).filter((x) => x.section === a.section).forEach(add);
  return out.slice(0, max);
}

// 1. Top stories: the title row, the lead package, more top stories, and the side column with the live updates.
// The same markup as a section page's top (templates/section.js), so the two always look alike.
function top(site, lead, more, moreLabel, grid) {
  // The topics beside the title: the lead story's topics, then what is trending.
  const links = [];
  const add = (label, href) => { if (label && href && links.length < 6 && !links.some((l) => l.label === label || l.href === href)) links.push({ label, href }); };
  if (lead) for (const t of list(lead.topics)) add(t.name, url.topic(t));
  for (const t of list(site.trending)) add(t && t.label, t && t.href);
  const head = sectionKit.topRow({ name: t('Top stories'), links, linksLabel: t('In the news') });
  const main = lead
    ? sectionKit.pack(site, lead, more, { id: 'hm-lead', label: moreLabel })
    : `<section class="hm-empty" aria-label="${esc(t('Top story'))}"><p>${t('No stories yet. Check back soon.')}</p></section>`;
  const cards = grid.length >= 3
    ? `<section class="sx-block hm-front-grid" aria-labelledby="hm-grid-h"><h2 class="sx-label" id="hm-grid-h">${t('More top stories')}</h2><div class="sx-grid">${grid.map((a) => storyCard(site, a, 'std', { ratio: '4x3' })).join('')}</div></section>`
    : '';
  // Live coverage has its own lavender strip under this block, so the side column only carries the updates and the ad.
  const side = sectionKit.rail(site, { briefs: {}, events: [] });
  return `<div class="wrap sx sx-kickers hm-front">
${head}
<div class="sx-cols hm-front-cols">
<div class="sx-main">${main}</div>
${side}
${cards}
</div>
</div>`;
}

// 2. Live coverage of an event, right under the lead. lib/event draws it; the plain bar stands in if it is missing or fails.
function liveStrip(site) {
  if (typeof eventLib.liveStrip === 'function') {
    const html = attempt('liveStrip', () => eventLib.liveStrip(site));
    if (html) return `<div class="hm-slot hm-slot-live${/class="[^"]*\bwrap\b/.test(html) ? '' : ' wrap'}">${html}</div>`;
    if (html === '') return ''; // nothing live right now
  }
  const events = url.event ? list(site.liveEvents).filter((e) => e && e.slug && (e.short || e.title)).slice(0, 2) : [];
  if (!events.length) return '';
  return `<div class="wrap hm-slot hm-slot-live"><ul class="hm-livebar" aria-label="${esc(t('Live coverage'))}">${events.map((e) => `<li><a href="${url.event(e)}"><span class="hm-livebar-tag"><i aria-hidden="true"></i>${t('Live')}</span><strong>${esc(e.short || e.title)}</strong>${e.updated ? `<span class="hm-livebar-time">${t('Updated')} ${time(e.updated)}</span>` : ''}<span class="hm-livebar-go" aria-hidden="true">→</span></a></li>`).join('')}</ul></div>`;
}

// 4. Watch. lib/watch draws the band; this one stands in if it is missing or fails: a lavender band with one big
// video (the live stream when it is on), the next videos on a white rectangle beside it, then a row of shorts.
function watch(site) {
  if (typeof watchLib.watchBand === 'function') {
    const html = attempt('watchBand', () => watchLib.watchBand(site));
    if (html) return `<div class="hm-slot hm-slot-band">${html}</div>`;
    if (html === '') return ''; // no video yet
  }
  const live = site.live || {};
  const videos = list(site.videos).filter((v) => v && v.id && v.title);
  const full = videos.filter((v) => v.kind !== 'short').slice(0, FULL);
  const shorts = videos.filter((v) => v.kind === 'short').slice(0, SHORTS);
  const title = live.title || t('{name} Live', { name: site.name });
  const liveFirst = live.on || !full.length; // the stream is the big picture when it is on (or when there is no video yet)
  const big = liveFirst ? null : full[0];
  const rest = liveFirst ? full.slice(0, 3) : full.slice(1);

  const liveCard = `<a class="hm-live" href="${url.live()}">
<span class="hm-live-screen">${live.on ? `<span class="hm-live-badge is-on"><i aria-hidden="true"></i>${t('Live')}</span>` : `<span class="hm-live-badge">${t('Live 24/7 · Coming soon')}</span>`}<span class="hm-live-play" aria-hidden="true"></span><span class="hm-live-mark${title.length > 16 ? ' is-long' : ''}" aria-hidden="true">${esc(title)}</span></span>
<span class="hm-live-body"><strong class="hm-live-title">${esc(title)}</strong><span class="hm-live-note">${esc(live.on ? (live.now || t('On air now. The news, around the clock.')) : (live.note || t('Our 24/7 stream is on its way.')))}</span><span class="more hm-live-cta">${live.on ? t('Watch live') : t('Go to the live page')} ${arrow}</span></span>
</a>`;
  const hero = big ? `<div class="hm-feat">${videoCard(site, big, 'std')}</div>` : `<div class="hm-feat hm-feat-live">${liveCard}</div>`;
  const side = rest.length ? `<div class="hm-watch-list"><p class="hm-label">${big ? t('Up next') : t('Latest video')}</p>${rest.map((v) => videoCard(site, v, 'std')).join('')}</div>` : '';
  const row = shorts.length ? `<div class="hm-shorts"><h3 class="hm-shorts-h" id="hm-shorts-h">${t('Shorts')}</h3><ul class="hm-shorts-row" role="list" aria-labelledby="hm-shorts-h">${shorts.map((v) => `<li>${videoCard(site, v, 'short')}</li>`).join('')}</ul></div>` : '';

  return `<section class="hm-watch hm-slot hm-slot-band" aria-labelledby="hm-watch-h"><div class="wrap">
<header class="hm-watch-head"><h2 id="hm-watch-h">${t('Watch|heading')}</h2><p class="hm-watch-links"><a class="btn btn-ghost hm-watch-live${live.on ? ' is-on' : ''}" href="${url.live()}"><i aria-hidden="true"></i>${live.on ? t('Live now') : t('Live 24/7')}</a><a class="btn" href="${url.videos()}">${t('All video|band')} ${arrow}</a></p></header>
<div class="hm-watch-top${side ? '' : ' hm-watch-solo'}">${hero}${side}</div>
${row}
</div></section>`;
}

// 5. Section packages, built like the top of a section page: the big italic section name with its topics beside it,
// then the top story's headline beside its picture and "More coverage" under both.
function pack(site, g, { folded = false } = {}) {
  const { s, stories } = g;
  const [first, ...rest] = stories;
  const more = rest.slice(0, PKG_MORE);
  const topics = typeof site.sectionTopics === 'function' ? topicLinks(list(site.sectionTopics(s.id))).slice(0, 5) : [];
  return `<section class="hm-pkg${folded ? ' hm-fold' : ''}" aria-labelledby="hm-s-${esc(s.id)}">
<header class="sx-top hm-sec-top"><div class="sx-top-row"><h2 class="sx-name hm-sec-name" id="hm-s-${esc(s.id)}"><a href="${url.section(s.id)}">${esc(s.name)}</a></h2>${topics.length ? `<ul class="sx-sub" aria-label="${esc(t('{name} topics', { name: s.name }))}">${topics.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join('')}</ul>` : ''}</div></header>
${sectionKit.pack(site, first, more, { id: `hm-p-${s.id}`, tag: 'h3', eager: false })}
${go('hm-pkg-all', url.section(s.id), esc(t('More {name}', { name: s.name })))}
</section>`;
}

// The side rail beside the packages: the most read list and one ad slot.
function sideRail(site, rows) {
  const most = list(site.front).slice(0, MOST_READ);
  const read = most.length >= 2 ? `<section class="hm-most" aria-labelledby="hm-most-h">${blockHead('hm-most-h', t('Most read'))}<ol>${most.map((a) => `<li><a href="${url.story(a)}"${h.lang(a)}>${esc(a.title)}</a>${h.enTag(a)}</li>`).join('')}</ol></section>` : '';
  const ad = SHOW_AD_SLOT ? `<div class="hm-ad"><p class="hm-ad-label">${t('Advertisement')}</p><div class="hm-ad-box"></div></div>` : '';
  if (!read && !ad) return '';
  // --hm-rows tells the grid how many packages the rail runs beside.
  return `<aside class="hm-side" style="--hm-rows:${rows}" aria-label="${esc(read ? t('Most read') : t('Advertisement'))}"><div class="hm-side-in">${read}${ad}</div></aside>`;
}

function packages(site, used) {
  const groups = [];
  for (const s of list(site.sections)) {
    const all = list(typeof site.bySection === 'function' ? site.bySection(s.id) : []);
    // Only stories that are not higher up the page already, so no headline shows twice. A section whose stories are
    // all higher up (the lead package is often its section's package) gets no block of its own.
    const fresh = all.filter((a) => a && a.slug && !used.has(a.slug));
    if (fresh.length) groups.push({ s, stories: fresh.slice(0, 1 + PKG_MORE) });
  }
  if (!groups.length) return '';
  // Phones: after PHONE_SECTIONS sections the rest wait behind "Show more sections" (only when that hides two or more).
  // It is a checkbox and its label, so it works without a script; wide screens never see it.
  const foldAt = groups.length - PHONE_SECTIONS >= 2 ? PHONE_SECTIONS : -1;
  const side = sideRail(site, groups.length);
  const sw = foldAt < 0 ? '' : `<input class="hm-fold-box" type="checkbox" id="hm-fold"><label class="btn hm-fold-btn" for="hm-fold">${t('Show {n} more sections', { n: groups.length - foldAt })}</label>`;
  const drawn = groups.map((g, i) => pack(site, g, { folded: foldAt >= 0 && i >= foldAt }));
  // On wide screens the rail is placed beside the first package by the grid, wherever it sits in the page.
  // In one column (tablets and phones) it reads after the first few sections, just before the switch.
  const at = foldAt < 0 ? drawn.length : foldAt;
  return `<div class="wrap hm-pkgs${side ? '' : ' hm-pkgs-plain'}">
${drawn.slice(0, at).join('\n')}
${side}${sw}
${drawn.slice(at).join('\n')}
</div>`;
}

module.exports = function (site, layout) {
  const front = list(site.front);
  const lead = front[0];
  const used = new Set(); // stories already on the page
  let more = [], moreLabel = t('More coverage');
  if (lead) {
    used.add(lead.slug);
    more = relatedTo(site, lead, MORE);
    if (more.length < 2) { // nothing much related yet: fill the column with the next top stories instead
      moreLabel = t('More top stories');
      more = [...more, ...front.filter((a) => a.slug !== lead.slug && !more.includes(a))].slice(0, 3);
    }
    more.forEach((a) => used.add(a.slug));
  }
  // More top stories under the lead: whole rows of three only.
  const next = front.filter((a) => !used.has(a.slug));
  const grid = next.slice(0, next.length >= GRID ? GRID : next.length >= 3 ? 3 : 0);
  grid.forEach((a) => used.add(a.slug));

  const body = [top(site, lead, more, moreLabel, grid), liveStrip(site), watch(site), packages(site, used)].filter(Boolean).join('\n');
  return [{ path: 'index.html', html: layout(site, { title: '', description: site.description, path: url.home(), body, active: 'home', image: (lead && lead.image) || '' }) }];
};
