// The Shorts viewer: vertical videos one at a time, full screen on a phone and a phone-shaped stage on a computer.
// It opens when a short is pressed (a card <a data-short="{...}"> in a list marked data-shorts, or the player on a
// short's own page, inside data-open-shorts), plays that short, then moves on to the next one by itself.
// Swipe or scroll up and down, the arrow keys, or the previous and next buttons. Tap the video to pause.
// Sound on or off and captions on or off are remembered. Each short has its title, Open video page and Copy link.
// Close with the button, Esc or (on the real site) the phone's Back. Built the first time it is needed.
// Without JavaScript the cards are plain links to each video's page. The look is in css/30-video.css (sv-).
(function () {
  if (window.zspanShorts) return; // loaded twice on a page: once is enough
  var calm = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var KEY_MUTE = 'zspan.shorts.muted', KEY_CC = 'zspan.shorts.captions';
  var muted = remember(KEY_MUTE) === '1';
  var ccOn = remember(KEY_CC) !== '0';

  var sv = null, track = null, count = null, muteBtn = null, ccBtn = null, prevBtn = null, nextBtn = null, live = null;
  var list = [], items = [], cur = -1, opener = null, hist = false, skipPop = 0, blocked = [];
  var video = null, frame = null, text = null, hls = null, waitT = 0, settleT = 0, raf = 0;

  function remember(key, value) {
    try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { /* private mode */ }
    return null;
  }
  function P() { return window.zspanPlayer || null; }
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s, v) { var z = window.zspan || {}; return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function brand() { return (window.zspan && window.zspan.brand) || 'zspan'; }
  function read(el, attr) { try { return JSON.parse(el.getAttribute(attr)); } catch (e) { return null; } }
  function make(tag, cls, words) { var n = document.createElement(tag); if (cls) n.className = cls; if (words != null) n.textContent = words; return n; }
  function playable(v) { return !!(v && (v.src || v.yt || v.vimeo || v.embed)); }
  function canHls() { return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl'); }
  function hlsLib() { return !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported()); }
  function isOpen() { return !!(sv && !sv.hidden); }
  var ICON = {
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    up: '<path d="m6 15 6-6 6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    on: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    off: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  };
  function icon(name) { return '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' + ICON[name] + '</svg>'; }
  function button(cls, label, inner) { var b = make('button', 'sv-btn ' + cls); b.type = 'button'; b.setAttribute('aria-label', label); b.innerHTML = inner; return b; }

  // ---- The viewer: built once, then reused ----
  function build() {
    sv = make('div', 'sv'); sv.hidden = true;
    sv.setAttribute('role', 'dialog'); sv.setAttribute('aria-modal', 'true'); sv.setAttribute('aria-label', t('Shorts'));
    var word = make('p', 'sv-word', brand()); word.appendChild(make('b', '', '.')); word.setAttribute('aria-hidden', 'true');
    var shell = make('div', 'sv-shell');
    var stage = make('div', 'sv-stage');
    track = make('div', 'sv-track');
    var top = make('div', 'sv-top');
    count = make('span', 'sv-count'); count.setAttribute('aria-hidden', 'true');
    ccBtn = button('sv-cc-btn', t('Captions'), '<span aria-hidden="true">CC</span>');
    muteBtn = button('sv-mute', t('Mute'), icon('on'));
    var close = button('sv-close', t('Close shorts'), icon('close'));
    top.appendChild(count); top.appendChild(ccBtn); top.appendChild(muteBtn); top.appendChild(close);
    stage.appendChild(track); stage.appendChild(top);
    var nav = make('div', 'sv-nav');
    prevBtn = button('sv-prev', t('Previous short'), icon('up'));
    nextBtn = button('sv-next', t('Next short'), icon('down'));
    nav.appendChild(prevBtn); nav.appendChild(nextBtn);
    shell.appendChild(stage); shell.appendChild(nav);
    live = make('div', 'vp-sr'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
    sv.appendChild(word); sv.appendChild(shell); sv.appendChild(live);
    document.body.appendChild(sv);

    video = make('video', 'sv-media');
    video.playsInline = true; video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto'; video.disablePictureInPicture = true; video.setAttribute('disableremoteplayback', '');
    // The video's events only count for the short it is in now (a pause from leaving the last one comes in late).
    var mine = function () { var it = video._item; return it && it === items[cur] ? it : null; };
    video.addEventListener('play', function () { var it = mine(); if (it) it.classList.remove('is-paused', 'is-end'); label(); });
    video.addEventListener('playing', function () { var it = mine(); if (it) { it.classList.add('is-ready'); it.classList.remove('is-paused'); } unwait(); label(); tick(); });
    video.addEventListener('pause', function () { var it = mine(); if (it && !video.ended) it.classList.add('is-paused'); label(); });
    video.addEventListener('waiting', function () { clearTimeout(waitT); waitT = setTimeout(function () { var it = mine(); if (it && !video.paused) it.classList.add('is-wait'); }, 300); });
    video.addEventListener('canplay', unwait);
    video.addEventListener('ended', function () {
      if (cur < list.length - 1) go(cur + 1);
      else { var it = mine(); if (it) it.classList.add('is-paused', 'is-end'); label(); }
    });
    video.addEventListener('error', function () {
      if (!isOpen() || !video.getAttribute('src') || !mine()) return;
      note(mine(), t('This short could not be loaded. Check your connection and try again.'), true);
    });

    track.addEventListener('scroll', settleSoon, { passive: true });
    track.addEventListener('wheel', wheel, { passive: false });
    if ('onscrollend' in window) track.addEventListener('scrollend', settle);
    sv.addEventListener('click', press);
    window.addEventListener('resize', function () { if (isOpen() && cur >= 0) track.scrollTop = cur * track.clientHeight; });
  }

  // One short in the track: its picture (the video slides in over it), the tap-to-pause area, captions, the words.
  function itemFor(v, i) {
    var it = make('div', 'sv-item');
    it.setAttribute('data-i', String(i));
    it.setAttribute('inert', '');
    var view = make('div', 'sv-view');
    if (v.poster) { var img = make('img', 'sv-pic'); img.src = v.poster; img.alt = ''; img.loading = i ? 'lazy' : 'eager'; img.decoding = 'async'; view.appendChild(img); }
    else { var ph = make('span', 'sv-pic sv-blank'); var w = make('span', 'vp-word', brand()); w.appendChild(make('b', '', '.')); ph.appendChild(w); ph.setAttribute('aria-hidden', 'true'); view.appendChild(ph); }
    if (playable(v)) {
      var tap = make('button', 'sv-tap'); tap.type = 'button'; tap.setAttribute('aria-label', t('Pause'));
      view.appendChild(tap);
      view.appendChild(make('span', 'sv-glyph')).setAttribute('aria-hidden', 'true');
      view.appendChild(make('span', 'sv-wait')).setAttribute('aria-hidden', 'true');
    } else view.appendChild(make('span', 'sv-soon', t('Video coming soon')));
    it.appendChild(view);

    var info = make('div', 'sv-info');
    var cc = make('div', 'sv-cc'); cc.setAttribute('aria-hidden', 'true'); cc.appendChild(make('span'));
    info.appendChild(cc);
    var kick = make('p', 'sv-kick');
    if (v.sec) kick.appendChild(make('b', '', v.sec));
    if (v.strand) kick.appendChild(make('span', '', v.strand));
    if (v.len) kick.appendChild(make('span', '', v.len));
    if (kick.childNodes.length) info.appendChild(kick);
    var h = make('h2', 'sv-title', v.title); h.id = 'sv-t-' + i;
    if (v.en) h.setAttribute('lang', 'en');
    info.appendChild(h);
    var links = make('p', 'sv-links');
    if (v.url) { var open = make('a', 'btn sv-open', t('Open video page')); open.href = v.url; links.appendChild(open); }
    if (v.url || v.share) {
      var copy = make('button', 'btn btn-ghost sv-copy'); copy.type = 'button';
      copy.setAttribute('data-copy', v.share || v.url); copy.setAttribute('data-copy-path', v.url || '');
      copy.appendChild(make('span', '', t('Copy link')));
      links.appendChild(copy);
    }
    info.appendChild(links);
    it.appendChild(info);
    var bar = make('div', 'sv-bar'); bar.setAttribute('aria-hidden', 'true'); bar.appendChild(make('i'));
    it.appendChild(bar);
    it.setAttribute('role', 'group');
    it.setAttribute('aria-labelledby', h.id);
    return it;
  }

  // ---- Opening and closing ----
  function open(shorts, at, from) {
    if (!shorts || !shorts.length) return false;
    if (!sv) build();
    var again = isOpen();
    if (again) stopAll(); else opener = from || document.activeElement;
    list = shorts; cur = -1;
    track.textContent = '';
    items = list.map(itemFor);
    items.forEach(function (it) { track.appendChild(it); });
    if (!again) {
      // Everything else on the page plays no more and sits behind the viewer, out of reach of the keyboard.
      if (P() && P().pauseAll) P().pauseAll();
      [].forEach.call(document.querySelectorAll('video, audio'), function (m) { if (m !== video) { try { m.pause(); } catch (e) {} } });
      blocked = [].filter.call(document.body.children, function (el) { return el !== sv && el.tagName !== 'SCRIPT' && !el.hasAttribute('inert'); });
      blocked.forEach(function (el) { el.setAttribute('inert', ''); });
      document.documentElement.classList.add('sv-locked');
      sv.hidden = false;
      sv.classList.add('is-open');
      document.addEventListener('keydown', keys, true);
      // The phone's Back closes the viewer instead of leaving the page (not in the click-around preview, whose
      // address belongs to its own page switcher).
      if (!window.ZSPAN_ROUTES && window.history && history.pushState) { try { history.pushState({ zspanShorts: 1 }, ''); hist = true; } catch (e) { hist = false; } }
    }
    muteUi(); ccUi();
    track.scrollTop = at * track.clientHeight;
    activate(at, true);
    return true;
  }
  function close(how) {
    if (!isOpen()) return;
    stopAll();
    sv.hidden = true;
    sv.classList.remove('is-open');
    document.removeEventListener('keydown', keys, true);
    document.documentElement.classList.remove('sv-locked');
    blocked.forEach(function (el) { el.removeAttribute('inert'); });
    blocked = [];
    track.textContent = ''; items = []; list = []; cur = -1;
    if (how !== 'back' && hist) { hist = false; skipPop++; try { history.back(); } catch (e) { skipPop--; } }
    hist = false;
    if (how !== 'away' && opener && document.documentElement.contains(opener)) { try { opener.focus({ preventScroll: true }); } catch (e) {} }
    opener = null;
  }
  // Our own history.back() (after closing with the button or Esc) is not a reader pressing Back.
  window.addEventListener('popstate', function () { if (skipPop) { skipPop--; return; } if (isOpen() && hist) { hist = false; close('back'); } });
  window.addEventListener('pagehide', function () { if (isOpen()) stopAll(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && isOpen() && video && !video.paused) video.pause(); });

  // ---- Moving between shorts ----
  function go(i) {
    if (!isOpen()) return;
    i = Math.max(0, Math.min(list.length - 1, i));
    if (i === cur) return;
    track.scrollTo({ top: i * track.clientHeight, behavior: calm ? 'auto' : 'smooth' });
    // The scroll settling (settle) makes it the current one; this is the fallback if no scroll event comes.
    clearTimeout(settleT); settleT = setTimeout(settle, calm ? 60 : 700);
  }
  function settleSoon() { clearTimeout(settleT); settleT = setTimeout(settle, 140); }
  // A mouse wheel or trackpad moves exactly one short per push (a short wheel turn would otherwise snap back,
  // and a trackpad's coasting would skip several). The page behind never scrolls.
  var wheelSum = 0, wheelLock = 0, wheelT = 0;
  function wheel(e) {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // pinch to zoom, or sideways
    e.preventDefault();
    var now = Date.now();
    clearTimeout(wheelT); wheelT = setTimeout(function () { wheelSum = 0; }, 220);
    if (now < wheelLock) { wheelLock = Math.max(wheelLock, now + 260); return; } // still coasting from the last push: wait for it to stop
    wheelSum += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
    if (Math.abs(wheelSum) >= 50) { go(cur + (wheelSum > 0 ? 1 : -1)); wheelSum = 0; wheelLock = now + 650; }
  }
  function settle() {
    clearTimeout(settleT);
    if (!isOpen() || !track.clientHeight) return;
    var i = Math.round(track.scrollTop / track.clientHeight);
    if (i !== cur) activate(i);
  }
  function activate(i, first) {
    i = Math.max(0, Math.min(list.length - 1, i));
    var old = items[cur], it = items[i], v = list[i];
    if (!it || (i === cur && !first)) return;
    var hadFocus = !first && old && old.contains(document.activeElement);
    if (old) quiet(old);
    cur = i;
    it.removeAttribute('inert');
    it.classList.add('is-on');
    if (first || hadFocus || !sv.contains(document.activeElement)) focusIn(it);
    if (old && old !== it) { old.setAttribute('inert', ''); old.classList.remove('is-on'); }
    // A short from YouTube or another player has its own sound and caption buttons.
    sv.classList.toggle('on-frame', !v.src && !!(v.yt || v.vimeo || v.embed));
    count.textContent = (i + 1) + ' / ' + list.length;
    prevBtn.setAttribute('aria-disabled', String(i === 0));
    nextBtn.setAttribute('aria-disabled', String(i === list.length - 1));
    say((first ? '' : t('Short {i} of {n}: ', { i: i + 1, n: list.length })) + v.title);
    play(it, v);
  }
  function focusIn(it) {
    var target = it.querySelector('.sv-tap') || it.querySelector('.sv-open') || sv.querySelector('.sv-close');
    if (target) { try { target.focus({ preventScroll: true }); } catch (e) {} }
  }

  // ---- Playing ----
  function play(it, v) {
    var view = it.querySelector('.sv-view');
    if (v.src) {
      if (v.hls && !canHls() && !hlsLib()) { note(it, t("This short can't play in this browser. Open the video page to watch it.")); return; }
      view.insertBefore(video, view.querySelector('.sv-tap'));
      video._item = it;
      if (v.poster) video.poster = v.poster; else video.removeAttribute('poster');
      video.muted = muted;
      [].forEach.call(video.querySelectorAll('track'), function (t) { t.parentNode.removeChild(t); });
      text = null;
      if (v.cc) {
        var tr = make('track'); tr.kind = 'captions'; tr.srclang = 'en'; tr.label = t('English'); tr.src = v.cc;
        video.appendChild(tr);
        text = tr.track;
        if (text) { text.mode = 'hidden'; text.oncuechange = cue; } // loaded, but drawn by us above the title
      }
      if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
      if (v.hls && !canHls()) { hls = new window.Hls(); hls.loadSource(v.src); hls.attachMedia(video); }
      else video.src = v.src;
      try { video.currentTime = 0; } catch (e) {}
      start(true);
    } else if (v.yt || v.vimeo || v.embed) {
      frame = make('iframe', 'sv-media sv-frame');
      frame.src = v.yt ? 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(v.yt) + '?autoplay=1&playsinline=1&rel=0'
        : v.vimeo ? 'https://player.vimeo.com/video/' + encodeURIComponent(v.vimeo) + '?autoplay=1&dnt=1' + (v.vh ? '&h=' + encodeURIComponent(v.vh) : '') : v.embed;
      frame.title = v.title;
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      view.appendChild(frame);
      it.classList.add('is-frame');
    }
  }
  // Start the video. Sound is on unless it was turned off; if the browser will only play it silently, it plays silently.
  function start(fresh) {
    var it = items[cur];
    if (!it || !video.getAttribute('src') && !hls) return;
    if (fresh) it.classList.remove('is-end');
    var p = video.play();
    if (p && p.catch) p.catch(function (err) {
      if (err && err.name === 'NotAllowedError' && !video.muted) {
        video.muted = true; muteUi(true);
        var again = video.play(); if (again && again.catch) again.catch(function () { if (items[cur] === it) it.classList.add('is-paused'); label(); });
      } else if (err && err.name !== 'AbortError' && items[cur] === it) { it.classList.add('is-paused'); label(); }
    });
  }
  function toggle() {
    var it = items[cur], v = list[cur];
    if (!it || !v || !v.src) return;
    if (video.paused || video.ended) { if (video.ended) { try { video.currentTime = 0; } catch (e) {} } start(true); }
    else video.pause();
  }
  function label() {
    var it = items[cur], tap = it && it.querySelector('.sv-tap');
    if (tap) tap.setAttribute('aria-label', video.paused ? (it.classList.contains('is-end') ? t('Play again') : t('Play')) : t('Pause'));
  }
  function unwait() { clearTimeout(waitT); var it = items[cur]; if (it) it.classList.remove('is-wait'); }
  // The thin bar at the foot shows how far in the short is.
  function tick() {
    cancelAnimationFrame(raf);
    var it = items[cur], bar = it && it.querySelector('.sv-bar i');
    if (!bar || !isOpen()) return;
    var d = video.duration;
    bar.style.transform = 'scaleX(' + (d ? Math.min(1, video.currentTime / d) : 0) + ')';
    if (!video.paused && !video.ended) raf = requestAnimationFrame(tick);
  }
  function cue() {
    var it = items[cur], box = it && it.querySelector('.sv-cc span');
    if (!box) return;
    var words = '';
    if (ccOn && text && text.activeCues) words = [].map.call(text.activeCues, function (c) { return c.text || ''; }).join('\n').replace(/<[^>]*>/g, '');
    box.textContent = words;
  }
  // Stop whatever the short was doing.
  function quiet(it) {
    cancelAnimationFrame(raf); clearTimeout(waitT);
    if (video && video.parentNode === it.querySelector('.sv-view')) {
      video._item = null;
      try { video.pause(); } catch (e) {}
      video.parentNode.removeChild(video);
    }
    if (frame && it.contains(frame)) { frame.parentNode.removeChild(frame); frame = null; }
    var msg = it.querySelector('.sv-msg'); if (msg) msg.parentNode.removeChild(msg);
    it.classList.remove('is-ready', 'is-paused', 'is-wait', 'is-frame', 'is-end');
    var cc = it.querySelector('.sv-cc span'); if (cc) cc.textContent = '';
    var bar = it.querySelector('.sv-bar i'); if (bar) bar.style.transform = '';
  }
  function stopAll() {
    items.forEach(quiet);
    if (video) {
      try { video.pause(); } catch (e) {}
      if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
      [].forEach.call(video.querySelectorAll('track'), function (t) { t.parentNode.removeChild(t); });
      video._item = null;
      video.removeAttribute('src'); video.removeAttribute('poster');
      try { video.load(); } catch (e) {}
      if (video.parentNode) video.parentNode.removeChild(video);
    }
    text = null;
  }
  function note(it, words, retry) {
    var old = it.querySelector('.sv-msg'); if (old) old.parentNode.removeChild(old);
    var box = make('div', 'sv-msg'); box.setAttribute('role', 'status');
    box.appendChild(make('p', '', words));
    if (retry) { var b = make('button', 'btn', t('Try again')); b.type = 'button'; b.setAttribute('data-sv-retry', ''); box.appendChild(b); }
    it.querySelector('.sv-view').appendChild(box);
  }

  // ---- Sound and captions ----
  function muteUi(forced) {
    var off = forced || muted;
    muteBtn.innerHTML = icon(off ? 'off' : 'on');
    muteBtn.setAttribute('aria-pressed', String(off));
    muteBtn.setAttribute('aria-label', t('Mute'));
  }
  function ccUi() {
    ccBtn.setAttribute('aria-pressed', String(ccOn));
    cue();
  }
  function setMuted(on) {
    muted = on; remember(KEY_MUTE, on ? '1' : '0');
    if (video) { video.muted = on; if (!on && video.paused && isOpen() && video.getAttribute('src')) start(); }
    muteUi();
  }
  function say(words) { if (!live) return; live.textContent = ''; setTimeout(function () { live.textContent = words; }, 40); }

  // ---- Presses inside the viewer ----
  function press(e) {
    var t = e.target, x;
    if (!t.closest) return;
    if (t === sv || t.classList.contains('sv-shell')) { close(); return; } // the space around the stage on a computer
    if (t.closest('.sv-tap')) { toggle(); return; }
    if (t.closest('.sv-close')) { close(); return; }
    if ((x = t.closest('.sv-prev, .sv-next'))) { if (x.getAttribute('aria-disabled') !== 'true') go(cur + (x.classList.contains('sv-next') ? 1 : -1)); return; }
    if (t.closest('.sv-mute')) { setMuted(muteBtn.getAttribute('aria-pressed') !== 'true'); return; }
    if (t.closest('.sv-cc-btn')) { ccOn = !ccOn; remember(KEY_CC, ccOn ? '1' : '0'); ccUi(); return; }
    if (t.closest('[data-sv-retry]')) { var it = items[cur]; if (it) { quiet(it); play(it, list[cur]); } return; }
    if ((x = t.closest('a.sv-open'))) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab: the viewer stays open
      if (hist) {
        // Take the viewer's step out of the history first, so Back from the video page comes straight back here.
        e.preventDefault();
        var href = x.href, done = false;
        var go2 = function () { if (done) return; done = true; window.removeEventListener('popstate', go2); location.assign(href); };
        hist = false; skipPop++;
        window.addEventListener('popstate', go2);
        close('away');
        try { history.back(); } catch (err) { go2(); }
        setTimeout(go2, 600);
      } else close('away'); // the link then does its usual thing (the preview's page switcher picks it up)
    }
  }

  // ---- Keys while the viewer is open ----
  function focusables() {
    return [].filter.call(sv.querySelectorAll('a[href], button, [tabindex]:not([tabindex="-1"])'), function (el) {
      return !el.closest('[inert]') && !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    });
  }
  function keys(e) {
    if (!isOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key, onControl = e.target && e.target.closest && e.target.closest('a, button, input, textarea, select');
    if (k === 'Escape') { e.preventDefault(); close(); return; }
    if (k === 'Tab') { // keep the keyboard inside the viewer
      var f = focusables();
      if (!f.length) { e.preventDefault(); return; }
      var at = f.indexOf(document.activeElement);
      if (e.shiftKey && (at <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (at === -1 || at === f.length - 1)) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if (k === 'ArrowDown' || k === 'PageDown') { e.preventDefault(); go(cur + 1); return; }
    if (k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); go(cur - 1); return; }
    if (k === 'Home') { e.preventDefault(); go(0); return; }
    if (k === 'End') { e.preventDefault(); go(list.length - 1); return; }
    if ((k === 'ArrowLeft' || k === 'ArrowRight') && video && video.parentNode && video.duration) {
      e.preventDefault();
      try { video.currentTime = Math.max(0, Math.min(video.duration - 0.1, video.currentTime + (k === 'ArrowRight' ? 5 : -5))); } catch (err) {}
      tick(); return;
    }
    if ((k === ' ' || k === 'Spacebar') && !onControl) { e.preventDefault(); toggle(); return; }
    if (k === 'k' || k === 'K') { toggle(); return; }
    if (k === 'm' || k === 'M') { setMuted(muteBtn.getAttribute('aria-pressed') !== 'true'); return; }
    if (k === 'c' || k === 'C') { ccOn = !ccOn; remember(KEY_CC, ccOn ? '1' : '0'); ccUi(); }
  }

  // ---- Opening: a press on a short anywhere on the page ----
  // The shorts beside the one pressed (the cards in the same data-shorts list, then any listed in its data-shorts-more).
  function collect(el, attr) {
    var box = el.closest('[data-shorts]'), found = [], at = 0;
    var els = box ? [].slice.call(box.querySelectorAll('[data-short]')) : [];
    if (els.indexOf(el) === -1) els.unshift(el);
    els.forEach(function (c) {
      var v = read(c, c === el ? attr : 'data-short');
      if (!v || !v.id || !v.title) return;
      if (c === el) at = found.length;
      found.push(v);
    });
    var more = box && read(box, 'data-shorts-more');
    if (more && more.length) more.forEach(function (v) {
      if (v && v.id && v.title && !found.some(function (x) { return x.id === v.id; })) found.push(v);
    });
    return { items: found, at: at };
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !e.target.closest) return;
    var t = e.target;
    if (sv && sv.contains(t)) return;
    var card = t.closest('[data-short]'), startBtn = !card && t.closest('[data-open-shorts] .vp-start');
    if (!card && !startBtn) return;
    var el = card || startBtn.closest('[data-player]');
    if (!el) return;
    var c = collect(el, card ? 'data-short' : 'data-player');
    if (!c.items.length) return;
    e.preventDefault();
    open(c.items, c.at, card || startBtn);
  }, true); // capture: runs before the player and the preview's page switcher

  // Runs on every page, and again when the click-around preview swaps the page: a viewer opened from a page that
  // has gone is closed, and nothing keeps playing.
  function init() { if (isOpen() && !(opener && document.documentElement.contains(opener))) close('away'); }
  window.zspanShorts = { open: open, close: close, go: go, next: function () { go(cur + 1); }, prev: function () { go(cur - 1); }, isOpen: isOpen, index: function () { return cur; } };
  function boot() { if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
