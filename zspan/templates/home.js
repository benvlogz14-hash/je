// The front page, in AP's rhythm with zspan's weight:
//   1. the lead package: topic row, headline with "More coverage", the big picture, the live updates feed
//   2. live coverage strip (when an event is live)
//   3. Top stories: a row of picture stories
//   4. the Watch band (lavender). It comes after Top stories so it never sits straight on the lavender live strip.
//   5. one package per section, AP style (topic row, headline beside the picture, "More coverage"),
//      with a side rail beside them (Most read and an ad slot)
// On phones the same page reads headline first: a low wide lead picture, then headlines in compact rows.
const h = require('../lib/h');
const { esc, url, time, art, storyCard, videoCard, briefItem } = h;
const readTime = h.readTime || (() => '');

const SHOW_AD_SLOT = true; // the grey "Advertisement" box in the side rail. Set to false to take it off the page.

const BRIEFS = 6;         // newest briefs in the live updates feed (phones show the first three)
const MORE = 4;           // "More coverage" headlines under the lead (phones show three)
const ROW = 4;            // picture stories in the Top stories row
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
const meta = (a) => `<p class="hm-meta">${readTime(a)}${time(a.updated || a.published)}</p>`;
// The live event a story belongs to, if any: the story names it ("event": "<event url-name>") or the event lists the story.
const liveEventOf = (site, a) => list(site.liveEvents).find((e) => e && e.slug && (a.event === e.slug || e.story === a.slug || list(e.stories).includes(a.slug))) || null;
// A small text link with room for a thumb around it.
const go = (cls, href, words) => `<a class="hm-go ${cls}" href="${esc(href)}"><span class="more">${words} ${arrow}</span></a>`;
// The heading of a titled block (Top stories, Most read): a heavy rule and the title in the logo's italic.
const blockHead = (id, title) => `<header class="hm-head"><h2 id="${esc(id)}">${esc(title)}</h2></header>`;

// AP's "sub indent" row: what the block is about in bold, then related links in regular weight. Plain text, no chips.
// main: { label, href }; links: [{ label, href }]; id makes the bold part the block's heading.
function subRow(main, links, { id = '', budget = 92 } = {}) {
  const fit = [];
  let used = main.label.length;
  for (const l of links) { // keep it to one line: stop when the row is full
    if (fit.length >= 5 || used + l.label.length + 3 > budget) break;
    fit.push(l); used += l.label.length + 3;
  }
  const lead = `<a href="${esc(main.href)}">${esc(main.label)}</a>`;
  return `<div class="hm-sub">${id ? `<h2 class="hm-sub-topic" id="${esc(id)}">${lead}</h2>` : `<p class="hm-sub-topic">${lead}</p>`}${fit.length ? `<ul aria-label="Related to ${esc(main.label)}">${fit.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join('')}</ul>` : ''}</div>`;
}
const topicLinks = (topics, skip = '') => { const seen = new Set([skip]); return list(topics).filter((t) => t && t.slug && !seen.has(t.slug) && seen.add(t.slug)).map((t) => ({ label: t.name, href: url.topic(t) })); };

// "More coverage": a small label over a list of headlines.
function moreList(id, label, stories) {
  if (!stories.length) return '';
  return `<div class="hm-more"><p class="hm-label" id="${esc(id)}">${esc(label)}</p><ul aria-labelledby="${esc(id)}">${stories.map((a) => `<li><a href="${url.story(a)}">${esc(a.title)}</a></li>`).join('')}</ul></div>`;
}

// Stories about the same thing: sharing a topic first, then the same section.
function relatedTo(site, a, max) {
  const seen = new Set([a.slug]), out = [];
  const add = (x) => { if (x && x.slug && !seen.has(x.slug)) { seen.add(x.slug); out.push(x); } };
  for (const t of list(a.topics)) list(t.articles).forEach(add);
  list(site.articles).filter((x) => x.section === a.section).forEach(add);
  return out.slice(0, max);
}

