/* zspan on Squarespace (made by squarespace.js). */
(function () {
  var sqUrl = function sqUrl(p) {
  var m = /^([^?#]*)(.*)$/.exec(String(p));
  var where = m[1], rest = m[2];
  if (where.charAt(0) !== '/' || where.charAt(1) === '/' || /^\/(s|assets|data|js|es\/data)\//.test(where) || /\.[a-z0-9]{2,5}$/i.test(where)) return p;
  var parts = where.split('/').filter(Boolean);
  if (parts[0] === 'search') parts[0] = 'find';
  if (parts[0] === 'es' && parts[1] === 'search') parts[1] = 'find';
  return '/' + parts.join('-') + rest;
};
  window.zspanSqUrl = sqUrl;
  // Links the scripts make (or ones left in older form) go to the Squarespace page.
  var fix = function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var h = a.getAttribute('href'), n = h && sqUrl(h);
    if (n && n !== h) a.setAttribute('href', n);
  };
  ['pointerdown', 'focusin', 'click', 'auxclick', 'contextmenu'].forEach(function (k) { document.addEventListener(k, fix, true); });
  // The news data comes with the page (window.ZSPAN_DATA, in the footer code) instead of from /data/ files.
  var data = window.ZSPAN_DATA || {}, real = window.fetch && window.fetch.bind(window);
  if (real) window.fetch = function (url, opts) {
    var u = typeof url === 'string' ? url : url && url.url;
    var m = u && /^(?:https?:\/\/[^/]+)?\/?((?:es\/)?data\/[\w\/.-]+\.json)(?:[?#].*)?$/.exec(u);
    if (m && data[m[1]] && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve(new Response(JSON.stringify(data[m[1]]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return real(url, opts);
  };
  // Newsletter: Squarespace takes the sign-ups (its Newsletter block on the newsletter page). Our boxes elsewhere go there.
  window.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.hasAttribute || !form.hasAttribute('data-newsletter')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    var es = document.documentElement.getAttribute('lang') === 'es';
    var slot = document.querySelector('[data-sqs-slot].has-block');
    if (slot) { var box = slot.querySelector('input[type="email"], input[name="email"]'); if (box) { box.focus(); box.scrollIntoView({ block: 'center' }); } return; }
    location.href = es ? '/es-newsletter' : '/newsletter';
  }, true);
})();

/* ---- theme.js ---- */
// Colour themes: hovering (or pressing the down arrow on) the switch opens a small menu with Dark mode on top and the
// colours under it. The colour is kept in localStorage ("zspan-color") and put on <html data-color>; css/00-base.css
// has the colours themselves. On phones the same choices are at the end of the full menu.
// Dark mode: the switch in the header (a moon or a sun) and the Dark mode row at the end of the full menu.
// The reader's choice is kept in localStorage ("zspan-theme": "dark" or "light"). With no choice the page follows the
// phone's or computer's own setting: the CSS does that by itself (css/00-base.css). The small script at the top of
// <head> (templates/layout.js) puts a saved choice on <html data-theme> before anything is drawn, so nothing flashes.
(function () {
  var KEY = 'zspan-theme';
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var es = /^es\b/i.test(root.getAttribute('lang') || '');
  var T = es
    ? { toDark: 'Cambiar a modo oscuro', toLight: 'Cambiar a modo claro', dark: 'Modo oscuro', device: 'Igual que mi dispositivo', color: 'Color', names: ['Lavanda', 'Sol', 'Brisa', 'Coral', 'Otoño'] }
    : { toDark: 'Switch to dark mode', toLight: 'Switch to light mode', dark: 'Dark mode', device: 'Match my device', color: 'Color', names: ['Lavender', 'Sunny', 'Breeze', 'Coral', 'Fall'] };
  var bound = false;
  var COLOR = 'zspan-color';
  var COLORS = [['', '#b5a4e2', '#5a3ec8'], ['sunny', '#f5c850', '#865c00'], ['breeze', '#8bb6e4', '#1f5cab'], ['coral', '#f2979b', '#b0304d'], ['fall', '#eda06a', '#a34410']];
  function color() { var c = root.getAttribute('data-color') || ''; return COLORS.some(function (x) { return x[0] === c; }) ? c : ''; }
  function paint(c) {
    var hit = COLORS.filter(function (x) { return x[0] === c; })[0] || COLORS[0];
    if (hit[0]) root.setAttribute('data-color', hit[0]); else root.removeAttribute('data-color');
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) { m.setAttribute('content', hit[1]); });
    sync();
  }
  function colorButtons(role) {
    return COLORS.map(function (x, i) { return '<button class="tp-color" type="button" role="' + role + '" aria-checked="false" data-color-pick="' + x[0] + '"><i class="tp-dot" style="--a:' + x[1] + ';--b:' + x[2] + '" aria-hidden="true"></i><span>' + T.names[i] + '</span></button>'; }).join('');
  }

  function saved() { try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : ''; } catch (e) { return ''; } }
  function save(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) {} }
  // A page can arrive with its own data-theme (a page hosting ours); the script in <head> keeps it in data-theme-host.
  function host() { var h = root.getAttribute('data-theme-host'); return h === 'dark' || h === 'light' ? h : ''; }
  function mode() {
    var a = root.getAttribute('data-theme');
    if (a === 'dark' || a === 'light') return a;
    return mq && mq.matches ? 'dark' : 'light';
  }
  // v: 'dark' or 'light' (the reader's choice), or '' (follow the device again)
  function apply(v) {
    var a = v || host();
    if (a) root.setAttribute('data-theme', a); else root.removeAttribute('data-theme');
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', a || 'light dark');
    sync();
  }
  function choose(v) { save(v); apply(v); }

  function sync() {
    var dark = mode() === 'dark', chosen = !!saved();
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(dark));
      b.setAttribute('aria-label', dark ? T.toLight : T.toDark);
      b.title = dark ? T.toLight : T.toDark;
    });
    document.querySelectorAll('[data-theme-switch]').forEach(function (b) { b.setAttribute('aria-checked', String(dark)); });
    document.querySelectorAll('[data-theme-auto]').forEach(function (b) { b.setAttribute('aria-checked', String(!chosen)); });
    document.querySelectorAll('[data-color-pick]').forEach(function (b) { b.setAttribute('aria-checked', String(b.getAttribute('data-color-pick') === color())); });
  }

  // The full menu (the three lines; on phones the only place for this): Dark mode, then Match my device.
  function menu() {
    var box = document.querySelector('#drawer .drawer-in');
    if (!box || box.querySelector('[data-theme-menu]')) return;
    var sec = document.createElement('div');
    sec.className = 'dr-sec dr-open dr-theme';
    sec.setAttribute('data-theme-menu', '');
    sec.innerHTML = '<div class="dr-head"><button class="dr-theme-btn" type="button" role="switch" aria-checked="false" data-theme-switch><span></span><i class="dr-switch" aria-hidden="true"></i></button></div>' +
      '<div class="dr-links"><button class="dr-auto" type="button" role="checkbox" aria-checked="true" data-theme-auto><i class="dr-check" aria-hidden="true"></i><span></span></button></div><div class="dr-colors" role="radiogroup" aria-label="' + T.color + '">' + colorButtons('radio') + '</div>';
    sec.querySelector('[data-theme-switch] span').textContent = T.dark;
    sec.querySelector('[data-theme-auto] span').textContent = T.device;
    box.appendChild(sec);
  }

  // The small menu under the moon
  function pop() {
    var box = document.querySelector('[data-theme-pick]');
    if (!box || box.querySelector('.theme-pop')) return;
    var btn = box.querySelector('[data-theme-toggle]'), p = document.createElement('div'), timer;
    p.className = 'theme-pop'; p.id = 'theme-pop'; p.setAttribute('role', 'menu'); p.setAttribute('aria-label', T.dark + ', ' + T.color);
    p.innerHTML = '<button class="tp-dark" type="button" role="menuitemcheckbox" aria-checked="false" data-theme-switch>' + T.dark + '<i class="dr-switch" aria-hidden="true"></i></button>' + colorButtons('menuitemradio');
    box.appendChild(p);
    btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-controls', 'theme-pop');
    function open(on) { clearTimeout(timer); box.classList.toggle('is-open', on); btn.setAttribute('aria-expanded', String(on)); }
    open(false);
    box.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') open(true); });
    box.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') { clearTimeout(timer); timer = setTimeout(open, 220, false); } });
    box.addEventListener('focusout', function (e) { if (!box.contains(e.relatedTarget) && !box.matches(':hover')) open(false); });
    // Touch screens cannot hover: the first tap opens the menu, and Dark mode is its top row.
    var touch = false;
    btn.addEventListener('pointerdown', function (e) { touch = e.pointerType !== 'mouse'; });
    btn.addEventListener('click', function (e) { if (touch) { e.stopPropagation(); open(!box.classList.contains('is-open')); touch = false; } });
    document.addEventListener('pointerdown', function (e) { if (!box.contains(e.target)) open(false); });
    box.addEventListener('keydown', function (e) {
      var list = [].slice.call(p.querySelectorAll('button')), i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { open(false); btn.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(true); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
    });
  }

  function init() {
    menu();
    pop();
    if (!bound) {
      bound = true;
      // One listener for every switch, so a page swapped in later (the one-page preview) needs nothing more.
      document.addEventListener('click', function (e) {
        var t = e.target.closest && e.target.closest('[data-theme-toggle], [data-theme-switch], [data-theme-auto], [data-color-pick]');
        if (!t) return;
        if (t.hasAttribute('data-color-pick')) { var c = t.getAttribute('data-color-pick'); try { if (c) localStorage.setItem(COLOR, c); else localStorage.removeItem(COLOR); } catch (x) {} paint(c); return; }
        if (t.hasAttribute('data-theme-auto')) choose(saved() ? '' : mode()); // ticked: follow the device; unticked: keep this look
        else choose(mode() === 'dark' ? 'light' : 'dark');
      });
      // The device switched between light and dark (at sunset, say): the CSS follows by itself; the switches catch up.
      var follow = function () { if (!saved()) sync(); };
      if (mq && mq.addEventListener) mq.addEventListener('change', follow);
      else if (mq && mq.addListener) mq.addListener(follow);
      // The choice was changed in another tab.
      window.addEventListener('storage', function (e) { if (e.key === KEY) apply(saved()); if (e.key === COLOR) paint(e.newValue || ''); });
    }
    sync();
  }

  // site.js (loaded after this file) provides zspan.onPage, which also runs init again after a page swap in the preview.
  function start() { if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init(); }
  if (window.zspan && window.zspan.onPage) start();
  else document.addEventListener('DOMContentLoaded', start);
})();


/* ---- site.js ---- */
// Runs on every page: today's date, "12 min ago" times, the phone menu.
(function () {
  // zspañol: on the Spanish pages (<html lang="es">, under /es/) the scripts print their words in Spanish.
  // The words come with the page (<script id="zspan-words">, from lib/i18n.js); English pages have none and keep
  // the English as the scripts write it. t('{n} min ago', { n: 5 }) fills in the words in braces.
  var lang = /^es\b/i.test(document.documentElement.getAttribute('lang') || '') ? 'es' : 'en';
  var words = null;
  try { var box = document.getElementById('zspan-words'); if (box) words = JSON.parse(box.textContent); } catch (e) { words = null; }
  function t(s, vars) {
    var x = words && words[s] != null ? words[s] : String(s).split('|')[0];
    return vars ? x.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; }) : x;
  }
  var locale = lang === 'es' ? 'es-US' : 'en-US';
  // A link to one of our pages in this page's language ("/latest/" is "/es/latest/" in Spanish).
  function href(p) { return lang === 'es' && /^\/(?!\/|es\/|assets\/|data\/|js\/)/.test(p) ? '/es' + p : p; }
  // The live data the scripts re-read: the Spanish pages have their own copy under /es/data/.
  function data(p) { return lang === 'es' ? String(p).replace(/^(\/?)data\//, '$1es/data/') : p; }

  // Phones: the line of links at the bottom slides in while you read down the page, and out of the way at the top and
  // when you scroll back up (the header's own tabs are there then).
  (function () {
    var bar = document.querySelector('.tabbar'), was = window.scrollY, turn = was;
    if (!bar) return;
    window.addEventListener('scroll', function () {
      var y = window.scrollY, down = y > was;
      if (Math.abs(y - was) < 2) return;
      if (down !== bar.dir) { bar.dir = down; turn = was; }
      if (y < 160) bar.classList.remove('is-in');
      else if (Math.abs(y - turn) > 24) bar.classList.toggle('is-in', down);
      was = y;
    }, { passive: true });
  })();

  var today = document.querySelector('[data-today]');
  if (today) { var day = new Date().toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' }); today.textContent = day.charAt(0).toUpperCase() + day.slice(1); }

  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (isNaN(s)) return '';
    if (s < 60) return t('Just now');
    if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
    if (s < 86400) return t('{n} hr ago', { n: Math.floor(s / 3600) });
    if (s < 7 * 86400) return t('{n}d ago', { n: Math.floor(s / 86400) });
    return new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function times(root) {
    (root || document).querySelectorAll('time[data-ago]').forEach(function (t) {
      if (!t.title) t.title = t.textContent;
      t.textContent = ago(t.getAttribute('datetime'));
    });
  }
  times();
  setInterval(times, 60000);
  // Page scripts register their start-up with zspan.onPage(fn). It runs now, and again whenever
  // a page is swapped in without a reload (the click-around preview does that).
  var fns = [];
  function run(fn) { try { fn(); } catch (e) { if (window.console) console.error(e); } }
  window.zspan = {
    ago: ago,
    times: times,
    onPage: function (fn) { fns.push(fn); run(fn); },
    runPage: function () { times(); fns.forEach(run); },
    lang: lang, locale: locale, t: t, href: href, data: data,
    brand: lang === 'es' ? 'zspañol' : 'zspan'
  };

  // Newsletter: send the form without leaving the page (Netlify Forms takes a normal form post to /).
  // Without JavaScript the form posts to /newsletter/thanks/ as usual.
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.hasAttribute || !form.hasAttribute('data-newsletter')) return;
    e.preventDefault();
    var note = form.querySelector('[data-newsletter-note]');
    var say = function (text, done) { if (note) note.textContent = text; form.classList.toggle('is-done', !!done); };
    if (window.ZSPAN_ROUTES) { say(t('This is a preview of the site, so nothing was sent. On the live site this signs you up.')); return; }
    var btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)).toString() })
      .then(function (r) { if (!r.ok) throw new Error(r.status); say(t("You're signed up. Look out for your first edition next weekday morning."), true); })
      .catch(function () { say(t('That did not go through. Check your connection and try again.')); })
      .then(function () { if (btn) btn.disabled = false; });
  });

  // ES / EN in the header and the menu: remember the choice for a year (path /). Netlify reads the nf_lang cookie
  // instead of the browser's language, so the front page then opens in the language picked (see netlify.toml).
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-lang]') : null;
    if (!a) return;
    var pick = a.getAttribute('data-lang') === 'es' ? 'es' : 'en';
    document.cookie = 'nf_lang=' + pick + '; path=/; max-age=31536000; samesite=lax' + (location.protocol === 'https:' ? '; secure' : '');
  });

  // Phone tabs: bring the current section's tab into view (without moving the page).
  function showTab() {
    var row = document.querySelector('[data-mtabs]');
    var on = row && row.querySelector('[aria-current]');
    if (on) row.scrollLeft = Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2);
  }
  window.zspan.onPage(showTab);

  // The trending row scrolls sideways when tabbed through; put it back when focus leaves it.
  var tr = document.querySelector('.trend-links');
  if (tr) tr.addEventListener('focusout', function (e) { if (!tr.contains(e.relatedTarget)) tr.scrollLeft = 0; });

  // Header: the three lines open the full menu, each tab's arrow opens its panel.
  var mast = document.querySelector('.mast');
  // The big logo sits across two rows at the top of the page and tucks into the bar once you scroll.
  if (mast) {
    var stuck = function () { mast.classList.toggle('is-stuck', window.scrollY > 6); };
    window.addEventListener('scroll', stuck, { passive: true });
    stuck();
  }
  var btn = document.querySelector('.menu-btn'), drawer = document.getElementById('drawer');
  function closeTabs(except) {
    document.querySelectorAll('.nav-item.is-open').forEach(function (it) {
      if (it === except) return;
      it.classList.remove('is-open');
      var c = it.querySelector('.nav-caret'); if (c) c.setAttribute('aria-expanded', 'false');
    });
  }
  function closeDrawer() {
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  if (btn && drawer) btn.addEventListener('click', function () {
    var open = drawer.hidden;
    closeTabs();
    drawer.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  });
  document.querySelectorAll('.nav-caret').forEach(function (c) {
    c.addEventListener('click', function () {
      var it = c.parentNode, open = !it.classList.contains('is-open');
      closeTabs(it); closeDrawer();
      it.classList.toggle('is-open', open);
      c.setAttribute('aria-expanded', String(open));
    });
  });
  document.querySelectorAll('.dr-toggle').forEach(function (t) {
    t.addEventListener('click', function () {
      var sec = t.closest('.dr-sec'), open = !sec.classList.contains('is-open');
      sec.classList.toggle('is-open', open);
      t.setAttribute('aria-expanded', String(open));
    });
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeTabs(); closeDrawer(); } });
  document.addEventListener('click', function (e) {
    if (!mast) return;
    if (!mast.contains(e.target)) { closeTabs(); closeDrawer(); return; }
    // A link inside a panel or the menu was chosen: put everything away, even while the mouse is still over it.
    if (e.target.closest('.nav-panel a, .drawer a, .nav-link, .logo')) {
      closeTabs(); closeDrawer();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      mast.classList.add('is-closing');
      var done = function () { mast.classList.remove('is-closing'); mast.removeEventListener('mouseleave', done); };
      mast.addEventListener('mouseleave', done);
      setTimeout(done, 1200);
    }
  });
})();


