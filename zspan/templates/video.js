// Video: the hub (/video/) and one page per video (/video/<id>/). The player, the Watch module, the Shorts row
// and the list rows all come from lib/watch.js (see the top of that file for the fields a video can have).
const fs = require('fs');
const { join } = require('path');
const { esc, url, time, dur, sectionName, videoCard, storyCard, sectionHead, t, n: plural, enTag, lang } = require('../lib/h');
const i18n = require('../lib/i18n');
const watch = require('../lib/watch');
// Search engines want a picture for every video: with no poster yet, the site's own share picture stands in.
const SHARE_PIC = fs.existsSync(join(__dirname, '../assets/brand/og-default.jpg')) ? '/assets/brand/og-default.jpg' : '';

const { isShort } = watch;
const abs = (site, u) => (/^https?:/i.test(u) ? u : site.url + u);
const isoDur = (sec) => { sec = Math.round(sec || 0); return `PT${Math.floor(sec / 60)}M${sec % 60}S`; };
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
const slug = (t) => String(t).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// One row per strand (a named series such as "Explainers"), in the order the strands first appear.
// A strand needs two videos or more for a row of its own; with one, its name still shows on the video.
function strands(site, all) {
  const names = [];
  for (const v of all) if (v.strand && !names.includes(v.strand) && all.filter((x) => x.strand === v.strand).length > 1) names.push(v.strand);
  if (!names.length) return '';
  return `<div class="wrap vd-body"><div class="vd-strands">${names.map((name, n) => `<section class="vd-strand" aria-labelledby="vd-st-${n}" data-row>
<header class="sec-head"><h2 id="vd-st-${n}">${esc(name)}</h2>${watch.arrows(t('the {name} row', { name }))}</header>
<ul class="vd-strand-row" data-row-track>${all.filter((v) => v.strand === name).map((v) => `<li>${videoCard(site, v, 'std')}</li>`).join('')}</ul>
</section>`).join('')}</div></div>`;
}

function hub(site, layout, all) {
  const shorts = all.filter(isShort);
  const used = site.sections.filter((s) => all.some((v) => v.section === s.id));
  const on = watch.liveOn(site.live);
  const body = `<div class="vd-hub">
<section class="wb" aria-labelledby="vd-h"><div class="wrap">
<header class="wb-head"><h1 class="wb-h" id="vd-h">${t('Video')}</h1><a class="btn vd-live-btn${on ? ' is-on' : ''}" href="${url.live()}"><i aria-hidden="true"></i>${on ? t('Watch live') : t('Live TV')}</a></header>
${watch.watchModule(site, all, { max: 6, h: 'h2', eager: true }) || `<p class="vd-empty">${t('No videos yet. Check back soon.')}</p>`}
</div></section>
${shorts.length ? `<div class="wb vd-shorts"><div class="wrap">${watch.shortsRow(site, shorts, { id: 'vd-shorts-h', h: 'h2' })}</div></div>` : ''}
${strands(site, all)}
${all.length ? `<div class="wrap vd-body vd-rest"><section class="vd-all" aria-labelledby="vd-all-h" data-vd-all>
<header class="sec-head"><h2 id="vd-all-h">${t('All videos')}</h2><span class="vd-hint" data-vd-count aria-live="polite">${plural(all.length, '{n} video', '{n} videos')}</span></header>
${used.length > 1 ? `<div class="vd-tabs" role="group" aria-label="${esc(t('Filter videos by section'))}" data-vd-tabs hidden><button class="vd-tab" type="button" aria-pressed="true" data-section="">${t('All')}</button>${used.map((s) => `<button class="vd-tab" type="button" aria-pressed="false" data-section="${esc(s.id)}">${esc(s.name)}</button>`).join('')}</div>` : ''}
<ul class="vd-grid" data-vd-grid>${all.map((v) => `<li data-section="${esc(v.section || '')}">${videoCard(site, v, 'std')}</li>`).join('')}</ul>
<p class="vd-empty" data-vd-none hidden>${t('No videos in this section yet.')}</p>
<p class="vd-more" data-vd-more hidden><button class="btn btn-ghost" type="button">${t('Show more videos')}</button></p>
</section></div>` : ''}
</div>`;
  const top = all.find((v) => !isShort(v)) || all[0];
  return { path: 'video/index.html', html: layout(site, { title: t('Video'), description: t('Watch zspan: explainers, interviews and shorts on the news that matters.'), path: url.videos(), body, active: 'video', image: (top && top.poster) || '', scripts: watch.scripts }) };
}

