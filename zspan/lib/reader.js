// What a reader finds at the end of a story, and the bylines: Save and "Cite this story", the author card,
// the "Support" box, and the link from a name to its page (content/people/, templates/people.js).
const h = require('./h');
const { esc, t, href, art } = h;
const { rich } = require('./rich');
const cite = require('../js/cite'); // splits "A, B and C" the same way for bylines and for citations

const key = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const personUrl = (p) => href(`/people/${p.slug}/`);
const find = (site, name) => (site.people || []).find((p) => [p.name, p.byline].filter(Boolean).some((x) => key(x) === key(name)));
// Everyone in a byline: [{ name, org, person }]
const authors = (site, a) => cite.authors(a.author).map((x) => ({ ...x, org: x.org || x.name === site.name, person: find(site, x.name) || null }));
const storiesBy = (site, p) => site.articles.filter((a) => authors(site, a).some((x) => x.person === p)).sort((a, b) => new Date(b.published || b.updated) - new Date(a.published || a.updated));

// "By Ana Ruiz and Bo Lee", each name a link when that person has a page. With no match the byline prints as written.
function byline(site, a) {
  const who = authors(site, a);
  if (!who.some((x) => x.person)) return esc(t('By {name}', { name: a.author }));
  const names = who.map((x) => (x.person ? `<a href="${esc(personUrl(x.person))}" rel="author">${esc(x.name)}</a>` : esc(x.name)));
  const list = names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} ${esc(t('and'))} ${names[names.length - 1]}`;
  return esc(t('By {name}', { name: '\u0001' })).replace('\u0001', () => list);
}
// The same people for search engines (JSON-LD).
function ld(site, a) {
  const list = authors(site, a).map((x) => ({ '@type': x.org && !x.person ? 'Organization' : 'Person', name: x.name, ...(x.person ? { url: site.url + personUrl(x.person) } : {}) }));
  return list.length > 1 ? list : list[0];
}

const headshot = (p, cls = '') => `<span class="pp-face ${cls}">${art({ image: p.photo, imageAlt: p.photo ? p.photoAlt || p.name : '' }, { ratio: '1x1' })}</span>`;

function authorCards(site, a) {
  const who = authors(site, a).map((x) => x.person).filter((p, i, all) => p && all.indexOf(p) === i);
  return who.map((p) => `<section class="rd-author" aria-label="${esc(t('About {name}', { name: p.name }))}"><a class="rd-author-face" href="${esc(personUrl(p))}" tabindex="-1" aria-hidden="true">${headshot(p)}</a><div><p class="rd-author-name"><a href="${esc(personUrl(p))}">${esc(p.name)}</a></p>${p.role ? `<p class="rd-author-role">${esc(p.role)}</p>` : ''}${p.bio ? `<p class="rd-author-bio">${esc(shorten(p.bio))}</p>` : ''}<p><a class="more" href="${esc(personUrl(p))}">${esc(t('All stories by {name}', { name: p.name }))} <span aria-hidden="true">→</span></a></p></div></section>`).join('');
}
// The first sentence or two of a bio, up to about 200 letters.
function shorten(s) {
  const text = String(s).split(/\n\s*\n/)[0].trim();
  if (text.length <= 220) return text;
  const cut = text.slice(0, 220), end = cut.lastIndexOf('. ');
  return end > 80 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '...';
}

// Save and Cite, the last thing in a story. js/saved.js and js/story.js bring them to life, so without JavaScript they stay hidden.
function tools(site, a) {
  const story = { title: a.title, author: a.author || '', published: a.published || '', updated: a.updated || '', url: site.url + h.url.story(a), site: site.name, lang: h.inEnglish(a) ? 'en' : site.lang };
  return `<section class="rd-end" aria-label="${esc(t('Save or cite this story'))}">
        <div class="rd-end-row">${h.saveButton(site, a)}<button type="button" class="btn btn-ghost st-btn" data-cite aria-expanded="false" aria-controls="cite-box">${t('Cite this story')}</button></div>
        <div class="ct" id="cite-box" data-cite-box data-story="${esc(JSON.stringify(story))}" hidden></div>
      </section>`;
}

// "Support zspan": Site settings, Support box. Nothing shows until it is switched on and has a link for the button.
// A line that still has a [blank] in it is left out, so a half-written claim never reaches readers.
function support(site, where) {
  const base = site.support || {}, mine = site.lang === 'es' ? Object.fromEntries(Object.entries(base.es || {}).filter(([, v]) => v)) : {};
  const s = { ...base, ...mine }, to = String(s.href || '').trim();
  if (s.on !== true || !/^(https?:\/\/|\/(?!\/))/.test(to) || !(Array.isArray(s.where) ? s.where : ['stories', 'about']).includes(where)) return '';
  const ready = (x) => (x && !/\[[^\]]*\](?!\()/.test(x) ? x : '');
  for (const k of ['title', 'text', 'funders']) if (s[k] && !ready(s[k]) && where === 'stories' && !support.told) { support.told = true; console.warn('Support box: a line still has a [blank] to fill in, so it is left out (Site settings, Support box).'); }
  const out = /^https?:/.test(to);
  return `<aside class="sup" aria-label="${esc(t('Support {name}', { name: site.name }))}"><p class="sup-title">${esc(ready(s.title) || t('Support {name}', { name: site.name }))}</p>${ready(s.text) ? `<p class="sup-text">${rich(s.text, href)}</p>` : ''}${ready(s.funders) ? `<p class="sup-funders">${rich(s.funders, href)}</p>` : ''}<p class="sup-go"><a class="btn sup-btn" href="${esc(out ? to : href(to))}"${out ? ' target="_blank" rel="noopener noreferrer"' : ''}>${esc(ready(s.button) || t('Donate'))}${out ? `<span class="st-sr">${esc(t(' (opens in a new tab)'))}</span>` : ''}</a></p></aside>`;
}

const end = (site, a) => `<div class="rd"${h.inEnglish(a) ? ' lang="es"' : ''}>${tools(site, a)}${authorCards(site, a)}${support(site, 'stories')}</div>`;

module.exports = { byline, ld, end, support, headshot, personUrl, storiesBy };
