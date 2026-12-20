// Pages that say how zspan treats readers: /privacy/ and /corrections/ (every correction we have published).
const { esc, url, fmtDate, kicker } = require('../lib/h');

const head = (kick, title, dek) => `<header class="tr-head"><p class="kicker">${esc(kick)}</p><h1 class="tr-title">${esc(title)}</h1>${dek ? `<p class="tr-dek">${esc(dek)}</p>` : ''}</header>`;

function corrections(site, layout) {
  const list = site.articles
    .flatMap((a) => [].concat(a.correction || []).map((c) => (typeof c === 'string' ? { text: c, date: a.updated || a.published, a } : { ...c, a })))
    .filter((c) => c.text)
    .sort((x, y) => new Date(y.date || 0) - new Date(x.date || 0));
  const rows = list.length
    ? `<ol class="tr-list">${list.map((c) => `<li class="tr-item"><p class="tr-when">${c.date && !isNaN(new Date(c.date)) ? esc(fmtDate(c.date)) : ''}</p><div class="tr-body">${kicker(site, c.a.section)}<h2 class="tr-story"><a href="${url.story(c.a)}">${esc(c.a.title)}</a></h2><p class="tr-text">${esc(c.text)}</p></div></li>`).join('')}</ol>`
    : '<p class="tr-empty">No corrections yet. When we get something wrong, it will be listed here.</p>';
  const body = `<div class="wrap tr-page">${head('Standards', 'Corrections', 'When we get something wrong, we fix it, say so at the end of the story, and list it here. Spotted a mistake? Tell us through the contact details on the About page.')}${rows}</div>`;
  return { path: 'corrections/index.html', html: layout(site, { title: 'Corrections', description: `Every correction ${site.name} has published.`, path: '/corrections/', body }) };
}

function privacy(site, layout) {
  const nl = (site.newsletter || {}).name || 'our newsletter';
  const sec = (h, ps) => `<section class="tr-sec"><h2 class="tr-h">${esc(h)}</h2>${ps.map((p) => `<p>${esc(p)}</p>`).join('')}</section>`;
  const body = `<div class="wrap tr-page tr-prose">${head('Draft for review', 'Privacy', `How ${site.name} handles your information. This draft describes how the site is built today; have it checked before launch.`)}
${sec('What we collect', [
    `Reading ${site.name} needs no account. We do not use advertising trackers or tracking cookies.`,
    `If you sign up for ${nl}, we keep your email address so we can send it. It is stored with our website host (Netlify) and used for nothing else.`,
  ])}
${sec('Videos and posts from other sites', [
    'Videos from YouTube or Vimeo and posts from TikTok, Instagram or X do not load until you press them. Once you do, that site receives your visit under its own privacy policy.',
  ])}
${sec('What your browser remembers', [
    'A few small choices, such as whether you muted Shorts or dismissed a breaking news bar, are kept in your own browser. They never leave your device and you can clear them at any time.',
  ])}
${sec('Your choices', [
    `Every edition of ${nl} has a one-click unsubscribe link. To have your email deleted, contact us through the About page.`,
  ])}
</div>`;
  return { path: 'privacy/index.html', html: layout(site, { title: 'Privacy', description: `How ${site.name} handles your information.`, path: '/privacy/', body }) };
}

module.exports = function (site, layout) { return [corrections(site, layout), privacy(site, layout)]; };
