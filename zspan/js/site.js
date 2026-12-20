// Runs on every page: today's date, "12 min ago" times, the phone menu.
(function () {
  var today = document.querySelector('[data-today]');
  if (today) today.textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  function ago(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (isNaN(s)) return '';
    if (s < 60) return 'Just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' hr ago';
    if (s < 7 * 86400) return Math.floor(s / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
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
    runPage: function () { times(); fns.forEach(run); }
  };

  // Phone tabs: bring the current section's tab into view (without moving the page).
  function showTab() {
    var row = document.querySelector('[data-mtabs]');
    var on = row && row.querySelector('[aria-current]');
    if (on) row.scrollLeft = Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2);
  }
  window.zspan.onPage(showTab);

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
