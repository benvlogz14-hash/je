// The live updates page: section filter, "N new updates", copy link, jump to #b-<id>.
// The briefs themselves arrive through js/ticker.js (the "zspan:briefs" event).
(function () {
  var feed = document.querySelector('[data-lt-feed]');
  if (!feed) return;
  var z = window.zspan || {};
  var chips = document.querySelector('[data-lt-chips]'), newBtn = document.querySelector('[data-lt-new]');
  var none = document.querySelector('[data-lt-none]'), checked = document.querySelector('[data-lt-checked]');
  var filter = '', pending = [], names = {};
  var TZ = 'America/New_York';

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function byId(id) { return document.getElementById('b-' + id); }
  function dayKey(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-CA', { timeZone: TZ }); }
  function dayName(key) {
    if (!key) return 'Earlier';
    var name = new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    if (key === dayKey(Date.now())) return 'Today · ' + name;
    if (key === dayKey(Date.now() - 86400000)) return 'Yesterday · ' + name;
    return name;
  }
  function nameDays() { feed.querySelectorAll('.lt-day').forEach(function (s) { s.querySelector('.lt-day-h').textContent = dayName(s.getAttribute('data-day')); }); }

  // The same markup templates/latest.js writes, built from plain text only.
  function item(b) {
    var li = el('li', 'brief lt-item' + (b.breaking ? ' is-breaking' : ''));
    li.id = 'b-' + b.id;
    li.setAttribute('data-section', b.section || '');
    var when = el('div', 'lt-when'), d = new Date(b.time);
    if (!isNaN(d)) {
      when.appendChild(el('span', 'lt-clock', d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }) + ' ET'));
      if (z.briefTime) when.appendChild(z.briefTime(b.time, 'lt-ago'));
    }
    var body = el('div', 'lt-body');
    if (b.section) {
      var kick = el('p', 'lt-kick'), k = el(names[b.section] ? 'a' : 'span', 'kicker', names[b.section] || b.section);
      if (names[b.section]) k.href = '/section/' + encodeURIComponent(b.section) + '/';
      kick.appendChild(k);
      body.appendChild(kick);
    }
    var text = el('p', 'brief-text lt-text');
    if (b.breaking) { text.appendChild(el('b', 'tag-breaking', 'Breaking')); text.appendChild(document.createTextNode(' ')); }
    text.appendChild(document.createTextNode(b.text));
    body.appendChild(text);
    var acts = el('p', 'lt-acts'), link = z.safeLink ? z.safeLink(b.link) : '';
    if (link) { var more = el('a', 'lt-more', 'Read more \u2192'); more.href = link; acts.appendChild(more); }
    var copy = el('a', 'lt-copy', 'Copy link');
    copy.href = '#b-' + b.id;
    copy.setAttribute('aria-label', 'Copy a link to this update');
    acts.appendChild(copy);
    body.appendChild(acts);
    li.appendChild(when);
    li.appendChild(body);
    return li;
  }
  function textOf(li) { var t = li.querySelector('.lt-text'); return t && t.lastChild ? t.lastChild.textContent : ''; }

  // Put a brief in its day, keeping newest first.
  function place(b, fresh) {
    var key = dayKey(b.time), day = null, days = feed.querySelectorAll('.lt-day');
    for (var i = 0; i < days.length; i++) if (days[i].getAttribute('data-day') === key) day = days[i];
    if (!day) {
      day = el('section', 'lt-day');
      day.setAttribute('data-day', key);
      day.appendChild(el('h2', 'lt-day-h', dayName(key)));
      day.appendChild(el('ol', 'briefs lt-list'));
      var before = null;
      for (var j = 0; j < days.length && !before; j++) if (days[j].getAttribute('data-day') < key) before = days[j];
      feed.insertBefore(day, before);
    }
    var list = day.querySelector('.lt-list'), li = item(b), at = new Date(b.time).getTime(), next = null, rows = list.children;
    for (var r = 0; r < rows.length && !next; r++) {
      var t = rows[r].querySelector('time');
      if (t && new Date(t.getAttribute('datetime')).getTime() < at) next = rows[r];
    }
    if (fresh) li.classList.add('is-new');
    list.insertBefore(li, next);
    var chip = chips && b.section ? chips.querySelector('[data-section="' + (window.CSS && CSS.escape ? CSS.escape(b.section) : b.section) + '"]') : null;
    if (chip) chip.hidden = false;
    return li;
  }

  function applyFilter() {
    var shown = 0;
    feed.querySelectorAll('.lt-day').forEach(function (day) {
      var any = 0;
      day.querySelectorAll('.lt-item').forEach(function (li) {
        var on = !filter || li.getAttribute('data-section') === filter;
        li.hidden = !on;
        if (on) any++;
      });
      day.hidden = !any;
      shown += any;
    });
    if (none) { none.hidden = shown > 0; if (!shown) none.textContent = filter ? 'No updates in this section yet.' : 'No updates yet. Check back soon.'; }
    if (chips) chips.querySelectorAll('.lt-chip').forEach(function (c) { c.setAttribute('aria-pressed', String(c.getAttribute('data-section') === filter)); });
  }
  function showButton() {
    if (!newBtn) return;
    var n = pending.filter(function (b) { return !filter || b.section === filter; }).length;
    if (!n && pending.length) return flush(false); // nothing the reader can see would move
    newBtn.hidden = !n;
    newBtn.textContent = n === 1 ? '1 new update' : n + ' new updates';
  }
  function flush(scroll) {
    var first = null;
    pending.sort(function (a, b) { return new Date(a.time) - new Date(b.time); }).forEach(function (b) { if (!byId(b.id)) first = place(b, true); });
    pending = [];
    if (newBtn) newBtn.hidden = true;
    if (z.times) z.times(feed);
    applyFilter();
    if (scroll && first) {
      var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      var top = feed.getBoundingClientRect().top + window.pageYOffset - 150;
      window.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
    }
  }

  // Arriving on /latest/#b-<id> (or pressing a ticker item on this page): show that brief.
  function jump(smooth) {
    var id = decodeURIComponent((location.hash || '').replace(/^#b-/, ''));
    if (!/^#b-/.test(location.hash) || !id) return;
    if (pending.some(function (b) { return String(b.id) === id; })) flush(false);
    var li = byId(id);
    if (!li) return;
    if (li.hidden) { filter = ''; applyFilter(); }
    feed.querySelectorAll('.is-target').forEach(function (x) { x.classList.remove('is-target'); });
    li.classList.add('is-target');
    var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    li.scrollIntoView({ block: 'start', behavior: smooth && !calm ? 'smooth' : 'auto' });
  }

  if (chips) {
    chips.querySelectorAll('.lt-chip').forEach(function (c) { if (c.getAttribute('data-section')) names[c.getAttribute('data-section')] = c.textContent; });
    chips.hidden = false;
    chips.addEventListener('click', function (e) {
      var c = e.target.closest('.lt-chip');
      if (!c) return;
      filter = c.getAttribute('data-section') || '';
      if (pending.length) flush(false); else applyFilter();
    });
  }
  if (newBtn) newBtn.addEventListener('click', function () { flush(true); });

  feed.addEventListener('click', function (e) {
    var a = e.target.closest('.lt-copy');
    if (!a) return;
    e.preventDefault();
    var hash = a.getAttribute('href'), link = location.origin + location.pathname + hash;
    try { history.replaceState(null, '', hash); } catch (err) { /* fine */ }
    var done = function (ok) {
      a.textContent = ok ? 'Link copied' : 'Link is in the address bar';
      setTimeout(function () { a.textContent = 'Copy link'; }, 2200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(function () { done(true); }, function () { done(false); });
    else done(false);
  });

  document.addEventListener('zspan:briefs', function (e) {
    var d = e.detail || {}, list = d.briefs || [], here = {};
    if (checked && d.at) checked.textContent = 'Last checked ' + d.at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '.';
    list.forEach(function (b) {
      here[b.id] = 1;
      var li = byId(b.id);
      if (li) { // corrected after it was posted: swap the words in place
        if (textOf(li) !== b.text || li.classList.contains('is-breaking') !== !!b.breaking) {
          var fresh = item(b);
          fresh.hidden = li.hidden;
          li.parentNode.replaceChild(fresh, li);
        }
      } else if (!pending.some(function (p) { return p.id === b.id; })) pending.push(b);
    });
    pending = pending.filter(function (b) { return here[b.id]; });
    feed.querySelectorAll('.lt-item').forEach(function (li) { // withdrawn briefs go
      if (!here[li.id.slice(2)]) { var ol = li.parentNode; li.remove(); if (!ol.children.length) ol.parentNode.remove(); }
    });
    if (z.times) z.times(feed);
    applyFilter();
    showButton();
  });

  nameDays();
  setInterval(nameDays, 600000);
  window.addEventListener('hashchange', function () { jump(true); });
  if (location.hash) setTimeout(function () { jump(false); }, 60);
})();
