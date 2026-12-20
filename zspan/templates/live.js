// Live TV: the 24/7 channel page (/live/). Everything on it comes from content/live.json:
//   on         true while the stream is on air; false shows the "off air" screen
//   sample     true: the video in src is a sample, and the page says "Sample stream" while it plays
//   title      the channel's name ("zspan Live")
//   now        what is on now, in a few words (optional; leave it empty to show the show the schedule says is on)
//   youtubeId  the YouTube live stream: its video id or its link, or a channel id starting with UC (plays that channel's live stream)
//   hlsUrl     a stream address ending in .m3u8 (what a streaming service gives you for your own player)
//   src        a video file that plays on its own (the sample: /assets/video/sample-live.mp4)
//   loop       true (or left out): src starts again from the beginning when it ends; false plays it once
//   captions   a captions file (.vtt) for src or hlsUrl
//   note       the words on the "off air" screen
//   schedule   the day's shows: { "time": "18:00" (24-hour, New York time), "show": "Name", "about": "One line" }
// When more than one source is filled in, youtubeId wins, then hlsUrl, then src.
// The page shows schedule times in each reader's own time zone (js/live.js); the HTML below has New York times
// for anyone without JavaScript. js/live.js re-reads /data/live.json every minute and switches between the
// player and the off air screen without a reload.
const { esc, url, briefItem, videoCard, sectionHead, t } = require('../lib/h');
const i18n = require('../lib/i18n');

// youtubeId may be the id itself or a YouTube link to the stream (watch, live, embed, youtu.be or a /channel/UC... link).
const ytId = (v) => { v = String(v == null ? '' : v).trim(); if (/^[\w-]{6,40}$/.test(v)) return v; const m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|live\/|embed\/|shorts\/|channel\/)|youtu\.be\/)([\w-]{6,40})/i.exec(v); return m ? m[1] : ''; };
const isChannel = (id) => /^UC[\w-]{22}$/.test(id || '');
const fileOk = (u) => typeof u === 'string' && /^(https?:\/\/|\/(?!\/))/.test(u);
// Which player the page shows: yt (YouTube), hls (a stream address), src (a video file) or off.
const modeOf = (live) => (!live || !live.on ? 'off' : ytId(live.youtubeId) ? 'yt' : fileOk(live.hlsUrl) ? 'hls' : fileOk(live.src) ? 'src' : 'off');
const ytWatch = (id) => (isChannel(id) ? `https://www.youtube.com/channel/${id}/live` : `https://www.youtube.com/watch?v=${id}`);

// Schedule times are "HH:MM" in New York.
const mins = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim()); return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
const clock = (mn) => { const h = Math.floor(mn / 60) % 24, m = mn % 60; return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? t('AM') : t('PM')}`; };
const nyMinutesNow = () => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (type) => Number((p.find((x) => x.type === type) || { value: 0 }).value);
  return (get('hour') % 24) * 60 + get('minute');
};

const icon = (d, extra = '') => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"${extra}>${d}</svg>`;
const ICONS = {
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3.2"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
  soundOn: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.3a8 8 0 0 1 0 11.4"/>',
  soundOff: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  exit: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
};