/* ---- ticker.js ---- */
// Runs on every page: keeps the live ticker and any [data-briefs] list fresh without a reload,
// and shows a red "Breaking" bar when a breaking brief arrives while the page is open.
// Nothing on the page is remembered between refreshes: the ticker and the lists are looked up each time,
// so it also works when a page is swapped in without a reload (the click-around preview).
// Other scripts can listen for "zspan:briefs" on document (detail: { briefs, fresh, changed, at }).
(function () {
  var z = window.zspan = window.zspan || {};
  if (z.checkBriefs) return; // already running: one timer is enough
  var DATA = '/data/briefs.json', EVERY = 60000, SPEED = 60; // SPEED: px a second (Spanish pages read their own copy: zspan.data)
  var NEW_FOR = 120000; // how long a brief that arrived while the page was open counts as new
  var calm = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var known = null, arrived = {}, last = null, lastAt = 0, busy = false, data = null, dirty = false;
  var waiting = false, waitRestart = false, listsWaiting = false; // changes held back while someone is using the band or a list

  // The page's language (js/site.js): Spanish words and links on the Spanish pages, English as written here otherwise.
  function t(s, v) { return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function href(p) { return z.href ? z.href(p) : p; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function track() { return document.querySelector('[data-ticker]'); }
  function isNew(id) { return !!arrived[id] && Date.now() - arrived[id] < NEW_FOR; }
  // Same words as time() in lib/h.js; site.js then turns it into "12 min ago".
  function stamp(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleTimeString(z.locale || 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET · ' +
      d.toLocaleDateString(z.locale || 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
  }
  function timeEl(iso, cls) {
    var t = el('time', cls, stamp(iso));
    t.setAttribute('datetime', iso || '');
    t.setAttribute('data-ago', '');
    return t;
  }
  // Only links to our own pages or ordinary web addresses (never javascript: and the like).
  function safeLink(link) { return typeof link === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(link) ? link : ''; }
  function clean(list) {
    return (Array.isArray(list) ? list : []).filter(function (b) { return b && b.id != null && b.text; })
      .sort(function (a, b) { return new Date(b.time) - new Date(a.time); });
  }
  // Safari does not hold the reader's place when something above them changes height (other browsers do).
  // Where it is missing, move the page by the same amount, at once, so the words being read stay put.
  var anchored = !!(window.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));
  function shift(by) {
    if (anchored || !by) return;
    var root = document.documentElement, was = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollBy(0, by);
    root.style.scrollBehavior = was;
  }
  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(sessionStorage.getItem(key) || 'null');
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* private mode: carry on without it */ }
    return null;
  }

  // ---- Ticker ----
  // The set is in the track twice so the slide can loop. The second copy is only for the eye:
  // keyboards and screen readers get each brief once. With "reduce motion" there is no slide and no copy.
  function tidy() {
    var tr = track();
    if (!tr) return;
    var ticks = tr.querySelectorAll('.tick');
    if (calm) {
      if (!tr.hasAttribute('data-once')) for (var i = Math.ceil(ticks.length / 2); i < ticks.length; i++) ticks[i].remove();
      tr.setAttribute('data-once', '');
      return;
    }
    for (var j = Math.ceil(ticks.length / 2); j < ticks.length; j++) {
      ticks[j].setAttribute('aria-hidden', 'true');
      ticks[j].setAttribute('tabindex', '-1');
    }
  }
  function slide(tr) { return !calm && tr && tr.getAnimations ? tr.getAnimations()[0] : null; }
  // A steady speed whatever the length of the briefs.
  function pace() {
    var tr = track();
    if (!tr || calm) return;
    var secs = Math.max(20, Math.round(tr.scrollWidth / 2 / SPEED));
    if (Math.abs((parseFloat(tr.style.animationDuration) || 0) - secs) > 1) tr.style.animationDuration = secs + 's';
  }
  function tickerIds() {
    var tr = track();
    if (!tr) return null;
    var ids = [].map.call(tr.querySelectorAll('.tick'), function (a) { return (a.getAttribute('href') || '').split('#b-')[1] || ''; });
    return ids.slice(0, tr.hasAttribute('data-once') ? ids.length : ids.length / 2).join('|');
  }
  function busyWith(node) { // someone is reading it (mouse over it) or is inside it with the keyboard
    try { return !!node && (node.matches(':hover') || node.contains(document.activeElement)); } catch (e) { return false; }
  }
  function inUse(tr) { return busyWith(tr.parentNode); }
  function drawTicker(list, restart) {
    var tr = track();
    if (!tr) return;
    // Never pull a link away from under a hand: do it when they leave, and then start from the news that came in.
    if (inUse(tr)) { waiting = true; if (restart) waitRestart = true; return; }
    restart = restart || waitRestart;
    waiting = waitRestart = false;
    var box = document.createDocumentFragment(), top = list.slice(0, 10);
    for (var pass = 0; pass < (calm ? 1 : 2); pass++) top.forEach(function (b) {
      var a = el('a', 'tick');
      a.setAttribute('href', href('/latest/#b-' + encodeURIComponent(b.id)));
      a.appendChild(timeEl(b.time, 'tick-time'));
      var words = a.appendChild(el('span', '', b.text));
      if (b.inEnglish) words.setAttribute('lang', 'en');
      box.appendChild(a);
    });
    // Nothing to run (a new site, or every update withdrawn): one quiet line that stays still, not an empty band.
    if (!top.length) box.appendChild(el('span', 'tick-none', t('No live updates right now')));
    tr.classList.toggle('is-empty', !top.length);
    tr.textContent = '';
    tr.appendChild(box);
    tidy();
    if (z.times) z.times(tr);
    pace();
    var anim = slide(tr);
    if (anim && restart) { // news just came in: start again from the newest brief
      try { anim.currentTime = 0; } catch (e) { /* older browser: it carries on from where it was */ }
      var view = tr.parentNode;
      view.classList.remove('bk-swap');
      void view.offsetWidth;
      view.classList.add('bk-swap');
    }
  }
  // Tabbing into the ticker: the slide is paused by the CSS; this brings the chosen brief to the front
  // instead of letting the browser scroll the band sideways (which would leave the loop out of step).
  document.addEventListener('focusin', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('.ticker-view .tick') : null;
    if (!a || calm) return;
    var tr = a.parentNode, view = tr.parentNode, keys = false;
    view.scrollLeft = 0;
    try { keys = a.matches(':focus-visible'); } catch (err) { keys = false; }
    if (!keys) return; // a mouse press: the link is already under the pointer
    var box = view.getBoundingClientRect(), at = a.getBoundingClientRect();
    if (at.left >= box.left + 20 && at.right <= box.right - 36) return; // already in full view
    var anim = slide(tr), half = tr.scrollWidth / 2;
    if (!anim || !anim.effect || !half) return;
    var x = at.left - tr.getBoundingClientRect().left - 26, length = anim.effect.getComputedTiming().duration;
    try { anim.currentTime = Math.max(0, Math.min(.999, x / half)) * length; } catch (err) { /* leave it where it is */ }
  });
  function later() {
    var tr = track();
    if (waiting && data && tr && !inUse(tr)) drawTicker(data, false);
    if (listsWaiting && data) { listsWaiting = false; drawLists(data); }
  }
  document.addEventListener('focusout', function () { if (waiting || listsWaiting) setTimeout(later, 0); });
  document.addEventListener('mouseout', function () { if (waiting || listsWaiting) setTimeout(later, 0); });
  // If anything else scrolls the band sideways (find-in-page does), put it back so the loop stays whole.
  document.addEventListener('scroll', function (e) {
    var v = e.target;
    if (!calm && v && v.classList && v.classList.contains('ticker-view') && v.scrollLeft) v.scrollLeft = 0;
  }, true);

  // ---- Lists: <ol class="briefs" data-briefs data-limit="6" data-section="world"> ----
  // The same markup as briefItem() in lib/h.js, built from plain text only.
  function briefItem(b) {
    var li = el('li', 'brief' + (b.breaking ? ' is-breaking' : '') + (isNew(b.id) ? ' is-new' : ''));
    li.id = 'b-' + b.id;
    // A list drawn again carries on the "new" bar's fade from where it was, instead of flashing it again.
    if (isNew(b.id)) li.style.setProperty('--new-at', -(Date.now() - arrived[b.id]) + 'ms');
    var top = el('p', 'brief-top');
    top.appendChild(timeEl(b.time, 'brief-time'));
    if (b.section) {
      var sec = el('a', 'brief-sec', b.sectionName || b.section);
      sec.setAttribute('href', href('/section/' + encodeURIComponent(b.section) + '/'));
      top.appendChild(sec);
    }
    li.appendChild(top);
    var p = el('p', 'brief-text'), link = safeLink(b.link);
    if (b.inEnglish) p.setAttribute('lang', 'en');
    if (b.breaking) { p.appendChild(el('b', 'tag-breaking', t('Breaking'))); p.appendChild(document.createTextNode(' ')); }
    if (link) { var a = el('a', '', b.text); a.setAttribute('href', link); p.appendChild(a); } else p.appendChild(document.createTextNode(b.text));
    li.appendChild(p);
    return li;
  }
  function drawLists(list) {
    document.querySelectorAll('[data-briefs]').forEach(function (ol) {
      var want = ol.getAttribute('data-section'), limit = parseInt(ol.getAttribute('data-limit'), 10) || 0;
      var rows = want ? list.filter(function (b) { return b.section === want; }) : list;
      if (limit > 0) rows = rows.slice(0, limit);
      var sig = rows.map(function (b) { return [b.id, b.time, b.section, b.text, b.link || '', b.breaking ? 1 : 0, isNew(b.id) ? 1 : 0].join('\u0001'); }).join('\u0002');
      if (ol.zspanSig === sig) return; // already showing exactly this
      if (busyWith(ol)) { listsWaiting = true; return; } // the pointer or the keyboard is on it: the rows must not move now
      var was = ol.getBoundingClientRect(), box = document.createDocumentFragment();
      rows.forEach(function (b) { box.appendChild(briefItem(b)); });
      ol.textContent = '';
      ol.appendChild(box);
      ol.zspanSig = sig;
      if (z.times) z.times(ol);
      if (was.bottom < 0) shift(ol.getBoundingClientRect().height - was.height); // the list is above what is being read
    });
  }

  // ---- Breaking bar (sits right under the ticker band) ----
  function breaking(list) {
    var off = store('zspan.bk.off') || [], live = store('zspan.bk.live');
    var b = list.filter(function (x) {
      return x.breaking && off.indexOf(String(x.id)) < 0 && (arrived[x.id] || String(x.id) === live) && Date.now() - new Date(x.time) < 3 * 3600000;
    })[0];
    var bar = document.querySelector('.bk-bar');
    // Taking the bar away never leaves a keyboard user stranded: the focus goes to the ticker's label next to it.
    function away() {
      var was = bar.getBoundingClientRect(), had = bar.contains(document.activeElement), label = document.querySelector('.ticker-label');
      bar.remove();
      if (had && label) label.focus({ preventScroll: true });
      if (was.bottom <= 0) shift(-was.height);
    }
    if (!b) { if (bar) away(); return; }
    if (bar && bar.getAttribute('data-id') === String(b.id)) {
      var shown = bar.querySelector('.bk-words');
      if (shown && shown.textContent !== b.text) shown.textContent = b.text; // corrected since it went up
      return;
    }
    if (bar) away();
    store('zspan.bk.live', String(b.id));
    bar = el('div', 'bk-bar');
    // Read out once, when the news comes in; on the next pages of the visit it is simply there to see.
    if (arrived[b.id]) bar.setAttribute('role', 'alert');
    else { bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', t('Breaking news')); }
    bar.setAttribute('data-id', b.id);
    var inner = el('div', 'wrap bk-in'), a = el('a', 'bk-text'), x = el('button', 'bk-x');
    a.setAttribute('href', href('/latest/#b-' + encodeURIComponent(b.id)));
    a.appendChild(el('b', 'bk-tag', t('Breaking')));
    var said = a.appendChild(el('span', 'bk-words', b.text));
    if (b.inEnglish) said.setAttribute('lang', 'en');
    x.type = 'button';
    x.setAttribute('aria-label', t('Dismiss breaking news'));
    x.addEventListener('click', function () {
      var gone = store('zspan.bk.off') || [];
      gone.push(String(b.id));
      store('zspan.bk.off', gone.slice(-30));
      away();
    });
    inner.appendChild(a);
    inner.appendChild(x);
    bar.appendChild(inner);
    var after = document.querySelector('.ticker');
    if (after && after.parentNode) after.parentNode.insertBefore(bar, after.nextSibling);
    else document.body.insertBefore(bar, document.body.firstChild);
    var at = bar.getBoundingClientRect();
    if (at.bottom <= 0) shift(at.height); // it went in above a reader who is further down the page
  }

  // ---- Checking for news ----
  function check() {
    if (busy || !window.fetch) return;
    busy = true;
    lastAt = Date.now();
    fetch(z.data ? z.data(DATA) : DATA, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.text();
    }).then(function (text) {
      var list = clean(JSON.parse(text)), first = known === null, changed = !first && text !== last, added = [];
      if (first) known = {};
      list.forEach(function (b) {
        if (!known[b.id]) { known[b.id] = 1; if (!first) { arrived[b.id] = Date.now(); added.push(b.id); } }
      });
      // On the first look, redraw only if the page itself is older than the data.
      var ids = first ? tickerIds() : null;
      var stale = first && ids !== null && ids !== list.slice(0, 10).map(function (b) { return String(b.id); }).join('|');
      last = text;
      data = z.briefs = list;
      z.briefsAt = new Date();
      if (changed || stale) dirty = true;
      if (changed || stale || waiting || (first && !list.length)) drawTicker(list, added.length > 0);
      if (dirty) drawLists(list);
      breaking(list);
      document.dispatchEvent(new CustomEvent('zspan:briefs', { detail: { briefs: list, fresh: added, changed: changed || stale, at: z.briefsAt } }));
    }).catch(function () { /* offline or a bad file: keep what is on the page */ }).then(function () { busy = false; });
  }

  z.briefTime = timeEl;
  z.safeLink = safeLink;
  z.checkBriefs = check;

  tidy();
  pace();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(pace);
  // A page swapped in later comes with the lists it was built with: bring them up to date with what we already know.
  if (z.onPage) z.onPage(function () { if (data && dirty) drawLists(data); });
  check();
  setInterval(function () { if (!document.hidden) check(); }, EVERY);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastAt > 10000) check(); });
})();


/* ---- story.js ---- */
// Story page: the Copy link button, the phone's own Share sheet, and videos from other sites,
// which load only when the reader presses play.
// The start-up is in init(): js/site.js runs it now and again whenever a page is swapped in without a reload.
(function () {
  var timer = 0, timerEl = null; // the "Copied" message going back to "Copy link"

  // The address a reader would pass on: this page as they see it, without tracking extras.
  // In the click-around preview every page shares one address, so the story's own address is used there.
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s) { return window.zspan && window.zspan.t ? window.zspan.t(s) : s; }
  function linkOf(box) {
    var own = box.getAttribute('data-url') || '';
    if (window.ZSPAN_ROUTES && own) return own;
    return /^https?:$/.test(location.protocol) ? location.origin + location.pathname : (own || location.href);
  }

  function share(box) {
    if (box.getAttribute('data-st-on')) return; // already set up
    box.setAttribute('data-st-on', '1');
    var copy = box.querySelector('[data-st-copy]'); // not [data-copy]: js/player.js answers every press on one of those
    var label = box.querySelector('[data-st-copy-label]');
    var status = box.querySelector('[data-st-copy-status]');

    // The button's words stay short so the row never jumps; screen readers hear the full line.
    function say(ok) {
      if (label) label.textContent = ok ? t('Copied') : t('Not copied');
      if (status) status.textContent = ok ? t('Link copied') : t('The link could not be copied');
      clearTimeout(timer);
      timerEl = box;
      timer = setTimeout(function () {
        timerEl = null;
        if (label) label.textContent = t('Copy link');
        if (status) status.textContent = '';
      }, 2200);
    }
    function oldCopy() {
      var t = document.createElement('textarea');
      t.value = linkOf(box); t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(t);
      say(ok);
    }
    if (copy) copy.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(linkOf(box)).then(function () { say(true); }, oldCopy);
      else oldCopy();
    });

    var own = box.querySelector('[data-native]');
    if (own && typeof navigator.share === 'function') {
      own.hidden = false;
      own.addEventListener('click', function () {
        navigator.share({ title: box.getAttribute('data-title') || document.title, url: linkOf(box) }).catch(function () { /* closed without sharing */ });
      });
    }
  }

  // "Cite this story": opens a box with the story in every citation style (js/cite.js), each with its own Copy.
  function citing(btn) {
    if (btn.getAttribute('data-st-on')) return;
    btn.setAttribute('data-st-on', '1');
    var box = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', function () {
      var C = window.zspanCite;
      if (!C || !box) return;
      if (!box.firstChild) {
        var story = JSON.parse(box.getAttribute('data-story'));
        story.url = C.address(story.url);
        C.STYLES.forEach(function (x) {
          var made = C.make(x[0], story), row = document.createElement('div'), copy = document.createElement('button'), words = document.createElement(x[0] === 'bibtex' ? 'pre' : 'p'), name = document.createElement('h3');
          row.className = 'ct-row'; name.textContent = t(x[1]); words.innerHTML = made.html; words.className = 'ct-text';
          if (x[0] === 'bibtex') { words.tabIndex = 0; words.setAttribute('role', 'region'); words.setAttribute('aria-label', 'BibTeX'); }
          copy.type = 'button'; copy.className = 'ct-copy'; copy.textContent = t('Copy'); copy.setAttribute('aria-label', t('Copy {style}').replace('{style}', t(x[1])));
          var tell = document.createElement('span'); tell.className = 'st-sr'; tell.setAttribute('role', 'status');
          copy.addEventListener('click', function () {
            var done = function (ok) { copy.textContent = tell.textContent = ok ? t('Copied') : t('Not copied'); setTimeout(function () { copy.textContent = t('Copy'); tell.textContent = ''; }, 1800); };
            C.copy(x[0] === 'bibtex' ? '<pre>' + made.html + '</pre>' : made.html, made.text).then(function () { done(true); }, function () { done(false); });
          });
          row.append(name, copy, words, tell); box.appendChild(row);
        });
        var note = document.createElement('p'); note.className = 'ct-note';
        note.textContent = t("Today is the date you read it. Check the result against your school or publisher's guide."); box.appendChild(note);
      }
      box.hidden = !box.hidden;
      btn.setAttribute('aria-expanded', String(!box.hidden));
    });
  }

  // Only these players may be put on the page.
  var PLAYER = /^https:\/\/((www\.youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/|open\.spotify\.com\/embed\/\w+\/)[\w-]+|w\.soundcloud\.com\/player\/|geo\.dailymotion\.com\/player\.html)\?/;

  function embed(fig) {
    if (fig.getAttribute('data-st-on')) return;
    fig.setAttribute('data-st-on', '1');
    var go = fig.querySelector('[data-st-embed-go]'), frame = fig.querySelector('.st-embed-frame');
    var src = fig.getAttribute('data-src') || '';
    if (!go || !frame || !PLAYER.test(src)) return; // without this it stays a plain link to the video's own page
    go.setAttribute('role', 'button');
    function play() {
      var f = document.createElement('iframe');
      f.src = src;
      f.title = fig.getAttribute('data-title') || t('Video');
      f.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
      f.setAttribute('allowfullscreen', '');
      f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.textContent = '';
      frame.appendChild(f);
      fig.classList.add('is-on');
      try { f.focus(); } catch (e) { /* fine */ }
    }
    go.addEventListener('click', function (e) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab was asked for: the link opens the video's own page
      e.preventDefault();
      play();
    });
    go.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); play(); }
    });
  }

  function init() {
    // A message timer whose button has left the page has nothing to put back.
    if (timerEl && !document.documentElement.contains(timerEl)) { clearTimeout(timer); timer = 0; timerEl = null; }
    var boxes = document.querySelectorAll('[data-share]'), videos = document.querySelectorAll('[data-st-embed]');
    if (!boxes.length && !videos.length) return; // not a story page
    for (var i = 0; i < boxes.length; i++) share(boxes[i]);
    for (var j = 0; j < videos.length; j++) embed(videos[j]);
    document.querySelectorAll('[data-cite]').forEach(citing);
  }

  if (window.zspan && typeof window.zspan.onPage === 'function') window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ---- player.js ---- */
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


/* ---- shorts.js ---- */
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


