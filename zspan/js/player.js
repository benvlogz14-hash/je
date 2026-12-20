// Video pages: the hub's section filter, Show more and Shorts arrows; the press-to-play YouTube player, HLS check, copy link.
(function () {
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // --- Hub: "All videos" with section chips and Show more (no reload) ---
  var grid = document.querySelector('[data-vd-grid]');
  if (grid) {
    var chips = document.querySelector('[data-vd-chips]'), items = [].slice.call(grid.children);
    var count = document.querySelector('[data-vd-count]'), none = document.querySelector('[data-vd-none]'), more = document.querySelector('[data-vd-more]');
    var PAGE = 12, limit = PAGE, section = '';
    var draw = function () {
      var n = 0;
      items.forEach(function (li) {
        var match = !section || li.getAttribute('data-section') === section;
        if (match) n++;
        li.hidden = !match || n > limit;
      });
      if (chips) [].forEach.call(chips.children, function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-section') === section)); });
      var text = n + (n === 1 ? ' video' : ' videos');
      if (count && count.textContent !== text) count.textContent = text;
      if (none) none.hidden = n > 0;
      if (more) more.hidden = n <= limit;
    };
    var pick = function (s) { section = s; limit = PAGE; draw(); };
    if (more) more.addEventListener('click', function () {
      var was = limit;
      limit += PAGE;
      draw();
      var first = items.filter(function (li) { return !li.hidden; })[was], a = first && first.querySelector('.card-title a');
      if (a) a.focus({ preventScroll: true }); // the keyboard carries on from the first new video
    });
    if (chips) {
      chips.hidden = false;
      chips.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-section]');
        if (!b) return;
        pick(b.getAttribute('data-section'));
        try { history.replaceState(null, '', section ? '#' + section : location.pathname + location.search); } catch (err) {}
      });
      var fromHash = function () { // /video/#climate opens with Climate picked
        var h = location.hash.slice(1).replace(/[^\w-]/g, '');
        if (!h || chips.querySelector('[data-section="' + h + '"]')) pick(h);
      };
      if (location.hash) fromHash();
      window.addEventListener('hashchange', fromHash);
    }
    draw();
  }

  // --- Hub: arrows for the Shorts row (for a mouse; touch and trackpads just swipe) ---
  var shorts = document.querySelector('.vd-shorts-row'), nav = document.querySelector('[data-vd-nav]');
  if (shorts && nav) {
    var arrows = nav.querySelectorAll('button');
    var sync = function () {
      var max = shorts.scrollWidth - shorts.clientWidth;
      nav.hidden = max < 8;
      arrows[0].setAttribute('aria-disabled', String(shorts.scrollLeft < 8));
      arrows[1].setAttribute('aria-disabled', String(shorts.scrollLeft > max - 8));
    };
    nav.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      shorts.scrollBy({ left: Number(b.getAttribute('data-dir')) * shorts.clientWidth * 0.8, behavior: calm ? 'auto' : 'smooth' });
    });
    shorts.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    sync();
  }

  // --- Video page: YouTube only loads after the visitor presses play ---
  var facade = document.querySelector('.vd-facade[data-yt]');
  if (facade) facade.addEventListener('click', function () {
    var id = facade.getAttribute('data-yt');
    if (!/^[\w-]{6,40}$/.test(id)) return;
    var f = document.createElement('iframe');
    f.className = 'vd-media';
    f.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&playsinline=1&rel=0';
    f.title = facade.getAttribute('data-title') || 'Video';
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.tabIndex = 0;
    facade.parentNode.replaceChild(f, facade);
    f.focus();
  });

  // --- Video page: an HLS link (.m3u8) plays as it is only in Safari and some newer browsers ---
  var hls = document.querySelector('video.vd-media[data-hls]');
  if (hls && !hls.canPlayType('application/vnd.apple.mpegurl')) {
    if (window.Hls && window.Hls.isSupported()) { // if hls.js is ever added to the site, use it
      var h = new window.Hls(); h.loadSource(hls.getAttribute('src')); hls.removeAttribute('src'); h.attachMedia(hls);
    } else {
      var msg = document.querySelector('[data-vd-nohls]');
      hls.hidden = true;
      if (msg) msg.hidden = false;
    }
  }

  // --- Copy link ---
  var copy = document.querySelector('[data-vd-copy]'), said = document.querySelector('[data-vd-copied]');
  if (copy) copy.addEventListener('click', function () {
    var link = location.origin && location.protocol !== 'file:' ? location.origin + location.pathname : copy.getAttribute('data-vd-copy');
    var done = function (ok) {
      if (!said) return;
      said.textContent = ok ? 'Link copied' : 'Copy this link: ' + link;
      clearTimeout(copy._t);
      if (ok) copy._t = setTimeout(function () { said.textContent = ''; }, 4000);
    };
    var old = function () {
      var t = document.createElement('textarea');
      t.value = link; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-999px;top:0';
      document.body.appendChild(t); t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(t); copy.focus(); done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(function () { done(true); }, old);
    else old();
  });
})();
