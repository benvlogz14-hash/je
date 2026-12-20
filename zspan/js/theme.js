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
    ? { toDark: 'Cambiar a modo oscuro', toLight: 'Cambiar a modo claro', dark: 'Modo oscuro', device: 'Igual que mi dispositivo' }
    : { toDark: 'Switch to dark mode', toLight: 'Switch to light mode', dark: 'Dark mode', device: 'Match my device' };
  var bound = false;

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
  }

  // The full menu (the three lines; on phones the only place for this): Dark mode, then Match my device.
  function menu() {
    var box = document.querySelector('#drawer .drawer-in');
    if (!box || box.querySelector('[data-theme-menu]')) return;
    var sec = document.createElement('div');
    sec.className = 'dr-sec dr-open dr-theme';
    sec.setAttribute('data-theme-menu', '');
    sec.innerHTML = '<div class="dr-head"><button class="dr-theme-btn" type="button" role="switch" aria-checked="false" data-theme-switch><span></span><i class="dr-switch" aria-hidden="true"></i></button></div>' +
      '<div class="dr-links"><button class="dr-auto" type="button" role="checkbox" aria-checked="true" data-theme-auto><i class="dr-check" aria-hidden="true"></i><span></span></button></div>';
    sec.querySelector('[data-theme-switch] span').textContent = T.dark;
    sec.querySelector('[data-theme-auto] span').textContent = T.device;
    box.appendChild(sec);
  }

  function init() {
    menu();
    if (!bound) {
      bound = true;
      // One listener for every switch, so a page swapped in later (the one-page preview) needs nothing more.
      document.addEventListener('click', function (e) {
        var t = e.target.closest && e.target.closest('[data-theme-toggle], [data-theme-switch], [data-theme-auto]');
        if (!t) return;
        if (t.hasAttribute('data-theme-auto')) choose(saved() ? '' : mode()); // ticked: follow the device; unticked: keep this look
        else choose(mode() === 'dark' ? 'light' : 'dark');
      });
      // The device switched between light and dark (at sunset, say): the CSS follows by itself; the switches catch up.
      var follow = function () { if (!saved()) sync(); };
      if (mq && mq.addEventListener) mq.addEventListener('change', follow);
      else if (mq && mq.addListener) mq.addListener(follow);
      // The choice was changed in another tab.
      window.addEventListener('storage', function (e) { if (e.key === KEY) apply(saved()); });
    }
    sync();
  }

  // site.js (loaded after this file) provides zspan.onPage, which also runs init again after a page swap in the preview.
  function start() { if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init(); }
  if (window.zspan && window.zspan.onPage) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