/* ---- latest.js ---- */
// The live updates page (/latest/): section filter, "N new updates", Show older, copy link, jump to #b-<id>.
// The briefs themselves arrive through js/ticker.js (the "zspan:briefs" event, and zspan.briefs for a page opened later).
// Start-up is in init(), registered with zspan.onPage: it runs on a normal page load and again whenever
// a page is swapped in without a reload (the click-around preview), and does nothing on other pages.
(function () {
  var z = window.zspan = window.zspan || {};
  if (z.latestPage) return; // loaded twice: once is enough
  z.latestPage = true;
  var TZ = 'America/New_York';
  var S = null;    // everything about the feed that is on the page right now (null on other pages)
  var want = null; // a brief asked for just before this page opened: { id, at }

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  // The page's language (js/site.js): Spanish words, dates and links on the Spanish pages.
  function t(s, v) { return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function loc() { return z.locale || 'en-US'; }
  function cap(s) { return z.lang === 'es' ? s.charAt(0).toUpperCase() + s.slice(1) : s; } // Spanish day names: a capital at the start of a heading
  function onePage() { return !!window.ZSPAN_ROUTES; } // the click-around preview: its address bar belongs to the preview
  function calm() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function okTime(iso) { return !!iso && !isNaN(new Date(iso)); }
  function safe(link) { return z.safeLink ? z.safeLink(link) : ''; }
  function byId(id) { var n = document.getElementById('b-' + id); return n && S && S.feed.contains(n) ? n : null; }
  function idOf(li) { return li.id.slice(2); }
  function items() { return [].slice.call(S.feed.querySelectorAll('.lt-item')); }
  function match(section) { return !S.filter || section === S.filter; }
  function times() { if (z.times) z.times(S.feed); }

  function dayKey(iso) { return okTime(iso) ? new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) : ''; }
  // ["Today", "Sunday, December 20"], ["Yesterday", ...], or ["Friday", "December 18, 2026"] for older days.
  function dayParts(key) {
    if (!key) return [t('Earlier'), ''];
    var d = new Date(key + 'T12:00:00Z');
    var near = key === dayKey(Date.now()) ? t('Today') : key === dayKey(Date.now() - 86400000) ? t('Yesterday') : '';
    if (near) return [near, cap(d.toLocaleDateString(loc(), { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }))];
    return [cap(d.toLocaleDateString(loc(), { weekday: 'long', timeZone: 'UTC' })), d.toLocaleDateString(loc(), { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })];
  }
  function dayHead(h, key) {
    var parts = dayParts(key);
    h.textContent = '';
    h.appendChild(el('span', 'lt-day-name', parts[0]));
    if (parts[1]) { h.appendChild(document.createTextNode(' ')); h.appendChild(el('span', 'lt-day-date', parts[1])); }
  }
  function nameDays() { S.feed.querySelectorAll('.lt-day').forEach(function (s) { dayHead(s.querySelector('.lt-day-h'), s.getAttribute('data-day')); }); }

  // The same markup templates/latest.js writes, built from plain text only.
  function item(b) {
    var li = el('li', 'brief lt-item' + (b.breaking ? ' is-breaking' : ''));
    li.id = 'b-' + b.id;
    li.setAttribute('data-section', b.section || '');
    var top = el('p', 'brief-top lt-top');
    if (okTime(b.time)) {
      top.appendChild(el('span', 'lt-clock', new Date(b.time).toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit', timeZone: TZ }) + ' ET'));
      if (z.briefTime) top.appendChild(z.briefTime(b.time, 'brief-time lt-ago'));
    }
    if (b.section) {
      var name = S.names[b.section] || b.sectionName, sec = el(S.names[b.section] ? 'a' : 'span', 'brief-sec lt-sec', name || b.section);
      if (S.names[b.section]) sec.setAttribute('href', (z.href || String)('/section/' + encodeURIComponent(b.section) + '/'));
      top.appendChild(sec);
    }
    li.appendChild(top);
    var text = el('p', 'brief-text lt-text');
    if (b.inEnglish) text.setAttribute('lang', 'en');
    if (b.breaking) { text.appendChild(el('b', 'tag-breaking', t('Breaking'))); text.appendChild(document.createTextNode(' ')); }
    text.appendChild(document.createTextNode(b.text));
    li.appendChild(text);
    var acts = el('p', 'lt-acts'), link = safe(b.link);
    if (link) {
      var more = el('a', 'lt-more', t('Read more') + ' '), arrow = el('span', '', '\u2192');
      arrow.setAttribute('aria-hidden', 'true');
      more.appendChild(arrow);
      more.setAttribute('href', link);
      acts.appendChild(more);
    }
    var copy = el('a', 'lt-copy', t('Copy link'));
    copy.setAttribute('href', '#b-' + b.id);
    copy.setAttribute('aria-label', t('Copy a link to this update'));
    acts.appendChild(copy);
    li.appendChild(acts);
    return li;
  }
  // What an entry says, to spot one that was corrected after it went up.
  function said(b) { return [b.text, b.breaking ? 1 : 0, b.section || '', safe(b.link), okTime(b.time) ? b.time : ''].join('\u0001'); }
  function shows(li) {
    var t = li.querySelector('.lt-text'), more = li.querySelector('.lt-more'), time = li.querySelector('time');
    return [t && t.lastChild ? t.lastChild.textContent : '', li.classList.contains('is-breaking') ? 1 : 0, li.getAttribute('data-section') || '',
      more ? more.getAttribute('href') : '', time ? time.getAttribute('datetime') : ''].join('\u0001');
  }

  // Put a brief in its day, keeping newest first.
  function place(b, fresh) {
    var key = dayKey(b.time), day = null, days = S.feed.querySelectorAll('.lt-day');
    for (var i = 0; i < days.length; i++) if (days[i].getAttribute('data-day') === key) day = days[i];
    if (!day) {
      day = el('section', 'lt-day');
      day.setAttribute('data-day', key);
      var h = el('h2', 'lt-day-h');
      dayHead(h, key);
      day.appendChild(h);
      day.appendChild(el('ol', 'briefs lt-list'));
      var before = null;
      for (var j = 0; j < days.length && !before; j++) if (days[j].getAttribute('data-day') < key) before = days[j];
      S.feed.insertBefore(day, before);
    }
    var list = day.querySelector('.lt-list'), li = item(b), at = new Date(b.time).getTime(), next = null, rows = list.children;
    for (var r = 0; r < rows.length && !next; r++) {
      var t = rows[r].querySelector('time');
      if (t && new Date(t.getAttribute('datetime')).getTime() < at) next = rows[r];
    }
    if (fresh) { li.classList.add('is-new'); li.setAttribute('data-new', String(Date.now())); }
    list.insertBefore(li, next);
    var tab = S.tabs && b.section ? [].filter.call(S.tabs.children, function (c) { return c.getAttribute('data-section') === b.section; })[0] : null;
    if (tab) { tab.hidden = false; S.tabs.hidden = false; }
    return li;
  }
  function drop(li) { var ol = li.parentNode; li.remove(); if (ol && !ol.children.length && ol.parentNode) ol.parentNode.remove(); }

  // From the newest data: what is waiting to be shown (newer than the page's oldest brief) and what is older than the page.
  function sortOut() {
    var list = S.data || [], lastOn = -1;
    list.forEach(function (b, i) { if (byId(b.id)) lastOn = i; });
    S.pending = [];
    S.rest = [];
    list.forEach(function (b, i) { if (!byId(b.id)) (i > lastOn ? S.rest : S.pending).push(b); });
  }

  // Shows what fits the chosen section, then sets every control around the feed to match.
  function refresh() {
    var shown = 0, now = Date.now();
    // "New" lasts two minutes: one that was filtered out until later does not flash as new when it is finally shown.
    S.feed.querySelectorAll('.lt-item.is-new').forEach(function (li) { if (now - Number(li.getAttribute('data-new') || 0) > 120000) li.classList.remove('is-new'); });
    S.feed.querySelectorAll('.lt-day').forEach(function (day) {
      var any = 0;
      day.querySelectorAll('.lt-item').forEach(function (li) {
        var on = match(li.getAttribute('data-section'));
        li.hidden = !on;
        if (on) any++;
      });
      day.hidden = !any;
      shown += any;
    });
    if (S.tabs) [].forEach.call(S.tabs.children, function (c) { c.setAttribute('aria-pressed', String((c.getAttribute('data-section') || '') === S.filter)); });

    var waiting = S.pending.filter(function (b) { return match(b.section); }).length;
    if (!waiting && S.pending.length) return release(false); // nothing the reader can see would move: just add them
    if (S.newBtn) {
      S.newBtn.hidden = !waiting;
      if (waiting) S.newBtn.textContent = waiting === 1 ? t('1 new update') : t('{n} new updates', { n: waiting });
    }
    var older = S.rest.filter(function (b) { return match(b.section); }).length;
    if (S.data) { // until the data is in, the page's own Show older button stays as it was built
      if (S.older) S.older.hidden = !older;
      if (S.olderBtn && older) S.olderBtn.textContent = Math.min(older, S.page) === 1 ? t('Show 1 older update') : t('Show {n} older updates', { n: Math.min(older, S.page) });
      if (S.end) S.end.hidden = !!older || !shown;
    }
    if (S.none) {
      S.none.hidden = shown > 0 || waiting > 0 || older > 0;
      if (!shown) S.none.textContent = S.filter ? t('No updates in this section yet.') : t('No updates yet. Check back soon.');
    }
  }

  // The "N new updates" button: put the waiting briefs in, newest on top. quiet: without the "new" bar beside them.
  function release(scroll, quiet) {
    var first = null;
    S.pending.slice().sort(function (a, b) { return new Date(a.time) - new Date(b.time); }).forEach(function (b) { if (!byId(b.id)) first = place(b, !quiet); });
    S.pending = [];
    times();
    refresh();
    if (scroll && first) {
      first.setAttribute('tabindex', '-1');
      first.focus({ preventScroll: true }); // the keyboard carries on from the newest update
      var top = S.feed.getBoundingClientRect().top + window.pageYOffset - 150;
      window.scrollTo({ top: Math.max(0, top), behavior: calm() ? 'instant' : 'smooth' });
    }
  }

  // "Show older updates": the next page of briefs that fit the chosen section. Returns the first one added.
  function older() {
    var added = 0, first = null;
    while (S.rest.length && added < S.page) {
      var b = S.rest.shift(), li = place(b, false);
      if (match(b.section)) { added++; if (!first) first = li; }
    }
    times();
    refresh();
    return first;
  }
  // A section with only a few briefs on the page: bring in older ones until it has a page's worth.
  function fill() {
    var guard = 0;
    while (guard++ < 200 && S.rest.some(function (b) { return match(b.section); }) &&
      items().filter(function (li) { return !li.hidden; }).length < S.page) older();
  }

  // Makes sure one brief is on the page and in view of the filter. Returns it, or null when there is no such brief.
  function reveal(id) {
    id = String(id);
    if (S.pending.some(function (b) { return String(b.id) === id; })) release(false);
    var li = byId(id);
    if (!li) {
      var at = -1;
      S.rest.forEach(function (b, i) { if (String(b.id) === id) at = i; });
      if (at < 0) return null;
      // Everything down to it, so there are no holes, and a few after it, so it can sit at the top of the screen.
      S.rest.splice(0, at + 1 + 6).forEach(function (b) { place(b, false); });
      times();
      li = byId(id);
    }
    if (li && !match(li.getAttribute('data-section'))) S.filter = '';
    refresh();
    return li;
  }
  function mark(li) {
    S.feed.querySelectorAll('.is-target').forEach(function (x) { if (x !== li) x.classList.remove('is-target'); });
    li.classList.add('is-target');
  }
  function jump(id, smooth) {
    var li = reveal(id);
    if (!li) { if (!S.data) S.wantId = id; return; } // not in the page: look again when the data is in
    mark(li);
    li.scrollIntoView({ block: 'start', behavior: smooth && !calm() ? 'smooth' : 'instant' });
  }
  // Arriving on /latest/#b-<id>. Any other hash is not ours and is left alone.
  function fromHash(smooth) {
    if (!S || onePage()) return;
    var m = /^#b-(.+)$/.exec(location.hash || '');
    if (!m) return;
    var id = m[1];
    try { id = decodeURIComponent(id); } catch (e) { /* use it as written */ }
    jump(id, smooth);
  }

  // Safari does not keep the reader's place when something above them changes height (other browsers do):
  // there, once the reader is down in the feed, move the page by the same amount so the words being read stay put.
  var anchored = !!(window.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));
  function steady(fn) {
    if (anchored || S.feed.getBoundingClientRect().top >= 0) return fn();
    var ref = null, top = 0, list = items();
    for (var i = 0; i < list.length && !ref; i++) if (!list[i].hidden && list[i].getBoundingClientRect().bottom > 0) { ref = list[i]; top = ref.getBoundingClientRect().top; }
    fn();
    var by = ref && document.contains(ref) ? ref.getBoundingClientRect().top - top : 0;
    if (by) { var root = document.documentElement, was = root.style.scrollBehavior; root.style.scrollBehavior = 'auto'; window.scrollBy(0, by); root.style.scrollBehavior = was; }
  }

  function onBriefs(list, at) {
    if (!S || !Array.isArray(list)) return;
    var firstLook = !S.data;
    S.data = list;
    // Said in Eastern time, like every clock in the feed.
    if (S.checked && at && at.toLocaleTimeString) S.checked.textContent = t('Last checked {time} ET.', { time: at.toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit', timeZone: TZ }) });
    var here = {};
    list.forEach(function (b) { here[b.id] = b; });
    steady(function () {
      items().forEach(function (li) {
        var b = here[idOf(li)];
        if (!b) return drop(li); // withdrawn
        if (shows(li) !== said(b)) { // corrected after it was posted: swap it in place
          var fresh = item(b);
          fresh.hidden = li.hidden;
          if (li.classList.contains('is-target')) fresh.classList.add('is-target');
          li.parentNode.replaceChild(fresh, li);
        }
      });
      sortOut();
      // The page is older than the news (it was opened from a cache, or after the ticker had already heard something):
      // nobody has read it yet, so the newer updates go straight in, without the button or the "new" bar.
      if (firstLook && S.pending.length) release(false, true);
    });
    if (!items().length && S.rest.length) older(); // the page came with no briefs: show the first page now
    if (S.wantOlder) { clearTimeout(S.olderTimer); S.wantOlder = false; if (S.olderNote) S.olderNote.textContent = ''; focusOn(older()); }
    times();
    refresh();
    if (S.wantId != null) { var id = S.wantId; S.wantId = null; var li = reveal(id); if (li) { mark(li); li.scrollIntoView({ block: 'start', behavior: 'instant' }); } }
  }
  function focusOn(li) { if (li) { li.setAttribute('tabindex', '-1'); li.focus({ preventScroll: true }); } }

  function copyLink(a) {
    var li = a.closest('.lt-item'), hash = a.getAttribute('href');
    var link = onePage() ? location.href.split('#')[0] + (z.lang === 'es' ? '#es-latest' : '#latest') : location.origin + location.pathname + hash;
    if (!onePage()) { try { history.replaceState(null, '', hash); } catch (err) { /* fine */ } }
    if (li) mark(li);
    var done = function (ok) {
      if (!S) return;
      if (S.copied && S.copied !== a) S.copied.textContent = t('Copy link');
      clearTimeout(S.copyTimer);
      S.copied = a;
      a.textContent = ok ? t('Link copied') : onePage() ? t('Not copied') : t('Link is in the address bar');
      S.copyTimer = setTimeout(function () { a.textContent = t('Copy link'); }, 2200);
    };
    var old = function () { // browsers without the clipboard permission
      var t = document.createElement('textarea'), ok = false;
      t.value = link; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(t);
      a.focus({ preventScroll: true });
      done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(function () { done(true); }, old);
    else old();
  }

  function stop() {
    if (!S) return;
    clearInterval(S.dayTimer);
    clearTimeout(S.copyTimer);
    clearTimeout(S.olderTimer);
    S = null;
  }

  function init() {
    var feed = document.querySelector('[data-lt-feed]');
    if (!feed) { stop(); return; }       // another page
    if (S && S.feed === feed) return;    // this feed is already set up
    stop();
    var root = feed.closest('.lt') || document;
    S = {
      feed: feed, tabs: root.querySelector('[data-lt-tabs]'), newBtn: root.querySelector('[data-lt-new]'), none: root.querySelector('[data-lt-none]'),
      checked: root.querySelector('[data-lt-checked]'), older: root.querySelector('[data-lt-older]'), olderBtn: root.querySelector('[data-lt-older-btn]'),
      olderNote: root.querySelector('[data-lt-older-note]'), end: root.querySelector('[data-lt-end]'),
      page: parseInt(feed.getAttribute('data-page'), 10) || 30, filter: '', pending: [], rest: [], data: null, names: {},
      wantId: null, wantOlder: false, dayTimer: 0, copyTimer: 0, olderTimer: 0, copied: null
    };
    var me = S;

    if (S.tabs) {
      [].forEach.call(S.tabs.children, function (c) { if (c.getAttribute('data-section')) S.names[c.getAttribute('data-section')] = c.textContent; });
      // Only worth showing when there is something to choose between: "All" and at least one section.
      S.tabs.hidden = ![].some.call(S.tabs.children, function (c) { return c.getAttribute('data-section') && !c.hidden; });
      S.tabs.addEventListener('click', function (e) {
        var c = e.target.closest('.lt-tab');
        if (!c || S !== me) return;
        S.filter = c.getAttribute('data-section') || '';
        if (S.pending.length) release(false); else refresh();
        fill();
      });
    }
    if (S.newBtn) S.newBtn.addEventListener('click', function () { if (S === me) release(true); });
    if (S.olderBtn) S.olderBtn.addEventListener('click', function () {
      if (S !== me) return;
      if (S.data) { focusOn(older()); return; }
      // The data has not arrived yet (slow or lost connection): ask again and wait for it.
      S.wantOlder = true;
      if (S.olderNote) S.olderNote.textContent = t('Loading older updates...');
      if (z.checkBriefs) z.checkBriefs();
      clearTimeout(S.olderTimer);
      S.olderTimer = setTimeout(function () {
        if (S !== me || !S.wantOlder) return;
        S.wantOlder = false;
        if (S.olderNote) S.olderNote.textContent = t('Older updates could not load. Check your connection and try again.');
      }, 6000);
    });
    feed.addEventListener('click', function (e) {
      var a = e.target.closest('.lt-copy');
      if (!a || S !== me) return;
      e.preventDefault();
      copyLink(a);
    });

    nameDays();
    S.dayTimer = setInterval(function () { // "Today" becomes "Yesterday" at midnight
      if (S !== me || !document.contains(feed)) { if (S === me) stop(); else clearInterval(me.dayTimer); return; }
      nameDays();
    }, 600000);

    if (z.briefs) onBriefs(z.briefs, z.briefsAt); // the ticker already has the data (a page opened later)
    if (want && Date.now() - want.at < 8000) { var li = reveal(want.id); if (li) mark(li); else if (!S.data) S.wantId = want.id; }
    else if (!onePage() && location.hash) setTimeout(function () { if (S === me) fromHash(false); }, 60);
    want = null;
  }

  // These three listen on the document, once, and do nothing unless the feed is on the page.
  document.addEventListener('zspan:briefs', function (e) { var d = e.detail || {}; onBriefs(d.briefs, d.at); });
  window.addEventListener('hashchange', function () { fromHash(true); });
  // A link to one brief (the ticker, the Breaking bar): make sure that brief is on the page before the browser
  // or the preview goes looking for it. Opening the page from elsewhere, remember which one was asked for.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    var m = a ? /^(?:\/es[\/-])?\/?latest\/?#b-(.+)$/.exec(a.getAttribute('href') || '') : null;
    if (!m) return;
    var id = m[1];
    try { id = decodeURIComponent(id); } catch (err) { /* use it as written */ }
    if (S && document.contains(S.feed)) { var li = reveal(id); if (li) mark(li); }
    else want = { id: id, at: Date.now() };
  });

  if (z.onPage) z.onPage(init); else init();
})();


/* ---- search.js ---- */
// The search page: reads /data/search.json once, then finds matches as you type.
// Start-up is in init(), registered with zspan.onPage: it runs on a normal page load and again whenever
// the page is swapped in without a reload (the click-around preview), and does nothing on other pages.
(function () {
  var z = window.zspan = window.zspan || {};
  if (z.searchPage) return; // loaded twice: once is enough
  z.searchPage = true;
  var index = null, failed = false, loading = false; // the index is kept for as long as the tab is open
  var S = null; // the search box that is on the page right now (null on other pages)
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s, v) { return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  // What a search shows, in this order: [key in the index, heading, how many before "Show all"].
  var GROUPS = [['stories', t('Stories'), 8], ['events', t('Live coverage'), 4], ['topics', t('Topics'), 12], ['videos', t('Video'), 4], ['briefs', t('Updates|search'), 6]];
  var HINT = t('Type a word or two. Results show up as you type.');
  var DOWN = t('Search could not load just now. Check your connection and try again.');

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function onePage() { return !!window.ZSPAN_ROUTES; } // the click-around preview: its address bar belongs to the preview
  function fold(s) { s = String(s || '').toLowerCase(); return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s; }
  function wordsOf(q) {
    var seen = {};
    return fold(q).split(/[^a-z0-9\u00c0-\uffff]+/).filter(function (w) { if (!w || seen[w]) return false; seen[w] = 1; return true; }).slice(0, 8);
  }
  // Where the typed word starts a word in the text, from a given place on (-1 when it does not).
  // Matches start at the front of a word: "trans" finds "transit", but "older" does not find "placeholder".
  function startAt(text, w, from) {
    var i = text.indexOf(w, from || 0);
    while (i > 0 && /[a-z0-9]/.test(text.charAt(i - 1))) i = text.indexOf(w, i + 1);
    return i;
  }
  // How well one word matches one piece of text: the whole word (3) or the start of a word (2).
  function hit(text, w) {
    var i = startAt(text, w), best = 0;
    while (i > -1 && best < 3) {
      best = Math.max(best, i + w.length >= text.length || !/[a-z0-9]/.test(text.charAt(i + w.length)) ? 3 : 2);
      i = startAt(text, w, i + 1);
    }
    return best;
  }
  function score(it, words) {
    var total = 0;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var s = hit(it._t, w) * 6 + hit(it._d, w) * 2 + hit(it._s, w) * 2 + hit(it._k, w) * 1.5 + hit(it._b, w);
      if (!s) return 0; // every word has to be somewhere
      total += s;
    }
    if (words.length > 1 && it._t.indexOf(words.join(' ')) > -1) total += 8; // the phrase as typed, in the title
    return total;
  }
  // Best match first; then anything live or breaking; then the newest.
  function find(list, words) {
    return list.map(function (it) { return { it: it, s: score(it, words) }; }).filter(function (r) { return r.s > 0; })
      .sort(function (a, b) { return b.s - a.s || (b.it.x || 0) - (a.it.x || 0) || new Date(b.it.at || 0) - new Date(a.it.at || 0); }).map(function (r) { return r.it; });
  }

  // Text with the matched words in <mark>, built from text nodes only (nothing is read as HTML).
  function marked(text, words) {
    var box = document.createDocumentFragment(), src = String(text || ''), low = fold(src), spans = [];
    if (low.length !== src.length) { box.appendChild(document.createTextNode(src)); return box; }
    words.forEach(function (w) {
      for (var i = startAt(low, w); i > -1; i = startAt(low, w, i + 1)) spans.push([i, i + w.length]);
    });
    spans.sort(function (a, b) { return a[0] - b[0]; });
    var at = 0;
    spans.forEach(function (sp) {
      if (sp[1] <= at) return;
      var from = Math.max(sp[0], at);
      if (from > at) box.appendChild(document.createTextNode(src.slice(at, from)));
      box.appendChild(el('mark', 'sr-mark', src.slice(from, sp[1])));
      at = sp[1];
    });
    if (at < src.length) box.appendChild(document.createTextNode(src.slice(at)));
    return box;
  }
  // A short piece of the text around the first matched word, for when the match is not in the title or dek.
  function snippet(it, words) {
    if (!it.b) return '';
    for (var i = 0; i < words.length; i++) {
      if (startAt(it._t, words[i]) > -1 || startAt(it._d, words[i]) > -1) continue;
      var at = startAt(it._b, words[i]);
      if (at < 0 || it._b.length !== it.b.length) continue;
      var from = Math.max(0, at - 60), to = Math.min(it.b.length, at + 110);
      if (from > 0) from = it.b.indexOf(' ', from) + 1;
      return (from > 0 ? '... ' : '') + it.b.slice(from, to).trim() + (to < it.b.length ? ' ...' : '');
    }
    return '';
  }
  function dur(sec) { return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }
  function safe(u) { return typeof u === 'string' && /^\/(?!\/)/.test(u) ? u : '/'; }
  function link(it, words, cls) { var a = el('a', cls); a.setAttribute('href', safe(it.u)); a.appendChild(marked(it.t, words)); return a; }

  function row(kind, it, words) {
    var li = el('li', 'sr-item sr-' + kind);
    if (kind === 'topics') { // a topic is a plain link: its name, then how many stories it holds
      li.appendChild(link(it, words, 'sr-link sr-topic'));
      if (it.n) li.appendChild(el('span', 'sr-topic-n', it.n === 1 ? t('1 story') : t('{n} stories', { n: it.n })));
      return li;
    }
    var meta = el('p', 'sr-meta');
    if (kind === 'events') {
      var tag = el('span', 'sr-tag' + (it.x ? ' is-live' : ''));
      if (it.x) { var dot = el('i'); dot.setAttribute('aria-hidden', 'true'); tag.appendChild(dot); }
      tag.appendChild(document.createTextNode(it.x ? t('Live') : t('Ended|badge')));
      meta.appendChild(tag);
    }
    if (kind === 'briefs' && it.x) meta.appendChild(el('b', 'tag-breaking', t('Breaking')));
    if (it.s) meta.appendChild(el('span', 'kicker', it.s));
    if (kind === 'videos') meta.appendChild(el('span', 'sr-kind', t('Video') + (it.n ? ' \u00b7 ' + dur(it.n) : '')));
    if (kind === 'stories' && it.l === 'en') meta.appendChild(el('span', 'en-tag', t('In English')));
    if (it.at && z.briefTime) {
      if (kind === 'events') meta.appendChild(el('span', 'sr-when', it.x ? t('Updated') : t('Ended')));
      meta.appendChild(z.briefTime(it.at, 'sr-time'));
    }
    li.appendChild(meta);
    if (kind === 'briefs') {
      var p = el('p', 'sr-brief');
      p.appendChild(link(it, words, 'sr-link'));
      li.appendChild(p);
      return li;
    }
    var h = el('h3', 'sr-head');
    h.appendChild(link(it, words, 'sr-link'));
    if (it.l === 'en') h.setAttribute('lang', 'en');
    li.appendChild(h);
    if (it.d) { var d = el('p', 'sr-dek'); d.appendChild(marked(it.d, words)); li.appendChild(d); }
    var snip = snippet(it, words);
    if (snip) { var s = el('p', 'sr-snip'); s.appendChild(marked(snip, words)); li.appendChild(s); }
    return li;
  }

  function show() {
    if (!S) return;
    var q = S.input.value.trim(), words = wordsOf(q);
    if (S.clear) S.clear.hidden = !S.input.value;
    if (!onePage()) { try { history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); } catch (e) { /* fine */ } }
    S.out.textContent = '';
    if (!words.length) {
      S.status.textContent = '';
      S.idle.hidden = false;
      S.hint.textContent = failed ? DOWN : HINT;
      return;
    }
    if (!index) {
      S.status.textContent = failed ? '' : t('Searching...');
      S.idle.hidden = !failed;
      if (failed) S.hint.textContent = DOWN;
      return;
    }
    var total = 0, box = document.createDocumentFragment();
    GROUPS.forEach(function (g) {
      var found = find(index[g[0]] || [], words);
      if (!found.length) return;
      total += found.length;
      var sec = el('section', 'sr-group sr-group-' + g[0]), head = el('h2', 'sr-group-h', g[1] + ' '), list = el('ol', 'sr-list');
      head.appendChild(el('span', 'sr-count', String(found.length)));
      var all = S.open[g[0]] || found.length <= g[2] + 2;
      found.slice(0, all ? found.length : g[2]).forEach(function (it) { list.appendChild(row(g[0], it, words)); });
      sec.appendChild(head);
      sec.appendChild(list);
      if (!all) {
        var btn = el('button', 'btn btn-ghost sr-more', t('Show all {n}', { n: found.length }));
        btn.type = 'button';
        btn.addEventListener('click', function () {
          if (!S) return;
          S.open[g[0]] = 1;
          show();
          var next = S.out.querySelectorAll('.sr-group-' + g[0] + ' .sr-item')[g[2]], a = next && next.querySelector('a');
          if (a) a.focus({ preventScroll: true }); // the keyboard carries on from the first result that was hidden
        });
        sec.appendChild(btn);
      }
      box.appendChild(sec);
    });
    S.out.appendChild(box);
    if (z.times) z.times(S.out);
    S.idle.hidden = total > 0;
    S.status.textContent = total ? (total === 1 ? t('1 result for \u201c{q}\u201d', { q: q }) : t('{n} results for \u201c{q}\u201d', { n: total, q: q })) : '';
    if (!total) S.hint.textContent = t('Nothing found for \u201c{q}\u201d. Check the spelling, or try fewer or different words.', { q: q });
  }

  function prep(list) {
    (Array.isArray(list) ? list : []).forEach(function (it) { it._t = fold(it.t); it._d = fold(it.d); it._s = fold(it.s); it._k = fold(it.k); it._b = fold(it.b); });
    return Array.isArray(list) ? list : [];
  }
  function load() {
    if (index || loading || !window.fetch) return;
    loading = true;
    failed = false;
    fetch(z.data ? z.data('/data/search.json') : '/data/search.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (data) {
      var made = {};
      GROUPS.forEach(function (g) { made[g[0]] = prep(data && data[g[0]]); });
      index = made;
    }).catch(function () { failed = true; }).then(function () { loading = false; show(); });
  }

  function stop() { if (S) clearTimeout(S.timer); S = null; }

  function init() {
    var input = document.getElementById('sr-q'), out = document.querySelector('[data-sr-results]');
    if (!input || !out) { stop(); return; }  // another page
    if (S && S.input === input) return;      // this box is already set up
    stop();
    var root = input.closest('.sr') || document;
    S = {
      input: input, out: out, form: root.querySelector('[data-sr-form]'), status: root.querySelector('[data-sr-status]') || el('p'),
      idle: root.querySelector('[data-sr-idle]') || el('div'), hint: root.querySelector('[data-sr-hint]') || el('p'),
      clear: root.querySelector('[data-sr-clear]'), open: {}, timer: 0
    };
    var me = S;
    input.addEventListener('input', function () {
      if (S !== me) return;
      S.open = {};
      if (failed) load(); // the index did not arrive last time: try again
      clearTimeout(S.timer);
      S.timer = setTimeout(function () { if (S === me) show(); }, 70);
    });
    if (S.form) S.form.addEventListener('submit', function (e) {
      e.preventDefault(); // the results are already on the page
      if (S !== me) return;
      clearTimeout(S.timer);
      show();
      input.blur(); // puts a phone's keyboard away so the results can be seen
    });
    if (S.clear) S.clear.addEventListener('click', function () { if (S !== me) return; input.value = ''; S.open = {}; show(); input.focus(); });

    var q = '';
    if (!onePage()) { try { q = new URLSearchParams(location.search).get('q') || ''; } catch (e) { /* old browser */ } }
    if (q) input.value = q.slice(0, 200);
    show();
    load();
    // A page swapped in without a reload does not get the box's autofocus: put the cursor there.
    var at = document.activeElement;
    if (!at || at === document.body || !document.contains(at) || (at.closest && at.closest('.mast, .tabbar'))) { try { input.focus({ preventScroll: true }); } catch (e) { /* fine */ } }
  }

  if (z.onPage) z.onPage(init); else init();
})();


