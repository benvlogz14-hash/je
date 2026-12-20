// Video: the hub (/video/) and one page per video (/video/<id>/).
// A video in content/videos.json plays from `src` (an MP4 or HLS link) if set, else from `youtubeId`,
// else the page shows a "coming soon" slate. kind: 'full' (16:9) or 'short' (9:16).
// Optional: `poster` (picture shown before play) and, with `src`, `captions` (a .vtt subtitles file).
const { esc, url, time, dur, art, kicker, sectionName, videoCard } = require('../lib/h');

const isShort = (v) => v.kind === 'short';
const ytOk = (id) => /^[\w-]{6,40}$/.test(id || '');
const isHls = (src) => /\.m3u8(\?|#|$)/i.test(src || '');
const abs = (site, u) => (/^https?:/i.test(u) ? u : site.url + u);
const isoDur = (sec) => { sec = Math.round(sec || 0); return `PT${Math.floor(sec / 60)}M${sec % 60}S`; };
// Shown in the player before play when a video has no poster picture yet (drawn here, so nothing is downloaded).
const blankPoster = (short) => { const w = short ? 720 : 1280, h = short ? 1280 : 720; return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><radialGradient id="g" cx="50%" cy="0%" r="100%"><stop offset="0" stop-color="#4a2fb0"/><stop offset=".6" stop-color="#2c1a6e"/><stop offset="1" stop-color="#1a0f45"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/></svg>`); };
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;

// A small row: picture, length, title. Used beside the featured video and under "Up next".
function row(site, v) {
  return `<li><a class="vd-row" href="${url.video(v)}"><span class="vd-row-art">${art(v, { ratio: '16x9', label: isShort(v) ? 'short' : 'video' })}${v.duration ? `<span class="vdur">${esc(dur(v.duration))}</span>` : ''}</span><span class="vd-row-body">${v.section ? `<span class="kicker">${esc(sectionName(site, v.section))}</span>` : ''}<span class="vd-row-title">${esc(v.title)}</span></span></a></li>`;
}

function hub(site, layout, all) {
  const full = all.filter((v) => !isShort(v));
  const shorts = all.filter(isShort);
  const top = full[0] || all[0];
  const beside = (full.length > 1 ? full : all).filter((v) => v !== top).slice(0, 4);
  const used = site.sections.filter((s) => all.some((v) => v.section === s.id));

  const featured = top ? `<section class="vd-top${beside.length ? '' : ' is-solo'}" aria-label="Featured video">
  <article class="vd-feature">
    <a class="vd-feature-art" href="${url.video(top)}" tabindex="-1" aria-hidden="true">${art(top, { ratio: '16x9', label: 'video', eager: true })}<span class="play vd-play-lg"></span>${top.duration ? `<span class="vdur">${esc(dur(top.duration))}</span>` : ''}</a>
    <div class="vd-feature-body">${kicker(site, top.section)}<h2 class="vd-feature-title"><a href="${url.video(top)}">${esc(top.title)}</a></h2>${top.dek ? `<p class="card-dek">${esc(top.dek)}</p>` : ''}${top.published ? `<p class="card-meta">${time(top.published)}</p>` : ''}</div>
  </article>
  ${beside.length ? `<div class="vd-beside"><h2 class="vd-label">Latest</h2><ul class="vd-rows">${beside.map((v) => row(site, v)).join('')}</ul></div>` : ''}
</section>` : `<p class="vd-empty">No videos yet. Check back soon.</p>`;

  const shortsRow = shorts.length ? `<section class="vd-shorts" aria-labelledby="vd-shorts-h">
  <header class="sec-head"><h2 id="vd-shorts-h">Shorts</h2><span class="vd-tools"><span class="vd-hint">One story, under a minute</span><span class="vd-nav" data-vd-nav hidden>${[[-1, 'Scroll the shorts back', 'm15 6-6 6 6 6'], [1, 'Scroll the shorts forward', 'm9 6 6 6-6 6']].map(([dir, label, d]) => `<button class="vd-nav-btn" type="button" data-dir="${dir}" aria-label="${label}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg></button>`).join('')}</span></span></header>
  <ul class="vd-shorts-row" aria-label="Shorts">${shorts.map((v) => `<li>${videoCard(site, v, 'short')}</li>`).join('')}</ul>
</section>` : '';

  const grid = all.length ? `<section class="vd-all" aria-labelledby="vd-all-h">
  <header class="sec-head"><h2 id="vd-all-h">All videos</h2><span class="vd-hint" data-vd-count aria-live="polite">${all.length} ${all.length === 1 ? 'video' : 'videos'}</span></header>
  ${used.length > 1 ? `<div class="vd-chips" role="group" aria-label="Filter videos by section" data-vd-chips hidden><button class="vd-chip" type="button" aria-pressed="true" data-section="">All</button>${used.map((s) => `<button class="vd-chip" type="button" aria-pressed="false" data-section="${esc(s.id)}">${esc(s.name)}</button>`).join('')}</div>` : ''}
  <ul class="vd-grid" data-vd-grid>${all.map((v) => `<li data-section="${esc(v.section || '')}">${videoCard(site, v, 'std')}</li>`).join('')}</ul>
  <p class="vd-empty" data-vd-none hidden>No videos in this section yet.</p>
  <p class="vd-more" data-vd-more hidden><button class="btn btn-ghost" type="button">Show more videos</button></p>
</section>` : '';

  const body = `<div class="wrap vd-hub">
  <header class="vd-head"><h1 class="vd-h1">Video</h1><p>Reporting you can watch: explainers, interviews and shorts.</p><a class="btn vd-live-btn" href="${url.live()}"><i aria-hidden="true"></i>${site.live && site.live.on ? 'Watch live' : 'Live TV'}</a></header>
  ${featured}
  ${shortsRow}
  ${grid}
</div>`;
  return { path: 'video/index.html', html: layout(site, { title: 'Video', description: 'Watch zspan: explainers, interviews and shorts on the news that matters.', path: '/video/', body, active: 'video', image: (top && top.poster) || '', scripts: ['player.js'] }) };
}

function player(site, v) {
  const label = `Play video: ${v.title}`;
  if (v.src) {
    // preload="none": nothing is fetched from the video's host until the visitor presses play.
    return `<video class="vd-media" controls playsinline preload="none" poster="${esc(v.poster || blankPoster(isShort(v)))}" src="${esc(v.src)}"${isHls(v.src) ? ' data-hls' : ''} aria-label="${esc(v.title)}">${v.captions ? `<track kind="captions" src="${esc(v.captions)}" srclang="en" label="English">` : ''}</video>
<div class="vd-slate" data-vd-nohls hidden><p class="vd-slate-word" aria-hidden="true">zspan<b>.</b></p><p class="vd-slate-title">This video can't play in this browser yet</p><p class="vd-slate-note">It is an HLS stream. Safari and some newer browsers play it as it is; others need the HLS player library (hls.js) added to the site.</p></div>`;
  }
  if (ytOk(v.youtubeId)) {
    return `<button class="vd-facade" type="button" data-yt="${esc(v.youtubeId)}" data-title="${esc(v.title)}" aria-label="${esc(label)}">${art(v, { ratio: isShort(v) ? '9x16' : '16x9', label: 'zspan', eager: true })}<span class="play vd-play-xl" aria-hidden="true"></span><span class="vd-facade-note">Plays from YouTube</span></button>
<noscript><p class="vd-noscript"><a href="https://www.youtube.com/watch?v=${esc(v.youtubeId)}">Watch this video on YouTube</a></p></noscript>`;
  }
  return `<div class="vd-slate"><p class="vd-slate-word" aria-hidden="true">zspan<b>.</b></p><p class="vd-slate-title">Video coming soon</p><p class="vd-slate-note">We're still editing this one. Check back shortly.</p></div>`;
}

