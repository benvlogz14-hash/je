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