/* ---- event.js ---- */
// Live coverage of one event: /live-updates/<url-name>/, drawn by templates/event.js.
// While a live page is open it re-reads /data/events/<url-name>.json every 30 seconds, and as soon as the tab is
// back in view, and brings in what changed without a reload:
//   - new updates wait behind an "N new updates" button, so the page never jumps under the reader. They go straight
//     in only when the reader is at (or above) the top of the stream, where they would see them arrive.
//   - an update that was edited is swapped in place, one that was withdrawn is taken out
//   - the Updated time, the count, What we know, the key moments; when coverage ends, the badge and the
//     "This live coverage has ended" block, and the checking stops
// Also: Newest first / Oldest first, Key moments only, Copy link, Share, YouTube and Vimeo that load on a press,
// and arriving on #e-<id> (the page scrolls to that update and marks it).
// The markup of one update is written twice: entry() in templates/event.js and item() here. Keep the two the same.
// blocks(), line(), sig() and dayKey() are in lib/event.js too, and must give the same answers.
// Start-up is in init(), registered with zspan.onPage: it runs on a normal page load and again whenever a page is
// swapped in without a reload (the click-around preview), and does nothing on other pages.
(function () {
  var z = window.zspan = window.zspan || {};
  if (z.eventPage) return; // loaded twice: once is enough
  z.eventPage = true;

  var EVERY = 30000;     // how often an open live page looks for news
  var LONGEST = 300000;  // after failed tries it waits longer each time, up to this
  var NEW_FOR = 600000;  // an update that came in while the page was open keeps its New label this long
  var FLAG_FOR = 600000; // how long "Updated" stays beside What we know after it changed
  var TZ = 'America/New_York';
  // Browsers that keep the reader's place by themselves when something above them changes height. Safari does
  // not, so there the page measures and moves itself (holdPlace). zspanNoAnchor forces that path, for testing.
  var anchored = !window.zspanNoAnchor && !!(window.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));
  var S = null;       // the live coverage page that is open right now (null on other pages)
  var moved = false;  // the reader has scrolled or pressed something since the page opened

  // ---- Small helpers ----
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; }
  // The page's language (js/site.js): Spanish words, dates and links on the Spanish pages.
  function t(s, v) { return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function loc() { return z.locale || 'en-US'; }
  function onePage() { return !!window.ZSPAN_ROUTES; } // the click-around preview: its address bar belongs to the preview
  function calm() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function list(x) { return Array.isArray(x) ? x : []; }
  function has(v) { return typeof v === 'string' ? v.trim() !== '' : v != null && v !== false; }
  function okTime(iso) { return has(iso) && !isNaN(new Date(iso)); }
  function okLink(u) { return typeof u === 'string' && /^(https?:\/\/|\/(?!\/))/i.test(u); }
  function plural(n, one) { return t(n === 1 ? '{n} ' + one : '{n} ' + one + 's', { n: n }); }
  function q(sel) { return S.root.querySelector(sel); }
  function setText(node, text) { if (node && has(text) && node.textContent !== String(text)) node.textContent = String(text); }
  function ago(node) { if (node && z.times) z.times(node); }

  // ---- The same rules as lib/event.js ----
  function blocks(x) { return Array.isArray(x && x.body) ? x.body : typeof (x && x.body) === 'string' ? x.body.split(/\n\s*\n/) : []; }
  function kindOf(x) { return x.kind === 'key' ? 'key' : x.kind === 'catchup' ? 'catchup' : x.kind === 'correction' ? 'fix' : ''; }
  var KIND_LABEL = { key: 'Key moment', catchup: 'Catch up', fix: 'Correction' }; // through t() when shown
  function clip(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '').replace(/[.,;:!?]+$/, '') + '\u2026';
  }
  function words(b) {
    if (typeof b === 'string') return b;
    if (!b || typeof b !== 'object') return '';
    if (has(b.h)) return b.h;
    if (has(b.quote)) return b.quote;
    if (Array.isArray(b.list)) return b.list.filter(has)[0] || '';
    return '';
  }
  // One line that stands for an update: its headline, or else its first words.
  function line(x, n) {
    if (has(x.title)) return clip(x.title, n);
    var all = blocks(x);
    for (var i = 0; i < all.length; i++) if (has(words(all[i]))) return clip(words(all[i]), n);
    return '';
  }
  function part(b) {
    if (typeof b === 'string') return b;
    if (!b || typeof b !== 'object') return 0;
    if (has(b.h)) return ['h', b.h];
    if (has(b.quote)) return ['q', b.quote, b.by || ''];
    if (Array.isArray(b.list)) return ['l'].concat(b.list);
    if (has(b.video)) return ['v', b.video];
    if (has(b.image)) return ['i', b.image, b.alt || '', b.caption || '', b.credit || ''];
    if (has(b.youtube)) return ['y', b.youtube, b.caption || ''];
    if (has(b.vimeo)) return ['m', b.vimeo, b.caption || ''];
    if (has(b.embed)) return ['e', b.embed, b.caption || ''];
    return 0;
  }
  // A short fingerprint of an update, to spot one that was edited after it went up (the page carries the one
  // lib/event.js worked out in data-ev-sig).
  function sig(x) {
    var s = JSON.stringify([String(x.id), x.time || '', x.title || '', x.kind || 'update', x.by || '', blocks(x).map(part)]);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  var dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  function dayKey(iso) {
    var d = new Date(iso), p = {};
    if (isNaN(d)) return '';
    dayFmt.formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return p.year + '-' + p.month + '-' + p.day;
  }
  function dayName(key) {
    if (!key) return t('Earlier');
    var s = new Date(key + 'T12:00:00Z').toLocaleDateString(loc(), { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    return z.lang === 'es' ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }
  function clock(iso) { return new Date(iso).toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit', timeZone: TZ }) + ' ET'; }
  function date(iso) { return new Date(iso).toLocaleDateString(loc(), { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ }); }
  function stamp(iso) { return clock(iso) + ' \u00b7 ' + date(iso); } // the words of time() in lib/h.js
  function dur(sec) { sec = Math.round(sec || 0); var s = sec % 60; return Math.floor(sec / 60) + ':' + (s < 10 ? '0' : '') + s; }
  function ytId(v) {
    var s = String(v == null ? '' : v).trim(), ok = function (x) { return /^[\w-]{6,20}$/.test(x || '') ? x : ''; };
    if (ok(s)) return s;
    try {
      var u = new URL(s), host = u.hostname.replace(/^(www|m|music)\./, '');
      if (host === 'youtu.be') return ok(u.pathname.split('/')[1]);
      if (/^youtube(-nocookie)?\.com$/.test(host)) return ok(u.searchParams.get('v')) || ok((u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1]);
    } catch (e) { /* not a link */ }
    return '';
  }
  function vimeoId(v) {
    var s = String(v == null ? '' : v).trim();
    if (/^\d{4,12}$/.test(s)) return s;
    try { var u = new URL(s); if (/(^|\.)vimeo\.com$/.test(u.hostname)) return (u.pathname.match(/\/(\d{4,12})(?:\/|$)/) || [])[1] || ''; } catch (e) { /* not a link */ }
    return '';
  }
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  var SOCIAL = [[/(^|\.)(x|twitter)\.com$/, 'Post on X'], [/(^|\.)tiktok\.com$/, 'Video on TikTok'], [/(^|\.)instagram\.com$/, 'Post on Instagram'],
    [/(^|\.)threads\.(net|com)$/, 'Post on Threads'], [/(^|\.)bsky\.app$/, 'Post on Bluesky'], [/(^|\.)facebook\.com$/, 'Post on Facebook'], [/(^|\.)reddit\.com$/, 'Post on Reddit']];

  // ---- Drawing: the same markup as templates/event.js, built from plain text only ----
  function timeEl(iso, cls) { var t = el('time', cls, stamp(iso)); t.setAttribute('datetime', iso); t.setAttribute('data-ago', ''); return t; }
  function icon(cls) { var i = el('i', cls); i.setAttribute('aria-hidden', 'true'); return i; }
  // A video of ours that arrived after the page opened: a small card that opens its page (the full player comes with a reload).
  function videoCard(id, info) {
    var v = info && info[id];
    if (!v || !has(v.title)) return null;
    var a = el('a', 'lv-ev-vid');
    a.setAttribute('href', (z.href || String)('/video/' + encodeURIComponent(id) + '/'));
    a.setAttribute('data-ev-media', 'v:' + id);
    var art = el('span', 'lv-ev-vid-art');
    if (okLink(v.poster) || /^assets\//.test(v.poster || '')) { var img = el('img'); img.src = v.poster; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; art.appendChild(img); }
    art.appendChild(icon());
    var body = el('span', 'lv-ev-vid-body');
    body.appendChild(el('span', 'lv-ev-vid-label', t('Watch') + (v.duration ? ' \u00b7 ' + dur(v.duration) : '')));
    body.appendChild(el('strong', '', v.title));
    a.appendChild(art);
    a.appendChild(body);
    return a;
  }
  // YouTube or Vimeo: a card until the reader presses it (nothing loads from them before that).
  function embedCard(kind, id, b) {
    var name = kind === 'y' ? 'YouTube' : 'Vimeo';
    var open = kind === 'y' ? 'https://www.youtube.com/watch?v=' + id : 'https://vimeo.com/' + id;
    var src = kind === 'y' ? 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0' : 'https://player.vimeo.com/video/' + id + '?autoplay=1&dnt=1';
    var cap = has(b.caption) ? String(b.caption) : '';
    var fig = el('figure', 'lv-ev-embed');
    fig.setAttribute('data-ev-media', kind + ':' + id);
    fig.setAttribute('data-ev-embed', src);
    fig.setAttribute('data-ev-title', cap || t('{name} video', { name: name }));
    var a = el('a', 'lv-ev-vid lv-ev-embed-go');
    a.setAttribute('href', open);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener');
    var art = el('span', 'lv-ev-vid-art');
    art.appendChild(icon());
    var body = el('span', 'lv-ev-vid-body');
    body.appendChild(el('span', 'lv-ev-vid-label', t('Video \u00b7 {name}', { name: name })));
    body.appendChild(el('strong', '', cap || t('Play the {name} video', { name: name })));
    body.appendChild(el('span', 'lv-ev-embed-note', t('Loads from {name} when you press play', { name: name })));
    a.appendChild(art);
    a.appendChild(body);
    fig.appendChild(a);
    return fig;
  }
  function postCard(link, b) {
    var host = hostOf(link), known = SOCIAL.filter(function (s) { return s[0].test(host); })[0];
    var a = el('a', 'lv-ev-vid lv-ev-post');
    a.setAttribute('href', link);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener');
    a.setAttribute('data-ev-media', 'e:' + link);
    var body = el('span', 'lv-ev-vid-body');
    body.appendChild(el('span', 'lv-ev-vid-label', known ? t(known[1]) : t('On {host}', { host: host })));
    if (has(b.caption)) body.appendChild(el('strong', '', b.caption));
    body.appendChild(el('span', 'lv-ev-embed-note', t('Opens {host} in a new tab', { host: host })));
    a.appendChild(body);
    return a;
  }
  function block(b, info) {
    if (typeof b === 'string') return b.trim() ? el('p', '', b) : null;
    if (!b || typeof b !== 'object') return null;
    if (has(b.h)) return el('h5', 'lv-ev-sub', b.h);
    if (has(b.quote)) {
      var fig = el('figure', 'lv-ev-quote'), bq = el('blockquote');
      bq.appendChild(el('p', '', b.quote));
      fig.appendChild(bq);
      if (has(b.by)) fig.appendChild(el('figcaption', '', b.by));
      return fig;
    }
    if (Array.isArray(b.list)) {
      var rows = b.list.filter(has);
      if (!rows.length) return null;
      var ul = el('ul');
      rows.forEach(function (r) { ul.appendChild(el('li', '', r)); });
      return ul;
    }
    if (has(b.video)) return videoCard(String(b.video), info);
    if (has(b.image)) {
      if (!okLink(b.image) && !/^assets\//.test(b.image)) return null;
      var f = el('figure', 'lv-ev-fig'), img = el('img');
      f.setAttribute('data-ev-media', 'i:' + b.image);
      img.src = b.image; img.alt = has(b.alt) ? String(b.alt) : ''; img.loading = 'lazy'; img.decoding = 'async';
      f.appendChild(img);
      if (has(b.caption) || has(b.credit)) {
        var cap = el('figcaption');
        if (has(b.caption)) cap.appendChild(el('span', '', b.caption));
        if (has(b.caption) && has(b.credit)) cap.appendChild(document.createTextNode(' '));
        if (has(b.credit)) cap.appendChild(el('span', 'lv-ev-credit', b.credit));
        f.appendChild(cap);
      }
      return f;
    }
    if (has(b.youtube)) { var y = ytId(b.youtube); return y ? embedCard('y', y, b) : null; }
    if (has(b.vimeo)) { var m = vimeoId(b.vimeo); return m ? embedCard('m', m, b) : null; }
    if (has(b.embed)) {
      var link = String(b.embed).trim();
      if (!/^https?:\/\//i.test(link)) return null;
      var yt = /(^|\.)(youtube(-nocookie)?\.com|youtu\.be)$/.test(hostOf(link)) ? ytId(link) : '';
      if (yt) return embedCard('y', yt, b);
      var vm = vimeoId(link);
      return vm ? embedCard('m', vm, b) : postCard(link, b);
    }
    return null;
  }
  // One update in the stream (entry() in templates/event.js).
  function item(x, info) {
    var kind = kindOf(x), id = String(x.id);
    var li = el('li', 'lv-ev-item' + (kind ? ' is-' + kind : ''));
    li.id = 'e-' + id;
    li.setAttribute('data-ev-id', id);
    li.setAttribute('data-ev-time', x.time);
    li.setAttribute('data-ev-sig', sig(x));
    if (kind === 'key') li.setAttribute('data-ev-line', line(x, 90));
    var art = el('article', 'lv-ev-entry');
    var when = el('p', 'lv-ev-when');
    when.appendChild(timeEl(x.time, 'lv-ev-ago'));
    when.appendChild(el('span', 'lv-ev-clock', clock(x.time)));
    art.appendChild(when);
    var card = el('div', 'lv-ev-card');
    if (kind) {
      var tags = el('p', 'lv-ev-tags');
      tags.appendChild(el('span', 'lv-ev-tag is-' + kind, t(KIND_LABEL[kind])));
      card.appendChild(tags);
    }
    if (has(x.title)) card.appendChild(el('h4', 'lv-ev-h', x.title));
    var body = el('div', 'lv-ev-body');
    blocks(x).forEach(function (b) { var n = block(b, info); if (n) body.appendChild(n); });
    if (body.firstChild) card.appendChild(body);
    var foot = el('p', 'lv-ev-foot');
    if (has(x.by)) foot.appendChild(el('span', 'lv-ev-by', t('By {name}', { name: x.by })));
    var copy = el('a', 'lv-ev-copy', t('Copy link'));
    copy.setAttribute('href', '#e-' + id);
    copy.setAttribute('data-ev-copy', '');
    copy.setAttribute('aria-label', t('Copy link to this update'));
    foot.appendChild(copy);
    card.appendChild(foot);
    art.appendChild(card);
    li.appendChild(art);
    return li;
  }
  function dayRow(key) {
    var li = el('li', 'lv-ev-day');
    li.setAttribute('data-ev-day', key);
    li.appendChild(el('h3', '', dayName(key)));
    return li;
  }
  function keyItem(x, fresh) {
    var li = el('li'), a = el('a', 'lv-ev-keys-a'), when = el('span', 'lv-ev-keys-when');
    a.setAttribute('href', '#e-' + x.id);
    when.appendChild(timeEl(x.time, 'lv-ev-keys-ago'));
    when.appendChild(el('span', 'lv-ev-clock', clock(x.time)));
    if (fresh) when.appendChild(el('span', 'lv-ev-keys-new', t('New')));
    a.appendChild(when);
    a.appendChild(el('span', 'lv-ev-keys-text', line(x, 90)));
    li.appendChild(a);
    return li;
  }
  function badge(live) {
    var b = el('span', 'lv-ev-badge ' + (live ? 'is-live' : 'is-ended'));
    if (live) { b.appendChild(icon()); b.appendChild(document.createTextNode(t('Live'))); } else b.textContent = t('Coverage ended');
    return b;
  }

  // ---- The page as it stands ----
  function items() { return [].filter.call(S.stream.children, function (n) { return n.classList.contains('lv-ev-item'); }); }
  function find(id) { var n = document.getElementById('e-' + id); return n && S && n.parentNode === S.stream ? n : null; }
  function rank(id) { var r = S.rank[String(id)]; return r == null ? 1e9 : r; }
  // How much of the top of the window the stuck header covers (--sticky-top, read off the sticky button holder).
  function stickyTop() {
    var t = S && S.newWrap ? parseFloat(getComputedStyle(S.newWrap).top) : NaN;
    if (!isNaN(t)) return t;
    var m = document.querySelector('.mast');
    return m ? Math.max(0, m.getBoundingClientRect().bottom) : 0;
  }
  function scrollNow(y) {
    var root = document.documentElement, was = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollTo(0, y);
    root.style.scrollBehavior = was;
  }
  function scrollToNode(node, smooth) {
    var y = Math.max(0, node.getBoundingClientRect().top + window.pageYOffset - stickyTop() - 12); // the same gap as scroll-margin-top in the CSS
    if (smooth && !calm()) window.scrollTo({ top: y, behavior: 'smooth' }); else scrollNow(y);
  }
  // Safari does not hold the reader's place when something above them changes height. There, note what is at the top
  // of the window before a change and put it back where it was after it. Other browsers do this by themselves.
  function spot() {
    var y = stickyTop() + 6;
    if (S.root.getBoundingClientRect().top >= y) return null; // the reader is at the very top: nothing is above them
    var n = document.elementFromPoint(S.stream.getBoundingClientRect().left + 8, y);
    return n && n.closest ? n.closest('.lv-ev-item, .lv-ev-day, .lv-ev-bar, .lv-ev-keys, .lv-ev-know-col, .lv-ev-know, .lv-ev-watch, .lv-ev-head, .lv-ev-began, .lv-ev-more') : null;
  }
  function holdPlace(change) {
    if (anchored) return change();
    var a = spot(), id = a && a.getAttribute('data-ev-id'), was = a ? a.getBoundingClientRect().top : 0;
    var out = change();
    if (a && !document.contains(a)) a = id ? find(id) : null;
    if (a) {
      var d = a.getBoundingClientRect().top - was;
      if (Math.abs(d) >= 1) scrollNow(window.pageYOffset + d);
    }
    return out;
  }
  function say(text) {
    var box = S && S.say;
    if (!box) return;
    box.textContent = '';
    setTimeout(function () { box.textContent = text; }, 60);
  }

  // Puts the updates and the day rows in order (newest or oldest first), moving only what is out of place,
  // then applies the Key moments only filter.
  function order() {
    var rows = items().sort(function (a, b) { var d = rank(a.getAttribute('data-ev-id')) - rank(b.getAttribute('data-ev-id')); return S.old ? -d : d; });
    var days = {}, want = [], last = null;
    [].forEach.call(S.stream.querySelectorAll('.lv-ev-day'), function (d) { var k = d.getAttribute('data-ev-day'); if (!days[k]) days[k] = d; });
    rows.forEach(function (li) {
      var key = dayKey(li.getAttribute('data-ev-time'));
      if (key !== last) { want.push(days[key] || dayRow(key)); days[key] = null; last = key; }
      want.push(li);
    });
    var kids = S.stream.children;
    for (var i = 0; i < want.length; i++) if (kids[i] !== want[i]) S.stream.insertBefore(want[i], kids[i] || null);
    while (kids.length > want.length) S.stream.removeChild(kids[kids.length - 1]);
    filter();
  }
  function filter() {
    var on = S.keyOnly, day = null, any = false;
    [].forEach.call(S.stream.children, function (n) {
      if (n.classList.contains('lv-ev-day')) { if (day) day.hidden = !any; day = n; any = false; return; }
      var show = !on || n.classList.contains('is-key');
      n.hidden = !show;
      if (show) any = true;
    });
    if (day) day.hidden = !any;
    if (S.none) S.none.hidden = items().length > 0 || S.pending.length > 0;
  }
  function shows(x) { return !S.keyOnly || kindOf(x) === 'key'; }

  // ---- New, edited and withdrawn updates ----
  // Where an update not yet on the page would go: the first shown update that comes after it (null: at the end).
  function pointFor(x) {
    var r = rank(x.id), rows = items();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].hidden) continue;
      var rr = rank(rows[i].getAttribute('data-ev-id'));
      if (S.old ? rr < r : rr > r) return rows[i];
    }
    return null;
  }
  // Would it go in at or below the top of the window? Then nothing the reader is looking at moves.
  function fits(x) {
    var p = pointFor(x), y = p ? p.getBoundingClientRect().top : S.stream.getBoundingClientRect().bottom;
    return y >= stickyTop() - 2;
  }
  function putIn(xs, fresh) {
    var me = S, made = [], now = Date.now();
    xs.forEach(function (x) {
      x = me.byId[String(x.id)] || x;
      if (find(x.id)) return;
      var li = item(x, me.info);
      if (fresh) {
        li.classList.add('is-new', 'is-in');
        li.setAttribute('data-ev-new-at', String(now));
        setTimeout(function () { li.classList.remove('is-in'); }, 900);
      }
      me.stream.appendChild(li);
      made.push(li);
    });
    me.pending = me.pending.filter(function (x) { return !find(x.id); });
    order();
    made.forEach(ago);
    if (made.length && fresh) keys(); // the New labels on the key moments
    return made;
  }
  function swap(old, x) {
    var li = item(x, S.info), had = old.contains(document.activeElement);
    ['is-new', 'is-target'].forEach(function (c) { if (old.classList.contains(c)) li.classList.add(c); });
    if (old.hasAttribute('data-ev-new-at')) li.setAttribute('data-ev-new-at', old.getAttribute('data-ev-new-at'));
    li.hidden = old.hidden;
    S.stream.insertBefore(li, old);
    // A video or picture that is still the same is moved across rather than drawn again, so one that is playing carries on.
    var olds = {};
    [].forEach.call(old.querySelectorAll('[data-ev-media]'), function (n) { olds[n.getAttribute('data-ev-media')] = n; });
    [].forEach.call(li.querySelectorAll('[data-ev-media]'), function (n) {
      var o = olds[n.getAttribute('data-ev-media')];
      if (!o) return;
      delete olds[n.getAttribute('data-ev-media')]; // each one is used once (the same picture twice in an update)
      if (n.parentNode.moveBefore) { try { n.parentNode.moveBefore(o, n); n.parentNode.removeChild(n); return; } catch (e) { /* fall back below */ } }
      n.parentNode.replaceChild(o, n);
    });
    old.parentNode.removeChild(old);
    ago(li);
    if (had) { li.setAttribute('tabindex', '-1'); li.focus({ preventScroll: true }); }
  }
  function drop(li) {
    var id = li.getAttribute('data-ev-id');
    if (S.target === id) S.target = '';
    S.below = S.below.filter(function (n) { return n !== li; });
    if (li.contains(document.activeElement) && S.feedH) S.feedH.focus({ preventScroll: true });
    li.parentNode.removeChild(li);
  }

  // The button at the top of the stream. Up: updates are waiting above the reader (pressing puts them in and goes
  // there). Down: they went in below the reader (oldest first), and pressing goes down to them.
  function button() {
    var b = S.newBtn;
    if (!b) return;
    var up = S.pending.filter(shows).length, down = S.below.length;
    b.hidden = !up && !down;
    b.classList.toggle('is-down', !up && down > 0);
    if (up) b.textContent = up === 1 ? t('1 new update') : t('{n} new updates', { n: up });
    else if (down) b.textContent = down === 1 ? t('1 new update below') : t('{n} new updates below', { n: down });
  }
  function watchBelow(made) {
    if (!made.length || !('IntersectionObserver' in window)) return;
    var me = S;
    if (!me.io) {
      me.io = new IntersectionObserver(function (seen) {
        if (S !== me) return;
        seen.forEach(function (e) {
          if (!e.isIntersecting) return;
          me.io.unobserve(e.target);
          me.below = me.below.filter(function (n) { return n !== e.target; });
        });
        button();
      });
    }
    made.forEach(function (li) { me.below.push(li); me.io.observe(li); });
  }
  // Brings in what is waiting. Updates whose place is at or below the top of the window go in now; the rest wait
  // behind the button, unless the reader asked for them (all = true).
  function arrive(all) {
    var me = S, now = [], wait = [];
    me.pending.forEach(function (x) { (all || !shows(x) || fits(x) ? now : wait).push(x); });
    if (!now.length) return [];
    var top = stickyTop(), inFeed = me.stream.getBoundingClientRect().top < top - 2;
    var made = putIn(now, true);
    me.pending = wait;
    if (!all) {
      var shown = made.filter(function (li) { return !li.hidden; });
      // Oldest first and reading further up: they went in out of sight, so the button points down to them.
      if (inFeed) watchBelow(shown.filter(function (li) { return li.getBoundingClientRect().top > window.innerHeight - 60; }));
      if (shown.length) say(shown.length === 1 ? t('1 new update added.') : t('{n} new updates added.', { n: shown.length }));
    }
    return made;
  }
  function release() {
    var me = S, made = arrive(true).filter(function (li) { return !li.hidden; });
    me.below = [];
    if (me.io) { me.io.disconnect(); me.io = null; }
    button();
    var first = made.sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; })[0];
    if (!first) return;
    scrollToNode(first, true);
    first.setAttribute('tabindex', '-1');
    first.focus({ preventScroll: true }); // the keyboard carries on from the newest update
    say(made.length === 1 ? t('1 new update shown.') : t('{n} new updates shown.', { n: made.length }));
  }
  function goBelow() {
    var first = S.below.slice().sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; })[0];
    S.below = [];
    if (S.io) { S.io.disconnect(); S.io = null; }
    button();
    if (!first) return;
    scrollToNode(first, true);
    first.setAttribute('tabindex', '-1');
    first.focus({ preventScroll: true });
  }

  // ---- What we know, the key moments, the line under the headline ----
  function fillList(ul, rows) {
    var now = [].map.call(ul.children, function (li) { return li.textContent; }).join('\u0001');
    if (now === rows.join('\u0001')) return false;
    ul.textContent = '';
    rows.forEach(function (r) { ul.appendChild(el('li', '', r)); });
    return true;
  }
  function know(data) {
    var me = S, summary = list(data.summary).filter(has).map(String), unknowns = list(data.unknowns).filter(has).map(String);
    var sec = q('[data-ev-know]'), kbox = q('[data-ev-known-box]'), ubox = q('[data-ev-unknown-box]');
    var sum = q('[data-ev-summary]'), unk = q('[data-ev-unknowns]');
    var changed = false;
    if (sum) changed = fillList(sum, summary);
    if (unk && fillList(unk, unknowns)) changed = true;
    if (kbox) kbox.hidden = !summary.length;
    if (ubox) ubox.hidden = !unknowns.length;
    if (sec) { sec.hidden = !summary.length && !unknowns.length; sec.classList.toggle('has-unknown', unknowns.length > 0); }
    shortKnow();
    var flag = q('[data-ev-know-flag]');
    if (changed && flag && summary.length) {
      flag.hidden = false;
      clearTimeout(me.flagTimer);
      me.flagTimer = setTimeout(function () { if (S === me) flag.hidden = true; }, FLAG_FOR);
    }
  }
  // While coverage is live, phones show the first FIRST points of What we know (the CSS hides the rest) and a button
  // for all of them, so the newest update is a short scroll away. Once it has ended, What happened shows in full.
  var FIRST = 2;
  function shortKnow() {
    var box = q('[data-ev-known-box]'), btn = q('[data-ev-know-all]'), ul = q('[data-ev-summary]');
    if (!box || !btn || !ul) return;
    var n = ul.children.length, fold = S.live && n > FIRST && !S.knowOpen;
    box.classList.toggle('is-short', fold);
    btn.hidden = !S.live || n <= FIRST;
    btn.setAttribute('aria-expanded', String(!fold));
    btn.textContent = fold ? t('Show all {n}', { n: n }) : t('Show fewer');
  }
  function keysState(x) { var li = find(x.id); return li && li.classList.contains('is-new') ? 1 : 0; }
  function keys() {
    var me = S, ol = me.keysList;
    if (!ol) return;
    var ks = me.all.filter(function (x) { return kindOf(x) === 'key'; });
    var now = ks.map(function (x) { return [x.id, x.time, line(x, 90), keysState(x)].join('\u0001'); }).join('\u0002');
    if (now !== me.keysSig) {
      me.keysSig = now;
      var had = ol.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
      ol.textContent = '';
      ks.forEach(function (x) { ol.appendChild(keyItem(x, keysState(x))); });
      ago(ol);
      if (had) { var back = ol.querySelector('a[href="' + had + '"]'); if (back) back.focus({ preventScroll: true }); }
    }
    var n = q('[data-ev-keys-n]');
    if (n) n.textContent = String(ks.length);
    if (me.keysBox) me.keysBox.classList.toggle('is-empty', !ks.length);
    if (me.keyBtn) me.keyBtn.hidden = !ks.length;
    if (!ks.length && me.keyOnly) keyOnly(false);
    keysOn();
  }
  // The key moments already on the page, written the same way as keys() does, so the first look changes nothing.
  function keysNow() {
    return [].map.call(S.keysList ? S.keysList.querySelectorAll('.lv-ev-keys-a') : [], function (a) {
      var t = a.querySelector('time'), w = a.querySelector('.lv-ev-keys-text');
      return [(a.getAttribute('href') || '').slice(3), t ? t.getAttribute('datetime') : '', w ? w.textContent : '', a.querySelector('.lv-ev-keys-new') ? 1 : 0].join('\u0001');
    }).join('\u0002');
  }
  function keysOn() {
    if (!S.keysList) return;
    [].forEach.call(S.keysList.querySelectorAll('.lv-ev-keys-a'), function (a) {
      var on = !!S.target && a.getAttribute('href') === '#e-' + S.target;
      a.classList.toggle('is-on', on);
      if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    });
  }
  function updated(iso) {
    if (!okTime(iso)) return;
    var tm = q('.lv-ev-upd-time');
    if (!tm) {
      var facts = q('.lv-ev-facts');
      if (!facts) return;
      var box = el('span', 'lv-ev-upd'), label = el('span', '', S.live ? t('Updated') : t('Last update'));
      label.setAttribute('data-ev-upd-label', '');
      tm = timeEl(iso, 'lv-ev-upd-time');
      box.appendChild(label);
      box.appendChild(document.createTextNode(' '));
      box.appendChild(tm);
      facts.insertBefore(box, facts.firstChild);
    } else if (tm.getAttribute('datetime') === iso) return;
    tm.setAttribute('datetime', iso);
    tm.title = stamp(iso);
    tm.textContent = stamp(iso);
    ago(tm.parentNode);
  }
  function began(data) {
    var p = q('[data-ev-began]');
    if (!p || !okTime(data.started)) return;
    var from = clock(data.started) + ', ' + date(data.started);
    setText(p, S.live ? t('Live coverage began at {from}.', { from: from }) : okTime(data.updated) ? t('Live coverage ran from {from} to {to}.', { from: from, to: clock(data.updated) + ', ' + date(data.updated) }) : t('Live coverage ran from {from}.', { from: from }));
  }
  // Coverage is over: say so at the top, and stop checking.
  function end(data) {
    var me = S;
    me.live = false;
    clearTimeout(me.timer);
    me.root.setAttribute('data-ev-status', 'ended');
    var box = q('[data-ev-badge]');
    if (box) { box.textContent = ''; box.appendChild(badge(false)); }
    var next = q('[data-ev-next]');
    if (next && data.next && okLink(data.next.href)) {
      next.setAttribute('href', data.next.href);
      next.textContent = (has(data.next.label) ? String(data.next.label) : t('Keep reading')) + ' ';
      var arrow = el('span', '', '\u2192');
      arrow.setAttribute('aria-hidden', 'true');
      next.appendChild(arrow);
    }
    var ended = q('[data-ev-ended]');
    if (ended) ended.hidden = false;
    var label = q('[data-ev-upd-label]');
    if (label) label.textContent = t('Last update');
    var h = q('[data-ev-know-h]');
    if (h) h.textContent = t('What happened');
    if (me.auto) me.auto.hidden = true;
    shortKnow();
    began(data);
    var pre = t('Live: ');
    if (me.title.indexOf(pre) === 0) me.title = me.title.slice(pre.length);
    if (!me.unseen) document.title = me.title;
    say(t('This live coverage has ended.'));
  }

  // ---- Reading the newest version of the page ----
  function apply(data) {
    var me = S;
    if (!me || !data || typeof data !== 'object' || !Array.isArray(data.entries)) return;
    var all = data.entries.filter(function (x) { return x && has(x.id) && okTime(x.time); });
    me.all = all;
    me.info = data.videoInfo && typeof data.videoInfo === 'object' ? data.videoInfo : {};
    me.rank = {};
    me.byId = {};
    all.forEach(function (x, i) { var id = String(x.id); if (me.rank[id] == null) { me.rank[id] = i; me.byId[id] = x; } });
    var before = me.pending.filter(shows).length;
    holdPlace(function () {
      items().forEach(function (li) {
        var x = me.byId[li.getAttribute('data-ev-id')];
        if (!x) drop(li); // withdrawn
        else if (li.getAttribute('data-ev-sig') !== sig(x)) swap(li, x); // edited
      });
      me.pending = all.filter(function (x) { return !find(x.id); });
      setText(q('[data-ev-title]'), data.title);
      setText(q('[data-ev-dek]'), data.dek);
      updated(data.updated);
      setText(q('[data-ev-count]'), plural(all.length, 'update'));
      know(data);
      order();
      keys();
    });
    var made = arrive(false);
    button();
    var waiting = me.pending.filter(shows).length;
    if (waiting > before && waiting) say(waiting === 1 ? t('1 new update waiting. Press the button at the top of the updates to show it.') : t('{n} new updates waiting. Press the button at the top of the updates to show them.', { n: waiting }));
    var fresh = made.filter(function (li) { return !li.hidden; }).length + Math.max(0, waiting - before);
    if (fresh && document.hidden) { me.unseen = (me.unseen || 0) + fresh; document.title = '(' + me.unseen + ') ' + me.title; }
    if (me.wantId) { var id = me.wantId; me.wantId = ''; jump(id, { focus: true }); }
    if (data.status === 'ended' && me.live) end(data); else began(data);
  }
  function expire() {
    var now = Date.now(), gone = false;
    items().forEach(function (li) {
      var at = Number(li.getAttribute('data-ev-new-at'));
      if (at && now - at > NEW_FOR) { li.classList.remove('is-new'); li.removeAttribute('data-ev-new-at'); gone = true; }
    });
    if (gone) keys();
  }
  function schedule(ms) {
    var me = S;
    clearTimeout(me.timer);
    me.timer = setTimeout(function () {
      if (S !== me) return;
      if (!document.contains(me.root)) { stop(); return; } // the page was swapped out
      expire();
      if (document.hidden) return; // checked again as soon as the tab is back in view
      check();
    }, ms);
  }
  function check() {
    var me = S;
    if (!me || !me.live || me.busy || !window.fetch) return;
    me.busy = true;
    me.lastAt = Date.now();
    fetch((z.data || String)('/data/events/' + encodeURIComponent(me.slug) + '.json'), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.text();
    }).then(function (text) {
      if (S !== me) return;
      me.fails = 0;
      if (text !== me.lastText) { me.lastText = text; apply(JSON.parse(text)); }
    }).catch(function () {
      if (S === me) me.fails++; // offline or a bad file: keep what is on the page and try again later
    }).then(function () {
      me.busy = false;
      if (S === me && me.live) schedule(me.fails ? Math.min(LONGEST, EVERY * Math.pow(2, me.fails)) : EVERY);
    });
  }
  function offline(off) {
    var n = S && S.auto;
    if (!n || !S.live) return;
    n.classList.toggle('is-off', off);
    n.textContent = off ? t('Offline: updates paused') : t('This page updates by itself');
  }

  // ---- The reader's own moves ----
  function mark(li) {
    [].forEach.call(S.stream.querySelectorAll('.is-target'), function (n) { if (n !== li) n.classList.remove('is-target'); });
    li.classList.add('is-target');
    S.target = li.getAttribute('data-ev-id');
    keysOn();
  }
  // Goes to one update: puts it on the page if it is still waiting, and lifts the filter if it hides it.
  function jump(id, how) {
    var me = S;
    if (!me) return false;
    how = how || {};
    var li = find(id);
    if (!li && me.pending.some(function (x) { return String(x.id) === String(id); })) { arrive(true); button(); li = find(id); }
    if (!li) return false;
    if (li.hidden) keyOnly(false);
    mark(li);
    scrollToNode(li, how.smooth);
    if (how.focus) { li.setAttribute('tabindex', '-1'); li.focus({ preventScroll: true }); }
    if (how.push && !onePage() && location.hash !== '#e-' + id) { try { history.pushState(history.state, '', '#e-' + id); } catch (e) { /* fine */ } }
    return true;
  }
  // Arriving on /live-updates/<name>/#e-<id>. Any other hash (the preview keeps the page's name there) is not ours.
  function fromHash(smooth) {
    if (!S || onePage()) return false;
    var m = /^#e-([\w-]+)$/.exec(location.hash || '');
    if (!m) return false;
    if (jump(m[1], { smooth: smooth, focus: true })) return true;
    if (S.live && !S.lastText) S.wantId = m[1]; // not on the page yet: look again when the newest version is in
    return false;
  }
  function sortBy(old) {
    var me = S;
    if (me.old === old) return;
    arrive(true); // anything waiting goes in first, then everything turns round
    me.below = [];
    if (me.io) { me.io.disconnect(); me.io = null; }
    me.old = old;
    [].forEach.call(me.root.querySelectorAll('[data-ev-sort]'), function (b) { b.setAttribute('aria-pressed', String((b.getAttribute('data-ev-sort') === 'old') === old)); });
    order();
    button();
    toFeed();
  }
  function keyOnly(on) {
    var me = S;
    me.keyOnly = !!on;
    if (me.keyBtn) me.keyBtn.setAttribute('aria-pressed', String(me.keyOnly));
    if (me.keyOnly) arrive(false); // waiting updates that are not key moments go in, hidden: nothing moves
    filter();
    button();
  }
  // After a change of order or filter, the reader sees the start of the list.
  function toFeed() { var f = S.root.querySelector('.lv-ev-feed'); if (f && f.getBoundingClientRect().top < stickyTop()) scrollToNode(f, false); }
  function copyText(text, done) {
    var old = function () {
      var t = el('textarea'), ok = false;
      t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
      document.body.appendChild(t);
      t.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(t);
      done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, old);
    else old();
  }
  function copyLink(a) {
    var me = S, li = a.closest('.lv-ev-item');
    if (!li) return;
    var hash = '#e-' + li.getAttribute('data-ev-id');
    var link = onePage() ? location.href : location.origin + location.pathname + hash;
    if (!onePage()) { try { history.replaceState(history.state, '', hash); } catch (e) { /* fine */ } }
    mark(li);
    copyText(link, function (ok) {
      if (S !== me) return;
      if (me.copied && me.copied !== a) { me.copied.textContent = t('Copy link'); me.copied.classList.remove('is-done'); }
      clearTimeout(me.copyTimer);
      me.copied = a;
      a.textContent = ok ? t('Link copied') : onePage() ? t('Could not copy') : t('Link is in the address bar');
      a.classList.add('is-done');
      a.focus({ preventScroll: true });
      say(a.textContent);
      me.copyTimer = setTimeout(function () { a.textContent = t('Copy link'); a.classList.remove('is-done'); }, 2400);
    });
  }
  function share(btn) {
    var me = S, link = onePage() ? location.href : location.origin + location.pathname;
    var title = me.titleEl ? me.titleEl.textContent : document.title;
    var label = btn.querySelector('[data-ev-share-label]') || btn;
    var copied = function (ok) {
      if (S !== me) return;
      label.textContent = ok ? t('Link copied') : t('Could not copy');
      btn.classList.add('is-done');
      say(label.textContent);
      clearTimeout(me.shareTimer);
      me.shareTimer = setTimeout(function () { label.textContent = t('Share'); btn.classList.remove('is-done'); }, 2400);
    };
    if (navigator.share && !onePage()) {
      navigator.share({ title: title, url: link }).catch(function (e) { if (!e || e.name !== 'AbortError') copyText(link, copied); });
    } else copyText(link, copied);
  }
  function play(a) {
    var fig = a.closest('[data-ev-embed]'), src = fig && fig.getAttribute('data-ev-embed');
    if (!src || !/^https:\/\//.test(src)) return false;
    if (window.zspanPlayer && window.zspanPlayer.pauseAll) window.zspanPlayer.pauseAll(null);
    var box = el('div', 'lv-ev-frame'), f = el('iframe');
    f.src = src;
    f.title = fig.getAttribute('data-ev-title') || t('Video');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    box.appendChild(f);
    fig.replaceChild(box, a);
    f.focus();
    return true;
  }
  function onClick(e) {
    var me = S;
    if (!me || e.currentTarget !== me.root || e.defaultPrevented || !e.target.closest) return;
    var t = e.target, plain = !(e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey), x;
    if ((x = t.closest('[data-ev-copy]'))) { if (plain) { e.preventDefault(); copyLink(x); } return; }
    if ((x = t.closest('.lv-ev-keys-a'))) {
      if (!plain) return;
      e.preventDefault();
      jump((x.getAttribute('href') || '').slice(3), { smooth: true, focus: true, push: true });
      return;
    }
    if ((x = t.closest('[data-ev-new]'))) { if (x.classList.contains('is-down')) goBelow(); else release(); return; }
    if ((x = t.closest('[data-ev-sort]'))) { sortBy(x.getAttribute('data-ev-sort') === 'old'); return; }
    if ((x = t.closest('[data-ev-keyonly]'))) { keyOnly(!me.keyOnly); toFeed(); return; }
    if ((x = t.closest('[data-ev-share]'))) { share(x); return; }
    if ((x = t.closest('[data-ev-know-all]'))) { me.knowOpen = !me.knowOpen; shortKnow(); return; }
    if ((x = t.closest('.lv-ev-embed-go'))) { if (plain && play(x)) e.preventDefault(); }
  }

  // ---- Start and stop ----
  function stop() {
    if (!S) return;
    clearTimeout(S.timer);
    clearTimeout(S.copyTimer);
    clearTimeout(S.shareTimer);
    clearTimeout(S.flagTimer);
    if (S.io) S.io.disconnect();
    if (S.mq) { if (S.mq.removeEventListener) S.mq.removeEventListener('change', S.onMq); else if (S.mq.removeListener) S.mq.removeListener(S.onMq); }
    if (S.unseen && document.title === '(' + S.unseen + ') ' + S.title) document.title = S.title;
    S = null;
  }
  function init() {
    var root = document.querySelector('[data-ev]');
    if (!root) { stop(); return; }       // another page
    if (S && S.root === root) return;    // this page is already set up
    stop();
    var stream = root.querySelector('[data-ev-stream]');
    if (!stream) return;
    S = {
      root: root, stream: stream, slug: root.getAttribute('data-ev-slug') || '', live: root.getAttribute('data-ev-status') === 'live',
      newBtn: root.querySelector('[data-ev-new]'), newWrap: root.querySelector('.lv-ev-new-wrap'), none: root.querySelector('[data-ev-none]'),
      say: root.querySelector('[data-ev-say]'), auto: root.querySelector('[data-ev-auto]'), titleEl: root.querySelector('[data-ev-title]'),
      keysBox: root.querySelector('[data-ev-keys-box]'), keysList: root.querySelector('[data-ev-keys]'), keyBtn: root.querySelector('[data-ev-keyonly]'),
      feedH: root.querySelector('#lv-ev-feed-h'), title: document.title.replace(/^\(\d+\) /, ''),
      rank: {}, byId: {}, all: [], info: {}, pending: [], below: [], old: false, keyOnly: false, target: '', wantId: '',
      timer: 0, copyTimer: 0, shareTimer: 0, flagTimer: 0, busy: false, fails: 0, lastAt: 0, lastText: '', unseen: 0, io: null, copied: null
    };
    var me = S;
    root.classList.add('is-js'); // the :target fallback in the CSS stands down: the script marks the update itself
    items().forEach(function (li, i) { me.rank[li.getAttribute('data-ev-id')] = i; }); // the page comes newest first
    me.keysSig = keysNow();
    shortKnow();
    if (me.feedH) me.feedH.setAttribute('tabindex', '-1');
    root.addEventListener('click', onClick);
    // "What we don't know yet" is folded on phones; from tablets up it stands open beside What we know.
    var unknown = root.querySelector('[data-ev-unknown-box]');
    if (unknown && window.matchMedia) {
      me.mq = matchMedia('(min-width: 700px)');
      me.onMq = function () {
        if (me.mq.matches) { if (!unknown.open) { unknown.open = true; me.autoOpen = true; } }
        else if (me.autoOpen) { unknown.open = false; me.autoOpen = false; }
      };
      me.onMq();
      if (me.mq.addEventListener) me.mq.addEventListener('change', me.onMq); else if (me.mq.addListener) me.mq.addListener(me.onMq);
    }
    if (me.live) {
      if (navigator.onLine === false) offline(true);
      schedule(1500); // a first look soon after opening (the page may be older than the newest version), then every 30 seconds
    }
    // Arriving on #e-<id>: go there now, and once more when the pictures and fonts are in, unless the reader has moved.
    moved = false;
    // In the click-around preview the router itself scrolls to the update a link asked for and marks it.
    if (onePage()) setTimeout(function () { var t = S === me && stream.querySelector('.lv-ev-item.is-target'); if (t) { me.target = t.getAttribute('data-ev-id'); keysOn(); } }, 0);
    if (fromHash(false)) {
      var again = function () { if (S === me && !moved && me.target) { var li = find(me.target); if (li) scrollToNode(li, false); } };
      if (document.readyState !== 'complete') window.addEventListener('load', again, { once: true });
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { setTimeout(again, 0); });
    }
  }

  // These listen once, for every page, and do nothing unless a live coverage page is open.
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (n) { window.addEventListener(n, function () { moved = true; }, { passive: true }); });
  document.addEventListener('visibilitychange', function () {
    if (!S || document.hidden) return;
    if (S.unseen) { S.unseen = 0; document.title = S.title; }
    if (S.live && Date.now() - S.lastAt > 5000) check();
  });
  window.addEventListener('pageshow', function (e) { if (e.persisted && S && S.live) check(); }); // back from the browser's page cache
  window.addEventListener('online', function () { if (!S) return; offline(false); check(); });
  window.addEventListener('offline', function () { offline(true); });
  window.addEventListener('hashchange', function () { fromHash(true); });

  if (z.onPage) z.onPage(init); else init();
})();


