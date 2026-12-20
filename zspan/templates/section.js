// One page per section: /section/<id>/ (made for every section, also when it has no stories yet).
// AP's rhythm: a row with the section's name in bold and its topics beside it, the top story as a package
// (headline one side, picture the other, "More coverage" under the headline), then a grid, then a plain list.
// A side column carries that section's live updates and one ad slot. Older stories go on /section/<id>/page/2/ and so on.
//
// templates/topic.js builds its pages with the same pieces (see indexPages near the bottom).
const h = require('../lib/h');
const { esc, url, time, art, storyCard, briefItem } = h;

const SHOW_AD_SLOT = true; // the grey "Advertisement" box in the side column. Set to false to take it off section and topic pages.
const MORE = 4;            // "More coverage" headlines under the top story
const GRID = 6;            // picture cards under the package
const FIRST_LIST = 30;     // plain list on the first page
const PER_PAGE = 40;       // plain list on every later page
const RAIL_BRIEFS = 6;     // live updates in the side column
const SUB_LINKS = 8;       // topics in the row beside the name

// Live coverage cards are someone else's part. The page works without them.
function optional(name) {
  try { return require(name); } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(name.replace('../', ''))) console.warn(`section: could not load ${name}: ${e.message}`);
    return {};
  }
}
const attempt = (what, fn) => { try { return fn() || ''; } catch (e) { console.warn(`section: ${what} failed: ${e.message}`); return ''; } };
const eventLib = optional('../lib/event');

const list = (x) => (Array.isArray(x) ? x : []);
const has = (v) => (typeof v === 'string' ? v.trim() !== '' : v != null && v !== false);
const okDate = (iso) => has(iso) && !isNaN(new Date(iso));
const count = (n) => (n === 1 ? '1 story' : `${n} stories`);

// Read time and "12 min ago": the small line under a headline.
function meta(a) {
  const when = [a.updated, a.published].find(okDate);
  const read = typeof h.readTime === 'function' ? h.readTime(a) : '';
  return read || when ? `<p class="sx-meta">${read}${when ? time(when) : ''}</p>` : '';
}

// The row on top: the page's name in bold, then related links in regular weight (AP's "sub indent" row).
// links: [{ label, href }]; kick: a small line above the name (HTML); note: the small grey words at the end of the row.
function topRow({ name, links = [], linksLabel = '', kick = '', note = '' }) {
  return `<header class="sx-top">
    ${kick ? `<p class="sx-kick">${kick}</p>` : ''}
    <div class="sx-top-row">
      <h1 class="sx-name">${esc(name)}</h1>
      ${note ? `<p class="sx-count">${esc(note)}</p>` : ''}
      ${links.length ? `<ul class="sx-sub" aria-label="${esc(linksLabel)}">${links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join('')}</ul>` : ''}
    </div>
  </header>`;
}

// The top story: headline, picture, then summary, read time and "More coverage".
// In the page the order is headline, picture, text (how it reads on a phone); wide screens put the picture on the right.
function pack(site, lead, more) {
  return `<section class="sx-pkg" aria-labelledby="sx-lead-h">
      <div class="sx-pkg-head"><h2 class="sx-pkg-title" id="sx-lead-h"><a href="${url.story(lead)}">${esc(lead.title)}</a></h2></div>
      <a class="sx-pkg-pic" href="${url.story(lead)}" tabindex="-1" aria-hidden="true">${art(lead, { ratio: '16x9', eager: true })}</a>
      <div class="sx-pkg-body">
        ${has(lead.dek) ? `<p class="sx-pkg-dek">${esc(lead.dek)}</p>` : ''}
        ${meta(lead)}
        ${more.length ? `<div class="sx-more"><h3 class="sx-label" id="sx-more-h">More coverage</h3><ul aria-labelledby="sx-more-h">${more.map((a) => `<li><a href="${url.story(a)}">${esc(a.title)}</a></li>`).join('')}</ul></div>` : ''}
      </div>
    </section>`;
}

const adSlot = () => (SHOW_AD_SLOT ? '<div class="sx-ad" role="complementary" aria-label="Advertisement"><p class="sx-ad-label">Advertisement</p><div class="sx-ad-box"></div></div>' : '');

// The side column: live coverage (when an event is live here), live updates, the ad slot.
// briefs: { id, name } limits the updates to one section; without it the newest from every section are shown.
function rail(site, { briefs = {}, events = [] } = {}) {
  const all = list(site.briefs);
  const rows = (briefs.id ? all.filter((b) => b.section === briefs.id) : all).slice(0, RAIL_BRIEFS);
  const cards = typeof eventLib.eventCard === 'function' ? list(events).map((e) => attempt('eventCard', () => eventLib.eventCard(site, e))).filter(Boolean).join('') : '';
  // No space inside an empty list: the "no updates yet" line shows through the stylesheet's :empty rule, also when js/ticker.js refills the list.
  return `<aside class="sx-rail" aria-label="Live updates">
      ${cards ? `<section class="sx-rail-box sx-rail-live" aria-label="Live coverage">${cards}</section>` : ''}
      <section class="sx-rail-box" aria-labelledby="sx-live-h">
        <header class="sx-rail-head"><h2 id="sx-live-h"><i aria-hidden="true"></i>Live updates</h2>${briefs.id ? `<span class="sx-label">${esc(briefs.name)}</span>` : ''}</header>
        <ol class="briefs" data-briefs data-limit="${RAIL_BRIEFS}"${briefs.id ? ` data-section="${esc(briefs.id)}"` : ''}>${rows.map((b) => briefItem(site, b)).join('')}</ol><p class="sx-none">${briefs.id ? `No ${esc(briefs.name)} updates yet.` : 'No updates yet today.'}</p>
        <a class="more sx-rail-more" href="${url.latest()}">See all updates <span aria-hidden="true">→</span></a>
      </section>
      ${adSlot()}
    </aside>`;
}

