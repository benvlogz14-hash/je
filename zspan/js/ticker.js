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
