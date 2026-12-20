// Video building blocks. Other templates use the three at the bottom:
//   watchBand(site)        the lavender "Watch" section of the home page: a player, an Up next list, a Shorts row
//   inlineVideo(site, v)   a compact press-to-play video for story pages and live coverage (v: a video or its id)
//   videoRail(site, n)     a small list of the newest n videos for a side column
// Each returns an HTML string ('' when there is nothing to show) and brings its own scripts along.
// The player itself is js/player.js, the Shorts viewer js/shorts.js, the look css/30-video.css.
//
// A video in content/videos.json plays from the first of these it has:
//   src         a video file (MP4 or WebM; an .m3u8 link plays where the browser can play HLS)
//   youtubeId   a YouTube video id       vimeoId   a Vimeo video id       embedUrl   any other player's https link
// Optional: poster, posterAlt, posterCredit, captions (a .vtt file, used with src), strand (a series name such
// as "Explainers"), kind ("short" for vertical 9:16 video), tags (topics it shares with stories).
const { esc, url, dur, art, sectionName } = require('./h');

const list = (x) => (Array.isArray(x) ? x : []);
const usable = (site) => list(site.videos).filter((v) => v && v.id && v.title);
const isShort = (v) => v.kind === 'short';
const ytOk = (id) => /^[\w-]{6,40}$/.test(id || '');
const vimeoOk = (id) => /^\d{4,14}$/.test(String(id == null ? '' : id));
const fileOk = (u) => /^(https?:\/\/|\/(?!\/))/.test(u || '');
const embedOk = (u) => /^https:\/\//.test(u || '');
const isHls = (u) => /\.m3u8(\?|#|$)/i.test(u || '');
// "3 minutes 4 seconds", for screen readers.
const spoken = (sec) => { sec = Math.round(sec || 0); const m = Math.floor(sec / 60), s = sec % 60; return [m ? `${m} minute${m === 1 ? '' : 's'}` : '', s || !m ? `${s} second${s === 1 ? '' : 's'}` : ''].filter(Boolean).join(' '); };
const scripts = ['player.js']; // add 'shorts.js' here once the Shorts viewer (js/shorts.js) is written
const tags = (site) => scripts.map((s) => `<script src="/js/${s}?v=${esc(site.buildId || '')}" defer></script>`).join('');

// What the browser needs to know about one video (kept small: it sits in the page as JSON).
function info(site, v) {
  const o = { id: v.id, title: v.title, url: url.video(v), share: (site.url || '') + url.video(v) };
  if (v.dek) o.dek = v.dek;
  if (isShort(v)) o.tall = 1;
  if (v.duration) o.len = dur(v.duration);
  if (v.section) { o.sec = sectionName(site, v.section); o.secUrl = url.section(v.section); }
  if (v.strand) o.strand = v.strand;
  if (v.poster) { o.poster = v.poster; o.alt = v.posterAlt || ''; }
  if (fileOk(v.src)) { o.src = v.src; if (isHls(v.src)) o.hls = 1; if (v.captions) o.cc = v.captions; }
  else if (ytOk(v.youtubeId)) o.yt = v.youtubeId;
  else if (vimeoOk(v.vimeoId)) o.vimeo = String(v.vimeoId);
  else if (embedOk(v.embedUrl)) o.embed = v.embedUrl;
  return o;
}
const playable = (i) => !!(i.src || i.yt || i.vimeo || i.embed);
const json = (o) => esc(JSON.stringify(o));
const chips = (v) => `<span class="vp-chips">${v.strand ? `<span class="vp-chip">${esc(v.strand)}</span>` : ''}${v.duration ? `<span class="vp-chip vp-len">${esc(dur(v.duration))}</span>` : ''}</span>`;

// The player: a poster with a big play button. js/player.js swaps in the real video when it is pressed.
function player(site, v, { eager = false } = {}) {
  const i = info(site, v);
  const cls = `vp${isShort(v) ? ' vp-tall' : ''}`;
  const picture = art(v, { ratio: isShort(v) ? '9x16' : '16x9', label: 'zspan', eager });
  if (!playable(i)) return `<div class="${cls} is-soon">${picture}<span class="vp-soon">Video coming soon</span>${chips(v)}</div>`;
  const from = i.yt ? 'YouTube' : i.vimeo ? 'Vimeo' : '';
  const plain = i.src && !i.hls ? `<noscript><video class="vp-media" controls playsinline preload="none"${v.poster ? ` poster="${esc(v.poster)}"` : ''} src="${esc(i.src)}"></video></noscript>` : '';
  return `<div class="${cls}" data-player="${json(i)}"><button class="vp-start" type="button" aria-label="${esc(`Play video: ${v.title}${v.duration ? `, ${spoken(v.duration)}` : ''}`)}">${picture}<span class="vp-play" aria-hidden="true"></span>${chips(v)}${from ? `<span class="vp-from">Plays from ${from}</span>` : ''}</button>${plain}</div>`;
}

const copyBtn = (site, v) => `<button class="btn btn-ghost vp-copy" type="button" data-copy="${esc((site.url || '') + url.video(v))}" data-copy-path="${esc(url.video(v))}"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg><span>Copy link</span></button>`;
const arrows = (what) => `<span class="row-nav" data-row-nav hidden>${[[-1, `Scroll ${what} back`, 'm15 6-6 6 6 6'], [1, `Scroll ${what} forward`, 'm9 6 6 6-6 6']].map(([dir, label, d]) => `<button class="row-btn" type="button" data-row-dir="${dir}" aria-label="${label}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg></button>`).join('')}</span>`;
const meta = (site, v) => [v.section ? `<b>${esc(sectionName(site, v.section))}</b>` : '', v.strand ? `<span>${esc(v.strand)}</span>` : ''].filter(Boolean).join('');

// One vertical short: the whole card is the picture, with the title over its foot. Pressing it opens the Shorts viewer.
function shortCard(site, v) {
  return `<a class="sh-card" href="${url.video(v)}" data-short="${json(info(site, v))}">${art(v, { ratio: '9x16', label: 'short' })}<span class="sh-play" aria-hidden="true"></span>${v.duration ? `<span class="sh-len">${esc(dur(v.duration))}</span>` : ''}<span class="sh-body">${v.section ? `<span class="sh-kick">${esc(sectionName(site, v.section))}</span>` : ''}<span class="sh-title">${esc(v.title)}</span></span></a>`;
}
// The Shorts row: 9:16 cards that snap as they scroll, with back and forward buttons for a mouse.
function shortsRow(site, shorts, { id = 'sh-h', h = 'h2', note = 'One story, under a minute' } = {}) {
  if (!shorts.length) return '';
  return `<section class="sh" aria-labelledby="${id}" data-row>
<header class="sh-head"><${h} class="sh-h" id="${id}">Shorts</${h}><span class="sh-note">${esc(note)}</span>${arrows('the shorts')}</header>
<ul class="sh-row" data-row-track data-shorts>${shorts.map((v) => `<li>${shortCard(site, v)}</li>`).join('')}</ul>
</section>`;
}

// A row in a list of videos: small picture with the length, bold title, section and strand.
function rowInner(site, v) {
  return `<span class="vrow-art">${art(v, { ratio: '16x9', label: isShort(v) ? 'short' : 'video' })}${v.duration ? `<span class="vrow-len">${esc(dur(v.duration))}</span>` : ''}</span><span class="vrow-body">${meta(site, v) ? `<span class="vrow-kick">${meta(site, v)}</span>` : ''}<span class="vrow-title">${esc(v.title)}</span></span>`;
}
const row = (site, v) => `<li><a class="vrow" href="${url.video(v)}">${rowInner(site, v)}</a></li>`;

// The card that leads the Up next list: Live TV, one tap away, red only while we are on air.
const liveOn = (live) => !!(live && live.on && (live.src || ytOk(live.youtubeId) || live.hlsUrl));
function liveCard(site) {
  const live = site.live || {};
  const on = liveOn(live);
  const title = live.title || `${site.name} Live`;
  const sub = on ? (live.now ? `On now: ${live.now}` : 'On air now') : 'The 24/7 stream, the schedule and live updates';
  return `<li><a class="vrow wb-live${on ? ' is-on' : ''}" href="${url.live()}"><span class="vrow-art wb-live-art"><span class="wb-live-word" aria-hidden="true">zspan<b>.</b></span><span class="live-badge${on ? ' is-on' : ''}"><i aria-hidden="true"></i>${on ? 'Live' : 'Live TV'}</span></span><span class="vrow-body"><span class="vrow-kick"><b>${on ? 'Watch live' : 'Live TV'}</b></span><span class="vrow-title">${esc(title)}</span><span class="vrow-sub">${esc(sub)}</span></span></a></li>`;
}

// The words under the big player. js/player.js rewrites them when another video is picked from the list.
function nowPanel(site, v, h) {
  return `<div class="wb-now">
<p class="wb-kick" data-watch-kick>${v.section ? `<a href="${url.section(v.section)}">${esc(sectionName(site, v.section))}</a>` : ''}${v.strand ? `<span>${esc(v.strand)}</span>` : ''}${v.duration ? `<span>${esc(dur(v.duration))}</span>` : ''}</p>
<${h} class="wb-title"><a href="${url.video(v)}" data-watch-title>${esc(v.title)}</a></${h}>
<p class="wb-dek" data-watch-dek${v.dek ? '' : ' hidden'}>${esc(v.dek || '')}</p>
<p class="wb-actions">${copyBtn(site, v)}<a class="wb-open" href="${url.video(v)}" data-watch-open>Open the video page <span aria-hidden="true">→</span></a></p>
</div>`;
}

// The Watch module: a player that plays in place, and a list beside it. Picking from the list plays it here.
function watchModule(site, videos, { max = 5, h = 'h3', eager = false } = {}) {
  const full = videos.filter((v) => !isShort(v));
  const pool = (full.length ? full : videos).slice(0, max);
  const top = pool[0];
  if (!top) return '';
  return `<div class="wb-main" data-watch>
<div class="wb-card"><div class="wb-player" data-watch-player>${player(site, top, { eager })}</div>${nowPanel(site, top, h)}</div>
<div class="wb-side"><p class="wb-label" id="wb-next">Up next</p><ol class="wb-list" aria-labelledby="wb-next">${liveCard(site)}${pool.map((v, n) => `<li><a class="vrow wb-item" href="${url.video(v)}" data-watch-item="${json(info(site, v))}"${n ? '' : ' aria-current="true"'}>${rowInner(site, v)}<span class="wb-playing">Now playing</span></a></li>`).join('')}</ol></div>
</div>`;
}

function band(site) {
  const videos = usable(site);
  if (!videos.length) return '';
  return `<section class="wb" aria-labelledby="wb-h"><div class="wrap">
<header class="wb-head"><h2 class="wb-h" id="wb-h">Watch</h2><a class="btn wb-all" href="${url.videos()}">All video <span aria-hidden="true">→</span></a></header>
${watchModule(site, videos, { max: 5, h: 'h3' })}
${shortsRow(site, videos.filter(isShort).slice(0, 12), { id: 'wb-shorts', h: 'h3' })}
</div></section>`;
}

function figure(site, v, { caption = '' } = {}) {
  if (typeof v === 'string') v = usable(site).find((x) => x.id === v);
  if (!v || !v.id || !v.title) return '';
  const text = caption || v.dek || '';
  return `<figure class="iv${isShort(v) ? ' iv-tall' : ''}">${player(site, v)}<figcaption class="iv-cap"><span class="iv-label">Watch${v.duration ? ` <span aria-hidden="true">·</span> ${esc(dur(v.duration))}` : ''}${v.strand ? ` <span aria-hidden="true">·</span> ${esc(v.strand)}` : ''}</span><a class="iv-title" href="${url.video(v)}">${esc(v.title)}</a>${text ? `<span class="iv-text">${esc(text)}</span>` : ''}</figcaption></figure>`;
}

function rail(site, n = 4, { title = 'Watch', skip = '' } = {}) {
  const videos = usable(site).filter((v) => v.id !== skip).slice(0, Math.max(0, n));
  if (!videos.length) return '';
  return `<aside class="vr" aria-label="Latest video"><h2 class="vr-h"><a href="${url.videos()}">${esc(title)}</a></h2><ul class="vr-list">${videos.map((v) => row(site, v)).join('')}</ul><a class="more" href="${url.videos()}">All video <span aria-hidden="true">→</span></a></aside>`;
}

module.exports = {
  // For other templates: self-contained (each brings the player scripts with it).
  watchBand: (site) => { const html = band(site); return html && html + tags(site); },
  inlineVideo: (site, v, opt) => { const html = figure(site, v, opt); return html && html + tags(site); },
  videoRail: (site, n, opt) => rail(site, n, opt),
  // For the video and live templates, which load the scripts through the page layout instead.
  scripts, usable, isShort, info, player, playable, copyBtn, arrows, shortCard, shortsRow, row, rowInner, watchModule, liveCard, liveOn, spoken, json, ytOk, isHls,
};