// 1. The lead package and the live updates feed
function top(site, lead, more, moreLabel) {
  const briefs = list(site.briefs).slice(0, BRIEFS);
  // js/ticker.js keeps any [data-briefs] list fresh while the page is open.
  const rail = `<aside class="hm-rail" aria-labelledby="hm-rail-h">
<header class="hm-rail-head"><h2 id="hm-rail-h"><i aria-hidden="true"></i>Live updates</h2></header>
<ol class="briefs" data-briefs data-limit="${BRIEFS}">${briefs.map((b) => briefItem(site, b)).join('')}</ol>
<p class="hm-rail-none">No updates yet today.</p>
${go('hm-rail-more', url.latest(), 'See all updates')}
</aside>`;

  let pack = '<section class="hm-lead hm-empty" aria-label="Top story"><p>No stories yet. Check back soon.</p></section>';
  if (lead) {
    const sec = sectionOf(site, lead.section);
    const topics = list(lead.topics);
    // The row over the package: the story's first topic in bold (its section when it has no topic), then related topics.
    const main = topics[0] ? { label: topics[0].name, href: url.topic(topics[0]) } : sec ? { label: sec.name, href: url.section(sec.id) } : { label: 'Top story', href: url.story(lead) };
    const links = topicLinks([...topics.slice(1), ...(sec && typeof site.sectionTopics === 'function' ? list(site.sectionTopics(sec.id)) : [])], topics[0] ? topics[0].slug : '');
    for (const t of list(site.trending)) if (links.length < 3 && t && t.label && t.label !== main.label && t.href !== main.href && !links.some((l) => l.label === t.label || l.href === t.href)) links.push({ label: t.label, href: t.href });
    // The solid block that overlaps the picture: red LIVE when the story is part of live coverage, else lavender.
    const ev = liveEventOf(site, lead);
    const flag = ev && url.event ? `<a class="hm-flag is-live" href="${url.event(ev)}"><i aria-hidden="true"></i>Live</a>`
      : sec && topics[0] ? `<a class="hm-flag" href="${url.section(sec.id)}">${esc(sec.name)}</a>`
        : '<span class="hm-flag">Top story</span>';
    const len = String(lead.title || '').length;
    // In the page the order is headline, picture, text (how it reads on a phone); the grid lays it out on wide screens.
    pack = `<section class="hm-lead" aria-labelledby="hm-lead-h">
${subRow(main, links)}
<div class="hm-lead-grid">
<div class="hm-lead-head"><h2 class="hm-lead-title${len > 120 ? ' is-long is-xlong' : len > 84 ? ' is-long' : ''}" id="hm-lead-h"><a href="${url.story(lead)}">${esc(lead.title)}</a></h2></div>
<div class="hm-lead-pic"><a class="hm-lead-art" href="${url.story(lead)}" tabindex="-1" aria-hidden="true">${art(lead, { ratio: '4x3', eager: true })}</a>${flag}</div>
<div class="hm-lead-body">${lead.dek ? `<p class="hm-lead-dek">${esc(lead.dek)}</p>` : ''}${meta(lead)}${moreList('hm-lead-more', moreLabel, more)}</div>
</div>
</section>`;
  }
  return `<div class="wrap"><h1 class="hm-vh">${esc(site.name)}: the latest news</h1><div class="hm-top">${pack}${rail}</div></div>`;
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
  return `<div class="wrap hm-slot hm-slot-live"><ul class="hm-livebar" aria-label="Live coverage">${events.map((e) => `<li><a href="${url.event(e)}"><span class="hm-livebar-tag"><i aria-hidden="true"></i>Live</span><strong>${esc(e.short || e.title)}</strong>${e.updated ? `<span class="hm-livebar-time">Updated ${time(e.updated)}</span>` : ''}<span class="hm-livebar-go" aria-hidden="true">→</span></a></li>`).join('')}</ul></div>`;
}

// 3. The next stories as a row of picture cards: picture, big headline, read time. No deks.
function secondRow(site, stories) {
  if (stories.length < 2) return '';
  return `<section class="wrap hm-row2" aria-labelledby="hm-row2-h">
${blockHead('hm-row2-h', 'Top stories')}
<div class="hm-row2-grid hm-row2-${stories.length}">${stories.map((a) => storyCard(site, a, 'std', { ratio: '4x3' })).join('')}</div>
</section>`;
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
  const title = live.title || `${site.name} Live`;
  const liveFirst = live.on || !full.length; // the stream is the big picture when it is on (or when there is no video yet)
  const big = liveFirst ? null : full[0];
  const rest = liveFirst ? full.slice(0, 3) : full.slice(1);

  const liveCard = `<a class="hm-live" href="${url.live()}">
<span class="hm-live-screen">${live.on ? '<span class="hm-live-badge is-on"><i aria-hidden="true"></i>Live</span>' : '<span class="hm-live-badge">Live 24/7 · Coming soon</span>'}<span class="hm-live-play" aria-hidden="true"></span><span class="hm-live-mark${title.length > 16 ? ' is-long' : ''}" aria-hidden="true">${esc(title)}</span></span>
<span class="hm-live-body"><strong class="hm-live-title">${esc(title)}</strong><span class="hm-live-note">${esc(live.on ? (live.now || 'On air now. The news, around the clock.') : (live.note || 'Our 24/7 stream is on its way.'))}</span><span class="more hm-live-cta">${live.on ? 'Watch live' : 'Go to the live page'} ${arrow}</span></span>
</a>`;
  const hero = big ? `<div class="hm-feat">${videoCard(site, big, 'std')}</div>` : `<div class="hm-feat hm-feat-live">${liveCard}</div>`;
  const side = rest.length ? `<div class="hm-watch-list"><p class="hm-label">${big ? 'Up next' : 'Latest video'}</p>${rest.map((v) => videoCard(site, v, 'std')).join('')}</div>` : '';
  const row = shorts.length ? `<div class="hm-shorts"><h3 class="hm-shorts-h" id="hm-shorts-h">Shorts</h3><ul class="hm-shorts-row" role="list" aria-labelledby="hm-shorts-h">${shorts.map((v) => `<li>${videoCard(site, v, 'short')}</li>`).join('')}</ul></div>` : '';

  return `<section class="hm-watch hm-slot hm-slot-band" aria-labelledby="hm-watch-h"><div class="wrap">
<header class="hm-watch-head"><h2 id="hm-watch-h">Watch</h2><p class="hm-watch-links"><a class="btn btn-ghost hm-watch-live${live.on ? ' is-on' : ''}" href="${url.live()}"><i aria-hidden="true"></i>${live.on ? 'Live now' : 'Live 24/7'}</a><a class="btn" href="${url.videos()}">All video ${arrow}</a></p></header>
<div class="hm-watch-top${side ? '' : ' hm-watch-solo'}">${hero}${side}</div>
${row}
</div></section>`;
}

