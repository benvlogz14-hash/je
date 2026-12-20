// One page per section: /section/<id>/ (made for every section, also when it has no stories yet).
// AP's rhythm: a row with the section's name in bold and its topics beside it, the top story as a package
// (headline one side, picture the other, "More coverage" under them), then a grid, then a plain list.
// A side column carries that section's live updates and one ad slot. Older stories go on /section/<id>/page/2/ and so on.
//
// templates/topic.js builds its pages with the same pieces (see indexPages near the bottom).
const h = require('../lib/h');
const { esc, url, time, art, storyCard, briefItem, t } = h;
const i18n = require('../lib/i18n');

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
const count = (n) => h.n(n, '1 story', '{n} stories');

// Read time and "12 min ago": the small line under a headline.
function meta(a) {
  const when = [a.updated, a.published].find(okDate);
  const read = typeof h.readTime === 'function' ? h.readTime(a) : '';
  return read || when || h.inEnglish(a) ? `<p class="sx-meta">${h.enTag(a)}${read}${when ? time(when) : ''}</p>` : '';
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

// The top story: headline, picture, then summary and read time, then "More coverage".
// In the page the order is headline, picture, text (how it reads on a phone); wide screens put the picture on the right
// and run "More coverage" across the whole width under both, in as many columns as there are headlines (two for four).
// opts (the home page uses it for each of its packages): id makes the ids unique, label names the headline list,
// tag is the headline's heading level.
function pack(site, lead, more, { id = 'sx-lead', label = t('More coverage'), tag = 'h2', eager = true } = {}) {
  return `<section class="sx-pkg" aria-labelledby="${esc(id)}-h">
      <div class="sx-pkg-head"><${tag} class="sx-pkg-title" id="${esc(id)}-h"><a href="${url.story(lead)}"${h.lang(lead)}>${esc(lead.title)}</a></${tag}></div>
      <a class="sx-pkg-pic${has(lead.image) ? '' : ' sx-pkg-nopic'}" href="${url.story(lead)}" tabindex="-1" aria-hidden="true">${art(lead, { ratio: '16x9', eager })}</a>
      <div class="sx-pkg-body">
        ${has(lead.dek) ? `<p class="sx-pkg-dek"${h.lang(lead)}>${esc(lead.dek)}</p>` : ''}
        ${meta(lead)}
      </div>
      ${more.length ? `<div class="sx-more sx-more-${more.length === 4 ? 2 : more.length}"><p class="sx-label" id="${esc(id)}-more-h">${esc(label)}</p><ul aria-labelledby="${esc(id)}-more-h">${more.map((a) => `<li><a href="${url.story(a)}"${h.lang(a)}>${esc(a.title)}</a>${h.enTag(a)}</li>`).join('')}</ul></div>` : ''}
    </section>`;
}

// Stories from the rest of the site under a short section or topic, so the page never stops after a story or two.
// Rows of three pictures (each with its section's name); fewer than three to show become a plain list.
function fill(site, stories, n) {
  if (n < 1 || !stories.length) return '';
  const rows = stories.length >= 3 ? stories.slice(0, Math.min(n, stories.length) - (Math.min(n, stories.length) % 3)) : stories;
  return `<section class="sx-block sx-fill" aria-labelledby="sx-fill-h"><h2 class="sx-label" id="sx-fill-h">${t('More news')}</h2>${rows.length >= 3
    ? `<div class="sx-grid">${rows.map((a) => storyCard(site, a, 'std', { ratio: '4x3' })).join('')}</div>`
    : `<div class="sx-list">${rows.map((a) => storyCard(site, a, 'text')).join('')}</div>`}</section>`;
}

const adSlot = () => (SHOW_AD_SLOT ? `<div class="sx-ad" role="complementary" aria-label="${esc(t('Advertisement'))}"><p class="sx-ad-label">${t('Advertisement')}</p><div class="sx-ad-box"></div></div>` : '');

// The side column: live coverage (when an event is live here), live updates, the ad slot.
// briefs: { id, name } limits the updates to one section; without it the newest from every section are shown.
function rail(site, { briefs = {}, events = [] } = {}) {
  const all = list(site.briefs);
  const rows = (briefs.id ? all.filter((b) => b.section === briefs.id) : all).slice(0, RAIL_BRIEFS);
  const cards = typeof eventLib.eventCard === 'function' ? list(events).map((e) => attempt('eventCard', () => eventLib.eventCard(site, e))).filter(Boolean).join('') : '';
  // No space inside an empty list: the "no updates yet" line shows through the stylesheet's :empty rule, also when js/ticker.js refills the list.
  return `<aside class="sx-rail" aria-label="${esc(t('Live updates'))}">
      ${cards ? `<section class="sx-rail-box sx-rail-live" aria-label="${esc(t('Live coverage'))}">${cards}</section>` : ''}
      <section class="sx-rail-box" aria-labelledby="sx-live-h">
        <header class="sx-rail-head"><h2 id="sx-live-h"><i aria-hidden="true"></i>${t('Live updates')}</h2>${briefs.id ? `<span class="sx-label">${esc(briefs.name)}</span>` : ''}</header>
        <ol class="briefs" data-briefs data-limit="${RAIL_BRIEFS}"${briefs.id ? ` data-section="${esc(briefs.id)}"` : ''}>${rows.map((b) => briefItem(site, b)).join('')}</ol><p class="sx-none">${briefs.id ? esc(t('No {name} updates yet.', { name: briefs.name })) : t('No updates yet today.')}</p>
        <a class="more sx-rail-more" href="${url.latest()}">${t('See all updates')} <span aria-hidden="true">→</span></a>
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
// Fewer than eleven stories: "More news" from the rest of the site follows them, so a new section never looks empty.
function indexPages(site, layout, { base, name, description, active = '', stories, head, kickers = false, empty = '', foot = '', briefs = {}, events = [] }) {
  const all = list(stories);
  const after = Math.max(0, all.length - 1); // stories after the top one
  const nMore = Math.min(MORE, after);
  // The picture grid has three columns: it takes whole rows only, and anything left over goes to the plain list.
  const nGrid = Math.min(GRID, after - nMore - ((after - nMore) % 3));
  const first = 1 + nMore + nGrid + FIRST_LIST;
  const pages = 1 + Math.ceil(Math.max(0, all.length - first) / PER_PAGE);
  // A short section or topic carries on with the top stories from elsewhere (two rows, or one under a grid).
  const shown = new Set(all.map((a) => a && a.slug));
  const others = all.length < 1 + MORE + GRID ? list(site.front || site.articles).filter((a) => a && has(a.slug) && !shown.has(a.slug)) : [];
  const more = fill(site, others, nGrid ? 3 : GRID);
  const href = (n) => (n <= 1 ? base : `${base}page/${n}/`);
  const rows = (items) => `<div class="sx-list">${items.map((a) => storyCard(site, a, 'text')).join('')}</div>`;
  const pager = (n) => (pages < 2 ? '' : `<nav class="sx-pager" aria-label="${esc(t('More {name} stories', { name }))}">
      ${n > 1 ? `<a class="btn btn-ghost" href="${href(n - 1)}" rel="prev"><span aria-hidden="true">←</span> ${t('Newer')}</a>` : '<span></span>'}
      <span class="sx-pager-at">${t('Page {n} of {pages}', { n, pages })}</span>
      ${n < pages ? `<a class="btn btn-ghost" href="${href(n + 1)}" rel="next">${t('Older')} <span aria-hidden="true">→</span></a>` : '<span></span>'}
    </nav>`);

  const out = [];
  for (let n = 1; n <= pages; n++) {
    let main;
    if (!all.length) {
      main = [empty, more].filter(Boolean).join('\n    ');
    } else if (n === 1) {
      const top = all.slice(1, 1 + nMore);
      const grid = all.slice(1 + nMore, 1 + nMore + nGrid);
      const rest = all.slice(1 + nMore + nGrid, first);
      main = [
        pack(site, all[0], top),
        grid.length ? `<section class="sx-block" aria-label="${esc(t('More {name} stories', { name }))}"><div class="sx-grid">${grid.map((a) => storyCard(site, a, 'std', { ratio: '4x3' })).join('')}</div></section>` : '',
        rest.length ? `<section class="sx-block" aria-labelledby="sx-earlier"><h2 class="sx-label" id="sx-earlier">${t('Earlier')}</h2>${rows(rest)}</section>` : '',
        pager(n),
        foot,
        more,
      ].filter(Boolean).join('\n    ');
    } else {
      const from = first + (n - 2) * PER_PAGE;
      main = `<section class="sx-older" aria-labelledby="sx-older-h"><h2 class="st-sr" id="sx-older-h">${esc(t('Older {name} stories', { name }))}</h2>${rows(all.slice(from, from + PER_PAGE))}</section>\n    ${pager(n)}`;
    }
    const path = href(n);
    out.push({
      path: `${i18n.english(path).slice(1)}index.html`, // build.js puts the Spanish pages under es/ itself
      html: layout(site, {
        title: n > 1 ? t('{name}, page {n}', { name, n }) : name,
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
      description: t('The latest {name} news from {site}.', { name: s.name, site: site.name }),
      active: s.id,
      stories: ordered,
      head: (n, pages) => topRow({
        name: s.name,
        links: n === 1 ? topics.map((t) => ({ label: t.name, href: url.topic(t) })) : [],
        linksLabel: t('{name} topics', { name: s.name }),
        note: !stories.length ? '' : n > 1 ? t('Page {n} of {pages}', { n, pages }) : count(stories.length),
      }),
      empty: `<div class="sx-empty">
      <h2 class="sx-empty-big">${t('Nothing here yet.')}</h2>
      <p>${esc(t('We have not published any {name} stories so far.', { name: s.name }))}${list(site.articles).length ? esc(t(' The top stories from the rest of {site} are below, and the live updates run all day.', { site: site.name })) : t(' Check the live updates, or head back to the front page.')}</p>
      <p class="sx-empty-links"><a class="btn" href="${url.latest()}">${t('Live updates')}</a><a class="btn btn-ghost" href="${url.home()}">${t('Front page')}</a></p>
    </div>`,
      briefs: { id: s.id, name: s.name },
      events: list(site.liveEvents).filter((e) => e && e.section === s.id),
    }));
  }
  return out;
}

module.exports = sectionPages;
// Shared with templates/topic.js.
Object.assign(module.exports, { indexPages, topRow, pack, rail, count, list, has });