module.exports = function (site, layout) {
  const live = site.live || {};
  const mode = modeOf(live);
  const on = mode !== 'off';
  const title = live.title || t('{name} Live', { name: site.name });
  const sample = mode === 'src' && !!live.sample; // only while the src video is what plays, never over a real stream
  const videos = (site.videos || []).filter((v) => v && v.id && v.title);
  const full = videos.filter((v) => v.kind !== 'short');
  const row = (full.length >= 4 ? full : [...full, ...videos.filter((v) => v.kind === 'short')]).slice(0, 4);
  const newest = full[0] || videos[0];
  const schedule = (Array.isArray(live.schedule) ? live.schedule : [])
    .filter((s) => s && s.show && !isNaN(mins(s.time)))
    .map((s) => ({ time: String(s.time).trim(), show: String(s.show), about: s.about ? String(s.about) : '' }))
    .sort((a, b) => mins(a.time) - mins(b.time));

  // What the browser needs (js/live.js redraws from this and from /data/live.json).
  const data = {
    on: !!live.on, sample: !!live.sample, title, now: live.now || '', note: live.note || '',
    youtubeId: live.youtubeId || '', hlsUrl: live.hlsUrl || '', src: live.src || '', loop: live.loop !== false, captions: live.captions || '',
    schedule,
  };

  // On now and up next, worked out when the site is built (js/live.js works it out again in the reader's browser).
  let cur = -1;
  if (schedule.length) { const now = nyMinutesNow(); schedule.forEach((s, i) => { if (mins(s.time) <= now) cur = i; }); if (cur < 0) cur = schedule.length - 1; }
  const curShow = cur >= 0 ? schedule[cur] : null;
  const nextShow = schedule.length > 1 ? schedule[(cur + 1) % schedule.length] : null;
  const laterShow = schedule.length > 2 ? schedule[(cur + 2) % schedule.length] : null;
  const nowName = live.now || (curShow ? curShow.show : '');
  // How far through the slot we are (js/live.js keeps this up to date).
  let prog = null;
  if (curShow && nextShow) {
    const start = mins(curShow.time), len = ((mins(nextShow.time) - start + 1440) % 1440) || 1440, done = (nyMinutesNow() - start + 1440) % 1440;
    const leftMins = Math.max(1, len - done), h = Math.floor(leftMins / 60);
    prog = { pct: Math.min(100, (done / len) * 100).toFixed(1), left: h ? (leftMins % 60 ? t('{h} hr {m} min left', { h, m: leftMins % 60 }) : t('{h} hr left', { h })) : t('{m} min left', { m: leftMins }) };
  }
  const range = (a, b) => t('{from} to {to} ET', { from: clock(mins(a.time)), to: clock(mins(b.time)) });
  // The wordmark on the screen: zspan.live (zspañol.en vivo in Spanish).
  const word = `${esc(i18n.brand())}<b>.</b><span>${t('live|wordmark')}</span>`;

  // The screen inside the frame. Off air: the slate. On air: js/live.js puts the player in (the <noscript> is for browsers without JavaScript).
  const slate = `<div class="lv-slate" data-lv-slate>
  <p class="lv-chip">${t('Off air')}</p>
  <p class="lv-word" aria-hidden="true">${word}</p>
  <p class="lv-note" data-lv-note>${esc(live.note || t('We are off air right now. Catch the latest video and live updates.'))}</p>
  <p class="lv-actions"><a class="btn" href="${newest ? url.video(newest) : url.videos()}">${newest ? t('Watch the latest video') : t('Watch video')}</a><a class="btn btn-ghost" href="#lv-updates">${t('Live updates')}</a></p>
</div>`;
  const cover = (href) => `<div class="lv-cover" data-lv-cover>
  <p class="lv-chip is-on"><i aria-hidden="true"></i>${t('Live')}</p>
  <p class="lv-word" aria-hidden="true">${word}</p>
  ${href ? `<a class="lv-start" href="${esc(href)}" data-lv-start>${t('Watch live')}</a>` : `<button class="lv-start" type="button" data-lv-start>${t('Watch live')}</button>`}
  <p class="lv-cover-note" data-lv-cover-note>${href ? t('Plays from YouTube') : t('Press to start the stream')}</p>
</div>`;
  const noscript = mode === 'src' || mode === 'hls'
    ? `<noscript><video class="lv-media" controls playsinline${mode === 'src' && data.loop ? ' loop' : ''} preload="none" src="${esc(mode === 'src' ? live.src : live.hlsUrl)}">${fileOk(live.captions) ? `<track kind="captions" srclang="en" label="${esc(t('English'))}" src="${esc(live.captions)}" default>` : ''}</video></noscript>`
    : '';
  const screen = mode === 'off' ? slate : mode === 'yt' ? cover(ytWatch(ytId(live.youtubeId))) : `<span class="lv-wait" aria-hidden="true">${t('Starting the stream')}</span>${noscript}`;

  // The control strip under the picture (for our own player; YouTube brings its own controls).
  const bar = `<div class="lv-bar" data-lv-bar${mode === 'src' || mode === 'hls' ? '' : ' hidden'}>
  <button class="lv-ctl" type="button" data-lv-act="play" aria-label="${esc(t('Play'))}">${icon(ICONS.play, ' data-i="play"')}${icon(ICONS.pause, ' data-i="pause"')}</button>
  <button class="lv-ctl" type="button" data-lv-act="sound" aria-label="${esc(t('Sound'))}" aria-pressed="false">${icon(ICONS.soundOff, ' data-i="off"')}${icon(ICONS.soundOn, ' data-i="on"')}</button>
  <p class="lv-bar-live"><i aria-hidden="true"></i>${t('Live')}</p>
  <button class="lv-ctl lv-cc" type="button" data-lv-act="cc" aria-label="${esc(t('Captions'))}" aria-pressed="true"${fileOk(live.captions) ? '' : ' hidden'}><span aria-hidden="true">CC</span></button>
  <button class="lv-ctl" type="button" data-lv-act="full" aria-label="${esc(t('Full screen'))}">${icon(ICONS.full, ' data-i="full"')}${icon(ICONS.exit, ' data-i="exit"')}</button>
</div>`;

  const nowCard = `<section class="lv-now" aria-label="${esc(t('On now and up next'))}" data-lv-now${on ? '' : ' hidden'}>
  <div class="lv-now-col lv-now-on">
    <h2 class="lv-now-label"><i aria-hidden="true"></i>${t('On now')}</h2>
    <p class="lv-now-show" data-lv-on-show>${esc(nowName || title)}</p>
    <p class="lv-now-time" data-lv-on-time${curShow && nextShow ? '' : ' hidden'}>${curShow && nextShow ? esc(range(curShow, nextShow)) : ''}</p>
    <p class="lv-now-about" data-lv-on-about${!live.now && curShow && curShow.about ? '' : ' hidden'}>${!live.now && curShow ? esc(curShow.about) : ''}</p>
    <p class="lv-prog" data-lv-prog${prog ? '' : ' hidden'}><span class="lv-prog-bar" aria-hidden="true"><span data-lv-prog-fill${prog ? ` style="width:${prog.pct}%"` : ''}></span></span><span class="lv-prog-left" data-lv-prog-left>${prog ? prog.left : ''}</span></p>
  </div>
  <div class="lv-now-col lv-now-next"${nextShow ? '' : ' hidden'}>
    <h2 class="lv-now-label">${t('Up next')}</h2>
    <p class="lv-now-show" data-lv-next-show>${nextShow ? esc(nextShow.show) : ''}</p>
    <p class="lv-now-time" data-lv-next-time>${nextShow ? esc(clock(mins(nextShow.time)) + ' ET') : ''}</p>
    <p class="lv-now-about" data-lv-next-about${nextShow && nextShow.about ? '' : ' hidden'}>${nextShow ? esc(nextShow.about) : ''}</p>
  </div>
  <div class="lv-now-col lv-now-later"${laterShow ? '' : ' hidden'}>
    <h2 class="lv-now-label">${t('Later')}</h2>
    <p class="lv-now-show" data-lv-later-show>${laterShow ? esc(laterShow.show) : ''}</p>
    <p class="lv-now-time" data-lv-later-time>${laterShow ? esc(clock(mins(laterShow.time)) + ' ET') : ''}</p>
    <p class="lv-now-about" data-lv-later-about${laterShow && laterShow.about ? '' : ' hidden'}>${laterShow ? esc(laterShow.about) : ''}</p>
  </div>
  ${schedule.length ? `<p class="lv-now-foot"><a class="more" href="#lv-schedule">${t('Full schedule')} <span aria-hidden="true">↓</span></a></p>` : ''}
</section>`;

  const showRow = (s) => `<li class="lv-show" data-time="${esc(s.time)}"><p class="lv-show-time"><span data-lv-t>${esc(clock(mins(s.time)))}</span></p><p class="lv-show-body"><b class="lv-show-name">${esc(s.show)}</b>${s.about ? `<span class="lv-show-about">${esc(s.about)}</span>` : ''}</p></li>`;
  const scheduleSec = schedule.length ? `<section class="lv-sched-sec" id="lv-schedule" aria-labelledby="lv-sched-h">
    <header class="sec-head"><h2 id="lv-sched-h">${t('Schedule')}</h2></header>
    <p class="lv-tz" data-lv-tz>${t('Times are Eastern Time (New York).')}</p>
    <ol class="lv-sched" data-lv-sched>${schedule.map(showRow).join('')}</ol>
  </section>` : '';

  const body = `<div class="lv-page ${on ? 'is-on' : 'is-off'}${sample ? ' is-sample' : ''}" data-lv-page>
  <section class="lv-stage" aria-labelledby="lv-title">
    <div class="wrap">
      <header class="lv-head">
        <p class="lv-badge" data-lv-status><i aria-hidden="true"></i><span>${on ? t('Live') : t('Off air')}</span></p>
        <h1 class="lv-title" id="lv-title" data-lv-title>${esc(title)}</h1>
        <p class="lv-sample" data-lv-sample${sample ? '' : ' hidden'}>${t('Sample')}<span class="lv-sample-x">&nbsp;${t('stream|sample')}</span></p>
      </header>
      <div class="lv-grid">
        <div class="lv-frame" data-lv-frame data-mode="${mode}" data-live="${esc(JSON.stringify(data))}">
          <div class="lv-screen" data-lv-screen>${screen}</div>
          ${bar}
          <template data-lv-tpl="slate">${slate}</template>
          <template data-lv-tpl="cover">${cover('')}</template>
        </div>
        ${nowCard}
      </div>
      <p class="lv-sr" role="status" aria-live="polite" data-lv-announce></p>
    </div>
  </section>
  <div class="wrap lv-below${scheduleSec ? '' : ' is-solo'}">
    ${scheduleSec}
    <section class="lv-updates" id="lv-updates" aria-label="${esc(t('Live updates'))}">
      ${sectionHead(t('Live updates'), url.latest(), t('All updates|link'))}
      <ol class="briefs" data-briefs data-limit="10">${site.briefs.slice(0, 10).map((b) => briefItem(site, b)).join('')}</ol>
    </section>
  </div>
  ${row.length ? `<section class="wrap lv-videos" aria-label="${esc(t('Latest video'))}">
    ${sectionHead(t('Latest video'), url.videos(), t('All video'))}
    <div class="lv-vgrid">${row.map((v) => videoCard(site, v, 'std')).join('')}</div>
  </section>` : ''}
</div>`;
  return [{ path: 'live/index.html', html: layout(site, { title, description: t('Watch {title}: the {site} 24/7 news stream, what is on now, the schedule and live updates as they happen.', { title, site: site.name }), path: url.live(), body, active: 'live', scripts: ['live.js'],
    head: '<noscript><style>.lv-bar { display: none !important; }</style></noscript>' /* without JavaScript the browser's own controls do the job */ }) }];
};
