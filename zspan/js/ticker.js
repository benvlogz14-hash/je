// Runs on every page: keeps the live ticker and any [data-briefs] list fresh without a reload,
// and shows a red "Breaking" bar when a breaking brief arrives while the page is open.
// Other scripts can listen for the "zspan:briefs" event on document (detail: { briefs, fresh, changed, at }).
(function () {
  var DATA = '/data/briefs.json', EVERY = 60000, SPEED = 60; // px a second
  var z = window.zspan = window.zspan || {};
  var track = document.querySelector('[data-ticker]');
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var known = null, fresh = {}, last = null, lastAt = 0, busy = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // Same words as time() in lib/h.js; site.js then turns it into "12 min ago".
  function stamp(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET · ' +
      d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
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
  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(sessionStorage.getItem(key) || 'null');
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* private mode: carry on without it */ }
    return null;
  }

  // ---- Ticker ----
  function pace() {
    if (!track || calm) return;
    var secs = Math.max(20, Math.round(track.scrollWidth / 2 / SPEED));
    if (Math.abs((parseFloat(track.style.animationDuration) || 0) - secs) > 1) track.style.animationDuration = secs + 's';
  }
  function tickerIds() {
    if (!track) return null;
    var ids = [].map.call(track.querySelectorAll('.tick'), function (a) { return (a.getAttribute('href') || '').split('#b-')[1] || ''; });
    return ids.slice(0, calm && track.hasAttribute('data-once') ? ids.length : ids.length / 2).join('|');
  }
  function drawTicker(list) {
    if (!track) return;
    var box = document.createDocumentFragment(), top = list.slice(0, 10);
    for (var pass = 0; pass < (calm ? 1 : 2); pass++) top.forEach(function (b) {
      var a = el('a', 'tick');
      a.href = '/latest/#b-' + encodeURIComponent(b.id);
      a.appendChild(timeEl(b.time, 'tick-time'));
      a.appendChild(el('span', '', b.text));
      box.appendChild(a);
    });
    track.textContent = '';
    track.appendChild(box);
    if (calm) track.setAttribute('data-once', '');
  }

  // ---- Lists: <ol class="briefs" data-briefs data-limit="6" data-section="world"> ----
  function briefItem(b) {
    var li = el('li', 'brief' + (b.breaking ? ' is-breaking' : '') + (fresh[b.id] ? ' is-new' : ''));
    li.id = 'b-' + b.id;
    li.appendChild(timeEl(b.time, 'brief-time'));
    var p = el('p', 'brief-text'), link = safeLink(b.link);
    if (b.breaking) { p.appendChild(el('b', 'tag-breaking', 'Breaking')); p.appendChild(document.createTextNode(' ')); }
    if (link) { var a = el('a', '', b.text); a.href = link; p.appendChild(a); } else p.appendChild(document.createTextNode(b.text));
    li.appendChild(p);
    return li;
  }
  function drawLists(list) {
    document.querySelectorAll('[data-briefs]').forEach(function (ol) {
      var want = ol.getAttribute('data-section'), limit = parseInt(ol.getAttribute('data-limit'), 10) || 0;
      var rows = want ? list.filter(function (b) { return b.section === want; }) : list;
      if (limit > 0) rows = rows.slice(0, limit);
      var box = document.createDocumentFragment();
      rows.forEach(function (b) { box.appendChild(briefItem(b)); });
      ol.textContent = '';
      ol.appendChild(box);
    });
  }

  // ---- Breaking bar ----
  function breaking(list) {
    var off = store('zspan.bk.off') || [], live = store('zspan.bk.live');
    var b = list.filter(function (x) {
      return x.breaking && off.indexOf(String(x.id)) < 0 && (fresh[x.id] || String(x.id) === live) && Date.now() - new Date(x.time) < 3 * 3600000;
    })[0];
    var bar = document.querySelector('.bk-bar');
    if (!b) { if (bar) bar.remove(); return; }
    if (bar && bar.getAttribute('data-id') === String(b.id)) return;
    if (bar) bar.remove();
    store('zspan.bk.live', String(b.id));
    bar = el('div', 'bk-bar');
    bar.setAttribute('role', 'alert');
    bar.setAttribute('data-id', b.id);
    var inner = el('div', 'wrap bk-in'), a = el('a', 'bk-text', b.text), x = el('button', 'bk-x');
    a.href = '/latest/#b-' + encodeURIComponent(b.id);
    x.type = 'button';
    x.setAttribute('aria-label', 'Dismiss breaking news');
    x.textContent = '\u00d7';
    x.addEventListener('click', function () {
      var gone = store('zspan.bk.off') || [];
      gone.push(String(b.id));
      store('zspan.bk.off', gone.slice(-30));
      bar.remove();
    });
    inner.appendChild(el('b', 'bk-tag', 'Breaking'));
    inner.appendChild(a);
    inner.appendChild(x);
    bar.appendChild(inner);
    var after = document.querySelector('.ticker');
    if (after && after.parentNode) after.parentNode.insertBefore(bar, after.nextSibling);
    else document.body.insertBefore(bar, document.body.firstChild);
  }

  // ---- Checking for news ----
  function check() {
    if (busy || !window.fetch) return;
    busy = true;
    lastAt = Date.now();
    fetch(DATA, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.text();
    }).then(function (text) {
      var list = clean(JSON.parse(text)), first = known === null, changed = !first && text !== last, added = [];
      if (first) known = {};
      list.forEach(function (b) {
        if (!known[b.id]) { known[b.id] = 1; if (!first) { fresh[b.id] = 1; added.push(b.id); } }
      });
      // On the first look, redraw only if the page itself is older than the data.
      var stale = first && tickerIds() !== null && tickerIds() !== list.slice(0, 10).map(function (b) { return b.id; }).join('|');
      last = text;
      z.briefs = list;
      if (changed || stale) {
        drawTicker(list);
        drawLists(list);
        if (z.times) z.times(document);
        pace();
      }
      breaking(list);
      document.dispatchEvent(new CustomEvent('zspan:briefs', { detail: { briefs: list, fresh: added, changed: changed || stale, at: new Date() } }));
    }).catch(function () { /* offline or a bad file: keep what is on the page */ }).then(function () { busy = false; });
  }

  z.briefTime = timeEl;
  z.safeLink = safeLink;
  z.checkBriefs = check;

  if (track && calm) { // no sliding: show the set once, so it can be scrolled by hand without repeats
    var ticks = track.querySelectorAll('.tick');
    for (var i = ticks.length / 2; i < ticks.length; i++) ticks[i].remove();
    track.setAttribute('data-once', '');
  }
  pace();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(pace);
  check();
  setInterval(function () { if (!document.hidden) check(); }, EVERY);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastAt > 10000) check(); });
})();
