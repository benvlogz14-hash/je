// Live TV page (/live/): the player, On now / Up next, and the schedule in each reader's own time zone.
// - Our own stream (src or hlsUrl in live.json) starts by itself, muted, with a "Tap for sound" button. People who
//   ask their device for less motion or to save data get a "Watch live" button instead and nothing loads first.
//   YouTube always waits for a press: nothing from YouTube loads before it.
// - Re-reads /data/live.json every minute and whenever the tab comes back, and switches between the player and
//   the off air screen without a reload (the header's Live TV pill and the phone bar's Live TV tab too).
// - While the tab is hidden its clock stops, and a muted stream pauses (one with the sound on keeps playing:
//   someone is listening). When the page is swapped out (the click-around preview) everything stops.
(function () {
  if (window.zspanLive) return; // loaded twice: once is enough
  var DATA = '/data/live.json';
  var EVERY = 30000; // the clock: On now moves on and the schedule turns over; live.json is re-read every other tick
  var NY = 'America/New_York';
  var S = null; // the live page this script is running, or null when it is not on the page
  var cc = true; // captions on or off (kept while the reader moves around the preview)

  // ---------- Small helpers ----------
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s, v) { var z = window.zspan || {}; return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  // Times are shown in the reader's own way; on the Spanish pages in Spanish (es-US).
  function loc() { return window.zspan && window.zspan.lang === 'es' ? 'es-US' : undefined; }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function q(sel) { return S && S.page ? S.page.querySelector(sel) : null; }
  function text(node, words) { if (node && node.textContent !== words) node.textContent = words; }
  function show(node, on) { if (node) node.hidden = !on; }
  function mq(query) { return !!(window.matchMedia && window.matchMedia(query).matches); }
  // Less motion or less data asked for: the stream waits for a press.
  function waitForPress() { return mq('(prefers-reduced-motion: reduce)') || mq('(prefers-reduced-data: reduce)') || !!(navigator.connection && navigator.connection.saveData); }
  // The id itself or a YouTube link to the stream, as in templates/live.js.
  function ytId(v) { v = String(v == null ? '' : v).trim(); if (/^[\w-]{6,40}$/.test(v)) return v; var m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|live\/|embed\/|shorts\/|channel\/)|youtu\.be\/)([\w-]{6,40})/i.exec(v); return m ? m[1] : ''; }
  function isChannel(id) { return /^UC[\w-]{22}$/.test(id || ''); }
  // A web address or a path on this site ("/assets/..."; the one-page preview turns those into "assets/...").
  // Never another kind of link (javascript:, data:, //elsewhere).
  function fileOk(u) { return typeof u === 'string' && /\S/.test(u) && !/^\s*\/\//.test(u) && (/^https?:\/\//i.test(u) || !/^\s*[a-z][a-z0-9+.-]*:/i.test(u)); }
  // The same order as templates/live.js: YouTube, then a stream address, then a video file.
  function modeOf(live) { return !live || !live.on ? 'off' : ytId(live.youtubeId) ? 'yt' : fileOk(live.hlsUrl) ? 'hls' : fileOk(live.src) ? 'src' : 'off'; }
  // What is playing, in one string: the player is only redrawn when this changes.
  function keyOf(live, mode) {
    if (mode === 'off') return 'off';
    if (mode === 'yt') return 'yt|' + ytId(live.youtubeId);
    return mode + '|' + (mode === 'hls' ? live.hlsUrl : live.src) + '|' + (fileOk(live.captions) ? live.captions : '') + '|' + (live.loop !== false);
  }
  function titleOf(live) { return (live && live.title) || t('{name} Live', { name: (window.zspan && window.zspan.brand) || 'zspan' }); }
  function say(words) {
    var box = S && S.announce;
    if (!box) return;
    box.textContent = '';
    clearTimeout(S.sayT);
    S.sayT = setTimeout(function () { box.textContent = words; }, 40);
  }

  // ---------- Time: schedule times are New York clock times, shown in the reader's own zone ----------
  var partsFmt = {};
  function partsIn(zone, t) {
    var o = {};
    partsFmt[zone] = partsFmt[zone] || new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    partsFmt[zone].formatToParts(new Date(t)).forEach(function (p) { if (p.type !== 'literal') o[p.type] = Number(p.value); });
    o.hour = o.hour % 24;
    return o;
  }
  // Minutes the zone's clock is ahead of UTC at moment t (New York: -300 in winter, -240 in summer).
  function offsetIn(zone, t) { var p = partsIn(zone, t); return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000) / 60000; }
  // The moment a New York clock reads `mins` minutes past midnight on the day y-m-d.
  function nyMoment(y, m, d, mins) {
    var wall = Date.UTC(y, m - 1, d, 0, mins), t = wall - offsetIn(NY, wall) * 60000;
    return wall - offsetIn(NY, t) * 60000; // on the night the clocks change, use the offset of the moment itself
  }
  function minsOf(hhmm) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim()); return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : NaN; }
  function shows(live) {
    return (live && Array.isArray(live.schedule) ? live.schedule : [])
      .filter(function (s) { return s && s.show && !isNaN(minsOf(s.time)); })
      .map(function (s) { return { show: String(s.show), about: s.about ? String(s.about) : '', m: minsOf(s.time), time: String(s.time).trim() }; })
      .sort(function (a, b) { return a.m - b.m; });
  }
  // Every show from yesterday to tomorrow as real moments, each ending when the next begins.
  function slots(list, now) {
    if (!list.length) return [];
    var p = partsIn(NY, now), out = [];
    [-1, 0, 1].forEach(function (k) {
      var day = new Date(Date.UTC(p.year, p.month - 1, p.day + k));
      list.forEach(function (s) { out.push({ s: s, at: nyMoment(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), s.m) }); });
    });
    out.sort(function (a, b) { return a.at - b.at; });
    for (var i = 0; i < out.length - 1; i++) out[i].end = out[i + 1].at;
    return out;
  }
  // The show on now, then the rest of the next 24 hours.
  function ahead(list, now) {
    var all = slots(list, now);
    for (var i = 0; i < all.length - 1; i++) if (all[i].at <= now && now < all[i].end) return all.slice(i, i + list.length);
    return [];
  }
  // Today's shows in New York order (for the off air schedule).
  function today(list, now) {
    var p = partsIn(NY, now);
    return list.map(function (s) { return { s: s, at: nyMoment(p.year, p.month, p.day, s.m) }; });
  }
  var timeFmt = null;
  function hm(at) {
    try { timeFmt = timeFmt || new Intl.DateTimeFormat(loc(), { hour: 'numeric', minute: '2-digit' }); return timeFmt.format(new Date(at)); }
    catch (e) { var d = new Date(at); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); }
  }
  function zone(at) {
    try {
      var parts = new Intl.DateTimeFormat(loc(), { timeZoneName: 'short' }).formatToParts(new Date(at));
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
    } catch (e) { /* older browser: no zone name */ }
    return '';
  }
  // "Tomorrow", a weekday, or nothing for today (in the reader's own calendar).
  function dayWord(at, now) {
    var a = new Date(now), b = new Date(at);
    a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0);
    var diff = Math.round((b - a) / 86400000);
    if (!diff) return '';
    if (diff === 1) return t('Tomorrow');
    if (diff === -1) return t('Yesterday');
    try { return b.toLocaleDateString(loc(), { weekday: 'short' }); } catch (e) { return ''; }
  }
  function left(ms) {
    var m = Math.max(1, Math.ceil(ms / 60000)), h = Math.floor(m / 60);
    return h ? (m % 60 ? t('{h} hr {m} min left', { h: h, m: m % 60 }) : t('{h} hr left', { h: h })) : t('{m} min left', { m: m });
  }

  // ---------- On now, Up next, Later ----------
  function drawNow() {
    if (!S) return;
    var live = S.live || {}, now = Date.now(), list = shows(live), up = ahead(list, now), z = zone(now);
    var cur = up[0], next = up[1], later = up[2], forced = String(live.now || '').trim();
    var zoneTail = z ? ' ' + z : '';
    text(q('[data-lv-on-show]'), forced || (cur ? cur.s.show : titleOf(live)));
    var onTime = q('[data-lv-on-time]'), onAbout = q('[data-lv-on-about]'), prog = q('[data-lv-prog]');
    var timed = !!(cur && cur.end); // the slot's times and progress show even when `now` names what is on
    if (timed) text(onTime, t('{from} to {to}', { from: hm(cur.at), to: hm(cur.end) }) + zoneTail);
    show(onTime, !!timed);
    if (!forced && cur && cur.s.about) text(onAbout, cur.s.about);
    show(onAbout, !!(!forced && cur && cur.s.about));
    if (timed && prog) {
      var fill = prog.querySelector('[data-lv-prog-fill]'), frac = Math.max(0, Math.min(1, (now - cur.at) / (cur.end - cur.at)));
      if (fill) fill.style.width = (frac * 100).toFixed(1) + '%';
      text(prog.querySelector('[data-lv-prog-left]'), left(cur.end - now));
    }
    show(prog, !!timed);
    [['next', next], ['later', later]].forEach(function (pair) {
      var key = pair[0], slot = pair[1], name = q('[data-lv-' + key + '-show]'), col = name && name.closest('.lv-now-col');
      show(col, !!slot);
      if (!slot) return;
      var day = dayWord(slot.at, now);
      text(name, slot.s.show);
      text(q('[data-lv-' + key + '-time]'), hm(slot.at) + zoneTail + (day ? ' · ' + day : ''));
      var about = q('[data-lv-' + key + '-about]');
      if (about) { text(about, slot.s.about); show(about, !!slot.s.about); }
    });
  }

  // ---------- The schedule list ----------
  function drawSchedule() {
    if (!S || !S.sched) return;
    var live = S.live || {}, now = Date.now(), list = shows(live), on = S.mode !== 'off', z = zone(now);
    var rows = on ? ahead(list, now) : [];
    if (!rows.length) rows = today(list, now);
    var forced = !!String(live.now || '').trim();
    var tag = forced ? t('Scheduled now') : t('On now');
    var sig = [on, tag].concat(rows.map(function (r) { return r.at + '|' + r.s.show + '|' + r.s.about; })).join('\u0001');
    text(S.tz, z ? t('Times in your time zone ({zone}).', { zone: z }) : t('Times in your time zone.'));
    if (S.schedSig === sig) return; // already showing exactly this
    S.schedSig = sig;
    var box = document.createDocumentFragment();
    rows.forEach(function (r, i) {
      var isNow = on && i === 0 && r.end !== undefined && r.at <= now;
      var li = el('li', 'lv-show' + (isNow ? ' is-now' : ''));
      li.setAttribute('data-time', r.s.time);
      if (isNow) li.setAttribute('aria-current', 'true');
      var time = el('p', 'lv-show-time'), when = el('span', '', hm(r.at));
      when.setAttribute('data-lv-t', '');
      time.appendChild(when);
      var day = isNow ? '' : dayWord(r.at, now);
      if (day) time.appendChild(el('span', 'lv-show-day', day));
      var body = el('p', 'lv-show-body');
      if (isNow) body.appendChild(el('span', 'lv-tag' + (forced ? '' : ' is-live'), tag));
      body.appendChild(el('b', 'lv-show-name', r.s.show));
      if (r.s.about) body.appendChild(el('span', 'lv-show-about', r.s.about));
      li.appendChild(time);
      li.appendChild(body);
      box.appendChild(li);
    });
    S.sched.textContent = '';
    S.sched.appendChild(box);
  }

  // ---------- The player ----------
  function screen() { return S.frame.querySelector('[data-lv-screen]'); }
  function video() { return S && S.media && S.media.tagName === 'VIDEO' ? S.media : null; }
  function fromTemplate(name) {
    var t = S.frame.querySelector('template[data-lv-tpl="' + name + '"]');
    return t && t.content ? t.content.firstElementChild.cloneNode(true) : el('div');
  }
  // Stop whatever is playing and let go of it (no more downloading).
  function letGo() {
    var m = S.media;
    S.media = null;
    clearTimeout(S.noteT);
    if (!m) return;
    if (m.tagName === 'VIDEO') {
      try { m.pause(); } catch (e) { /* already stopped */ }
      if (m._hls) { try { m._hls.destroy(); } catch (e) { /* gone */ } m._hls = null; }
      m.removeAttribute('src');
      try { m.load(); } catch (e) { /* nothing to load */ }
    }
    if (m.parentNode) m.parentNode.removeChild(m);
  }
  function clearScreen() { letGo(); var sc = screen(); sc.textContent = ''; return sc; }

  function message(words, retry) {
    var box = el('div', 'lv-msg');
    box.setAttribute('role', 'status');
    box.appendChild(el('p', 'lv-chip is-on', t('Live')));
    box.appendChild(el('p', 'lv-note', words));
    if (retry) { var b = el('button', 'btn', t('Try again')); b.type = 'button'; b.setAttribute('data-lv-retry', ''); box.appendChild(b); }
    return box;
  }
  function soundButton() {
    var b = el('button', 'lv-sound');
    b.type = 'button';
    b.hidden = true;
    b.setAttribute('data-lv-act', 'unmute');
    b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/></svg>';
    b.appendChild(el('span', '', t('Tap for sound')));
    return b;
  }

  function makeVideo(live, mode, wait) {
    var v = el('video', 'lv-media'), src = mode === 'hls' ? live.hlsUrl : live.src;
    v.setAttribute('playsinline', '');
    v.playsInline = true;
    v.preload = wait ? 'none' : 'auto';
    if (mode === 'src' && live.loop !== false) v.loop = true;
    v.setAttribute('aria-label', titleOf(live) + (live.sample && mode === 'src' ? t(', sample stream') : t(', live stream')));
    if (!wait) { v.muted = true; v.defaultMuted = true; v.setAttribute('muted', ''); } // only muted video may start by itself
    if (fileOk(live.captions)) {
      var tr = el('track');
      tr.kind = 'captions'; tr.srclang = 'en'; tr.label = t('English'); tr.src = live.captions; tr.default = true;
      v.appendChild(tr);
    }
    var hls = mode === 'hls' || /\.m3u8(\?|#|$)/i.test(src);
    if (hls && !v.canPlayType('application/vnd.apple.mpegurl')) {
      if (!(window.Hls && window.Hls.isSupported && window.Hls.isSupported())) return null;
      v._hls = new window.Hls();
      v._hls.loadSource(src);
      v._hls.attachMedia(v);
    } else v.src = src;
    var sync = function () { if (S && S.media === v) { syncBar(); syncSound(); } };
    v.addEventListener('playing', function () {
      if (!S || S.media !== v) return;
      S.started = true;
      var c = screen().querySelector('[data-lv-cover]');
      if (c) c.parentNode.removeChild(c);
      sync();
    });
    ['pause', 'play', 'volumechange', 'ended'].forEach(function (type) { v.addEventListener(type, sync); });
    v.addEventListener('loadedmetadata', captions);
    v.addEventListener('error', function () {
      if (!S || S.media !== v) return;
      var sc = screen();
      letGo();
      sc.textContent = '';
      sc.appendChild(message(t('The stream did not load. We will keep trying every minute, or you can try again now.'), true));
      S.failed = true;
      syncBar();
    });
    return v;
  }

  // Puts the right thing on the screen for this live.json: the off air slate, the YouTube cover, or our own player.
  function draw(live, mode) {
    var sc = clearScreen();
    S.started = false; S.heard = false; S.failed = false; S.resume = false;
    if (mode === 'off') {
      sc.appendChild(fromTemplate('slate'));
      text(sc.querySelector('[data-lv-note]'), live.note || t('We are off air right now. Catch the latest video and live updates.'));
    } else if (mode === 'yt') {
      var c = fromTemplate('cover'), start = c.querySelector('[data-lv-start]');
      if (start) {
        var link = el('a', start.className, start.textContent);
        var yid = ytId(live.youtubeId);
        link.href = isChannel(yid) ? 'https://www.youtube.com/channel/' + yid + '/live' : 'https://www.youtube.com/watch?v=' + yid;
        link.setAttribute('data-lv-start', '');
        start.parentNode.replaceChild(link, start);
      }
      text(c.querySelector('[data-lv-cover-note]'), t('Plays from YouTube'));
      sc.appendChild(c);
    } else {
      var wait = waitForPress(), v = makeVideo(live, mode, wait);
      if (!v) {
        sc.appendChild(message(t('We are live, but this browser cannot play our stream. Try another browser, or open this page on your phone.'), false));
        S.failed = true; // nothing to control: the strip goes
      } else {
        var hold = el('span', 'lv-wait', t('Starting the stream'));
        hold.setAttribute('aria-hidden', 'true');
        sc.appendChild(hold);
        sc.appendChild(v);
        sc.appendChild(soundButton());
        S.media = v;
        captions();
        if (wait) sc.appendChild(fromTemplate('cover'));
        else if (document.hidden) S.resume = true; // a tab opened in the background starts when it is looked at
        else play(true);
      }
    }
    syncBar();
  }

  // A live stream (one with no end) picks up at the live moment, not where it was paused.
  function toLive(v) {
    if (v && v.duration === Infinity && v.seekable && v.seekable.length) {
      var edge = v.seekable.end(v.seekable.length - 1);
      if (edge - v.currentTime > 8) try { v.currentTime = Math.max(0, edge - 3); } catch (e) { /* stay where it is */ }
    }
  }
  // play(true): starting by itself (muted). If the browser says no, show the Watch live button instead.
  function play(auto) {
    var v = video();
    if (!v) return;
    S.want = true;
    var p;
    try { p = v.play(); } catch (e) { p = null; }
    if (!p || !p.then) return;
    p.catch(function (err) {
      if (!S || S.media !== v || !err || err.name !== 'NotAllowedError') return;
      if (!auto && !v.muted) { v.muted = true; S.heard = false; play(true); return; } // sound was refused: play muted, offer sound
      S.want = false;
      if (!screen().querySelector('[data-lv-cover]')) screen().appendChild(fromTemplate('cover'));
      syncBar();
    });
  }
  // The Watch live button: our player starts with sound; YouTube's player loads now (and not before).
  function start() {
    var live = S.live || {};
    if (S.mode === 'yt') {
      var sc = clearScreen(), f = el('iframe', 'lv-media'), yid = ytId(live.youtubeId), id = encodeURIComponent(yid), hold = el('span', 'lv-wait', t('Starting the stream'));
      hold.setAttribute('aria-hidden', 'true');
      sc.appendChild(hold);
      f.src = (isChannel(yid) ? 'https://www.youtube-nocookie.com/embed/live_stream?channel=' + id + '&' : 'https://www.youtube-nocookie.com/embed/' + id + '?') + 'autoplay=1&playsinline=1&rel=0';
      f.title = titleOf(live);
      f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      f.allowFullscreen = true;
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      sc.appendChild(f);
      S.media = f;
      S.started = true;
      try { f.focus(); } catch (e) { /* fine */ }
      return;
    }
    var v = video();
    if (!v) return;
    var c = screen().querySelector('[data-lv-cover]');
    if (c) c.parentNode.removeChild(c);
    v.preload = 'auto';
    v.muted = false;
    S.heard = true;
    play(false);
    focusBar('play');
  }
  function soundOn() {
    var v = video();
    if (!v) return;
    S.heard = true;
    v.muted = false;
    if (!v.volume) v.volume = 1;
    if (v.paused) play(false);
    var sample = !!(S.live && S.live.sample && S.mode === 'src');
    say(sample ? t('Sound on. This sample stream has no sound.') : t('Sound on.'));
    if (sample) note(t('Sound on. This sample stream has no sound.'));
  }
  function note(words) {
    var sc = screen(), old = sc.querySelector('.lv-toast');
    if (old) old.parentNode.removeChild(old);
    var t = el('p', 'lv-toast', words);
    t.setAttribute('aria-hidden', 'true'); // the status line says it to screen readers
    sc.appendChild(t);
    clearTimeout(S.noteT);
    S.noteT = setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 4000);
  }
  function captions() {
    var v = video();
    if (!v || !v.textTracks) return;
    for (var i = 0; i < v.textTracks.length; i++) v.textTracks[i].mode = cc ? 'showing' : 'hidden';
    syncBar();
  }
  function fullOn() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function full() {
    if (fullOn()) { (document.exitFullscreen || document.webkitExitFullscreen || function () {}).call(document); return; }
    var f = S.frame, v = video();
    if (f.requestFullscreen) { var p = f.requestFullscreen(); if (p && p.catch) p.catch(function () {}); }
    else if (f.webkitRequestFullscreen) f.webkitRequestFullscreen();
    else if (v && v.webkitEnterFullscreen) v.webkitEnterFullscreen(); // iPhone: the phone's own full screen player
  }
  function focusBar(act) { var b = S.bar && S.bar.querySelector('[data-lv-act="' + act + '"]'); if (b && !S.bar.hidden) try { b.focus({ preventScroll: true }); } catch (e) { b.focus(); } }

  // The control strip and the sound button say what the player is doing.
  function syncBar() {
    var bar = S && S.bar;
    if (!bar) return;
    var own = S.mode === 'src' || S.mode === 'hls', v = video();
    bar.hidden = !own || S.failed;
    if (bar.hidden) return;
    var playing = !!(v && !v.paused && !v.ended), btn = function (act) { return bar.querySelector('[data-lv-act="' + act + '"]'); };
    bar.classList.toggle('is-paused', !playing);
    var p = btn('play'), s = btn('sound'), c = btn('cc'), f = btn('full');
    if (p) { p.classList.toggle('is-playing', playing); p.setAttribute('aria-label', playing ? t('Pause') : t('Play')); p.title = playing ? t('Pause') : t('Play'); }
    if (s) { s.setAttribute('aria-pressed', String(!!(v && !v.muted))); s.title = v && !v.muted ? t('Sound off') : t('Sound on'); }
    if (c) { c.hidden = !(v && v.textTracks && v.textTracks.length); c.setAttribute('aria-pressed', String(cc)); c.title = cc ? t('Captions off') : t('Captions on'); }
    if (f) { var on = !!fullOn(); f.classList.toggle('is-full', on); f.setAttribute('aria-label', on ? t('Exit full screen') : t('Full screen')); f.title = on ? t('Exit full screen') : t('Full screen'); }
  }
  function syncSound() {
    var v = video(), b = S && screen().querySelector('.lv-sound');
    if (b) b.hidden = !(v && S.started && !v.paused && v.muted && !S.heard);
  }

  // ---------- The words around the player, and the header ----------
  function labels(live, mode) {
    var on = mode !== 'off', sample = !!live.sample && mode === 'src';
    S.page.classList.toggle('is-on', on);
    S.page.classList.toggle('is-off', !on);
    S.page.classList.toggle('is-sample', sample);
    var status = q('[data-lv-status]');
    if (status) text(status.lastElementChild, on ? t('Live') : t('Off air'));
    text(q('[data-lv-title]'), titleOf(live));
    show(q('[data-lv-sample]'), sample);
    show(q('[data-lv-now]'), on);
    // The pill in the header: red and "Watch live" while we are on (its words are in data-on / data-off).
    var pill = document.querySelector('.live-pill');
    if (pill) {
      pill.classList.toggle('is-on', on);
      var word = pill.getAttribute(on ? 'data-on' : 'data-off');
      if (word && pill.lastChild && pill.lastChild.nodeType === 3 && pill.lastChild.nodeValue !== word) pill.lastChild.nodeValue = word;
    }
    var tab = document.querySelector('.tabbar-live');
    if (tab) tab.classList.toggle('is-on', on);
  }

  // ---------- Keeping in step with live.json ----------
  function apply(live, first) {
    if (!S || !live || typeof live !== 'object') return;
    var mode = modeOf(live), key = keyOf(live, mode), was = S.mode;
    S.live = live;
    if (first) {
      S.mode = mode; S.key = key;
      if (mode !== 'off') draw(live, mode); // off air: the slate the page came with stays
    } else if (key !== S.key) {
      var held = S.frame.contains(document.activeElement);
      S.mode = mode; S.key = key;
      draw(live, mode);
      if (held) { var to = S.frame.querySelector('.lv-start, .lv-slate a, .lv-ctl, iframe'); if (to) try { to.focus({ preventScroll: true }); } catch (e) { to.focus(); } }
      if ((was === 'off') !== (mode === 'off')) say(mode === 'off' ? t('The live stream has ended.') : t('{title} is on air now.', { title: titleOf(live) }));
    } else if (mode === 'off') {
      text(screen().querySelector('[data-lv-note]'), live.note || t('We are off air right now. Catch the latest video and live updates.'));
    } else if (S.failed && !document.hidden) {
      draw(live, mode); // the stream did not load last time: try again (each minute) until it does
    }
    labels(live, mode);
    drawNow();
    drawSchedule();
  }
  function check() {
    if (!S || S.busy || !window.fetch) return;
    var mine = S;
    mine.busy = true;
    fetch((window.zspan && window.zspan.data ? window.zspan.data(DATA) : DATA) + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (live) { if (live && S === mine) apply(live, false); })
      .catch(function () { /* offline or a bad file: keep what is on the page */ })
      .then(function () { mine.busy = false; });
  }
  function tick() {
    if (!S) return;
    S.ticks++;
    drawNow();
    drawSchedule();
    if (S.ticks % 2 === 0) check();
  }
  function clockOn() { if (S && !S.timer) S.timer = setInterval(tick, EVERY); }
  function clockOff() { if (S && S.timer) { clearInterval(S.timer); S.timer = null; } }

  // ---------- Presses inside the frame (one listener per page) ----------
  function onClick(e) {
    if (!S) return;
    var b = e.target.closest && e.target.closest('[data-lv-act], [data-lv-start], [data-lv-retry]');
    if (!b || !S.frame.contains(b)) return;
    if (b.hasAttribute('data-lv-start')) {
      if (b.tagName === 'A' && (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return; // a new tab: YouTube opens there
      e.preventDefault(); start(); return;
    }
    if (b.hasAttribute('data-lv-retry')) { var heard = S.heard; draw(S.live, S.mode); if (heard || waitForPress()) start(); return; } // as it was: with sound if it had sound
    var v = video(), act = b.getAttribute('data-lv-act');
    if (act === 'unmute') { soundOn(); focusBar('sound'); }
    else if (act === 'sound') { if (!v) return; if (v.muted) soundOn(); else { v.muted = true; say(t('Sound off.')); } }
    else if (act === 'play') {
      if (!v) return;
      if (v.paused || v.ended) { if (!S.started && screen().querySelector('[data-lv-cover]')) start(); else { toLive(v); play(false); } }
      else { S.want = false; v.pause(); }
    } else if (act === 'cc') { cc = !cc; captions(); say(cc ? t('Captions on.') : t('Captions off.')); }
    else if (act === 'full') full();
  }

  // ---------- Starting and stopping with the page ----------
  function stop() {
    if (!S) return;
    clockOff();
    if (fullOn() && S.frame.contains(fullOn())) try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) { /* fine */ }
    letGo();
    clearTimeout(S.sayT);
    S.frame.removeEventListener('click', onClick);
    S = null;
  }
  function init() {
    var frame = document.querySelector('[data-lv-frame]');
    if (S && S.frame === frame) return; // already running on this page: never bind twice
    stop(); // the live page has gone (or a new one replaced it): stop the old stream and timer first
    if (!frame) return;
    var live;
    try { live = JSON.parse(frame.getAttribute('data-live') || '{}'); } catch (e) { live = {}; }
    var page = frame.closest('[data-lv-page]') || document.body;
    S = {
      frame: frame, page: page, bar: frame.querySelector('[data-lv-bar]'), sched: page.querySelector('[data-lv-sched]'),
      tz: page.querySelector('[data-lv-tz]'), announce: page.querySelector('[data-lv-announce]'),
      live: live, mode: null, key: null, media: null, timer: null, ticks: 0,
    };
    frame.addEventListener('click', onClick);
    apply(live, true);
    if (!document.hidden) { clockOn(); check(); }
  }

  document.addEventListener('visibilitychange', function () {
    if (!S) return;
    var v = video();
    if (document.hidden) {
      clockOff();
      if (v && !v.paused && v.muted) { S.resume = true; v.pause(); } // nobody is watching or listening
      return;
    }
    clockOn();
    drawNow();
    drawSchedule();
    check();
    if (S.resume && v) {
      S.resume = false;
      toLive(v);
      play(true);
    }
  });
  // Back to the page from the browser's back button (kept in memory): pick up again.
  window.addEventListener('pageshow', function (e) { if (e.persisted && S && !document.hidden) { check(); var v = video(); if (v && v.paused && S.want) play(true); } });
  document.addEventListener('fullscreenchange', function () { if (S) syncBar(); });
  document.addEventListener('webkitfullscreenchange', function () { if (S) syncBar(); });

  window.zspanLive = { init: init, stop: stop, state: function () { return S; } };
  if (window.zspan && window.zspan.onPage) window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
