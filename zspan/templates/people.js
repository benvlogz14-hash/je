// The people who report the news: /people/ lists everyone, /people/<name>/ is one person's page with all their stories.
// Written in the editor (People), one file each: content/people/<name>.json
//   { name, byline, role, photo, photoAlt, bio, sections: [ids], location, email, links: [{ label, url }], former, sample, draft }
// A story belongs to a person when their name is in its byline ("Ana Ruiz", or "Ana Ruiz and Bo Lee").
const { esc, url, t, n, href, storyCard, sectionName, sectionHead } = require('../lib/h');
const { headshot, personUrl, storiesBy } = require('../lib/reader');

const web = (u) => (/^https?:\/\/\S+$/i.test(String(u || '').trim()) ? String(u).trim() : '');
const note = `<p class="pg-draft" role="note">`;

function person(site, p, layout) {
  const stories = storiesBy(site, p);
  const covers = (p.sections || []).filter((id) => site.sections.some((s) => s.id === id));
  const links = (p.links || []).filter((l) => l && web(l.url));
  const facts = [
    covers.length ? [t('Covers'), covers.map((id) => `<a href="${url.section(id)}">${esc(sectionName(site, id))}</a>`).join('')] : 0,
    p.location ? [t('Based in'), `<span>${esc(p.location)}</span>`] : 0,
    p.email ? [t('Email'), `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`] : 0,
    links.length ? [t('Links'), links.map((l) => `<a href="${esc(web(l.url))}" target="_blank" rel="me noopener noreferrer">${esc(l.label || web(l.url).replace(/^https?:\/\/(www\.)?/, ''))}</a>`).join('')] : 0,
  ].filter(Boolean);
  const bio = String(p.bio || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const body = `<div class="wrap pg pp">
  ${p.sample ? `${note}<b>${t('Sample')}</b> ${t('This person is made up, to show what a reporter page looks like.')}</p>` : ''}
  <header class="pp-head">
    ${headshot(p, 'pp-face-big')}
    <div class="pp-who">
      <p class="pp-back"><a class="kicker" href="${href('/people/')}">${t('People')}</a></p>
      <h1 class="pp-name">${esc(p.name)}</h1>
      ${p.role || p.former ? `<p class="pp-role">${esc([p.former ? t('Formerly at {name}', { name: site.name }) : '', p.role].filter(Boolean).join(' · '))}</p>` : ''}
      ${bio.length ? `<div class="pp-bio">${bio.map((x) => `<p>${esc(x)}</p>`).join('')}</div>` : ''}
      ${facts.length ? `<dl class="pp-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
    </div>
  </header>
  <section class="pp-stories">${sectionHead(t('Stories by {name}', { name: p.name }))}
  ${stories.length ? `<div class="st-more-grid">${stories.map((a) => storyCard(site, a, 'std')).join('')}</div>` : `<p class="pg-dek">${t('No stories yet.')}</p>`}</section>
</div>`;
  const link = site.url + personUrl(p);
  const ld = { '@context': 'https://schema.org', '@type': 'ProfilePage', mainEntity: { '@type': 'Person', name: p.name, url: link, ...(p.role ? { jobTitle: p.role } : {}), ...(p.bio ? { description: bio[0] } : {}), ...(p.photo ? { image: /^https?:/.test(p.photo) ? p.photo : site.url + p.photo } : {}), ...(links.length ? { sameAs: links.map((l) => web(l.url)) } : {}), ...(p.former ? {} : { worksFor: { '@type': 'NewsMediaOrganization', name: site.name, url: site.url } }) } };
  const head = p.sample ? '<meta name="robots" content="noindex">' : `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
  return { path: `people/${p.slug}/index.html`, html: layout(site, { title: p.name, description: bio[0] || t('Stories by {name}', { name: p.name }), path: personUrl(p), body, image: p.photo || '', head }) };
}

function everyone(site, layout) {
  const card = (p) => { const count = storiesBy(site, p).length; return `<li class="pp-card"><a href="${esc(personUrl(p))}">${headshot(p)}<span class="pp-card-name">${esc(p.name)}</span></a>${p.role ? `<span class="pp-card-role">${esc(p.role)}</span>` : ''}${count ? `<span class="pp-card-n">${esc(n(count, '1 story', '{n} stories'))}</span>` : ''}</li>`; };
  const now = site.people.filter((p) => !p.former), past = site.people.filter((p) => p.former);
  const grid = (list) => `<ul class="pp-grid">${list.map(card).join('')}</ul>`;
  const body = `<div class="wrap pg">
  <header class="pg-hero"><h1 class="pg-title">${t('People')}</h1><p class="pg-hero-line">${esc(t('Who reports, edits and makes {name}.', { name: site.name }))}</p></header>
  ${site.people.some((p) => p.sample) ? `${note}<b>${t('Sample')}</b> ${t('The people here are made up, to show the layout. Replace them with the real newsroom.')}</p>` : ''}
  ${now.length ? grid(now) : ''}
  ${past.length ? `<h2 class="st-more-h pp-past">${esc(t('Formerly at {name}', { name: site.name }))}</h2>${grid(past)}` : ''}
</div>`;
  return { path: 'people/index.html', html: layout(site, { title: t('People'), description: t('Who reports, edits and makes {name}.', { name: site.name }), path: href('/people/'), body, head: site.people.every((p) => p.sample) ? '<meta name="robots" content="noindex">' : '' }) };
}

module.exports = (site, layout) => ((site.people || []).length ? [everyone(site, layout), ...site.people.map((p) => person(site, p, layout))] : []);