/* ---- live.js ---- */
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


/* ---- cite.js ---- */
// Citations for a story, worked out from its own headline, byline and dates. One copy of the rules, used by
// "Cite this story" at the end of every story, by "Copy all citations" on the Saved page, and by the build for bylines.
//   zspanCite.make('mla', story) -> { html, text }     zspanCite.authors('A and B') -> [{ name, org }]
//   story: { title, author, published, updated, url, site, lang }. Dates are New York dates, as printed on the site.
(function (root) {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var STYLES = [['apa', 'APA 7'], ['mla', 'MLA 9'], ['chicago', 'Chicago 17'], ['note', 'Chicago footnote'], ['harvard', 'Harvard'], ['bibtex', 'BibTeX']];
  var MONTHS = {
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
  };
  var MLA_MONTHS = { en: ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'], es: ['ene.', 'feb.', 'mar.', 'abr.', 'mayo', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'] };
  var PARTICLES = /^(da|das|de|del|della|der|di|dos|du|el|la|las|le|los|ten|ter|van|von|bin|ibn|al)$/i;
  var SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
  var ORG = /(^|\s)(staff|newsroom|team|desk|editors|redacción|equipo|agency|agencia)(\s|$)|\snews$|^associated press$|^zspa[nñ](ol)?\.?$/i;

  // "Ana Ruiz, Bo Lee and Cy Diaz" -> three names. "Jr." after a comma stays with its name.
  function authors(value) {
    var s = String(value || '').replace(/\s+/g, ' ').replace(/^\s*(by|por)\s+/i, '').trim();
    if (!s) return [];
    return s.replace(/,\s*(Jr|Sr|II|III|IV)\b\.?/g, ' $1').split(/\s*,\s*(?:(?:and|y|e|&)\s+)?|\s+(?:and|y|&)\s+/).map(function (n) { return n.trim(); }).filter(Boolean)
      .map(function (n) { return { name: n, org: ORG.test(n) }; });
  }
  function parts(a) { // { first, last, suffix }
    var w = a.name.split(' '), suffix = '';
    if (w.length > 2 && SUFFIX.test(w[w.length - 1])) suffix = w.pop().replace(/^(jr|sr)\.?$/i, function (m, x) { return x.charAt(0).toUpperCase() + x.slice(1).toLowerCase() + '.'; });
    if (w.length < 2) return { first: '', last: a.name, suffix: '' };
    var i = w.length - 1;
    while (i > 1 && PARTICLES.test(w[i - 1])) i--;
    return { first: w.slice(0, i).join(' '), last: w.slice(i).join(' '), suffix: suffix };
  }
  var initials = function (first) { return first.split(/\s+/).filter(Boolean).map(function (n) { return n.split('-').filter(Boolean).map(function (x) { return x.charAt(0).toUpperCase() + '.'; }).join('-'); }).join(' '); };
  var inverted = function (a) { if (a.org) return a.name; var p = parts(a); return p.first ? p.last + ', ' + p.first + (p.suffix ? ', ' + p.suffix : '') : p.last; };
  var short = function (a, gap) { if (a.org) return a.name; var p = parts(a); return p.first ? p.last + ', ' + (gap ? initials(p.first) : initials(p.first).replace(/ /g, '')) + (p.suffix ? ', ' + p.suffix : '') : p.last; };

  function day(iso) { // the New York date of a time
    var d = iso instanceof Date ? iso : iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return null;
    var p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d).forEach(function (x) { p[x.type] = Number(x.value); });
    return { y: p.year, m: p.month - 1, d: p.day, iso: p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.day).padStart(2, '0') };
  }
  // Headline capitals, for MLA and Chicago. Only words written all in small letters change, so U.S., iPhone and NASA stay.
  var SMALL = /^(a|an|and|as|at|but|by|for|from|if|in|into|nor|of|off|on|onto|or|over|per|so|the|to|up|via|vs|with|yet)$/;
  function capitals(title) {
    var w = title.split(' ');
    return w.map(function (x, i) {
      var bare = x.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!/^\p{Ll}[\p{Ll}'’-]*$/u.test(bare)) return x;
      if (i && i < w.length - 1 && SMALL.test(bare) && !/[:.?!]$/.test(w[i - 1])) return x;
      return x.replace(/(^|[^\p{L}'’])(\p{Ll})(\p{L}*)/gu, function (m, before, c, rest, at) { return at && SMALL.test(c + rest) ? m : before + c.toUpperCase() + rest; });
    }).join(' ');
  }
  // _italics_ are written as [italic, words]; everything else is a plain string.
  function out(list) {
    return {
      html: list.map(function (x) { return Array.isArray(x) ? '<i>' + esc(x[1]) + '</i>' : esc(x); }).join(''),
      text: list.map(function (x) { return Array.isArray(x) ? x[1] : x; }).join('')
    };
  }
  var it = function (s) { return ['i', s]; };
  var endStop = function (s) { return /[.?!…]["”']?$/.test(s) ? '' : '.'; };

  function make(style, story, now) {
    var es = /^es/i.test(story.lang || ''), L = es ? 'es' : 'en', M = MONTHS[L], and = es ? 'y' : 'and';
    var title = String(story.title || '').replace(/\s+/g, ' ').trim(), site = story.site || 'zspan', url = story.url || '';
    var who = authors(story.author), pub = day(story.published) || day(story.updated), upd = day(story.updated), seen = day(now || new Date());
    if (upd && pub && upd.iso <= pub.iso) upd = null;
    var head = es ? title : capitals(title);
    var inner = function (s) { return es ? s : s.replace(/“([^”]*)”/g, '‘$1’').replace(/"([^"]*)"/g, '‘$1’'); }; // quote marks inside quote marks
    var dmy = function (d) { return es ? d.d + ' de ' + M[d.m] + ' de ' + d.y : d.d + ' ' + M[d.m] + ' ' + d.y; };
    var mdy = function (d) { return es ? dmy(d) : M[d.m] + ' ' + d.d + ', ' + d.y; };
    var list = function (names, sep, last) { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + (names.length > 2 ? sep : '') + ' ' + last + ' ' + names[names.length - 1]; };
    var n, x, d;

    if (style === 'apa') { // the last update counts as the date
      d = upd || pub;
      n = who.map(function (a) { return short(a, true); });
      if (n.length > 20) n = n.slice(0, 19).concat('… ' + n[n.length - 1]);
      x = n.length > 1 ? n.slice(0, -1).join(', ') + (es ? ' y ' : ', & ') + n[n.length - 1] : n.join('');
      var when = '(' + (d ? d.y + ', ' + (es ? d.d + ' de ' + M[d.m] : M[d.m] + ' ' + d.d) : es ? 's. f.' : 'n.d.') + ').';
      var t0 = [it(title), endStop(title) + ' '];
      return out((x ? [x + endStop(x) + ' ' + when + ' '].concat(t0) : t0.concat(when + ' ')).concat(who.length === 1 && who[0].name === site ? url : site + '. ' + url));
    }
    if (style === 'mla') {
      who = who.filter(function (a) { return !(a.org && a.name.toLowerCase().indexOf('zspa') > -1); }); // a publisher's own staff is left out
      x = !who.length ? '' : who.length === 1 ? inverted(who[0]) : who.length === 2 ? inverted(who[0]) + ', ' + and + ' ' + who[1].name : inverted(who[0]) + ', et al.';
      d = upd || pub;
      return out([(x ? x + endStop(x) + ' ' : '') + '“' + inner(head) + endStop(head) + '” ', it(site), (d ? ', ' + (upd ? (es ? 'actualizado el ' : 'updated ') : '') + d.d + ' ' + MLA_MONTHS[L][d.m] + ' ' + d.y : '') + ', ' + url.replace(/^https?:\/\//, '') + '. ' + (es ? 'Consultado el ' : 'Accessed ') + seen.d + ' ' + MLA_MONTHS[L][seen.m] + ' ' + seen.y + '.']);
    }
    if (style === 'chicago' || style === 'note') {
      var note = style === 'note';
      if (note) x = who.length > 3 ? who[0].name + ' et al.' : list(who.map(function (a) { return a.name; }), ',', and);
      else { n = who.map(function (a, i) { return i ? a.name : inverted(a); }); if (n.length > 10) n = n.slice(0, 7).concat('et al.'); x = n.length > 10 || n[n.length - 1] === 'et al.' ? n.join(', ') : n.length === 2 ? n[0] + ', ' + and + ' ' + n[1] : list(n, ',', and); }
      var access = (es ? 'consultado el ' : 'accessed ') + mdy(seen); // needed only when the story has no date
      if (note) return out([(x ? x + ', ' : '') + '“' + inner(head) + (/[?!]$/.test(head) ? '' : ',') + '” ', it(site), (pub ? ', ' + mdy(pub) : '') + (upd ? (es ? ', última modificación ' : ', last modified ') + mdy(upd) : '') + (pub ? '' : ', ' + access) + ', ' + url + '.']);
      return out([(x ? x + endStop(x) + ' ' : '') + '“' + inner(head) + endStop(head) + '” ', it(site), (pub ? ', ' + mdy(pub) : '') + '. ' + (upd ? (es ? 'Última modificación ' : 'Last modified ') + mdy(upd) + '. ' : '') + (pub ? '' : access.charAt(0).toUpperCase() + access.slice(1) + '. ') + url + '.']);
    }
    if (style === 'harvard') {
      d = upd || pub;
      n = who.map(function (a) { return short(a, false); });
      x = n.length > 3 ? n[0] + ' et al.' : list(n, '', and);
      var y = ' (' + (d ? d.y : es ? 's.f.' : 'no date') + ') ', q = '‘' + title.replace(/[“”"]/g, '"') + '’', tail = [', ' + (d ? d.d + (es ? ' de ' : ' ') + M[d.m] + '. ' : '').replace(/^$/, '') + (es ? 'Disponible en: ' : 'Available at: ') + url + ' (' + (es ? 'Consultado: ' : 'Accessed: ') + dmy(seen) + ').'];
      return out((x ? [x + y + q + ', '] : [q + y.replace(/ $/, '') + ', ']).concat([it(site)], d ? tail : [tail[0].replace(/^, /, '. ')]));
    }
    // BibTeX: works in both BibTeX and BibLaTeX
    var tex = function (s) { return String(s).replace(/\\/g, '\\textbackslash ').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde ').replace(/\^/g, '\\textasciicircum '); };
    var ascii = function (s) { return s.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toLowerCase(); };
    var word = (title.split(/\s+/).map(ascii).filter(function (w) { return w.length > 3; })[0]) || 'story', key = (who[0] ? ascii(who[0].org ? who[0].name : parts(who[0]).last) : ascii(site)) + (pub ? pub.y : '') + word;
    var by = who.map(function (a) { return a.org ? '{' + tex(a.name) + '}' : (function (p) { return tex(p.last) + (p.suffix ? ', ' + p.suffix : '') + (p.first ? ', ' + tex(p.first) : ''); })(parts(a)); }).join(' and ');
    d = upd || pub;
    var rows = [['author', by && '{' + by + '}'], ['title', '{{' + tex(title) + '}}'], ['howpublished', '{' + tex(site) + '}'], ['year', d && '{' + d.y + '}'], ['month', d && ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'][d.m]], ['day', d && '{' + d.d + '}'], ['url', '{' + url + '}'], ['note', '{' + (es ? 'Consultado: ' : 'Accessed: ') + seen.iso + '}']].filter(function (r) { return r[1]; });
    var bib = '@misc{' + key + ',\n' + rows.map(function (r) { return '  ' + r[0] + ' = ' + r[1]; }).join(',\n') + '\n}';
    return { html: esc(bib), text: bib };
  }

  // Copies words with their italics (for Word and Google Docs) and as plain text (for everything else).
  function copy(html, text) {
    var old = function () {
      var box = document.createElement('div'); box.innerHTML = html; box.style.cssText = 'position:fixed;left:-9999px;white-space:pre-wrap'; document.body.appendChild(box);
      var s = getSelection(), r = document.createRange(), ok = false; r.selectNodeContents(box); s.removeAllRanges(); s.addRange(r);
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      s.removeAllRanges(); box.remove(); return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
    };
    if (!navigator.clipboard) return old();
    if (window.ClipboardItem && navigator.clipboard.write) return navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]).catch(old);
    return navigator.clipboard.writeText(text).catch(old);
  }

  // The story's public address. While the site's own address is still a stand-in (zspan.example), the one the reader is on.
  function address(url) { return /^https?:\/\/[^/]+\.example(?=\/|$)/.test(url) && /^https?:$/.test(location.protocol) ? url.replace(/^https?:\/\/[^/]+/, location.origin) : url; }

  var api = { make: make, address: address, authors: authors, STYLES: STYLES, copy: copy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.zspanCite = api;
})(typeof window !== 'undefined' ? window : this);


/* ---- parts.js ---- */
// The moving bits of a story's bigger parts (lib/parts.js): slides, tabs, comparing two pictures, a playlist, "Keep reading"
// and pages. Without JavaScript everything is simply shown, one thing under another.
(function () {
  var t = function (s, v) { return window.zspan && window.zspan.t ? window.zspan.t(s, v) : s; };
  var each = function (sel, fn) { [].forEach.call(document.querySelectorAll(sel), function (el) { if (el.getAttribute('data-pt-on')) return; el.setAttribute('data-pt-on', '1'); fn(el); }); };
  var count = 0;

  function slides(box) {
    var row = box.querySelector('.pt-gal-in'), nav = box.querySelector('.pt-gal-nav'), n = row.children.length; if (n < 2) return;
    var prev = nav.querySelector('[data-prev]'), next = nav.querySelector('[data-next]'), say = nav.querySelector('span');
    nav.hidden = false;
    var step = function () { return n > 1 ? row.children[1].offsetLeft - row.children[0].offsetLeft : row.clientWidth; };
    var at = function () { return row.scrollLeft + row.clientWidth >= row.scrollWidth - 4 ? n - 1 : Math.round(row.scrollLeft / step()); };
    var show = function () { var i = at(); say.textContent = (i + 1) + ' / ' + n; prev.disabled = row.scrollLeft < 4; next.disabled = i === n - 1; };
    var go = function (d) { row.scrollTo({ left: Math.max(0, Math.round(row.scrollLeft / step()) + d) * step(), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
    prev.onclick = function () { go(-1); }; next.onclick = function () { go(1); };
    row.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); } });
    row.addEventListener('scroll', show, { passive: true }); show();
  }
  function tabs(box) {
    var secs = [].slice.call(box.children), bar = document.createElement('div'), id = 'pt-tab-' + (++count) + '-';
    bar.className = 'pt-tabbar'; bar.setAttribute('role', 'tablist');
    var pick = function (i, focus) { secs.forEach(function (s, k) { s.hidden = k !== i; var b = bar.children[k]; b.setAttribute('aria-selected', String(k === i)); b.tabIndex = k === i ? 0 : -1; }); if (focus) bar.children[i].focus(); };
    secs.forEach(function (s, i) {
      var b = document.createElement('button'); b.type = 'button'; b.id = id + i; b.textContent = s.querySelector('h3').textContent; b.setAttribute('role', 'tab');
      s.id = id + 'p' + i; b.setAttribute('aria-controls', s.id); s.setAttribute('role', 'tabpanel'); s.setAttribute('aria-labelledby', b.id); b.onclick = function () { pick(i); };
      b.onkeydown = function (e) { var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); pick((i + d + secs.length) % secs.length, true); } }; bar.appendChild(b);
    });
    box.insertBefore(bar, box.firstChild); box.classList.add('is-on'); pick(0);
  }
  function compare(box) { var c = box.querySelector('.pt-cmp'), r = c.querySelector('input'); r.oninput = function () { c.style.setProperty('--at', r.value + '%'); }; }
  function playlist(box) {
    var l = [].slice.call(box.querySelectorAll('audio'));
    l.forEach(function (a, i) {
      a.addEventListener('play', function () { l.forEach(function (x) { if (x !== a) x.pause(); x.parentNode.classList.toggle('is-now', x === a); }); });
      a.addEventListener('ended', function () { if (l[i + 1]) l[i + 1].play(); });
    });
  }
  // The parts after a mark, up to the next page or the end of the story. They stay where they are and are only hidden.
  function rest(mark) { var l = [], n = mark; while ((n = n.nextElementSibling) && !n.hasAttribute('data-pt-page') && !n.classList.contains('pt-pages')) l.push(n); return l; }
  var hide = function (l, on) { l.forEach(function (x) { x.classList.toggle('pt-off', on); }); };
  function goTo(el) { if (el) { el.tabIndex = -1; el.focus({ preventScroll: true }); } }
  function more(mark) { var b = mark.querySelector('button'), l = rest(mark); if (!b || !l.length) return; l.forEach(function (x) { x.classList.add('pt-more-off'); }); b.hidden = false; b.onclick = function () { l.forEach(function (x) { x.classList.remove('pt-more-off'); }); mark.remove(); goTo(l[0]); }; }
  function pages(body) {
    var marks = [].slice.call(body.children).filter(function (x) { return x.hasAttribute('data-pt-page'); }); if (!marks.length) return;
    var first = []; for (var n = body.firstElementChild; n && n !== marks[0]; n = n.nextElementSibling) first.push(n);
    var all = [first].concat(marks.map(rest)).filter(function (l) { return l.length; }), nav = document.createElement('nav'); marks.forEach(function (m) { m.remove(); }); if (all.length < 2) return;
    nav.className = 'pt-pages'; nav.setAttribute('aria-label', t('Pages of this story'));
    var next = document.createElement('button'); next.type = 'button'; next.textContent = t('Next page');
    var show = function (i, move) { all.forEach(function (l, k) { hide(l, k !== i); if (k === i) nav.children[k].setAttribute('aria-current', 'page'); else nav.children[k].removeAttribute('aria-current'); }); next.hidden = i === all.length - 1; next.onclick = function () { show(i + 1, true); }; if (move) { goTo(all[i][0]); body.scrollIntoView({ block: 'start' }); window.scrollBy(0, -140); } };
    all.forEach(function (l, k) { var b = document.createElement('button'); b.type = 'button'; b.textContent = k + 1; b.onclick = function () { show(k, true); }; nav.appendChild(b); });
    nav.appendChild(next); body.appendChild(nav); show(0);
  }
  function init() { each('[data-pt-slides]', slides); each('[data-pt-tabs]', tabs); each('[data-pt-compare]', compare); each('[data-pt-playlist]', playlist); each('[data-pt-more]', more); each('.st-body, .pg-body', pages); }
  if (window.zspan && typeof window.zspan.onPage === 'function') window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();


/* ---- saved.js ---- */
// Saved stories: the Save buttons on stories and cards, the small menu that puts a story in the reader's own groups,
// and the Saved page (/saved/). Everything stays in this browser (localStorage 'zspan-saved'); nothing is sent anywhere.
//   { stories: { id: { id, title, section, image, author, published, updated, url, lang, site, at } }, groups: [{ id, name, ids }] }
(function () {
  var KEY = 'zspan-saved', bound = false, pop = null, undo = null, blocked = false, style = 'apa';
  function t(s, v) { return window.zspan && window.zspan.t ? window.zspan.t(s, v) : String(s).replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function read() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(KEY)); } catch (e) { d = null; }
    d = d && typeof d === 'object' ? d : {};
    return { stories: d.stories && typeof d.stories === 'object' && !Array.isArray(d.stories) ? d.stories : {}, groups: (Array.isArray(d.groups) ? d.groups : []).filter(function (g) { return g && g.id && Array.isArray(g.ids); }) };
  }
  function write(d) {
    try { localStorage.setItem(KEY, JSON.stringify(d)); blocked = false; } catch (e) { blocked = true; }
    paint();
    return !blocked;
  }
  function group(d, id) { return d.groups.filter(function (g) { return g.id === id; })[0]; }
  function addGroup(d, name) { // returns the group, a new one or the one that already has the name
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return null;
    var was = d.groups.filter(function (g) { return g.name.toLowerCase() === name.toLowerCase(); })[0];
    if (was) return was;
    var g = { id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name, ids: [] };
    d.groups.push(g);
    return g;
  }
  function drop(d, id) { delete d.stories[id]; d.groups.forEach(function (g) { g.ids = g.ids.filter(function (x) { return x !== id; }); }); }
  function storyOf(btn) { try { return JSON.parse(btn.getAttribute('data-save')); } catch (e) { return null; } }

  // Every Save button shows whether its story is saved.
  function paint() {
    var d = read();
    document.querySelectorAll('[data-save]').forEach(function (b) {
      var s = storyOf(b), on = !!(s && d.stories[s.id]), label = b.querySelector('[data-save-label]');
      b.setAttribute('aria-pressed', String(on));
      if (label) label.textContent = on ? t('Saved') : t('Save');
    });
    page();
  }

  // ---- The menu under a Save (or Groups) button
  function close(back) {
    if (!pop) return;
    var from = pop.from; pop.el.remove(); pop = null;
    from.removeAttribute('aria-expanded');
    if (back) { var again = from.isConnected ? from : document.querySelector('[data-groups="' + from.getAttribute('data-groups') + '"]'); if (again) again.focus(); }
  }
  function place() {
    var r = pop.from.getBoundingClientRect(), w = pop.el.offsetWidth, h = pop.el.offsetHeight, room = document.documentElement.clientWidth;
    pop.el.style.left = Math.max(12, Math.min(r.left, room - w - 12)) + window.scrollX + 'px';
    var up = r.bottom + 6 + h > window.innerHeight && r.top - h - 6 > 70;
    pop.el.style.top = (up ? r.top - h - 6 : r.bottom + 6) + window.scrollY + 'px';
  }
  function open(from, id) {
    close();
    var el = document.createElement('div');
    el.className = 'sav-pop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', t('Your groups'));
    document.body.appendChild(el);
    pop = { el: el, from: from, id: id };
    from.setAttribute('aria-expanded', 'true');
    fill();
    el.querySelector('input').focus({ preventScroll: true });
  }
  function fill() {
    var d = read(), id = pop.id;
    pop.el.innerHTML = '<p class="sav-pop-h" role="status">' + esc(blocked ? t('This browser is not letting us save. Private windows and strict settings can block it.') : t('Saved in this browser')) + '</p>'
      + (blocked ? '' : (d.groups.length ? '<ul class="sav-pop-list" aria-label="' + esc(t('Your groups')) + '">' + d.groups.map(function (g) { return '<li><label><input type="checkbox" data-in="' + esc(g.id) + '"' + (g.ids.indexOf(id) > -1 ? ' checked' : '') + '><span>' + esc(g.name) + '</span></label></li>'; }).join('') + '</ul>' : ''))
      + '<form class="sav-new"' + (blocked ? ' hidden' : '') + '><label for="sav-new-name">' + esc(t('New group')) + '</label><div><input id="sav-new-name" type="text" maxlength="60" autocomplete="off" placeholder="' + esc(t('Like: History paper')) + '"><button type="submit" class="btn">' + esc(t('Add')) + '</button></div></form>'
      + '<div class="sav-pop-end"><a href="' + esc((window.zspan && window.zspan.href || String)('/saved/')) + '">' + esc(t('See all saved')) + '</a><button type="button" data-unsave>' + esc(blocked ? t('Close') : t('Remove from saved')) + '</button></div>';
    place();
  }

  // ---- The Saved page
  function current(d) { var id = decodeURIComponent(location.hash.slice(1)); return group(d, id) || null; }
  function listed(d, g) {
    var all = g ? g.ids.map(function (id) { return d.stories[id]; }).filter(Boolean) : Object.keys(d.stories).map(function (id) { return d.stories[id]; });
    return all.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  }
  // The story as a citation needs it: the full address, on the site the reader is on when the settings still hold a stand-in.
  function full(s) {
    var box = document.querySelector('[data-saved-page]');
    return { title: s.title, author: s.author, published: s.published, updated: s.updated, lang: s.lang, site: s.site || (window.zspan ? window.zspan.brand : 'zspan'), url: window.zspanCite.address((box && box.getAttribute('data-site-url') || '') + s.url) };
  }
  function page() {
    var box = document.querySelector('[data-saved-page]');
    if (!box || !window.zspanCite) return;
    var d = read(), g = current(d), items = listed(d, g), held = document.activeElement && box.contains(document.activeElement) ? document.activeElement.getAttribute('data-k') : '';
    var tab = function (id, name, n) { return '<a class="sav-tab" href="#' + esc(id) + '" data-k="tab-' + esc(id) + '"' + ((g ? g.id : 'all') === id ? ' aria-current="page"' : '') + '>' + esc(name) + ' <span>' + n + '</span></a>'; };
    var day = function (iso) { var x = new Date(iso); return iso && !isNaN(x) ? x.toLocaleDateString(window.zspan ? window.zspan.locale : 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : ''; };
    box.innerHTML = (blocked ? '<p class="pg-draft" role="alert">' + esc(t('This browser is not letting us save. Private windows and strict settings can block it.')) + '</p>' : '')
      + '<nav class="sav-tabs" aria-label="' + esc(t('Groups')) + '">' + tab('all', t('All saved'), Object.keys(d.stories).length) + d.groups.map(function (x) { return tab(x.id, x.name, x.ids.filter(function (i) { return d.stories[i]; }).length); }).join('') + '<button type="button" class="sav-tab sav-tab-new" data-act="new" data-k="new">+ ' + esc(t('New group')) + '</button></nav>'
      + '<form class="sav-name" data-name hidden><label for="sav-name-in">' + esc(t('Name of the group')) + '</label><div><input id="sav-name-in" type="text" maxlength="60" autocomplete="off"><button class="btn" type="submit">' + esc(t('Save')) + '</button><button class="btn btn-ghost" type="button" data-act="noname">' + esc(t('Close')) + '</button></div></form>'
      + '<p class="sav-note" role="status" data-note>' + (undo ? esc(undo.words) + ' <button type="button" data-act="undo" data-k="undo">' + esc(t('Undo')) + '</button>' : '') + '</p>'
      + (g || items.length ? '<div class="sav-bar">' + (g ? '<h2>' + esc(g.name) + '</h2>' : '')
        + (items.length ? '<span class="sav-bar-cite"><label class="sav-style"><span>' + esc(t('Citation style')) + '</span><select data-style data-k="style">' + window.zspanCite.STYLES.map(function (x) { return '<option value="' + x[0] + '"' + (x[0] === style ? ' selected' : '') + '>' + esc(t(x[1])) + '</option>'; }).join('') + '</select></label><button type="button" class="btn" data-act="cites" data-k="cites">' + esc(t('Copy all citations')) + '</button><button type="button" class="btn btn-ghost" data-act="links" data-k="links">' + esc(t('Copy links')) + '</button></span>' : '')
        + (g ? '<span class="sav-bar-group"><button type="button" data-act="rename" data-k="rename">' + esc(t('Rename')) + '</button><button type="button" data-act="delete" data-k="delete">' + esc(t('Delete group')) + '</button></span>' : '') + '</div>' : '')
      + (items.length ? '<ul class="sav-list">' + items.map(function (s) {
        var url = /^\/(?!\/)/.test(s.url || '') ? s.url : '/', img = /^(https?:\/\/|\/(?!\/))/.test(s.image || '') ? s.image : '', mine = d.groups.filter(function (x) { return x.ids.indexOf(s.id) > -1; });
        return '<li class="sav-item"><a class="sav-art" href="' + esc(url) + '" tabindex="-1" aria-hidden="true"><span class="art r-4x3">' + (img ? '<img src="' + esc(img) + '" alt="" loading="lazy">' : '') + '</span></a><div class="sav-item-b"><p class="kicker">' + esc(s.section) + '</p><h3 class="card-title"><a href="' + esc(url) + '" lang="' + (s.lang === 'es' ? 'es' : 'en') + '">' + esc(s.title) + '</a></h3><p class="card-meta">' + [s.author, day(s.published || s.updated)].filter(Boolean).map(esc).join(' · ') + '</p>' + (mine.length && !g ? '<p class="sav-in">' + mine.map(function (x) { return '<a href="#' + esc(x.id) + '">' + esc(x.name) + '</a>'; }).join('') + '</p>' : '')
          + '<p class="sav-acts"><button type="button" data-groups="' + esc(s.id) + '" data-k="g-' + esc(s.id) + '" aria-label="' + esc(t('Groups: {title}', { title: s.title })) + '">' + esc(t('Groups')) + '</button><button type="button" data-act="' + (g ? 'out' : 'remove') + '" data-id="' + esc(s.id) + '" data-k="r-' + esc(s.id) + '" aria-label="' + esc(t('Remove: {title}', { title: s.title })) + '">' + esc(g ? t('Remove from group') : t('Remove')) + '</button></p></div></li>';
      }).join('') + '</ul>'
        : '<div class="sav-none"><h2>' + esc(g ? t('Nothing in this group yet') : t('Nothing saved yet')) + '</h2><p>' + esc(g ? t('Open All saved and press Groups on a story to add it.') : t('Press Save on any story and it will be waiting here.')) + '</p><p><a class="btn" href="' + (g ? '#all' : esc((window.zspan ? window.zspan.href : String)('/'))) + '">' + esc(g ? t('All saved') : t('Go to the front page')) + '</a></p></div>');
    if (held) { var again = [].filter.call(box.querySelectorAll('[data-k]'), function (x) { return x.getAttribute('data-k') === held; })[0] || box.querySelector('[data-k="undo"]') || box.querySelector('.sav-tab[aria-current]'); if (again) again.focus({ preventScroll: true }); }
  }
  // Something was removed: keep what there was, for Undo.
  function change(words, fn) { var was = JSON.stringify(read()), d = read(); fn(d); undo = { words: words, was: was, hash: location.hash }; write(d); }
  function said(btn, ok) { var was = btn.getAttribute('data-was') || btn.textContent; btn.setAttribute('data-was', was); btn.textContent = ok ? t('Copied') : t('Not copied'); setTimeout(function () { btn.textContent = was; }, 1800); }

  function act(btn) {
    var what = btn.getAttribute('data-act'), box = btn.closest('[data-saved-page]'), d = read(), g = current(d), id = btn.getAttribute('data-id'), form = box.querySelector('[data-name]');
    if (what === 'new' || what === 'rename') {
      form.hidden = false; form.setAttribute('data-name', what);
      var input = form.querySelector('input'); input.value = what === 'rename' && g ? g.name : ''; input.focus(); input.select();
    } else if (what === 'noname') { form.hidden = true; box.querySelector('[data-k="' + form.getAttribute('data-name') + '"]').focus(); }
    else if (what === 'remove') change(t('Removed.'), function (x) { drop(x, id); });
    else if (what === 'out') change(t('Removed.'), function (x) { var y = group(x, g.id); y.ids = y.ids.filter(function (z) { return z !== id; }); });
    else if (what === 'delete') { change(t('Group deleted. Its stories are still saved.'), function (x) { x.groups = x.groups.filter(function (y) { return y.id !== g.id; }); }); history.replaceState(null, '', '#all'); page(); }
    else if (what === 'undo' && undo) { var u = undo; undo = null; history.replaceState(null, '', u.hash || '#all'); write(JSON.parse(u.was)); }
    else if (what === 'cites') {
      // A reading list goes in alphabetical order; footnotes keep the order on the page.
      var made = listed(d, g).map(function (s) { return window.zspanCite.make(style, full(s)); });
      if (style !== 'note') made.sort(function (a, b) { var k = function (x) { return x.text.replace(/^[^\p{L}\p{N}@]+/u, '').replace(/^(the|an?|el|la|los|las|un|una) /i, ''); }; return k(a).localeCompare(k(b)); });
      var html = made.map(function (m) { return style === 'bibtex' ? '<pre>' + m.html + '</pre>' : '<p>' + m.html + '</p>'; }).join(''), text = made.map(function (m) { return m.text; }).join('\n\n');
      window.zspanCite.copy(html, text).then(function () { said(btn, true); }, function () { said(btn, false); });
    } else if (what === 'links') {
      var all = listed(d, g).map(full);
      window.zspanCite.copy(all.map(function (s) { return '<p><a href="' + esc(s.url) + '">' + esc(s.title) + '</a></p>'; }).join(''), all.map(function (s) { return s.title + '\n' + s.url; }).join('\n\n')).then(function () { said(btn, true); }, function () { said(btn, false); });
    }
  }

  function bind() {
    bound = true;
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target : null;
      if (!el) return;
      var b = el.closest('[data-save], [data-groups]');
      if (b) {
        e.preventDefault();
        if (pop && pop.from === b) return close(true);
        var s = b.hasAttribute('data-save') ? storyOf(b) : null, id = s ? s.id : b.getAttribute('data-groups');
        if (s) { var d = read(); if (!d.stories[s.id]) { s.at = Date.now(); d.stories[s.id] = s; write(d); } }
        return open(b, id);
      }
      if (pop && el.closest('[data-unsave]')) { var x = read(), gone = pop.id; if (!blocked) { if (pop.from.hasAttribute('data-groups')) { close(true); return change(t('Removed.'), function (y) { drop(y, gone); }); } drop(x, gone); write(x); } return close(true); }
      if (pop && !pop.el.contains(el)) close();
      var a = el.closest('[data-saved-page] [data-act]');
      if (a) act(a);
    });
    document.addEventListener('change', function (e) {
      var el = e.target;
      if (el.hasAttribute && el.hasAttribute('data-style')) { style = el.value; try { localStorage.setItem('zspan-cite', style); } catch (x) { /* only this visit */ } return; }
      if (!pop || !el.hasAttribute || !el.hasAttribute('data-in')) return;
      var d = read(), g = group(d, el.getAttribute('data-in'));
      if (!g) return;
      g.ids = g.ids.filter(function (x) { return x !== pop.id; });
      if (el.checked) g.ids.push(pop.id);
      write(d);
    });
    document.addEventListener('submit', function (e) {
      var f = e.target, input = f.querySelector && f.querySelector('input'), d = read();
      if (pop && pop.el.contains(f)) {
        e.preventDefault();
        var g = addGroup(d, input.value);
        if (!g) return input.focus();
        if (g.ids.indexOf(pop.id) < 0) g.ids.push(pop.id);
        write(d); fill(); pop.el.querySelector('#sav-new-name').focus({ preventScroll: true });
      } else if (f.hasAttribute('data-name')) {
        e.preventDefault();
        var name = input.value.replace(/\s+/g, ' ').trim(), renaming = f.getAttribute('data-name') === 'rename', now = current(d);
        if (!name) return input.focus();
        if (d.groups.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && !(renaming && x === now); })) { f.parentNode.querySelector('[data-note]').textContent = t('You already have a group with that name.'); return input.focus(); }
        undo = null;
        if (renaming && now) now.name = name; else history.pushState(null, '', '#' + addGroup(d, name).id);
        write(d);
        var on = document.querySelector('.sav-tab[aria-current]'); if (on) on.focus();
      }
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && pop) { e.stopPropagation(); close(true); } });
    document.addEventListener('focusin', function (e) { if (pop && !pop.el.contains(e.target) && e.target !== pop.from) close(); });
    window.addEventListener('resize', function () { if (pop) place(); });
    window.addEventListener('hashchange', function () { if (document.querySelector('[data-saved-page]')) { undo = null; page(); } });
    window.addEventListener('storage', function (e) { if (e.key === KEY) { undo = null; paint(); } });
    window.addEventListener('pageshow', function (e) { if (e.persisted) paint(); }); // the Back button
  }

  function init() {
    close();
    try { style = localStorage.getItem('zspan-cite') || style; } catch (e) { /* the first style */ }
    if (!bound) bind();
    if (window.zspanCite || !document.querySelector('[data-saved-page]')) paint();
    else document.addEventListener('DOMContentLoaded', paint); // cite.js comes after this file
  }
  if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init();
})();
