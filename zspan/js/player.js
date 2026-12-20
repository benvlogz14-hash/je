// The one video player used everywhere on the site, and the page pieces around it.
// A player is a poster with a big play block (drawn by lib/watch.js as <div class="vp" data-player="{...}">).
// Nothing loads or plays until it is pressed; then it becomes a normal <video> with the browser's own controls
// (or a YouTube / Vimeo / other player's frame). Also here: picking from the "Up next" list, the back and
// forward buttons on rows, the video hub's section tabs and Show more, and Copy link.
(function () {
  if (window.zspanPlayer) return; // loaded twice on a page: once is enough
  var calm = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var active = []; // players that have been started: { el, media }
  var PAGE = 12;   // videos shown at a time in the hub's grid

  function read(el, attr) { try { return JSON.parse(el.getAttribute(attr)); } catch (e) { return null; } }
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s, v) { var z = window.zspan || {}; return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function make(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function canHls() { return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl'); }
  function hlsLib() { return !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported()); }
  function playable(v) { return !!(v && (v.src || v.yt || v.vimeo || v.embed)); }

  // ---- Drawing a player in the browser (the same markup lib/watch.js writes) ----
  // The poster, or with none yet a solid ink block with the wordmark (lib/watch.js draws the same).
  function picture(v) {
    var art = make('span', 'art ' + (v.tall ? 'r-9x16' : 'r-16x9'));
    if (v.poster) { var img = make('img'); img.src = v.poster; img.alt = v.alt || ''; img.decoding = 'async'; art.appendChild(img); }
    else { art.className += ' vp-blank'; var w = make('span', 'vp-word', (window.zspan && window.zspan.brand) || 'zspan'); w.appendChild(make('b', '', '.')); w.setAttribute('aria-hidden', 'true'); art.appendChild(w); }
    return art;
  }
  function chips(v) { // the length on the player (the section and strand are in the words around it)
    var box = make('span', 'vp-chips');
    if (v.len) box.appendChild(make('span', 'vp-chip vp-len', v.len));
    return box;
  }
  function build(v) {
    var el = make('div', 'vp' + (v.tall ? ' vp-tall' : ''));
    if (!playable(v)) {
      el.className += ' is-soon';
      el.appendChild(picture(v)); el.appendChild(make('span', 'vp-soon', t('Video coming soon'))); el.appendChild(chips(v));
      return el;
    }
    el.setAttribute('data-player', JSON.stringify(v));
    var b = make('button', 'vp-start'); b.type = 'button'; b.setAttribute('aria-label', t('Play video: {title}', { title: v.title }) + (v.len ? ', ' + v.len : ''));
    b.appendChild(picture(v));
    var play = make('span', 'vp-play'); play.setAttribute('aria-hidden', 'true'); b.appendChild(play);
    b.appendChild(chips(v));
    if (v.yt || v.vimeo) b.appendChild(make('span', 'vp-from', t('Plays from {name}', { name: v.yt ? 'YouTube' : 'Vimeo' })));
    el.appendChild(b);
    return el;
  }

  // ---- Starting and stopping ----
  function find(el) { for (var i = 0; i < active.length; i++) if (active[i].el === el) return i; return -1; }
  function quiet(media) {
    if (!media || media.tagName !== 'VIDEO') return;
    try { media.pause(); } catch (e) {}
    if (media._hls) { try { media._hls.destroy(); } catch (e) {} media._hls = null; }
    media.removeAttribute('src');
    try { media.load(); } catch (e) {}
  }
  // Back to the poster.
  function stop(el) {
    var i = find(el);
    if (i !== -1) { var m = active[i].media; active.splice(i, 1); quiet(m); if (m.parentNode) m.parentNode.removeChild(m); }
    var msg = el.querySelector('.vp-msg'); if (msg) msg.parentNode.removeChild(msg);
    var b = el.querySelector('.vp-start'); if (b) b.hidden = false;
    el.classList.remove('is-playing');
  }
  // Only one thing plays at a time. A <video> is paused where it is; a frame cannot be paused from outside, so it goes back to its poster.
  function pauseAll(except) {
    active.slice().forEach(function (a) {
      if (a.el === except) return;
      if (a.media.tagName === 'VIDEO') { try { a.media.pause(); } catch (e) {} } else stop(a.el);
    });
  }
  // Media whose page has gone (the click-around preview swaps pages without a reload) must not keep playing.
  function cleanup() {
    active = active.filter(function (a) { if (document.documentElement.contains(a.el)) return true; quiet(a.media); return false; });
  }
  function message(el, text, retry) {
    var old = el.querySelector('.vp-msg'); if (old) old.parentNode.removeChild(old);
    var box = make('div', 'vp-msg'); box.setAttribute('role', 'status');
    box.appendChild(make('p', '', text));
    if (retry) { var b = make('button', 'btn', t('Try again')); b.type = 'button'; b.setAttribute('data-vp-retry', ''); box.appendChild(b); }
    el.appendChild(box);
  }
  function start(el) {
    var v = read(el, 'data-player');
    if (!playable(v)) return;
    pauseAll(el);
    var at = find(el);
    if (at !== -1) { var m = active[at].media; if (m.tagName === 'VIDEO' && m.paused) { var again = m.play(); if (again && again.catch) again.catch(function () {}); } return; }
    var old = el.querySelector('.vp-msg'); if (old) old.parentNode.removeChild(old);
    var btn = el.querySelector('.vp-start'), media;
    if (v.src) {
      if (v.hls && !canHls() && !hlsLib()) {
        message(el, t("This video can't play in this browser yet. It is an HLS stream: Safari and some newer browsers play it as it is; others need the HLS player library (hls.js) added to the site."));
        return;
      }
      media = make('video', 'vp-media');
      media.controls = true; media.playsInline = true; media.setAttribute('playsinline', ''); media.preload = 'auto';
      media.setAttribute('aria-label', v.title);
      if (v.poster) media.poster = v.poster;
      if (v.cc) { var tr = make('track'); tr.kind = 'captions'; tr.srclang = 'en'; tr.label = t('English'); tr.src = v.cc; tr.default = true; media.appendChild(tr); }
      if (v.hls && !canHls()) { media._hls = new window.Hls(); media._hls.loadSource(v.src); media._hls.attachMedia(media); } else media.src = v.src;
      media.addEventListener('loadedmetadata', function () { var tt = media.textTracks; if (tt && tt[0]) tt[0].mode = 'showing'; }); // captions on from the start
      media.addEventListener('ended', function () { var had = document.activeElement === media; stop(el); if (had && btn) btn.focus({ preventScroll: true }); });
      media.addEventListener('error', function () { if (find(el) === -1) return; stop(el); if (btn) btn.hidden = true; message(el, t('This video could not be loaded. Check your connection and try again.'), true); });
    } else {
      media = make('iframe', 'vp-media');
      media.src = v.yt ? 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(v.yt) + '?autoplay=1&playsinline=1&rel=0'
        : v.vimeo ? 'https://player.vimeo.com/video/' + encodeURIComponent(v.vimeo) + '?autoplay=1&dnt=1' + (v.vh ? '&h=' + encodeURIComponent(v.vh) : '') : v.embed;
      media.title = v.title;
      media.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      media.allowFullscreen = true;
      media.referrerPolicy = 'strict-origin-when-cross-origin';
    }
    if (btn) btn.hidden = true;
    el.appendChild(media);
    el.classList.add('is-playing');
    active.push({ el: el, media: media });
    if (media.tagName === 'VIDEO') { var p = media.play(); if (p && p.catch) p.catch(function () {}); }
    try { media.focus({ preventScroll: true }); } catch (e) {}
  }

  // ---- The Watch module: picking from the list plays it in the big player, without leaving the page ----
  function pick(item, play) {
    var watch = item.closest('[data-watch]'), v = read(item, 'data-watch-item');
    var holder = watch && watch.querySelector('[data-watch-player]');
    if (!holder || !v) return false;
    var cur = holder.querySelector('.vp'), shown = cur && read(cur, 'data-player');
    if (!cur || !shown || shown.id !== v.id) {
      if (cur) stop(cur);
      cur = build(v);
      holder.textContent = '';
      holder.appendChild(cur);
      var kick = watch.querySelector('[data-watch-kick]');
      if (kick) {
        kick.textContent = '';
        if (v.sec) { var a = make('a', '', v.sec); a.href = v.secUrl || '#'; kick.appendChild(a); }
        if (v.strand) kick.appendChild(make('span', '', v.strand));
      }
      var title = watch.querySelector('[data-watch-title]'); if (title) { title.textContent = v.title; title.setAttribute('href', v.url); }
      var dek = watch.querySelector('[data-watch-dek]'); if (dek) { dek.textContent = v.dek || ''; dek.hidden = !v.dek; }
      var open = watch.querySelector('[data-watch-open]'); if (open) open.setAttribute('href', v.url);
      var cp = watch.querySelector('.wb-now [data-copy]'); if (cp) { cp.setAttribute('data-copy', v.share || ''); cp.setAttribute('data-copy-path', v.url); }
      [].forEach.call(watch.querySelectorAll('[data-watch-item]'), function (x) { if (x === item) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
    }
    if (play) start(cur);
    // Phones: the list sits under the player, so bring the whole player back into view, just under the stuck header.
    var mast = document.querySelector('.mast'), bar = document.querySelector('.tabbar');
    var top = mast ? Math.max(0, mast.getBoundingClientRect().bottom) : 0;
    var bottom = window.innerHeight - (bar && bar.offsetHeight ? bar.offsetHeight : 0);
    var r = holder.getBoundingClientRect();
    if (r.top < top || r.bottom > bottom) window.scrollBy({ top: r.top - top - 12, behavior: calm ? 'auto' : 'smooth' });
    return true;
  }

  // ---- Rows that scroll sideways: back and forward buttons for a mouse ----
  function syncRow(row) {
    var track = row.querySelector('[data-row-track]'), nav = row.querySelector('[data-row-nav]');
    if (!track || !nav) return;
    var max = track.scrollWidth - track.clientWidth, btns = nav.querySelectorAll('[data-row-dir]');
    nav.hidden = max < 8;
    if (btns[0]) btns[0].setAttribute('aria-disabled', String(track.scrollLeft < 8));
    if (btns[1]) btns[1].setAttribute('aria-disabled', String(track.scrollLeft > max - 8));
  }
  function rows() {
    [].forEach.call(document.querySelectorAll('[data-row]'), function (row) {
      var track = row.querySelector('[data-row-track]');
      if (!track) return;
      if (!track._zrow) { track._zrow = true; track.addEventListener('scroll', function () { syncRow(row); }, { passive: true }); }
      syncRow(row);
    });
  }

  // ---- The hub's "All videos": section tabs and Show more, no reload ----
  function drawGrid(grid) {
    var st = grid._z, box = grid.closest('[data-vd-all]') || document, n = 0;
    [].forEach.call(grid.children, function (li) {
      var match = !st.section || li.getAttribute('data-section') === st.section;
      if (match) n++;
      li.hidden = !match || n > st.limit;
    });
    [].forEach.call(box.querySelectorAll('[data-vd-tabs] button'), function (b) { b.setAttribute('aria-pressed', String((b.getAttribute('data-section') || '') === st.section)); });
    var count = box.querySelector('[data-vd-count]'), text = n === 1 ? t('{n} video', { n: n }) : t('{n} videos', { n: n });
    if (count && count.textContent !== text) count.textContent = text;
    var none = box.querySelector('[data-vd-none]'); if (none) none.hidden = n > 0;
    var more = box.querySelector('[data-vd-more]'); if (more) more.hidden = n <= st.limit;
  }
  function grid() {
    var g = document.querySelector('[data-vd-grid]');
    if (!g) return;
    if (!g._z) g._z = { limit: PAGE, section: '' };
    var tabs = (g.closest('[data-vd-all]') || document).querySelector('[data-vd-tabs]');
    if (tabs) tabs.hidden = false;
    drawGrid(g);
  }

  // ---- Copy link ----
  function say(text) {
    // Inside the Shorts viewer while it is open (the page behind it is hidden from screen readers then).
    var box = document.querySelector('.sv.is-open') || document.body, s = box.querySelector(':scope > .vp-status');
    if (!s) { s = make('div', 'vp-sr vp-status'); s.setAttribute('role', 'status'); s.setAttribute('aria-live', 'polite'); box.appendChild(s); }
    s.textContent = '';
    setTimeout(function () { s.textContent = text; }, 30);
  }
  function copy(btn) {
    var path = btn.getAttribute('data-copy-path'), full = btn.getAttribute('data-copy');
    // On the real site the link is this address; in the one-page preview it is the address the page will have.
    var link = path && !window.ZSPAN_ROUTES && /^https?:$/.test(location.protocol) ? location.origin + path : (full || location.href);
    var label = btn.querySelector('span') || btn, words = btn._words || (btn._words = label.textContent);
    var done = function (ok) {
      if (!ok) { window.prompt(t('Copy this link:'), link); return; }
      btn.classList.add('is-done'); label.textContent = t('Link copied'); say(t('Link copied'));
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.classList.remove('is-done'); label.textContent = words; }, 2600);
    };
    var old = function () {
      var t = make('textarea'); t.value = link; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-999px;top:0';
      (btn.closest('.sv') || document.body).appendChild(t); t.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      t.parentNode.removeChild(t); btn.focus({ preventScroll: true }); done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(function () { done(true); }, old); else old();
  }

  // ---- One listener for every press (so nothing is ever bound twice) ----
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || !e.target.closest) return;
    var t = e.target, plain = !(e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey), x;
    if ((x = t.closest('[data-copy]'))) { e.preventDefault(); copy(x); return; }
    if ((x = t.closest('[data-vp-retry]'))) { var p = x.closest('.vp'); if (p) { stop(p); start(p); } return; }
    if ((x = t.closest('.vp-start'))) { var pl = x.closest('[data-player]'); if (pl) start(pl); return; }
    if ((x = t.closest('[data-watch-item]')) && plain) { if (pick(x, true)) e.preventDefault(); return; }
    if ((x = t.closest('[data-row-dir]'))) {
      var row = x.closest('[data-row]'), track = row && row.querySelector('[data-row-track]');
      if (track && x.getAttribute('aria-disabled') !== 'true') track.scrollBy({ left: Number(x.getAttribute('data-row-dir')) * track.clientWidth * 0.8, behavior: calm ? 'auto' : 'smooth' });
      return;
    }
    if ((x = t.closest('[data-vd-tabs] button'))) {
      var g = (x.closest('[data-vd-all]') || document).querySelector('[data-vd-grid]');
      if (g && g._z) { g._z.section = x.getAttribute('data-section') || ''; g._z.limit = PAGE; drawGrid(g); }
      return;
    }
    if ((x = t.closest('[data-vd-more] button'))) {
      var gr = (x.closest('[data-vd-all]') || document).querySelector('[data-vd-grid]');
      if (!gr || !gr._z) return;
      var was = gr._z.limit;
      gr._z.limit += PAGE;
      drawGrid(gr);
      var first = [].filter.call(gr.children, function (li) { return !li.hidden; })[was], a = first && first.querySelector('.card-title a');
      if (a) a.focus({ preventScroll: true }); // the keyboard carries on from the first new video
    }
  });
  window.addEventListener('resize', rows);

  window.zspanPlayer = { read: read, make: make, build: build, start: start, stop: stop, pauseAll: pauseAll, copy: copy, say: say, canHls: canHls, hlsLib: hlsLib, playable: playable, calm: calm };

  // Runs on every page, and again each time the click-around preview swaps the page.
  function init() { cleanup(); rows(); grid(); }
  function boot() { if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