function page(site, layout, all, v, i) {
  const short = isShort(v);
  // Up next: the videos after this one (older), then wrap round to the newest. Same kind first.
  const rest = all.slice(i + 1).concat(all.slice(0, i));
  const next = rest.filter((x) => isShort(x) === short).concat(rest.filter((x) => isShort(x) !== short)).slice(0, 6);
  const path = url.video(v);
  const thumb = v.poster ? abs(site, v.poster) : ytOk(v.youtubeId) ? `https://i.ytimg.com/vi/${v.youtubeId}/hqdefault.jpg` : '';
  const data = { '@context': 'https://schema.org', '@type': 'VideoObject', name: v.title, description: v.dek || v.title, url: site.url + path, publisher: { '@type': 'Organization', name: site.name, url: site.url } };
  if (v.published) data.uploadDate = v.published;
  if (v.duration) data.duration = isoDur(v.duration);
  if (thumb) data.thumbnailUrl = [thumb];
  if (v.src) data.contentUrl = abs(site, v.src);
  else if (ytOk(v.youtubeId)) data.embedUrl = `https://www.youtube-nocookie.com/embed/${v.youtubeId}`;

  const body = `<article class="vd-page${short ? ' is-short' : ''}">
  <div class="vd-stage"><div class="wrap"><div class="vd-frame${short ? ' is-short' : ''}" data-vd-player>${player(site, v)}</div></div></div>
  <div class="wrap vd-cols">
    <div class="vd-info">
      <p class="vd-info-top">${kicker(site, v.section)}<span class="vd-kind">${short ? 'Short' : 'Video'}${v.duration ? ` · ${esc(dur(v.duration))}` : ''}</span></p>
      <h1 class="vd-title">${esc(v.title)}</h1>
      ${v.dek ? `<p class="vd-dek">${esc(v.dek)}</p>` : ''}
      ${v.published ? `<p class="card-meta">${time(v.published)}</p>` : ''}
      <div class="vd-share"><button class="btn btn-ghost" type="button" data-vd-copy="${esc(site.url + path)}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg><span>Copy link</span></button><span class="vd-share-msg" role="status" aria-live="polite" data-vd-copied></span></div>
    </div>
    ${next.length ? `<aside class="vd-next" aria-labelledby="vd-next-h"><h2 class="vd-label" id="vd-next-h">Up next</h2><ul class="vd-rows">${next.map((x) => row(site, x)).join('')}</ul><a class="more" href="${url.videos()}">All videos <span aria-hidden="true">→</span></a></aside>` : ''}
  </div>
</article>`;
  return { path: `video/${v.id}/index.html`, html: layout(site, { title: v.title, description: v.dek || v.title, path, body, active: 'video', type: 'video.other', image: thumb, scripts: ['player.js'], head: ld(data) }) };
}

module.exports = function (site, layout) {
  const all = site.videos.filter((v) => v && v.id && v.title); // an entry with no id or title is left out, not a broken page
  return [hub(site, layout, all)].concat(all.map((v, i) => page(site, layout, all, v, i)));
};
