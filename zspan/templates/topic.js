// One page per topic (the tags on stories): /topic/<name>/. The trending line, the section menus and story pages link here.
// Same build as a section page (templates/section.js): the name with related topics beside it, the top story as a
// package with "More coverage", a grid, a plain list, and the side column. Older stories go on /topic/<name>/page/2/.
const { esc, url, sectionName, t } = require('../lib/h');
const { indexPages, topRow, count, list, has } = require('./section');

const RELATED = 8; // related topics in the row beside the name

// Topics that appear on the same stories come first (the most shared first), then the other topics of the same sections.
function relatedTopics(site, t, sections) {
  const tally = new Map();
  for (const a of list(t.articles)) for (const o of list(a.topics)) if (o && has(o.slug) && o.slug !== t.slug) tally.set(o.slug, { topic: o, n: (tally.get(o.slug) || { n: 0 }).n + 1 });
  const near = [...tally.values()].sort((x, y) => y.n - x.n).map((x) => x.topic);
  const seen = new Set([t.slug, ...near.map((o) => o.slug)]);
  const wider = typeof site.sectionTopics === 'function'
    ? sections.flatMap((id) => list(site.sectionTopics(id))).filter((o) => o && has(o.slug) && !seen.has(o.slug) && seen.add(o.slug))
    : [];
  return [...near, ...wider].slice(0, RELATED);
}

module.exports = function (site, layout) {
  const out = [];
  for (const tp of Object.values(site.topics || {})) {
    const stories = list(tp && tp.articles);
    if (!tp || !has(tp.slug) || !stories.length) continue;
    const name = has(tp.name) ? tp.name : tp.slug;
    const sections = [...new Set(stories.map((a) => a.section).filter(has))];
    const known = sections.filter((id) => list(site.sections).some((s) => s.id === id)); // sections that have a page
    const related = relatedTopics(site, tp, sections);
    const slugs = new Set(stories.map((a) => a.slug));
    // "in Politics", "in Tech and Politics", "in Tech, Politics and Money"
    const secLinks = known.map((id) => `<a href="${url.section(id)}">${esc(sectionName(site, id))}</a>`);
    const inSections = secLinks.length > 1 ? `${secLinks.slice(0, -1).join('<span class="sx-c">, </span>')} ${t('and')} ${secLinks[secLinks.length - 1]}` : secLinks.join('');
    out.push(...indexPages(site, layout, {
      base: url.topic(tp),
      name,
      description: t('The latest on {name} from {site}.', { name, site: site.name }),
      active: known[0] || '',
      stories,
      kickers: sections.length > 1,
      head: (n, pages) => topRow({
        kick: `<span class="sx-label">${t('Topic')}</span>${known.length ? `<span class="sx-kick-in">${t('in')} ${inSections}</span>` : ''}`,
        name,
        links: n === 1 ? related.map((o) => ({ label: o.name || o.slug, href: url.topic(o) })) : [],
        linksLabel: t('Related topics'),
        note: n > 1 ? t('Page {n} of {pages}', { n, pages }) : count(stories.length),
      }),
      foot: known.length ? `<nav class="sx-back" aria-label="${esc(t('Sections'))}"><span class="sx-label">${t('More from')}</span>${known.map((id) => `<a class="btn btn-ghost" href="${url.section(id)}">${esc(t('All {name}', { name: sectionName(site, id) }))} <span aria-hidden="true">→</span></a>`).join('')}</nav>` : '',
      // Live updates carry a section, not a topic: a topic that lives in one section shows that section's updates.
      briefs: known.length === 1 ? { id: known[0], name: sectionName(site, known[0]) } : {},
      // Live coverage that one of these stories belongs to.
      events: list(site.liveEvents).filter((e) => e && (slugs.has(e.story) || list(e.stories).some((s) => slugs.has(s)) || stories.some((a) => a.event === e.slug))),
    }));
  }
  return out;
};
