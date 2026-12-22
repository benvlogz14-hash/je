// Pages that say how zspan treats readers: /privacy/ and /corrections/ (every correction we have published).
const { esc, url, fmtDate, kicker, t, href } = require('../lib/h');

const head = (kick, title, dek) => `<header class="tr-head"><p class="kicker">${esc(kick)}</p><h1 class="tr-title">${esc(title)}</h1>${dek ? `<p class="tr-dek">${esc(dek)}</p>` : ''}</header>`;

function corrections(site, layout) {
  const list = site.articles
    .flatMap((a) => [].concat(a.correction || []).map((c) => (typeof c === 'string' ? { text: c, date: a.updated || a.published, a } : { ...c, a })))
    .filter((c) => c.text)
    .sort((x, y) => new Date(y.date || 0) - new Date(x.date || 0));
  const rows = list.length
    ? `<ol class="tr-list">${list.map((c) => `<li class="tr-item"><p class="tr-when">${c.date && !isNaN(new Date(c.date)) ? esc(fmtDate(c.date)) : ''}</p><div class="tr-body">${kicker(site, c.a.section)}<h2 class="tr-story"><a href="${url.story(c.a)}"${c.a.inEnglish ? ' lang="en"' : ''}>${esc(c.a.title)}</a></h2><p class="tr-text"${c.a.inEnglish ? ' lang="en"' : ''}>${esc(c.text)}</p></div></li>`).join('')}</ol>`
    : `<p class="tr-empty">${t('No corrections yet. When we get something wrong, it will be listed here.')}</p>`;
  const body = `<div class="wrap tr-page">${head(t('Standards'), t('Corrections'), t('When we get something wrong, we fix it, say so at the end of the story, and list it here. Spotted a mistake? Tell us through the contact details on the About page.'))}${rows}</div>`;
  return { path: 'corrections/index.html', html: layout(site, { title: t('Corrections'), description: t('Every correction {site} has published.', { site: site.name }), path: href('/corrections/'), body }) };
}

function privacy(site, layout) {
  const nl = (site.newsletter || {}).name || t('our newsletter');
  const sec = (h, ps) => `<section class="tr-sec"><h2 class="tr-h">${esc(h)}</h2>${ps.map((p) => `<p>${esc(p)}</p>`).join('')}</section>`;
  const body = `<div class="wrap tr-page tr-prose">${head(t('Draft for review'), t('Privacy'), t('How {site} handles your information. This draft describes how the site is built today; have it checked before launch.', { site: site.name }))}
${sec(t('What we collect'), [
    t('Reading {site} needs no account. We do not use advertising trackers or tracking cookies.', { site: site.name }),
    t('If you sign up for {nl}, we keep your email address so we can send it. It is stored with our website host (Netlify) and used for nothing else.', { nl }),
  ])}
${sec(t('Videos and posts from other sites'), [
    t('Videos from YouTube or Vimeo and posts from TikTok, Instagram or X do not load until you press them. Once you do, that site receives your visit under its own privacy policy.'),
  ])}
${sec(t('What your browser remembers'), [
    t('A few small choices, such as whether you muted Shorts or dismissed a breaking news bar, are kept in your own browser. They never leave your device and you can clear them at any time.'),
    t('The stories you save, and the groups you put them in, are kept the same way: only in this browser. We cannot see them.'),
    t('One exception: if you pick English or Spanish with the EN or ES button, a small cookie (nf_lang) remembers that choice for a year, so the front page opens in that language. It holds only the language and is read only by our website host (Netlify).'),
  ])}
${sec(t('Your choices'), [
    t('Every edition of {nl} has a one-click unsubscribe link. To have your email deleted, contact us through the About page.', { nl }),
  ])}
</div>`;
  return { path: 'privacy/index.html', html: layout(site, { title: t('Privacy'), description: t('How {site} handles your information.', { site: site.name }), path: href('/privacy/'), body }) };
}

module.exports = function (site, layout) { return [corrections(site, layout), ...((site.pages || []).some((p) => p.slug === 'privacy') ? [] : [privacy(site, layout)])]; };
