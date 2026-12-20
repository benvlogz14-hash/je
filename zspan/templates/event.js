// Live coverage of one event (AP-style): a page per event at /live-updates/<url-name>/ and the list of
// all coverage at /live-updates/. An event is one file: content/events/<url-name>.json.
// While a live page is open, js/event.js re-reads /data/events/<url-name>.json (written by build.js)
// and brings in new updates without a reload. The markup of one update is written twice: entry() here
// and item() in js/event.js. Keep the two the same.
const fs = require('fs');
const path = require('path');
const { esc, url, time, dur, art, kicker, sectionName, sectionHead, t, enTag, lang } = require('../lib/h');
const i18n = require('../lib/i18n');
const ev = require('../lib/event');
const { has, list, entries, blocks, kindOf, KIND_LABEL, line, clock, dayKey, dayName, plural, isLive, okDate, okLink } = ev;

// js/event.js does the sorting, the key moments filter, copy link, Share and new updates without a reload.
// If that file were missing the page would leave out the script, the buttons only it can work, and the
// "updates by itself" note, rather than show controls that do nothing.
const hasJs = fs.existsSync(path.join(__dirname, '../js/event.js'));

// The video player other pages use, once lib/watch exists. Until then a link card stands in.
let inlineVideo = null;
try { inlineVideo = require('../lib/watch').inlineVideo; } catch (e) { /* not there yet */ }

const abs = (site, p) => (/^https?:/i.test(p) ? p : site.url + p);
const findVideo = (site, id) => (has(id) ? list(site.videos).find((v) => v && v.id === id && has(v.title)) : null);
function player(site, v) {
  if (typeof inlineVideo !== 'function') return '';
  try { const html = inlineVideo(site, v); return has(html) ? html : ''; } catch (e) { console.warn(`live coverage: inlineVideo failed for "${v.id}": ${e.message}`); return ''; }
}

// YouTube or Vimeo inside an update: a card until the reader presses it (js/event.js then puts the player there).
// Nothing loads from those sites before that; without JavaScript the card opens the video on their site.
function embedCard(kind, id, b) {
  const name = kind === 'y' ? 'YouTube' : 'Vimeo';
  const open = kind === 'y' ? `https://www.youtube.com/watch?v=${id}` : `https://vimeo.com/${id}`;
  const src = kind === 'y' ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0` : `https://player.vimeo.com/video/${id}?autoplay=1&dnt=1`;
  const cap = has(b.caption) ? String(b.caption) : '';
  return `<figure class="lv-ev-embed" data-ev-media="${kind}:${esc(id)}" data-ev-embed="${esc(src)}" data-ev-title="${esc(cap || t('{name} video', { name }))}"><a class="lv-ev-vid lv-ev-embed-go" href="${esc(open)}" target="_blank" rel="noopener"><span class="lv-ev-vid-art"><i aria-hidden="true"></i></span><span class="lv-ev-vid-body"><span class="lv-ev-vid-label">${t('Video · {name}', { name })}</span><strong>${esc(cap || t('Play the {name} video', { name }))}</strong><span class="lv-ev-embed-note">${t('Loads from {name} when you press play', { name })}</span></span></a></figure>`;
}
// A post on another site: a card that opens it in a new tab. Their scripts never load here.
function postCard(link, b) {
  const host = ev.hostOf(link);
  const known = ev.SOCIAL.find((s) => s[0].test(host));
  return `<a class="lv-ev-vid lv-ev-post" href="${esc(link)}" target="_blank" rel="noopener" data-ev-media="e:${esc(link)}"><span class="lv-ev-vid-body"><span class="lv-ev-vid-label">${esc(known ? t(known[1]) : t('On {host}', { host }))}</span>${has(b.caption) ? `<strong>${esc(b.caption)}</strong>` : ''}<span class="lv-ev-embed-note">${esc(t('Opens {host} in a new tab', { host }))}</span></span></a>`;
}