// 5. Section packages
// One section, AP style: the topic row, then the top story's headline with "More coverage" under it, the picture beside it.
function pack(site, g, { folded = false } = {}) {
  const { s, stories } = g;
  const [first, ...rest] = stories;
  const more = rest.slice(0, PKG_MORE);
  const topics = typeof site.sectionTopics === 'function' ? list(site.sectionTopics(s.id)) : [];
  // A section with a single new story gets a smaller picture, so its short text column does not leave a hole beside it.
  return `<section class="hm-pkg${more.length ? '' : ' hm-pkg-c'}${folded ? ' hm-fold' : ''}" aria-labelledby="hm-s-${esc(s.id)}">
${subRow({ label: s.name, href: url.section(s.id) }, topicLinks(topics), { id: `hm-s-${s.id}`, budget: 84 })}
<div class="hm-pkg-grid">
<div class="hm-pkg-head"><h3 class="hm-pkg-title"><a href="${url.story(first)}">${esc(first.title)}</a></h3></div>
<div class="hm-pkg-pic"><a class="hm-pkg-art" href="${url.story(first)}" tabindex="-1" aria-hidden="true">${art(first, { ratio: '16x9' })}</a></div>
<div class="hm-pkg-body">${more.length < 2 && first.dek ? `<p class="hm-pkg-dek">${esc(first.dek)}</p>` : ''}${meta(first)}${moreList(`hm-m-${s.id}`, 'More coverage', more)}</div>
</div>
${go('hm-pkg-all', url.section(s.id), `More ${esc(s.name)}`)}
</section>`;
}

// The side rail beside the packages: the most read list and one ad slot.
function sideRail(site, rows) {
  const most = list(site.front).slice(0, MOST_READ);
  const read = most.length >= 2 ? `<section class="hm-most" aria-labelledby="hm-most-h">${blockHead('hm-most-h', 'Most read')}<ol>${most.map((a) => `<li><a href="${url.story(a)}">${esc(a.title)}</a></li>`).join('')}</ol></section>` : '';
  const ad = SHOW_AD_SLOT ? '<div class="hm-ad"><p class="hm-ad-label">Advertisement</p><div class="hm-ad-box"></div></div>' : '';
  if (!read && !ad) return '';
  // --hm-rows tells the grid how many packages the rail runs beside.
  return `<aside class="hm-side" style="--hm-rows:${rows}" aria-label="${read ? 'Most read' : 'Advertisement'}"><div class="hm-side-in">${read}${ad}</div></aside>`;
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
  const sw = foldAt < 0 ? '' : `<input class="hm-fold-box" type="checkbox" id="hm-fold"><label class="btn hm-fold-btn" for="hm-fold">Show ${groups.length - foldAt} more sections</label>`;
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
  let more = [], moreLabel = 'More coverage';
  if (lead) {
    used.add(lead.slug);
    more = relatedTo(site, lead, MORE);
    if (more.length < 2) { // nothing much related yet: fill the column with the next top stories instead
      moreLabel = 'More top stories';
      more = [...more, ...front.filter((a) => a.slug !== lead.slug && !more.includes(a))].slice(0, 3);
    }
    more.forEach((a) => used.add(a.slug));
  }
  const row = front.filter((a) => !used.has(a.slug)).slice(0, ROW);
  if (row.length >= 2) row.forEach((a) => used.add(a.slug));

  const body = [top(site, lead, more, moreLabel), liveStrip(site), secondRow(site, row), watch(site), packages(site, used)].filter(Boolean).join('\n');
  return [{ path: 'index.html', html: layout(site, { title: '', description: site.description, path: '/', body, active: 'home', image: (lead && lead.image) || '' }) }];
};
