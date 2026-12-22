// The small pages: About, the "not found" page, the RSS feed, the sitemap and robots.txt.
const { esc, url, storyCard, t, href } = require('../lib/h');
const i18n = require('../lib/i18n');
const { FORMATS } = require('./story'); // the labels story pages put on anything that is not plain news
const { support } = require('../lib/reader');
const fs = require('fs');
const path = require('path');
// Pages other templates make, listed in the sitemap while their template is there (the search page keeps itself out).
const OTHER_PAGES = [['/newsletter/', 'newsletter.js'], ['/corrections/', 'trust.js'], ['/privacy/', 'trust.js']];

// Text made safe for XML (also drops the few control characters XML does not allow).
const xml = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const okDate = (iso) => Boolean(iso) && !isNaN(new Date(iso));
const firstDate = (...list) => list.find(okDate) || '';

function about(site, layout) {
  // The tagline in heavy white type on a lavender block, then the text, with a side column on wide screens:
  // the jump links (they go above the text on phones and tablets) and the other pages about how zspan works.
  const body = `<div class="wrap pg pg-about">
  <header class="pg-hero">
    <h1 class="pg-title">${esc(t('About {site}', { site: site.name }))}</h1>
    <p class="pg-hero-line">${esc(site.tagline)}</p>
  </header>
  <div class="pg-cols">
  <aside class="pg-side">
    <nav class="pg-jump" aria-labelledby="pg-jump-h"><h2 class="pg-side-h" id="pg-jump-h">${t('On this page')}</h2><a class="more" href="#labels">${t('What the labels mean')}</a><a class="more" href="#standards">${t('Standards and corrections')}</a><a class="more" href="#contact">${t('Contact and tips')}</a></nav>
    <nav class="pg-also" aria-labelledby="pg-also-h"><h2 class="pg-side-h" id="pg-also-h">${t('Related pages')}</h2>${(site.people || []).length ? `<a href="${href('/people/')}">${t('People')}</a>` : ''}<a href="${href('/corrections/')}">${t('Corrections')}</a><a href="${href('/privacy/')}">${t('Privacy')}</a><a href="${href('/newsletter/')}">${esc((site.newsletter || {}).name || t('Newsletter'))}</a><a href="${href('/feed.xml')}">${t('RSS feed')}</a></nav>
  </aside>
  <div class="pg-body">
    <p class="pg-draft" role="note"><b>${t('Draft')}</b> ${t('This page is placeholder text. The founders still need to replace it with the real details before launch.')}</p>
    <p>${esc(site.description)}</p>
    <p>${esc(t('Draft: say here who runs {site}, where it is based, how it is paid for, and what readers can expect from it every day.', { site: site.name }))}</p>

    <h2 id="labels">${t('What the labels mean')}</h2>
    <p>${t('Most of what you read here is news reporting. Anything else carries a label right under its headline:')}</p>
    <ul>
      ${Object.values(FORMATS || {}).map((f) => `<li><b>${esc(t(f.label))}.</b> ${esc(t(f.says))}</li>`).join('\n      ')}
    </ul>
    <p>${t('Every story shows when it was published, when it was last updated and about how long it takes to read. Red is only used for live coverage and breaking news.')}</p>

    <h2 id="standards">${t('Standards and corrections')}</h2>
    <p>${t('Draft: the editorial standards go here. The points below are a suggested outline, not a published policy.')}</p>
    <ul>
      <li>${t('How facts are checked before a story or a live update is published.')}</li>
      <li>${t('How sources are named, and when a source may stay anonymous.')}</li>
      <li>${t('How news reporting is kept apart from opinion and from paid content.')}</li>
      <li>${t('How a mistake is corrected. The site already shows a dated correction note at the bottom of a corrected story.')}</li>
    </ul>
    <p>${t('Every correction we publish is also listed in one place:')} <a href="${href('/corrections/')}">${t('see all corrections')}</a>.</p>
    <p>${t('Draft: tell readers how to report an error and how quickly they can expect an answer.')}</p>

    <h2 id="contact">${t('Contact and tips')}</h2>
    <p>${t("Draft: contact details are not set up yet. Add the newsroom's real contact address here, and a safe way to send a tip.")}</p>
    <ul>
      <li>${t('General questions: to be added.')}</li>
      <li>${t('News tips: to be added.')}</li>
      <li>${t('Corrections: to be added.')}</li>
    </ul>
    ${support(site, 'about')}
  </div>
  </div>
</div>`;
  return { path: 'about/index.html', html: layout(site, { title: t('About'), description: t('About {site}, our standards and how to reach us.', { site: site.name }), path: href('/about/'), body }) };
}

