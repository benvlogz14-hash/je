// Video building blocks. Other templates use the three at the bottom:
//   watchBand(site)        the lavender "Watch" section of the home page: a player, an Up next row, a Shorts row
//   inlineVideo(site, v)   video inside a story or live coverage (v: a video or its id). A wide video is a
//                          press-to-play player; a vertical short is a small card that opens the Shorts viewer.
//   videoRail(site, n)     a small list of the newest n videos for a side column
// Each returns an HTML string ('' when there is nothing to show) and brings its own scripts along.
// The player itself is js/player.js, the Shorts viewer js/shorts.js, the look css/30-video.css.
//
// A video in content/videos.json plays from the first of these it has:
//   src         a video file (MP4 or WebM; an .m3u8 link plays where the browser can play HLS)
//   youtubeId   a YouTube video id       vimeoId   a Vimeo video id       embedUrl   any other player's https link
// Optional: poster, posterAlt, posterCredit, captions (a .vtt file, used with src), strand (a series name such
// as "Explainers"), kind ("short" for vertical 9:16 video), tags (topics it shares with stories).
const { esc, url, dur, art, sectionName, t, lang } = require('./h');
const i18n = require('./i18n');

const list = (x) => (Array.isArray(x) ? x : []);
const usable = (site) => list(site.videos).filter((v) => v && v.id && v.title);
const isShort = (v) => v.kind === 'short';
const ytOk = (id) => /^[\w-]{6,40}$/.test(id || '');
// A YouTube or Vimeo id from the id itself or from a pasted link (the browser editor asks for the Share link).
function youtubeId(x) {
  const s = String(x == null ? '' : x).trim();
  if (/^[\w-]{6,20}$/.test(s)) return s;
  try {
    const u = new URL(s), host = u.hostname.replace(/^(www|m|music)\./, '');
    const ok = (id) => (/^[\w-]{6,20}$/.test(id || '') ? id : '');
    if (host === 'youtu.be') return ok(u.pathname.split('/')[1]);
    if (/^youtube(-nocookie)?\.com$/.test(host)) return ok(u.searchParams.get('v')) || ok((u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1]);
  } catch (e) { /* not a link */ }
  return '';
}
// Vimeo: the id, and for an unlisted video the private part of its link (vimeo.com/<id>/<hash> or ...?h=<hash>).
function vimeoLink(x) {
  const s = String(x == null ? '' : x).trim();
  if (/^\d{4,14}$/.test(s)) return { id: s, h: '' };
  try {
    const u = new URL(s);
    if (!/(^|\.)vimeo\.com$/.test(u.hostname)) return null;
    const m = u.pathname.match(/\/(\d{4,14})(?:\/([0-9a-f]{6,20}))?(?:\/|$)/i);
    if (m) return { id: m[1], h: u.searchParams.get('h') || m[2] || '' };
  } catch (e) { /* not a link */ }
  return null;
}
const vimeoId = (x) => (vimeoLink(x) || {}).id || '';
const fileOk = (u) => /^(https?:\/\/|\/(?!\/))/.test(u || '');
const embedOk = (u) => /^https:\/\//.test(u || '');
const isHls = (u) => /\.m3u8(\?|#|$)/i.test(u || '');
// "3 minutes 4 seconds", for screen readers.
const spoken = (sec) => { sec = Math.round(sec || 0); const m = Math.floor(sec / 60), s = sec % 60; return [m ? i18n.n(m, '{n} minute', '{n} minutes') : '', s || !m ? i18n.n(s, '{n} second', '{n} seconds') : ''].filter(Boolean).join(' '); };
const scripts = ['player.js', 'shorts.js']; // the player, then the Shorts viewer (it uses the player's helpers)
const tags = (site) => scripts.map((s) => `<script src="/js/${s}?v=${esc(site.buildId || '')}" defer></script>`).join('');
const SHORTS_MORE = 8; // a short shown on its own (in a story, on its page) brings this many more for the viewer to move on to

// What the browser needs to know about one video (kept small: it sits in the page as JSON).
function info(site, v) {
  const o = { id: v.id, title: v.title, url: url.video(v), share: (site.url || '') + url.video(v) };
  if (v.dek) o.dek = v.dek;
  if (v.inEnglish) o.en = 1; // zspañol: no Spanish version yet (the Shorts viewer marks its title lang="en")
  if (isShort(v)) o.tall = 1;
  if (v.duration) o.len = dur(v.duration);
  if (v.section) { o.sec = sectionName(site, v.section); o.secUrl = url.section(v.section); }
  if (v.strand) o.strand = v.strand;
  if (v.poster) { o.poster = v.poster; o.alt = v.posterAlt || ''; }
  // A YouTube or Vimeo link pasted as "another player's link" still plays through YouTube's or Vimeo's own player.
  const yt = youtubeId(v.youtubeId) || (embedOk(v.embedUrl) ? youtubeId(v.embedUrl) : '');
  const vimeo = vimeoLink(v.vimeoId) || (embedOk(v.embedUrl) ? vimeoLink(v.embedUrl) : null);
  if (fileOk(v.src)) { o.src = v.src; if (isHls(v.src)) o.hls = 1; if (fileOk(v.captions)) o.cc = v.captions; }
  else if (yt) o.yt = yt;
  else if (vimeo) { o.vimeo = vimeo.id; if (/^[0-9a-f]+$/i.test(vimeo.h)) o.vh = vimeo.h; }
  else if (embedOk(v.embedUrl)) o.embed = v.embedUrl;
  return o;
}
const playable = (i) => !!(i.src || i.yt || i.vimeo || i.embed);
const json = (o) => esc(JSON.stringify(o));
// The length on the player (the section and strand are in the words around it).
const chips = (v) => `<span class="vp-chips">${v.duration ? `<span class="vp-chip vp-len">${esc(dur(v.duration))}</span>` : ''}</span>`;
// Shorts for the viewer to move on to after the one pressed: the newest first, without `skip`.
const moreShorts = (site, skip, n = SHORTS_MORE) => usable(site).filter((v) => isShort(v) && v.id !== skip).slice(0, n).map((v) => info(site, v));

// The picture on a player or a card. With no poster yet: a solid ink block with the wordmark, so a player
// always shows as a clear frame, on the lavender bands as much as on white.
const blank = (ratio, cls = 'vp-blank') => `<span class="art r-${ratio} ${cls}"><span class="vp-word" aria-hidden="true">${esc(i18n.brand())}<b>.</b></span></span>`;
const picture = (v, ratio, { eager = false, label = '' } = {}) => (v.poster ? art(v, { ratio, label, eager }) : blank(ratio));

// The player: a poster with a big play button. js/player.js swaps in the real video when it is pressed.
function player(site, v, { eager = false } = {}) {
  const i = info(site, v);
  const cls = `vp${isShort(v) ? ' vp-tall' : ''}`;
  const pic = picture(v, isShort(v) ? '9x16' : '16x9', { eager });
  if (!playable(i)) return `<div class="${cls} is-soon">${pic}<span class="vp-soon">${t('Video coming soon')}</span>${chips(v)}</div>`;
  const from = i.yt ? 'YouTube' : i.vimeo ? 'Vimeo' : '';
  const plain = i.src && !i.hls ? `<noscript><video class="vp-media" controls playsinline preload="none"${v.poster ? ` poster="${esc(v.poster)}"` : ''} src="${esc(i.src)}">${i.cc ? `<track kind="captions" srclang="en" label="${esc(t('English'))}" src="${esc(i.cc)}" default>` : ''}</video></noscript>` : '';
  return `<div class="${cls}" data-player="${json(i)}"><button class="vp-start" type="button" aria-label="${esc(t('Play video: {title}', { title: v.title }) + (v.duration ? `, ${spoken(v.duration)}` : ''))}">${pic}<span class="vp-play" aria-hidden="true"></span>${chips(v)}${from ? `<span class="vp-from">${t('Plays from {name}', { name: from })}</span>` : ''}</button>${plain}</div>`;
}

const copyBtn = (site, v) => `<button class="btn btn-ghost vp-copy" type="button" data-copy="${esc((site.url || '') + url.video(v))}" data-copy-path="${esc(url.video(v))}"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg><span>${t('Copy link')}</span></button>`;
const arrows = (what) => `<span class="row-nav" data-row-nav hidden>${[[-1, t('Scroll {what} back', { what }), 'm15 6-6 6 6 6'], [1, t('Scroll {what} forward', { what }), 'm9 6 6 6-6 6']].map(([dir, label, d]) => `<button class="row-btn" type="button" data-row-dir="${dir}" aria-label="${label}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg></button>`).join('')}</span>`;
const meta = (site, v) => [v.section ? `<b>${esc(sectionName(site, v.section))}</b>` : '', v.strand ? `<span>${esc(v.strand)}</span>` : ''].filter(Boolean).join('');
const shortLabel = (v) => t('Watch the short: {title}', { title: v.title }) + (v.duration ? `, ${spoken(v.duration)}` : '');

// One vertical short: the whole card is the picture, with the title over its foot. Pressing it opens the Shorts viewer
// (js/shorts.js); without JavaScript it is a plain link to the video's page.
function shortCard(site, v) {
  const pic = v.poster ? art(v, { ratio: '9x16', label: 'short' }) : blank('9x16', 'vp-blank sh-blank');
  return `<a class="sh-card" href="${url.video(v)}" data-short="${json(info(site, v))}" aria-label="${esc(shortLabel(v))}">${pic}<span class="sh-play" aria-hidden="true"></span>${v.duration ? `<span class="sh-len" aria-hidden="true">${esc(dur(v.duration))}</span>` : ''}<span class="sh-body" aria-hidden="true">${v.section ? `<span class="sh-kick">${esc(sectionName(site, v.section))}</span>` : ''}<span class="sh-title">${esc(v.title)}</span></span></a>`;
}
// The Shorts row: 9:16 cards that snap as they scroll, with back and forward buttons for a mouse.
function shortsRow(site, shorts, { id = 'sh-h', h = 'h2', note = t('One story, under a minute') } = {}) {
  if (!shorts.length) return '';
  return `<section class="sh" aria-labelledby="${id}" data-row>
<header class="sh-head"><${h} class="sh-h" id="${id}">${t('Shorts')}</${h}><span class="sh-note">${esc(note)}</span>${arrows(t('the shorts'))}</header>
<ul class="sh-row" data-row-track data-shorts>${shorts.map((v) => `<li>${shortCard(site, v)}</li>`).join('')}</ul>
</section>`;
}

// A row in a list of videos: small picture with the length, bold title, section and strand.
function rowInner(site, v) {
  return `<span class="vrow-art">${art(v, { ratio: '16x9', label: isShort(v) ? 'short' : 'video' })}${v.duration ? `<span class="vrow-len">${esc(dur(v.duration))}</span>` : ''}</span><span class="vrow-body">${meta(site, v) ? `<span class="vrow-kick">${meta(site, v)}</span>` : ''}<span class="vrow-title"${lang(v)}>${esc(v.title)}</span></span>`;
}
const row = (site, v) => `<li><a class="vrow" href="${url.video(v)}">${rowInner(site, v)}</a></li>`;

// The card that leads the Up next list: Live TV, one tap away, red only while we are on air.
const liveOn = (live) => !!(live && live.on && (live.src || youtubeId(live.youtubeId) || live.hlsUrl));
function liveCard(site) {
  const live = site.live || {};
  const on = liveOn(live);
  const title = live.title || t('{name} Live', { name: site.name });
  const sub = on ? (live.now ? t('On now: {name}', { name: live.now }) : t('On air now')) : t('The 24/7 stream, the schedule and live updates');
  return `<li class="wb-live-li"><a class="vrow wb-live${on ? ' is-on' : ''}" href="${url.live()}"><span class="vrow-art wb-live-art"><span class="wb-live-word" aria-hidden="true">${esc(i18n.brand())}<b>.</b></span><span class="live-badge${on ? ' is-on' : ''}"><i aria-hidden="true"></i>${on ? t('Live') : t('Live TV')}</span></span><span class="vrow-body"><span class="vrow-kick"><b>${on ? t('Watch live') : t('Live TV')}</b></span><span class="vrow-title">${esc(title)}</span><span class="vrow-sub">${esc(sub)}</span></span></a></li>`;
}

// The words under the big player. js/player.js rewrites them when another video is picked from the list.
function nowPanel(site, v, h) {
  return `<div class="wb-now">
<p class="wb-kick" data-watch-kick>${v.section ? `<a href="${url.section(v.section)}">${esc(sectionName(site, v.section))}</a>` : ''}${v.strand ? `<span>${esc(v.strand)}</span>` : ''}</p>
<${h} class="wb-title"><a href="${url.video(v)}" data-watch-title>${esc(v.title)}</a></${h}>
<p class="wb-dek" data-watch-dek${v.dek ? '' : ' hidden'}>${esc(v.dek || '')}</p>
<p class="wb-actions">${copyBtn(site, v)}<a class="wb-open" href="${url.video(v)}" data-watch-open>${t('Open the video page')} <span aria-hidden="true">→</span></a></p>
</div>`;
}

// The Watch module: a player that plays in place, and a list beside it (one row to swipe on phones).
// Picking from the list plays it here.
function watchModule(site, videos, { max = 5, h = 'h3', eager = false, id = 'wb-next' } = {}) {
  const full = videos.filter((v) => !isShort(v));
  const pool = (full.length ? full : videos).slice(0, max);
  const top = pool[0];
  if (!top) return '';
  return `<div class="wb-main" data-watch>
<div class="wb-card"><div class="wb-player" data-watch-player>${player(site, top, { eager })}</div>${nowPanel(site, top, h)}</div>
<div class="wb-side" data-row><div class="wb-side-head"><p class="wb-label" id="${id}">${t('Up next')}</p>${arrows(t('the Up next list'))}</div><ol class="wb-list" aria-labelledby="${id}" data-row-track>${liveCard(site)}${pool.map((v, n) => `<li><a class="vrow wb-item" href="${url.video(v)}" data-watch-item="${json(info(site, v))}"${n ? '' : ' aria-current="true"'}>${rowInner(site, v)}<span class="wb-playing">${t('Playing')}</span></a></li>`).join('')}</ol></div>
</div>`;
}

function band(site) {
  const videos = usable(site);
  if (!videos.length) return '';
  return `<section class="wb" aria-labelledby="wb-h"><div class="wrap">
<header class="wb-head"><h2 class="wb-h" id="wb-h">${t('Watch|heading')}</h2><a class="btn wb-all" href="${url.videos()}">${t('All video|band')} <span aria-hidden="true">→</span></a></header>
${watchModule(site, videos, { max: 5, h: 'h3' })}
${shortsRow(site, videos.filter(isShort).slice(0, 12), { id: 'wb-shorts', h: 'h3' })}
</div></section>`;
}

// A vertical short inside a story or live coverage: a small card (a 9:16 picture beside its title and length)
// that opens the Shorts viewer, never a tall player in the middle of the text. The viewer moves on to more shorts.
function shortInline(site, v, text) {
  const pic = v.poster ? art(v, { ratio: '9x16', label: 'short' }) : blank('9x16');
  const label = esc([t('Short'), v.duration ? dur(v.duration) : '', v.strand || ''].filter(Boolean).join(' · '));
  return `<figure class="iv iv-short"><div class="ivs" data-shorts data-shorts-more="${json(moreShorts(site, v.id))}"><a class="ivs-card" href="${url.video(v)}" data-short="${json(info(site, v))}" aria-label="${esc(shortLabel(v))}"><span class="ivs-art">${pic}<span class="ivs-play" aria-hidden="true"></span>${v.duration ? `<span class="ivs-len" aria-hidden="true">${esc(dur(v.duration))}</span>` : ''}</span><span class="ivs-body" aria-hidden="true"><span class="iv-label"><span>${label}</span></span><span class="ivs-title">${esc(v.title)}</span>${text ? `<span class="iv-text">${esc(text)}</span>` : ''}<span class="ivs-go"><span class="ivs-go-t">${t('Watch the short')}</span> →</span></span></a></div></figure>`;
}

function figure(site, v, { caption = '' } = {}) {
  if (typeof v === 'string') v = usable(site).find((x) => x.id === v);
  if (!v || !v.id || !v.title) return '';
  const text = caption || v.dek || '';
  if (isShort(v)) return shortInline(site, v, text);
  return `<figure class="iv">${player(site, v)}<figcaption class="iv-cap"><span class="iv-label">${t('Watch')}${v.duration ? ` <span aria-hidden="true">·</span> ${esc(dur(v.duration))}` : ''}${v.strand ? ` <span aria-hidden="true">·</span> ${esc(v.strand)}` : ''}</span><a class="iv-title" href="${url.video(v)}">${esc(v.title)}</a>${text ? `<span class="iv-text">${esc(text)}</span>` : ''}</figcaption></figure>`;
}

function rail(site, n = 4, { title = t('Watch|heading'), skip = '' } = {}) {
  const videos = usable(site).filter((v) => v.id !== skip).slice(0, Math.max(0, n));
  if (!videos.length) return '';
  return `<aside class="vr" aria-label="${esc(t('Latest video'))}"><h2 class="vr-h"><a href="${url.videos()}">${esc(title)}</a></h2><ul class="vr-list">${videos.map((v) => row(site, v)).join('')}</ul><a class="more" href="${url.videos()}">${t('All video')} <span aria-hidden="true">→</span></a></aside>`;
}

module.exports = {
  // For other templates: self-contained (each brings the player scripts with it).
  watchBand: (site) => { const html = band(site); return html && html + tags(site); },
  inlineVideo: (site, v, opt) => { const html = figure(site, v, opt); return html && html + tags(site); },
  videoRail: (site, n, opt) => rail(site, n, opt),
  // For the video and live templates, which load the scripts through the page layout instead.
  scripts, usable, isShort, info, player, playable, copyBtn, arrows, shortCard, shortsRow, row, rowInner, watchModule, liveCard, liveOn, spoken, json, ytOk, isHls,
  moreShorts, picture, blank, youtubeId, vimeoId,
};