// Builds the pages of one list of stories (a section or a topic), newest first.
//   base        the first page's address, for example "/section/politics/"
//   name        the page's name ("Politics")
//   stories     the order they are shown in
//   head(n, pages)  the row on top of page n
//   kickers     show each card's section over its headline (topic pages mix sections)
//   empty, foot extra HTML: instead of the stories when there are none, and under them on the first page
//   briefs, events  for the side column (see rail)
function indexPages(site, layout, { base, name, description, active = '', stories, head, kickers = false, empty = '', foot = '', briefs = {}, events = [] }) {
  const all = list(stories);
  const after = all.length - 1; // stories after the top one
  let nMore = Math.min(MORE, Math.max(0, after));
  if (after - nMore === 1 && nMore > 2) nMore -= 1; // never leave a single card alone in the grid
  const first = 1 + nMore + GRID + FIRST_LIST;
  const pages = 1 + Math.ceil(Math.max(0, all.length - first) / PER_PAGE);
  const href = (n) => (n <= 1 ? base : `${base}page/${n}/`);
  const rows = (items) => `<div class="sx-list">${items.map((a) => storyCard(site, a, 'text')).join('')}</div>`;
  const pager = (n) => (pages < 2 ? '' : `<nav class="sx-pager" aria-label="More ${esc(name)} stories">
      ${n > 1 ? `<a class="btn btn-ghost" href="${href(n - 1)}" rel="prev"><span aria-hidden="true">←</span> Newer</a>` : '<span></span>'}
      <span class="sx-pager-at">Page ${n} of ${pages}</span>
      ${n < pages ? `<a class="btn btn-ghost" href="${href(n + 1)}" rel="next">Older <span aria-hidden="true">→</span></a>` : '<span></span>'}
    </nav>`);

  const out = [];
  for (let n = 1; n <= pages; n++) {
    let main;
    if (!all.length) {
      main = empty;
    } else if (n === 1) {
      const more = all.slice(1, 1 + nMore);
      const grid = all.slice(1 + nMore, 1 + nMore + GRID);
      const rest = all.slice(1 + nMore + GRID, first);
      main = [
        pack(site, all[0], more),
        grid.length ? `<section class="sx-block" aria-label="More ${esc(name)} stories"><div class="sx-grid">${grid.map((a) => storyCard(site, a, 'std', { ratio: '4x3' })).join('')}</div></section>` : '',
        rest.length ? `<section class="sx-block" aria-labelledby="sx-earlier"><h2 class="sx-label" id="sx-earlier">Earlier</h2>${rows(rest)}</section>` : '',
        pager(n),
        foot,
      ].filter(Boolean).join('\n    ');
    } else {
      const from = first + (n - 2) * PER_PAGE;
      main = `<section class="sx-older" aria-label="Older ${esc(name)} stories">${rows(all.slice(from, from + PER_PAGE))}</section>\n    ${pager(n)}`;
    }
    const path = href(n);
    out.push({
      path: `${path.slice(1)}index.html`,
      html: layout(site, {
        title: n > 1 ? `${name}, page ${n}` : name,
        description,
        path,
        active,
        image: n === 1 && all[0] && has(all[0].image) ? all[0].image : '',
        body: `<div class="wrap sx${kickers ? ' sx-kickers' : ''}">
  ${head(n, pages)}
  <div class="sx-cols">
    <div class="sx-main">
    ${main}
    </div>
    ${rail(site, { briefs, events })}
  </div>
</div>`,
      }),
    });
  }
  return out;
}

function sectionPages(site, layout) {
  const out = [];
  for (const s of list(site.sections)) {
    const stories = list(site.bySection(s.id));
    // Under "More coverage", stories that share a topic with the top story come first; the rest stay newest first.
    const lead = stories[0];
    const near = new Set(lead ? list(lead.topics).flatMap((t) => list(t.articles)).map((a) => a.slug) : []);
    const ordered = lead ? [lead, ...stories.slice(1).filter((a) => near.has(a.slug)), ...stories.slice(1).filter((a) => !near.has(a.slug))] : [];
    const topics = typeof site.sectionTopics === 'function' && url.topic ? list(site.sectionTopics(s.id)).slice(0, SUB_LINKS) : [];
    out.push(...indexPages(site, layout, {
      base: url.section(s.id),
      name: s.name,
      description: `The latest ${s.name} news from ${site.name}.`,
      active: s.id,
      stories: ordered,
      head: (n, pages) => topRow({
        name: s.name,
        links: n === 1 ? topics.map((t) => ({ label: t.name, href: url.topic(t) })) : [],
        linksLabel: `${s.name} topics`,
        note: !stories.length ? '' : n > 1 ? `Page ${n} of ${pages}` : count(stories.length),
      }),
      empty: `<div class="sx-empty">
      <h2 class="sx-empty-big">Nothing here yet.</h2>
      <p>We have not published any ${esc(s.name)} stories so far. Check the live updates, or head back to the front page.</p>
      <p class="sx-empty-links"><a class="btn" href="${url.latest()}">Live updates</a><a class="btn btn-ghost" href="/">Front page</a></p>
    </div>`,
      briefs: { id: s.id, name: s.name },
      events: list(site.liveEvents).filter((e) => e && e.section === s.id),
    }));
  }
  return out;
}

module.exports = sectionPages;
// Shared with templates/topic.js.
Object.assign(module.exports, { indexPages, topRow, count, list, has });
