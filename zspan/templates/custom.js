// Pages written in the website editor: content/pages/<name>.json becomes /<name>/.
// About and Privacy are built in (templates/pages.js and trust.js) until someone rewrites them there:
// content/pages/about.json or privacy.json then takes over that page.
//   { title, intro, note, look: 'lavender' | 'plain', body: [blocks, as in a story, plus button], description,
//     menu, footer (show a link there), draft }
const { esc, url, t, href, lang } = require('../lib/h');
const { rich, sized, plain } = require('../lib/rich');
const story = require('./story');
const parts = require('../lib/parts');
const { support } = require('../lib/reader');

const slugify = (s) => plain(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'part';
const safe = (u) => (/^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(String(u || '').trim()) ? href(String(u).trim()) : '');

function page(site, p, layout) {
  const used = {}, jumps = [];
  const id = (b) => { const base = b.anchor ? slugify(b.anchor) : slugify(b.h); used[base] = (used[base] || 0) + 1; return used[base] > 1 ? `${base}-${used[base]}` : base; };
  const body = (Array.isArray(p.body) ? p.body : []).map((b) => {
    if (b && b.h && b.level !== 3) { const at = id(b); jumps.push([at, plain(b.h)]); return `<h2 id="${at}">${sized(rich(b.h, href), b.size)}</h2>`; }
    if (b && b.button) { const to = safe(b.href); return to ? `<p class="pg-links"><a class="btn" href="${esc(to)}"${/^https?:/.test(to) ? ' target="_blank" rel="noopener noreferrer"' : ''}>${esc(b.button)}</a></p>` : ''; }
    return story.block(site, b);
  }).filter(Boolean).join('\n    ');
  const about = p.slug === 'about';
  const jump = jumps.length > 1 ? `<nav class="pg-jump" aria-labelledby="pg-jump-h"><h2 class="pg-side-h" id="pg-jump-h">${t('On this page')}</h2>${jumps.map(([at, words]) => `<a class="more" href="#${at}">${esc(words)}</a>`).join('')}</nav>` : '';
  const also = about ? `<nav class="pg-also" aria-labelledby="pg-also-h"><h2 class="pg-side-h" id="pg-also-h">${t('Related pages')}</h2>${(site.people || []).length ? `<a href="${href('/people/')}">${t('People')}</a>` : ''}<a href="${href('/corrections/')}">${t('Corrections')}</a><a href="${href('/privacy/')}">${t('Privacy')}</a><a href="${href('/newsletter/')}">${esc((site.newsletter || {}).name || t('Newsletter'))}</a></nav>` : '';
  const head = p.look === 'plain'
    ? `<header class="tr-head"><h1 class="tr-title">${sized(esc(p.title), p.titleSize)}</h1>${p.intro ? `<p class="tr-dek">${rich(p.intro, href)}</p>` : ''}</header>`
    : `<header class="pg-hero"><h1 class="pg-title">${sized(esc(p.title), p.titleSize)}</h1>${p.intro ? `<p class="pg-hero-line">${rich(p.intro, href)}</p>` : ''}</header>`;
  const html = `<div class="wrap pg pg-custom"${lang(p)}>
  ${head}
  <div class="pg-cols">
  ${jump || also ? `<aside class="pg-side">${jump}${also}</aside>` : ''}
  <div class="pg-body">
    ${p.note ? `<p class="pg-draft" role="note"><b>${t('Draft')}</b> ${rich(p.note, href)}</p>\n    ` : ''}${body}${about ? support(site, 'about') : ''}
  </div>
  </div>
</div>`;
  return { path: `${p.slug}/index.html`, html: layout(site, { title: plain(p.title), description: p.description || plain(p.intro || ''), path: href(`/${p.slug}/`), body: html, scripts: ['story.js', ...((Array.isArray(p.body) ? p.body : []).some(parts.is) ? ['parts.js'] : [])] }) };
}

module.exports = (site, layout) => (site.pages || []).map((p) => page(site, p, layout));
