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
