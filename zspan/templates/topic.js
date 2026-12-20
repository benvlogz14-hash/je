// A page per topic (a story's tags): /topic/<name>/. The trending line and the section menus link here.
const { esc, url, storyCard, sectionHead } = require('../lib/h');

module.exports = function (site, layout) {
  return Object.values(site.topics).map((t) => {
    const [lead, ...rest] = t.articles;
    const sections = [...new Set(t.articles.map((a) => a.section))];
    const body = `<div class="wrap tp">
<header class="tp-head"><p class="kicker">Topic</p><h1 class="tp-title">${esc(t.name)}</h1><p class="tp-count">${t.articles.length} ${t.articles.length === 1 ? 'story' : 'stories'}</p></header>
<div class="tp-lead">${storyCard(site, lead, 'lead')}</div>
${rest.length ? `<div class="tp-grid">${rest.map((a) => storyCard(site, a, 'std', { dek: true })).join('')}</div>` : ''}
${sections.length ? `<nav class="tp-more" aria-label="Related sections">${sections.map((id) => `<a class="btn btn-ghost" href="${url.section(id)}">More ${esc((site.sections.find((s) => s.id === id) || { name: id }).name)} <span aria-hidden="true">→</span></a>`).join('')}</nav>` : ''}
</div>`;
    return { path: `topic/${t.slug}/index.html`, html: layout(site, { title: t.name, description: `The latest on ${t.name} from ${site.name}.`, path: url.topic(t), body, active: sections[0] || '' }) };
  });
};