// Stories on the same topics as the video (or that carry it); failing that, the newest from its section.
function related(site, v) {
  const mine = new Set((v.tags || []).map(slug));
  const hit = site.articles.filter((a) => (a.body || []).some((b) => b && b.video === v.id) || (a.topics || []).some((t) => mine.has(t.slug)));
  if (hit.length) return { title: t('Related stories'), items: hit.slice(0, 4) };
  const sec = v.section ? site.articles.filter((a) => a.section === v.section).slice(0, 4) : [];
  return sec.length ? { title: t('More in {name}', { name: sectionName(site, v.section) }), href: url.section(v.section), items: sec } : null;
}

function page(site, layout, all, v, i) {
  const short = isShort(v);
  // Up next: the videos after this one (older), then round to the newest. Same kind first.
  const rest = all.slice(i + 1).concat(all.slice(0, i));
  const next = rest.filter((x) => isShort(x) === short).concat(rest.filter((x) => isShort(x) !== short)).slice(0, 6);
  const path = url.video(v);
  const i2 = watch.info(site, v);
  const thumb = v.poster ? abs(site, v.poster) : i2.yt ? `https://i.ytimg.com/vi/${i2.yt}/hqdefault.jpg` : SHARE_PIC ? abs(site, SHARE_PIC) : '';
  const data = { '@context': 'https://schema.org', '@type': 'VideoObject', name: v.title, description: v.dek || v.title, url: site.url + path, publisher: { '@type': 'Organization', name: site.name, url: site.url } };
  if (i18n.current() === 'es') data.inLanguage = v.inEnglish ? 'en' : 'es';
  if (v.published) data.uploadDate = v.published;
  if (v.duration) data.duration = isoDur(v.duration);
  if (thumb) data.thumbnailUrl = [thumb];
  if (i2.src) data.contentUrl = abs(site, i2.src);
  else if (i2.yt) data.embedUrl = `https://www.youtube-nocookie.com/embed/${i2.yt}`;
  else if (i2.vimeo) data.embedUrl = `https://player.vimeo.com/video/${i2.vimeo}${i2.vh ? `?h=${i2.vh}` : ''}`;
  else if (i2.embed) data.embedUrl = i2.embed;
  const rel = related(site, v);

  const body = `<article class="vd-page">
<div class="vd-stage"><div class="wrap">${short
    // A short plays in the Shorts viewer (js/shorts.js), full screen on a phone, and moves on to more shorts from there.
    ? `<div class="vd-frame is-tall" data-shorts data-open-shorts data-shorts-more="${watch.json(watch.moreShorts(site, v.id))}">`
    : '<div class="vd-frame">'}${watch.player(site, v, { eager: true })}</div></div></div>
<div class="wrap vd-cols">
<div class="vd-info">
<p class="wb-kick">${v.section ? `<a href="${url.section(v.section)}">${esc(sectionName(site, v.section))}</a>` : ''}${v.strand ? `<span>${esc(v.strand)}</span>` : ''}<span>${short ? t('Short') : t('Video')}</span>${v.duration ? `<span>${esc(dur(v.duration))}</span>` : ''}</p>
<h1 class="vd-title"${lang(v)}>${esc(v.title)}</h1>
${v.dek ? `<p class="vd-dek"${lang(v)}>${esc(v.dek)}</p>` : ''}
${v.published ? `<p class="card-meta">${enTag(v)}${time(v.published)}</p>` : ''}
${v.posterCredit ? `<p class="vd-credit">${esc(t('Picture: {credit}', { credit: v.posterCredit }))}</p>` : ''}
<div class="vd-share">${watch.copyBtn(site, v)}</div>
</div>
${next.length ? `<aside class="vd-next" aria-labelledby="vd-next-h"><h2 class="vd-next-h" id="vd-next-h">${t('Up next')}</h2><ul>${next.map((x) => watch.row(site, x)).join('')}</ul><a class="more" href="${url.videos()}">${t('All video')} <span aria-hidden="true">→</span></a></aside>` : ''}
</div>
${rel ? `<section class="wrap vd-related" aria-label="${esc(rel.title)}">${sectionHead(rel.title, rel.href || '', t('See all'))}<div class="vd-related-grid">${rel.items.map((a) => storyCard(site, a, 'std')).join('')}</div></section>` : ''}
</article>`;
  return { path: `video/${v.id}/index.html`, html: layout(site, { title: v.title, description: v.dek || v.title, path, body, active: 'video', type: 'video.other', image: thumb, scripts: watch.scripts, head: ld(data) }) };
}

module.exports = function (site, layout) {
  const all = watch.usable(site); // an entry with no id or title is left out, not a broken page
  return [hub(site, layout, all)].concat(all.map((v, i) => page(site, layout, all, v, i)));
};
