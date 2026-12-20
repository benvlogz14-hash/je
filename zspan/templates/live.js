// Live: the channel page (/live/). What plays comes from content/live.json:
//   on + youtubeId  -> the YouTube live player (a video id, or a channel id starting "UC")
//   on + hlsUrl     -> a plain <video> (Safari and some newer browsers play HLS as it is; the rest need a player library)
//   otherwise       -> the "off air" slate
// js/live.js re-reads /data/live.json every minute and switches between them without a reload.
const { esc, url, briefItem, videoCard, sectionHead } = require('../lib/h');

const ytOk = (id) => /^[\w-]{6,40}$/.test(id || '');
const ytSrc = (id) => (/^UC[\w-]{22}$/.test(id) ? `https://www.youtube-nocookie.com/embed/live_stream?channel=${id}&` : `https://www.youtube-nocookie.com/embed/${id}?`) + 'autoplay=1&mute=1&playsinline=1&rel=0';
const mode = (live) => (!live || !live.on ? 'off' : ytOk(live.youtubeId) ? 'yt' : live.hlsUrl ? 'hls' : 'off');
// What is showing, in one word: js/live.js redraws the player only when this changes.
const keyOf = (live, m) => (m === 'off' ? 'off' : m + '|' + (m === 'yt' ? live.youtubeId : live.hlsUrl));
const clock = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || ''); if (!m) return esc(hhmm || ''); const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };

module.exports = function (site, layout) {
  const live = site.live || {};
  const m = mode(live);
  const title = live.title || 'zspan Live';
  const videos = site.videos.filter((v) => v && v.id && v.title);
  const newest = videos[0];
  const schedule = (live.schedule || []).filter((s) => s && s.time && s.show);

  const slate = `<div class="lv-slate">
  <p class="lv-chip">Off air</p>
  <p class="lv-word" aria-hidden="true">zspan<b>.</b><span>live</span></p>
  <p class="lv-note">${esc(live.note || 'We are off air right now. Catch the latest video and live updates.')}</p>
  <p class="lv-actions">${newest ? `<a class="btn lv-btn" href="${url.video(newest)}">Watch the latest video</a>` : `<a class="btn lv-btn" href="${url.videos()}">Watch video</a>`}<a class="btn btn-ghost" href="#lv-updates">Live updates</a></p>
</div>`;
  const stage = m === 'yt'
    ? `<iframe class="lv-media" src="${esc(ytSrc(live.youtubeId))}" title="${esc(title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
    : m === 'hls'
      ? `<video class="lv-media" controls autoplay muted playsinline src="${esc(live.hlsUrl)}" aria-label="${esc(title)}"></video>`
      : slate;

  const body = `<div class="lv-page">
  <section class="lv-stage${schedule.length ? '' : ' is-solo'}" aria-labelledby="lv-title">
    <div class="wrap">
      <header class="lv-head"><h1 class="lv-title" id="lv-title" data-lv-title>${esc(title)}</h1><span class="live-badge lv-status${m === 'off' ? '' : ' is-on'}" data-lv-status><i aria-hidden="true"></i><span>${m === 'off' ? 'Off air' : 'Live'}</span></span></header>
      <div class="lv-grid">
        <div class="lv-frame" data-lv-frame data-mode="${m}" data-key="${esc(keyOf(live, m))}" data-live="${esc(JSON.stringify({ on: !!live.on, title, note: live.note || '', youtubeId: live.youtubeId || '', hlsUrl: live.hlsUrl || '' }))}" data-latest="${esc(newest ? url.video(newest) : url.videos())}" data-latest-label="${newest ? 'Watch the latest video' : 'Watch video'}">${stage}</div>
        ${schedule.length ? `<aside class="lv-card lv-rail" aria-labelledby="lv-sched-h">
          <h2 class="lv-rail-h" id="lv-sched-h">${m === 'off' ? 'The schedule' : 'On now and up next'}</h2>
          <ol class="lv-sched" data-lv-sched>${schedule.map((s) => `<li class="lv-show" data-time="${esc(s.time)}"><span class="lv-show-time">${clock(s.time)}</span><span class="lv-show-body"><b class="lv-show-name">${esc(s.show)}</b>${s.about ? `<span class="lv-show-about">${esc(s.about)}</span>` : ''}</span></li>`).join('')}</ol>
          <p class="lv-tz">All times Eastern (New York).</p>
        </aside>` : ''}
      </div>
      <p class="lv-sr" role="status" aria-live="polite" data-lv-announce></p>
    </div>
  </section>
  <div class="wrap lv-below">
    <section class="lv-updates" id="lv-updates" aria-label="Live updates">
      ${sectionHead('Live updates', url.latest(), 'All updates')}
      <ol class="briefs" data-briefs data-limit="10">${site.briefs.slice(0, 10).map((b) => briefItem(site, b)).join('')}</ol>
    </section>
    ${videos.length ? `<section class="lv-more" aria-label="Latest video">
      ${sectionHead('Latest video', url.videos(), 'All video')}
      <div class="lv-more-grid">${videos.slice(0, 4).map((v) => videoCard(site, v, 'std')).join('')}</div>
    </section>` : ''}
  </div>
</div>`;
  return [{ path: 'live/index.html', html: layout(site, { title, description: 'Watch zspan live: our 24/7 news stream, the schedule and live updates as they happen.', path: '/live/', body, active: 'live', scripts: ['live.js'] }) }];
};