// One block of an update's body. js/event.js draws the same (block()) for updates that arrive while the page is open.
// data-ev-media names a video or picture, so an update edited later keeps the one already on the page (and playing).
function block(site, b) {
  if (typeof b === 'string') return b.trim() ? `<p>${esc(b)}</p>` : '';
  if (!b || typeof b !== 'object') return '';
  if (has(b.h)) return `<h5 class="lv-ev-sub">${esc(b.h)}</h5>`;
  if (has(b.quote)) return `<figure class="lv-ev-quote"><blockquote><p>${esc(b.quote)}</p></blockquote>${has(b.by) ? `<figcaption>${esc(b.by)}</figcaption>` : ''}</figure>`;
  if (Array.isArray(b.list)) {
    const items = b.list.filter(has);
    return items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '';
  }
  if (has(b.video)) {
    const v = findVideo(site, b.video);
    if (!v) return '';
    const media = `data-ev-media="v:${esc(v.id)}"`;
    const play = player(site, v);
    if (play) return `<div class="lv-ev-inline" ${media}>${play}</div>`;
    return `<a class="lv-ev-vid" href="${url.video(v)}" ${media}><span class="lv-ev-vid-art">${okLink(v.poster) ? `<img src="${esc(v.poster)}" alt="" loading="lazy" decoding="async">` : ''}<i aria-hidden="true"></i></span><span class="lv-ev-vid-body"><span class="lv-ev-vid-label">${t('Watch')}${v.duration ? ` · ${esc(dur(v.duration))}` : ''}</span><strong>${esc(v.title)}</strong></span></a>`;
  }
  if (has(b.image)) {
    if (!okLink(b.image)) return '';
    const cap = [has(b.caption) ? `<span>${esc(b.caption)}</span>` : '', has(b.credit) ? `<span class="lv-ev-credit">${esc(b.credit)}</span>` : ''].filter(Boolean).join(' ');
    return `<figure class="lv-ev-fig" data-ev-media="i:${esc(b.image)}"><img src="${esc(b.image)}" alt="${has(b.alt) ? esc(b.alt) : ''}" loading="lazy" decoding="async">${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
  }
  if (has(b.youtube)) { const id = ev.ytId(b.youtube); return id ? embedCard('y', id, b) : ''; }
  if (has(b.vimeo)) { const id = ev.vimeoId(b.vimeo); return id ? embedCard('m', id, b) : ''; }
  if (has(b.embed)) {
    const link = String(b.embed).trim();
    if (!/^https?:\/\//i.test(link)) return '';
    const yt = /(^|\.)(youtube(-nocookie)?\.com|youtu\.be)$/.test(ev.hostOf(link)) ? ev.ytId(link) : '';
    if (yt) return embedCard('y', yt, b);
    const vm = ev.vimeoId(link);
    return vm ? embedCard('m', vm, b) : postCard(link, b);
  }
  return '';
}

// One update in the stream.
function entry(site, x) {
  const kind = kindOf(x);
  const id = esc(x.id);
  const body = blocks(x).map((b) => block(site, b)).filter(Boolean).join('');
  return `<li class="lv-ev-item${kind ? ` is-${kind}` : ''}" id="e-${id}" data-ev-id="${id}" data-ev-time="${esc(x.time)}" data-ev-sig="${ev.sig(x)}"${kind === 'key' ? ` data-ev-line="${esc(line(x, 90))}"` : ''}>
<article class="lv-ev-entry">
<p class="lv-ev-when">${time(x.time, 'lv-ev-ago')}<span class="lv-ev-clock">${esc(clock(x.time))}</span></p>
<div class="lv-ev-card">${kind ? `<p class="lv-ev-tags"><span class="lv-ev-tag is-${kind}">${t(KIND_LABEL[kind])}</span></p>` : ''}${has(x.title) ? `<h4 class="lv-ev-h">${esc(x.title)}</h4>` : ''}${body ? `<div class="lv-ev-body">${body}</div>` : ''}<p class="lv-ev-foot">${has(x.by) ? `<span class="lv-ev-by">${esc(t('By {name}', { name: x.by }))}</span>` : ''}<a class="lv-ev-copy" href="#e-${id}" data-ev-copy aria-label="${esc(t('Copy link to this update'))}">${t('Copy link')}</a></p></div>
</article>
</li>`;
}

const dayRow = (key) => `<li class="lv-ev-day" data-ev-day="${esc(key)}"><h3>${esc(dayName(key))}</h3></li>`;

// The stream, newest first, with a small row wherever the day changes (New York time).
function stream(site, all) {
  let last = null;
  return all.map((x) => {
    const key = dayKey(x.time);
    const row = key !== last ? dayRow(key) : '';
    last = key;
    return row + entry(site, x);
  }).join('\n');
}

const keyItem = (x) => `<li><a class="lv-ev-keys-a" href="#e-${esc(x.id)}"><span class="lv-ev-keys-when">${time(x.time, 'lv-ev-keys-ago')}<span class="lv-ev-clock">${esc(clock(x.time))}</span></span><span class="lv-ev-keys-text">${esc(line(x, 90))}</span></a></li>`;

// The video at the top: a small row that opens the video's page.
function watch(site, e) {
  const v = findVideo(site, e.videoId);
  if (!v) return '';
  // Kept to one small row on purpose (phones first: nothing big between the summary and the stream).
  // The shared player is used for videos inside updates; to play this one here too, return
  // `<section class="lv-ev-watch is-player" aria-label="Video">${player(site, v)}</section>` when player() gives one.
  const href = url.video(v);
  return `<section class="lv-ev-watch" aria-label="${esc(t('Video'))}">
<a class="lv-ev-watch-art" href="${href}" tabindex="-1" aria-hidden="true">${art(v, { ratio: '16x9', label: 'video' })}<span class="play"></span>${v.duration ? `<span class="vdur">${esc(dur(v.duration))}</span>` : ''}</a>
<div class="lv-ev-watch-body"><p class="lv-ev-watch-label">${t('Watch')}${v.duration ? ` <span aria-hidden="true">·</span> ${esc(dur(v.duration))}` : ''}</p><p class="lv-ev-watch-title"><a href="${href}">${esc(v.title)}</a></p>${has(v.dek) ? `<p class="lv-ev-watch-dek">${esc(v.dek)}</p>` : ''}</div>
</section>`;
}

// Where an ended page sends the reader: "next" in the event file, else the story it belongs to, else the list.
function onward(site, e) {
  if (e.next && okLink(e.next.href)) return { label: has(e.next.label) ? e.next.label : t('Keep reading'), href: e.next.href };
  const slug = [e.story].concat(list(e.stories)).find((s) => has(s) && list(site.articles).some((a) => a.slug === s));
  if (slug) return { label: t('Read the full story'), href: url.story({ slug }) };
  return { label: t('See all live coverage'), href: url.events() };
}

// A long headline is set a little smaller on phones, so it stays within about four lines there.
const titleSize = (t) => { const n = String(t || '').length; return n > 112 ? ' is-longer' : n > 84 ? ' is-long' : ''; };

function page(site, e, layout) {
  const live = isLive(e);
  const all = entries(e);
  const keys = all.filter((x) => kindOf(x) === 'key');
  const summary = list(e.summary).filter(has);
  const unknowns = list(e.unknowns).filter(has);
  const link = site.url + url.event(e);
  const secName = has(e.section) ? sectionName(site, e.section) : '';
  const others = list(site.events).filter((x) => x !== e && has(x.title) && has(x.slug)).slice(0, 3);
  const next = onward(site, e);

  const head = `<header class="lv-ev-head">
<p class="lv-ev-top"><span class="lv-ev-badge-box" data-ev-badge>${ev.badge(e)}</span>${kicker(site, e.section)}</p>
<h1 class="lv-ev-title${titleSize(e.title)}" data-ev-title${lang(e)}>${esc(e.title)}</h1>
${has(e.dek) ? `<p class="lv-ev-dek" data-ev-dek${lang(e)}>${esc(e.dek)}</p>` : ''}
<div class="lv-ev-meta">
<p class="lv-ev-facts">${enTag(e)}${okDate(e.updated) ? `<span class="lv-ev-upd"><span data-ev-upd-label>${live ? t('Updated') : t('Last update')}</span> ${time(e.updated, 'lv-ev-upd-time')}</span>` : ''}<span data-ev-count>${plural(all.length, 'update')}</span>${hasJs ? `<span class="lv-ev-auto" data-ev-auto${live ? '' : ' hidden'}>${t('This page updates by itself')}</span>` : ''}</p>
${hasJs ? `<button class="btn btn-ghost lv-ev-share" type="button" data-ev-share><span data-ev-share-label>${t('Share')}</span></button>` : ''}
</div>
<p class="lv-ev-ended" data-ev-ended${live ? ' hidden' : ''}><strong>${t('This live coverage has ended.')}</strong> <a href="${esc(next.href)}" data-ev-next>${esc(next.label)} <span aria-hidden="true">→</span></a></p>
</header>`;

  const know = `<section class="lv-ev-know${unknowns.length ? ' has-unknown' : ''}" aria-label="${esc(t('The story so far'))}" data-ev-know${summary.length || unknowns.length ? '' : ' hidden'}>
<div class="lv-ev-know-col" data-ev-known-box${summary.length ? '' : ' hidden'}><h2><span data-ev-know-h>${live ? t('What we know') : t('What happened')}</span><span class="lv-ev-know-flag" data-ev-know-flag hidden>${t('Updated')}</span></h2>${hasJs ? `<button class="lv-ev-know-all" type="button" aria-expanded="false" aria-controls="lv-ev-summary" data-ev-know-all hidden>${t('Show all')}</button>` : ''}<ul role="list" id="lv-ev-summary" data-ev-summary>${summary.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>
<details class="lv-ev-know-col lv-ev-unknown" data-ev-unknown-box${unknowns.length ? '' : ' hidden'}><summary><h2>${t("What we don't know yet")}</h2></summary><ul role="list" data-ev-unknowns>${unknowns.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>
</section>`;

  const side = `<aside class="lv-ev-keys${keys.length ? '' : ' is-empty'}" aria-labelledby="lv-ev-keys-h" data-ev-keys-box>
<div class="lv-ev-keys-in">
<h2 class="lv-ev-keys-h" id="lv-ev-keys-h">${t('Key moments')} <span class="lv-ev-keys-n" data-ev-keys-n>${keys.length}</span></h2>
<ol class="lv-ev-keys-list" role="list" data-ev-keys>${keys.map(keyItem).join('')}</ol>
<p class="lv-ev-keys-none">${t('The biggest developments will be listed here as the story moves.')}</p>
</div>
</aside>`;

  const began = okDate(e.started) ? `${esc(clock(e.started))}, ${esc(ev.fmtDate(e.started))}` : '';
  const feed = `<section class="lv-ev-feed" aria-labelledby="lv-ev-feed-h">
<div class="lv-ev-bar">
<h2 id="lv-ev-feed-h">${t('All updates')}</h2>
${hasJs ? `<div class="lv-ev-ctl" role="group" aria-label="${esc(t('How the updates are shown'))}">
<button class="lv-ev-tab" type="button" data-ev-sort="new" aria-pressed="true">${t('Newest')}<span class="lv-ev-x">${t(' first|newest')}</span></button>
<button class="lv-ev-tab" type="button" data-ev-sort="old" aria-pressed="false">${t('Oldest')}<span class="lv-ev-x">${t(' first|oldest')}</span></button>
<button class="lv-ev-tab lv-ev-tab-key" type="button" data-ev-keyonly aria-pressed="false"${keys.length ? '' : ' hidden'}>${t('Key moments')}<span class="lv-ev-x">${t(' only')}</span></button>
</div>` : ''}
</div>
${live && hasJs ? `<noscript><p class="lv-ev-nojs">${t('New updates arrive by themselves when JavaScript is on. Without it, reload the page to see the newest ones.')}</p></noscript>` : ''}
<div class="lv-ev-new-wrap"><button class="btn lv-ev-new" type="button" data-ev-new hidden></button></div>
<ol class="lv-ev-stream" role="list" data-ev-stream>${stream(site, all)}</ol>
<p class="lv-ev-none" data-ev-none${all.length ? ' hidden' : ''}>${t('No updates yet. The first one will appear here.')}</p>
${began ? `<p class="lv-ev-began" data-ev-began>${live ? t('Live coverage began at {from}.', { from: began }) : okDate(e.updated) ? t('Live coverage ran from {from} to {to}.', { from: began, to: `${esc(clock(e.updated))}, ${esc(ev.fmtDate(e.updated))}` }) : t('Live coverage ran from {from}.', { from: began })}</p>` : ''}
<p class="lv-ev-sr" role="status" aria-live="polite" data-ev-say></p>
</section>`;

  const more = `<section class="wrap lv-ev-more" aria-label="${esc(t('More live coverage'))}">
${sectionHead(others.length ? t('More live coverage') : t('Live coverage'), url.events(), t('All live coverage'))}
${others.length ? `<div class="lv-ev-more-grid">${others.map((x) => ev.eventCard(site, x)).join('')}</div>` : ''}
</section>`;

  const body = `<article class="wrap lv-ev" data-ev data-ev-slug="${esc(e.slug)}" data-ev-status="${live ? 'live' : 'ended'}">
<div class="lv-ev-grid">
${head}
${know}
${watch(site, e)}
${side}
${feed}
</div>
</article>
${more}`;

  // What search engines read: the page as a live blog, with its newest updates.
  const org = { '@type': 'Organization', name: site.name, url: site.url };
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'LiveBlogPosting',
    headline: ev.clip(e.title, 110),
    url: link,
    mainEntityOfPage: link,
    publisher: org,
    author: org,
  };
  if (has(e.dek)) ld.description = e.dek;
  if (i18n.current() === 'es') ld.inLanguage = e.inEnglish ? 'en' : 'es';
  if (okDate(e.started)) { ld.datePublished = e.started; ld.coverageStartTime = e.started; }
  if (okDate(e.updated)) ld.dateModified = e.updated;
  if (!live && okDate(e.updated)) ld.coverageEndTime = e.updated;
  if (has(e.image)) ld.image = [abs(site, e.image)];
  if (secName) ld.articleSection = secName;
  ld.liveBlogUpdate = all.slice(0, 60).map((x) => {
    const u = { '@type': 'BlogPosting', headline: line(x, 110), datePublished: x.time, url: `${link}#e-${encodeURIComponent(x.id)}` };
    const words = ev.text(x);
    if (words) u.articleBody = words;
    if (has(x.by)) u.author = { '@type': 'Person', name: x.by };
    return u;
  });
  const headHtml = [
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
    okDate(e.started) ? `<meta property="article:published_time" content="${esc(e.started)}">` : '',
    okDate(e.updated) ? `<meta property="article:modified_time" content="${esc(e.updated)}">` : '',
    secName ? `<meta property="article:section" content="${esc(secName)}">` : '',
    // Without JavaScript: no dead buttons, and each time is written out once in full.
    '<noscript><style>.lv-ev-ctl,.lv-ev-share,.lv-ev-clock,.lv-ev-auto{display:none!important}</style></noscript>',
  ].filter(Boolean).join('\n');

  return {
    path: `live-updates/${e.slug}/index.html`,
    html: layout(site, {
      title: `${live ? t('Live: ') : ''}${e.title}`,
      description: has(e.dek) ? e.dek : `${live ? t('Live coverage') : t('How it happened')}: ${e.title}`,
      path: url.event(e),
      body,
      active: e.section || '',
      type: 'article',
      image: has(e.image) ? e.image : '',
      scripts: hasJs ? ['event.js'] : [],
      head: headHtml,
    }),
  };
}

// /live-updates/: what is live now, then earlier coverage.
function hub(site, layout) {
  const all = list(site.events).filter((e) => e && has(e.title) && has(e.slug));
  const now = all.filter(isLive);
  const past = all.filter((e) => !isLive(e));
  const body = `<div class="wrap lv-ev-hub">
<header class="lv-ev-hub-head">
<h1 class="lv-ev-hub-title">${t('Live coverage')}</h1>
<p class="lv-ev-hub-dek">${t('The biggest stories, minute by minute. One page per event, with short, confirmed updates as they come in.')}</p>
</header>
<section class="lv-ev-hub-sec" aria-labelledby="lv-ev-now-h">
<header class="sec-head"><h2 id="lv-ev-now-h">${t('Live now')}</h2></header>
${now.length ? `<div class="lv-ev-hub-live">${now.map((e) => ev.band(site, e, { block: true, h: 'h3' })).join('')}</div>` : `<p class="lv-ev-hub-none">${t('Nothing is being covered live right now. When a big story breaks, it will be here. For everything else, see')} <a href="${url.latest()}">${t('the live updates feed')}</a>.</p>`}
</section>
${past.length ? `<section class="lv-ev-hub-sec" aria-labelledby="lv-ev-past-h">
<header class="sec-head"><h2 id="lv-ev-past-h">${t('Earlier coverage')}</h2></header>
<div class="lv-ev-hub-grid">${past.map((e) => ev.eventCard(site, e)).join('')}</div>
</section>` : ''}
${now.length ? `<p class="lv-ev-hub-also">${t('Looking for quick updates on everything else? See')} <a href="${url.latest()}">${t('the live updates feed')}</a>.</p>` : ''}
</div>`;
  return {
    path: 'live-updates/index.html',
    html: layout(site, {
      title: t('Live coverage'),
      description: t('Live coverage from {site}: the biggest stories, minute by minute, with short, confirmed updates as they come in.', { site: site.name }),
      path: url.events(),
      body,
      image: (now[0] && has(now[0].image) && now[0].image) || '',
    }),
  };
}

module.exports = function (site, layout) {
  ev.prepare(site);
  const events = list(site.events).filter((e) => e && has(e.title) && has(e.slug));
  return [hub(site, layout)].concat(events.map((e) => page(site, e, layout)));
};
