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
    var m = a ? /^(?:\/es)?\/latest\/#b-(.+)$/.exec(a.getAttribute('href') || '') : null;
    if (!m) return;
    var id = m[1];
    try { id = decodeURIComponent(id); } catch (err) { /* use it as written */ }
    if (S && document.contains(S.feed)) { var li = reveal(id); if (li) mark(li); }
    else want = { id: id, at: Date.now() };
  });

  if (z.onPage) z.onPage(init); else init();
})();
