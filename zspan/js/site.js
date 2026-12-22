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
