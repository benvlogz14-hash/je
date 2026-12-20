// Only used by the click-around preview (preview.js), never by the real site.
// The whole site lives on one page here: links become #names and each page's
// content is loaded from p/<name>.json and swapped into <main>.
(function () {
  var main = document.getElementById('main');
  var routes = window.ZSPAN_ROUTES || [];
  // The English pages live on index.html, the Spanish ones (zspañol) on es.html: each knows its home, its "not found"
  // page and the other edition's pages, so the ES / EN switch can go across.
  var shell = window.ZSPAN_SHELL || {}, HOME = shell.home || 'home', MISSING = shell.missing || 'not-found';
  var other = shell.other && shell.other.routes ? shell.other : null;
  var cache = {}, current = null, pending = null;

  function nameOf(path) {
    var p = path.replace(/index\.html$/, '').replace(/^\/+|\/+$/g, '');
    return p ? p.replace(/\//g, '-') : 'home';
  }
  function known(name) { return routes.indexOf(name) !== -1; }
  function elsewhere(name) { return !!other && other.routes.indexOf(name) !== -1; }

  function toast(text) {
    var t = document.createElement('div');
    t.className = 'pv-toast';
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2600);
  }

  function load(name) {
    if (cache[name]) return Promise.resolve(cache[name]);
    return fetch('p/' + name + '.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (rows) { return (cache[name] = rows[0]); });
  }

  // Files already loaded (the preview loads every page script up front). A page that carries its own
  // <script src> for one of them must not load it a second time.
  var loaded = {};
  function srcKey(src) { return String(src || '').split('?')[0].replace(/^.*?\/?(js\/)/, '$1'); }
  document.querySelectorAll('script[src]').forEach(function (s) { loaded[srcKey(s.getAttribute('src'))] = true; });

  function runScripts(root) {
    root.querySelectorAll('script').forEach(function (old) {
      var type = old.getAttribute('type') || '';
      if (type && type !== 'module' && type.indexOf('javascript') === -1) return; // data blocks stay as they are
      if (old.hasAttribute('src')) {
        var key = srcKey(old.getAttribute('src'));
        if (loaded[key]) { old.remove(); return; }
        loaded[key] = true;
      }
      var s = document.createElement('script');
      for (var i = 0; i < old.attributes.length; i++) s.setAttribute(old.attributes[i].name, old.attributes[i].value);
      s.textContent = old.textContent;
      old.replaceWith(s);
    });
  }

  function markNav(hrefs) {
    document.querySelectorAll('.nav-link, .live-pill, .mtabs a, .tabbar a').forEach(function (a) {
      if (hrefs.indexOf(a.getAttribute('href')) !== -1) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function settle(extra) {
    var drawer = document.getElementById('drawer'), btn = document.querySelector('.menu-btn');
    if (drawer && !drawer.hidden) { drawer.hidden = true; if (btn) btn.setAttribute('aria-expanded', 'false'); }
    document.querySelectorAll('.nav-item.is-open').forEach(function (it) { it.classList.remove('is-open'); });
    if (extra && extra.q != null) {
      var box = main.querySelector('input[type="search"], input[name="q"]');
      if (box) { box.value = extra.q; box.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    var el = extra && extra.anchor && document.getElementById(extra.anchor);
    if (el) { el.scrollIntoView({ block: 'start' }); el.classList.add('is-target'); }
    else window.scrollTo(0, 0);
  }

  function show(name) {
    var extra = pending; pending = null;
    return load(name).then(function (page) {
      current = name;
      document.title = page.title;
      main.innerHTML = page.html;
      runScripts(main);
      markNav(page.current || []);
      if (page.alt) document.querySelectorAll('a[data-lang]').forEach(function (a) { a.setAttribute('href', page.alt); });
      if (window.zspan && window.zspan.runPage) window.zspan.runPage();
      settle(extra);
    }).catch(function () {
      if (name !== MISSING && known(MISSING)) return show(MISSING);
    });
  }

  function go(name, extra) {
    if (!known(name) && elsewhere(name)) { location.href = other.page + '#' + name; return; } // the other language
    if (!known(name)) { toast('That link is not part of this preview.'); return; }
    if (name === current) { settle(extra || {}); return; }
    pending = extra || null;
    if (location.hash.slice(1) === name) show(name); else location.hash = name;
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) !== '/' || href.charAt(1) === '/') return; // other sites and #anchors behave normally
    e.preventDefault();
    var u = new URL(href, 'http://zspan.invalid');
    if (/\.[a-z0-9]+$/i.test(u.pathname) && !/\.html$/.test(u.pathname)) { toast('That file opens on the real site.'); return; }
    go(nameOf(u.pathname), { anchor: u.hash.slice(1), q: u.searchParams.get('q') });
  });

  document.addEventListener('submit', function (e) {
    var f = e.target, action = f.getAttribute && f.getAttribute('action');
    if (e.defaultPrevented || !action || action.charAt(0) !== '/') return;
    e.preventDefault();
    var q = f.querySelector('input[name="q"], input[type="search"]');
    go(nameOf(action), { q: q ? q.value : null });
  });

  window.addEventListener('hashchange', function () {
    var name = location.hash.slice(1);
    if (!name) name = HOME;
    if (known(name)) { if (name !== current) show(name); return; }
    // A link to a spot on the current page: go there, then put the page's own name back.
    var el = document.getElementById(name);
    if (el) el.scrollIntoView({ block: 'start' });
    try { history.replaceState(null, '', '#' + (current || 'home')); } catch (err) {}
  });

  var first = location.hash.slice(1);
  if (first && first !== HOME && known(first)) show(first);
  else if (first && !known(first) && elsewhere(first)) location.replace(other.page + '#' + first);
  else { current = HOME; if (window.ZSPAN_HOME_NAV) markNav(window.ZSPAN_HOME_NAV); }
})();
