// Live page: re-reads /data/live.json every minute, swaps the off-air slate for the player (or back)
// without a reload, and marks which show is on now (schedule times are New York time).
(function () {
  var frame = document.querySelector('[data-lv-frame]');
  if (!frame) return;
  var statusEl = document.querySelector('[data-lv-status]'), titleEl = document.querySelector('[data-lv-title]');
  var sched = document.querySelector('[data-lv-sched]'), railH = document.getElementById('lv-sched-h'), announce = document.querySelector('[data-lv-announce]');
  var hlsObj = null;
  // People who ask their device for less motion press play themselves (with sound); everyone else gets it playing, muted.
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function ytOk(id) { return /^[\w-]{6,40}$/.test(id || ''); }
  function modeOf(live) { return !live || !live.on ? 'off' : ytOk(live.youtubeId) ? 'yt' : live.hlsUrl ? 'hls' : 'off'; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function slate(chip, note) {
    var s = el('div', 'lv-slate');
    s.appendChild(el('p', 'lv-chip', chip));
    var w = el('p', 'lv-word'); w.setAttribute('aria-hidden', 'true');
    w.appendChild(document.createTextNode('zspan')); w.appendChild(el('b', '', '.')); w.appendChild(el('span', '', 'live'));
    s.appendChild(w);
    s.appendChild(el('p', 'lv-note', note));
    var a = el('p', 'lv-actions');
    var v = el('a', 'btn lv-btn', frame.getAttribute('data-latest-label') || 'Watch video'); v.href = frame.getAttribute('data-latest') || '/video/';
    var u = el('a', 'btn lv-btn-ghost', 'Live updates'); u.href = '#lv-updates';
    a.appendChild(v); a.appendChild(u); s.appendChild(a);
    return s;
  }

  function canHls(v) { return !!v.canPlayType('application/vnd.apple.mpegurl'); }
  function hlsLib() { return window.Hls && window.Hls.isSupported && window.Hls.isSupported(); }

  // Draws what the frame should show for this live.json.
  function show(live, mode) {
    if (hlsObj) { try { hlsObj.destroy(); } catch (e) {} hlsObj = null; }
    var title = (live && live.title) || 'zspan Live';
    frame.textContent = '';
    if (mode === 'yt') {
      var f = el('iframe', 'lv-media');
      f.src = (/^UC[\w-]{22}$/.test(live.youtubeId) ? 'https://www.youtube-nocookie.com/embed/live_stream?channel=' + live.youtubeId + '&' : 'https://www.youtube-nocookie.com/embed/' + live.youtubeId + '?') + (calm ? '' : 'autoplay=1&mute=1&') + 'playsinline=1&rel=0';
      f.title = title; f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true; f.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.appendChild(f);
    } else if (mode === 'hls') {
      var v = el('video', 'lv-media');
      v.controls = true; v.muted = !calm; v.autoplay = !calm; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('aria-label', title);
      if (canHls(v)) { v.src = live.hlsUrl; frame.appendChild(v); }
      else if (hlsLib()) { hlsObj = new window.Hls(); hlsObj.loadSource(live.hlsUrl); hlsObj.attachMedia(v); frame.appendChild(v); }
      else frame.appendChild(slate('Live now', 'We are live, but this browser can\'t play the stream yet. It is an HLS stream: Safari and some newer browsers play it as it is; others need the HLS player library (hls.js) added to the site.'));
    } else {
      frame.appendChild(slate('Off air', (live && live.note) || 'We are off air right now. Catch the latest video and live updates.'));
    }
    frame.setAttribute('data-mode', mode);
  }

  // The words around the player: the Live / Off air chip, the title, the schedule heading, the pill in the header.
  function labels(live, mode) {
    var on = mode !== 'off';
    if (statusEl) { statusEl.classList.toggle('is-on', on); statusEl.lastElementChild.textContent = on ? 'Live' : 'Off air'; }
    if (titleEl && live && live.title) titleEl.textContent = live.title;
    if (railH) railH.textContent = on ? 'On now and up next' : 'The schedule';
    // The pill's dot pulses while we are on. Its words change too if the header says what they are (data-on / data-off).
    var pill = document.querySelector('.live-pill');
    if (pill) {
      pill.classList.toggle('is-on', on);
      var word = pill.getAttribute(on ? 'data-on' : 'data-off');
      if (word && pill.lastChild && pill.lastChild.nodeType === 3) pill.lastChild.nodeValue = word;
    }
  }

  // --- Schedule ---
  function mins(hhmm) { var m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; }
  function clock(hhmm) { var t = mins(hhmm); if (isNaN(t)) return hhmm || ''; var h = Math.floor(t / 60); return (h % 12 || 12) + ':' + String(t % 60).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); }
  function nyNow() {
    try {
      var p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()), h = 0, m = 0;
      p.forEach(function (x) { if (x.type === 'hour') h = Number(x.value) % 24; if (x.type === 'minute') m = Number(x.value); });
      return h * 60 + m;
    } catch (e) { return NaN; }
  }
  function drawSchedule(list) {
    if (!sched || !list) return;
    sched.textContent = '';
    list.forEach(function (s) {
      if (!s || !s.time || !s.show) return;
      var li = el('li', 'lv-show'); li.setAttribute('data-time', s.time);
      li.appendChild(el('span', 'lv-show-time', clock(s.time)));
      var b = el('span', 'lv-show-body'); b.appendChild(el('b', 'lv-show-name', s.show));
      if (s.about) b.appendChild(el('span', 'lv-show-about', s.about));
      li.appendChild(b); sched.appendChild(li);
    });
  }
  function markNow() {
    if (!sched) return;
    var rows = [].slice.call(sched.children), now = nyNow(), on = frame.getAttribute('data-mode') !== 'off';
    rows.forEach(function (li) { li.classList.remove('is-now', 'is-next'); li.removeAttribute('aria-current'); var t = li.querySelector('.lv-tag'); if (t) t.remove(); });
    if (isNaN(now) || !rows.length) return;
    var sorted = rows.filter(function (li) { return !isNaN(mins(li.getAttribute('data-time'))); }).sort(function (a, b) { return mins(a.getAttribute('data-time')) - mins(b.getAttribute('data-time')); });
    if (!sorted.length) return;
    var i = -1;
    sorted.forEach(function (li, k) { if (mins(li.getAttribute('data-time')) <= now) i = k; });
    var cur = sorted[i < 0 ? sorted.length - 1 : i]; // before the first show: last night's is still on
    var next = sorted[(i + 1) % sorted.length];
    var tag = function (li, cls, text) { li.classList.add(cls); li.querySelector('.lv-show-body').insertBefore(el('span', 'lv-tag', text), li.querySelector('.lv-show-body').firstChild); };
    tag(cur, 'is-now', on ? 'On now' : 'Scheduled now'); cur.setAttribute('aria-current', 'true');
    if (next !== cur) tag(next, 'is-next', 'Up next');
  }

  // --- Keep in step with live.json ---
  var schedKey = null;
  function apply(live, first) {
    var mode = modeOf(live), key = mode === 'off' ? 'off' : mode + '|' + (mode === 'yt' ? live.youtubeId : live.hlsUrl);
    // The built page may hold a player to redo: an HLS <video> this browser can't play, or one that would start by itself for someone who asked for less motion.
    var redo = first && mode !== 'off' && (calm || (mode === 'hls' && !canHls(document.createElement('video'))));
    if (key !== frame.getAttribute('data-key') || redo) {
      var was = frame.getAttribute('data-mode'), held = frame.contains(document.activeElement);
      show(live, mode);
      frame.setAttribute('data-key', key);
      if (held) { var to = frame.querySelector('iframe, video, a'); if (to) to.focus(); } // keep the keyboard's place when the slate and player swap
      if (!first && announce && (was === 'off') !== (mode === 'off')) announce.textContent = mode === 'off' ? 'The live stream has ended.' : ((live.title || 'zspan Live') + ' is on air now.');
    } else if (mode === 'off') {
      var note = frame.querySelector('.lv-note'); if (note && live.note && note.textContent !== live.note) note.textContent = live.note;
    }
    labels(live, mode);
    if (live.schedule) { // redraw the schedule only when it has changed since the page was built
      var sk = JSON.stringify(live.schedule);
      if (schedKey !== null && sk !== schedKey) drawSchedule(live.schedule);
      schedKey = sk;
    }
    markNow();
  }
  function check() {
    fetch('/data/live.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (live) { if (live) apply(live, false); }).catch(function () {});
  }

  // Start from what the page was built with (this also swaps an HLS <video> this browser can't play for a clear message).
  try { apply(JSON.parse(frame.getAttribute('data-live')), true); } catch (e) { markNow(); }
  check();
  setInterval(check, 60000);
  setInterval(markNow, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
})();