function notFound(site, layout) {
  const latest = site.articles.slice(0, 4);
  const body = `<div class="wrap pg pg-404">
  <div class="pg-lost"><p class="pg-code" aria-hidden="true">404</p><h1 class="pg-title">${t("We can't find that page")}</h1></div>
  <p class="pg-dek">${t('The link may be old, or the address may have a typo. The news is still here.')}</p>
  <p class="pg-links"><a class="btn" href="${url.home()}">${t('Front page')}</a><a class="btn btn-ghost" href="${url.latest()}">${t('Live updates')}</a><a class="btn btn-ghost" href="${href('/search/')}">${t('Search')}</a></p>
  ${latest.length ? `<section class="pg-latest" aria-labelledby="pg-latest-h"><h2 class="st-more-h" id="pg-latest-h">${t('Latest stories')}</h2><div class="st-more-grid">${latest.map((a) => storyCard(site, a, 'std')).join('')}</div></section>` : ''}
</div>`;
  return { path: '404.html', html: layout(site, { title: t('Page not found'), path: href('/404.html'), body, head: '<meta name="robots" content="noindex">' }) };
}

function feed(site) {
  const items = site.articles.slice(0, 30).map((a) => {
    const link = site.url + url.story(a);
    const when = firstDate(a.published, a.updated);
    const sec = site.sections.find((s) => s.id === a.section);
    const cats = [sec && sec.name, ...(Array.isArray(a.topics) ? a.topics.map((t) => t.name) : [])].filter(Boolean);
    return `    <item>
      <title>${xml(a.title)}</title>
      <link>${xml(link)}</link>
      <guid isPermaLink="true">${xml(link)}</guid>${when ? `\n      <pubDate>${new Date(when).toUTCString()}</pubDate>` : ''}${a.dek ? `\n      <description>${xml(a.dek)}</description>` : ''}${cats.map((c) => `\n      <category>${xml(c)}</category>`).join('')}${a.author ? `\n      <dc:creator>${xml(a.author)}</dc:creator>` : ''}
    </item>`;
  }).join('\n');
  const newest = site.articles.map((a) => firstDate(a.updated, a.published)).filter(Boolean).sort((x, y) => new Date(y) - new Date(x))[0];
  return {
    path: 'feed.xml',
    html: `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${xml(site.name)}</title>
    <link>${xml(site.url + url.home())}</link>
    <description>${xml(site.description)}</description>
    <language>${i18n.current() === 'es' ? 'es-us' : 'en-us'}</language>
    <atom:link href="${xml(site.url + href('/feed.xml'))}" rel="self" type="application/rss+xml"/>${newest ? `\n    <lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : ''}
${items}
  </channel>
</rss>
`,
  };
}

function sitemap(site) {
  const day = (iso) => (okDate(iso) ? new Date(iso).toISOString() : '');
  const changed = (x) => (x ? firstDate(x.updated, x.published) : '');
  // Topic pages and live coverage pages are listed when the site has them (see build.js and lib/h.js).
  const topics = site.topics && url.topic ? Object.values(site.topics) : [];
  const events = Array.isArray(site.events) && url.event ? site.events : [];
  const rows = [
    ['/'], [url.latest()], ...(events.length && url.events ? [[url.events()]] : []), [url.videos()], [url.live()], ['/about/'],
    ...OTHER_PAGES.filter(([, tpl]) => fs.existsSync(path.join(__dirname, tpl))).map(([p]) => [p]),
    ...site.sections.map((s) => [url.section(s.id), changed(site.bySection(s.id)[0])]),
    ...events.map((e) => [url.event(e), firstDate(e.updated, e.started)]),
    ...site.articles.map((a) => [url.story(a), changed(a)]),
    ...(site.pages || []).filter((p) => p.slug !== 'about' && p.slug !== 'privacy').map((p) => [`/${p.slug}/`]),
    ...((site.people || []).some((p) => !p.sample) ? [['/people/'], ...site.people.filter((p) => !p.sample).map((p) => [`/people/${p.slug}/`])] : []),
    ...topics.map((t) => [url.topic(t), changed((t.articles || [])[0])]),
    ...site.videos.map((v) => [url.video(v), v.published]),
  ];
  // zspañol: every page is also at /es/ (the same addresses with /es in front), listed after the English ones.
  const all = [...rows, ...rows.map(([p, mod]) => [i18n.spanish(p), mod])];
  return {
    path: 'sitemap.xml',
    html: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${all.map(([p, mod]) => `  <url><loc>${xml(site.url + p)}</loc>${day(mod) ? `<lastmod>${day(mod)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`,
  };
}

// The search page keeps itself out of search engines with its own "noindex" tag, so nothing is blocked here.
const robots = (site) => ({ path: 'robots.txt', html: `User-agent: *\nAllow: /\n\nSitemap: ${site.url}/sitemap.xml\n` });

module.exports = function (site, layout) {
  const own = new Set((site.pages || []).map((p) => p.slug)); // rewritten in the website editor (templates/custom.js)
  return [...(own.has('about') ? [] : [about(site, layout)]), notFound(site, layout), feed(site), sitemap(site), robots(site)];
};
