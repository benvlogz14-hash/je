// One page per section: /section/<id>/ (made for every section, also when it has no stories yet).
// The first page shows a lead story, a grid of six and a plain list; older stories go on /section/<id>/page/2/ and so on.
const { esc, url, storyCard } = require('../lib/h');

const GRID = 6;        // cards under the lead story
const FIRST_LIST = 30; // plain list on the first page
const PER_PAGE = 40;   // plain list on every later page

module.exports = function (site, layout) {
  const out = [];
  for (const s of site.sections) {
    const list = site.bySection(s.id);
    const first = 1 + GRID + FIRST_LIST;
    const pages = 1 + Math.ceil(Math.max(0, list.length - first) / PER_PAGE);
    const href = (n) => (n <= 1 ? url.section(s.id) : `${url.section(s.id)}page/${n}/`);
    const count = list.length === 1 ? '1 story' : `${list.length} stories`;
    const rows = (items) => `<div class="sx-list">${items.map((a) => storyCard(site, a, 'text', { dek: true })).join('')}</div>`;
    const pager = (n) => pages < 2 ? '' : `<nav class="sx-pager" aria-label="More ${esc(s.name)} stories">
    ${n > 1 ? `<a class="btn btn-ghost" href="${href(n - 1)}" rel="prev"><span aria-hidden="true">←</span> Newer</a>` : '<span></span>'}
    <span class="sx-pager-at">Page ${n} of ${pages}</span>
    ${n < pages ? `<a class="btn btn-ghost" href="${href(n + 1)}" rel="next">Older <span aria-hidden="true">→</span></a>` : '<span></span>'}
  </nav>`;
    // The section's topics (from its stories' tags), the same ones the menu shows.
    const topics = typeof site.sectionTopics === 'function' && url.topic ? site.sectionTopics(s.id).slice(0, 8) : [];
    const head = (n) => `<header class="sx-head">
    <h1 class="sx-title"><span>${esc(s.name)}</span></h1>
    ${list.length ? `<p class="sx-count">${n > 1 ? `Page ${n} of ${pages}` : count}</p>` : ''}
  </header>
  ${n === 1 && topics.length ? `<nav class="sx-topics" aria-label="${esc(s.name)} topics"><span class="sx-topics-label">Topics</span>${topics.map((t) => `<a href="${url.topic(t)}">${esc(t.name)}</a>`).join('')}</nav>` : ''}`;

    for (let n = 1; n <= pages; n++) {
      let body;
      if (!list.length) {
        body = `<div class="sx-empty">
    <h2 class="sx-empty-big">Nothing here yet.</h2>
    <p>We have not published any ${esc(s.name)} stories so far. Check the live updates, or head back to the front page.</p>
    <p class="sx-empty-links"><a class="btn" href="${url.latest()}">Live updates</a><a class="btn btn-ghost" href="/">Front page</a></p>
  </div>`;
      } else if (n === 1) {
        const grid = list.slice(1, 1 + GRID);
        const rest = list.slice(1 + GRID, first);
        body = `<div class="sx-lead">${storyCard(site, list[0], 'lead')}</div>
  ${grid.length ? `<section class="sx-block" aria-label="More ${esc(s.name)} stories"><div class="sx-grid">${grid.map((a) => storyCard(site, a, 'std', { dek: true })).join('')}</div></section>` : ''}
  ${rest.length ? `<section class="sx-block" aria-labelledby="sx-earlier"><h2 class="sx-sub" id="sx-earlier">Earlier</h2>${rows(rest)}</section>` : ''}
  ${pager(n)}`;
      } else {
        const from = first + (n - 2) * PER_PAGE;
        body = `<section class="sx-older" aria-label="Older ${esc(s.name)} stories">${rows(list.slice(from, from + PER_PAGE))}</section>
  ${pager(n)}`;
      }
      const path = href(n);
      out.push({
        path: `${path.slice(1)}index.html`,
        html: layout(site, {
          title: n > 1 ? `${s.name}, page ${n}` : s.name,
          description: `The latest ${s.name} news from ${site.name}.`,
          path,
          body: `<div class="wrap sx">\n  ${head(n)}\n  ${body}\n</div>`,
          active: s.id,
          image: n === 1 && list[0] && list[0].image ? list[0].image : '',
        }),
      });
    }
  }
  return out;
};
