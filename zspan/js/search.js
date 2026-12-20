// The search page: reads /data/search.json once, then finds matches as you type.
// Start-up is in init(), registered with zspan.onPage: it runs on a normal page load and again whenever
// the page is swapped in without a reload (the click-around preview), and does nothing on other pages.
(function () {
  var z = window.zspan = window.zspan || {};
  if (z.searchPage) return; // loaded twice: once is enough
  z.searchPage = true;
  var index = null, failed = false, loading = false; // the index is kept for as long as the tab is open
  var S = null; // the search box that is on the page right now (null on other pages)
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s, v) { return z.t ? z.t(s, v) : String(s).split('|')[0].replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  // What a search shows, in this order: [key in the index, heading, how many before "Show all"].
  var GROUPS = [['stories', t('Stories'), 8], ['events', t('Live coverage'), 4], ['topics', t('Topics'), 12], ['videos', t('Video'), 4], ['briefs', t('Updates|search'), 6]];
  var HINT = t('Type a word or two. Results show up as you type.');
  var DOWN = t('Search could not load just now. Check your connection and try again.');

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function onePage() { return !!window.ZSPAN_ROUTES; } // the click-around preview: its address bar belongs to the preview
  function fold(s) { s = String(s || '').toLowerCase(); return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s; }
  function wordsOf(q) {
    var seen = {};
    return fold(q).split(/[^a-z0-9\u00c0-\uffff]+/).filter(function (w) { if (!w || seen[w]) return false; seen[w] = 1; return true; }).slice(0, 8);
  }
  // Where the typed word starts a word in the text, from a given place on (-1 when it does not).
  // Matches start at the front of a word: "trans" finds "transit", but "older" does not find "placeholder".
  function startAt(text, w, from) {
    var i = text.indexOf(w, from || 0);
    while (i > 0 && /[a-z0-9]/.test(text.charAt(i - 1))) i = text.indexOf(w, i + 1);
    return i;
  }
  // How well one word matches one piece of text: the whole word (3) or the start of a word (2).
  function hit(text, w) {
    var i = startAt(text, w), best = 0;
    while (i > -1 && best < 3) {
      best = Math.max(best, i + w.length >= text.length || !/[a-z0-9]/.test(text.charAt(i + w.length)) ? 3 : 2);
      i = startAt(text, w, i + 1);
    }
    return best;
  }
  function score(it, words) {
    var total = 0;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var s = hit(it._t, w) * 6 + hit(it._d, w) * 2 + hit(it._s, w) * 2 + hit(it._k, w) * 1.5 + hit(it._b, w);
      if (!s) return 0; // every word has to be somewhere
      total += s;
    }
    if (words.length > 1 && it._t.indexOf(words.join(' ')) > -1) total += 8; // the phrase as typed, in the title
    return total;
  }
  // Best match first; then anything live or breaking; then the newest.
  function find(list, words) {
    return list.map(function (it) { return { it: it, s: score(it, words) }; }).filter(function (r) { return r.s > 0; })
      .sort(function (a, b) { return b.s - a.s || (b.it.x || 0) - (a.it.x || 0) || new Date(b.it.at || 0) - new Date(a.it.at || 0); }).map(function (r) { return r.it; });
  }

  // Text with the matched words in <mark>, built from text nodes only (nothing is read as HTML).
  function marked(text, words) {
    var box = document.createDocumentFragment(), src = String(text || ''), low = fold(src), spans = [];
    if (low.length !== src.length) { box.appendChild(document.createTextNode(src)); return box; }
    words.forEach(function (w) {
      for (var i = startAt(low, w); i > -1; i = startAt(low, w, i + 1)) spans.push([i, i + w.length]);
    });
    spans.sort(function (a, b) { return a[0] - b[0]; });
    var at = 0;
    spans.forEach(function (sp) {
      if (sp[1] <= at) return;
      var from = Math.max(sp[0], at);
      if (from > at) box.appendChild(document.createTextNode(src.slice(at, from)));
      box.appendChild(el('mark', 'sr-mark', src.slice(from, sp[1])));
      at = sp[1];
    });
    if (at < src.length) box.appendChild(document.createTextNode(src.slice(at)));
    return box;
  }
  // A short piece of the text around the first matched word, for when the match is not in the title or dek.
  function snippet(it, words) {
    if (!it.b) return '';
    for (var i = 0; i < words.length; i++) {
      if (startAt(it._t, words[i]) > -1 || startAt(it._d, words[i]) > -1) continue;
      var at = startAt(it._b, words[i]);
      if (at < 0 || it._b.length !== it.b.length) continue;
      var from = Math.max(0, at - 60), to = Math.min(it.b.length, at + 110);
      if (from > 0) from = it.b.indexOf(' ', from) + 1;
      return (from > 0 ? '... ' : '') + it.b.slice(from, to).trim() + (to < it.b.length ? ' ...' : '');
    }
    return '';
  }
  function dur(sec) { return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }
  function safe(u) { return typeof u === 'string' && /^\/(?!\/)/.test(u) ? u : '/'; }
  function link(it, words, cls) { var a = el('a', cls); a.setAttribute('href', safe(it.u)); a.appendChild(marked(it.t, words)); return a; }

  function row(kind, it, words) {
    var li = el('li', 'sr-item sr-' + kind);
    if (kind === 'topics') { // a topic is a plain link: its name, then how many stories it holds
      li.appendChild(link(it, words, 'sr-link sr-topic'));
      if (it.n) li.appendChild(el('span', 'sr-topic-n', it.n === 1 ? t('1 story') : t('{n} stories', { n: it.n })));
      return li;
    }
    var meta = el('p', 'sr-meta');
    if (kind === 'events') {
      var tag = el('span', 'sr-tag' + (it.x ? ' is-live' : ''));
      if (it.x) { var dot = el('i'); dot.setAttribute('aria-hidden', 'true'); tag.appendChild(dot); }
      tag.appendChild(document.createTextNode(it.x ? t('Live') : t('Ended|badge')));
      meta.appendChild(tag);
    }
    if (kind === 'briefs' && it.x) meta.appendChild(el('b', 'tag-breaking', t('Breaking')));
    if (it.s) meta.appendChild(el('span', 'kicker', it.s));
    if (kind === 'videos') meta.appendChild(el('span', 'sr-kind', t('Video') + (it.n ? ' \u00b7 ' + dur(it.n) : '')));
    if (kind === 'stories' && it.l === 'en') meta.appendChild(el('span', 'en-tag', t('In English')));
    if (it.at && z.briefTime) {
      if (kind === 'events') meta.appendChild(el('span', 'sr-when', it.x ? t('Updated') : t('Ended')));
      meta.appendChild(z.briefTime(it.at, 'sr-time'));
    }
    li.appendChild(meta);
    if (kind === 'briefs') {
      var p = el('p', 'sr-brief');
      p.appendChild(link(it, words, 'sr-link'));
      li.appendChild(p);
      return li;
    }
    var h = el('h3', 'sr-head');
    h.appendChild(link(it, words, 'sr-link'));
    if (it.l === 'en') h.setAttribute('lang', 'en');
    li.appendChild(h);
    if (it.d) { var d = el('p', 'sr-dek'); d.appendChild(marked(it.d, words)); li.appendChild(d); }
    var snip = snippet(it, words);
    if (snip) { var s = el('p', 'sr-snip'); s.appendChild(marked(snip, words)); li.appendChild(s); }
    return li;
  }

  function show() {
    if (!S) return;
    var q = S.input.value.trim(), words = wordsOf(q);
    if (S.clear) S.clear.hidden = !S.input.value;
    if (!onePage()) { try { history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); } catch (e) { /* fine */ } }
    S.out.textContent = '';
    if (!words.length) {
      S.status.textContent = '';
      S.idle.hidden = false;
      S.hint.textContent = failed ? DOWN : HINT;
      return;
    }
    if (!index) {
      S.status.textContent = failed ? '' : t('Searching...');
      S.idle.hidden = !failed;
      if (failed) S.hint.textContent = DOWN;
      return;
    }
    var total = 0, box = document.createDocumentFragment();
    GROUPS.forEach(function (g) {
      var found = find(index[g[0]] || [], words);
      if (!found.length) return;
      total += found.length;
      var sec = el('section', 'sr-group sr-group-' + g[0]), head = el('h2', 'sr-group-h', g[1] + ' '), list = el('ol', 'sr-list');
      head.appendChild(el('span', 'sr-count', String(found.length)));
      var all = S.open[g[0]] || found.length <= g[2] + 2;
      found.slice(0, all ? found.length : g[2]).forEach(function (it) { list.appendChild(row(g[0], it, words)); });
      sec.appendChild(head);
      sec.appendChild(list);
      if (!all) {
        var btn = el('button', 'btn btn-ghost sr-more', t('Show all {n}', { n: found.length }));
        btn.type = 'button';
        btn.addEventListener('click', function () {
          if (!S) return;
          S.open[g[0]] = 1;
          show();
          var next = S.out.querySelectorAll('.sr-group-' + g[0] + ' .sr-item')[g[2]], a = next && next.querySelector('a');
          if (a) a.focus({ preventScroll: true }); // the keyboard carries on from the first result that was hidden
        });
        sec.appendChild(btn);
      }
      box.appendChild(sec);
    });
    S.out.appendChild(box);
    if (z.times) z.times(S.out);
    S.idle.hidden = total > 0;
    S.status.textContent = total ? (total === 1 ? t('1 result for \u201c{q}\u201d', { q: q }) : t('{n} results for \u201c{q}\u201d', { n: total, q: q })) : '';
    if (!total) S.hint.textContent = t('Nothing found for \u201c{q}\u201d. Check the spelling, or try fewer or different words.', { q: q });
  }

  function prep(list) {
    (Array.isArray(list) ? list : []).forEach(function (it) { it._t = fold(it.t); it._d = fold(it.d); it._s = fold(it.s); it._k = fold(it.k); it._b = fold(it.b); });
    return Array.isArray(list) ? list : [];
  }
  function load() {
    if (index || loading || !window.fetch) return;
    loading = true;
    failed = false;
    fetch(z.data ? z.data('/data/search.json') : '/data/search.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (data) {
      var made = {};
      GROUPS.forEach(function (g) { made[g[0]] = prep(data && data[g[0]]); });
      index = made;
    }).catch(function () { failed = true; }).then(function () { loading = false; show(); });
  }

  function stop() { if (S) clearTimeout(S.timer); S = null; }

  function init() {
    var input = document.getElementById('sr-q'), out = document.querySelector('[data-sr-results]');
    if (!input || !out) { stop(); return; }  // another page
    if (S && S.input === input) return;      // this box is already set up
    stop();
    var root = input.closest('.sr') || document;
    S = {
      input: input, out: out, form: root.querySelector('[data-sr-form]'), status: root.querySelector('[data-sr-status]') || el('p'),
      idle: root.querySelector('[data-sr-idle]') || el('div'), hint: root.querySelector('[data-sr-hint]') || el('p'),
      clear: root.querySelector('[data-sr-clear]'), open: {}, timer: 0
    };
    var me = S;
    input.addEventListener('input', function () {
      if (S !== me) return;
      S.open = {};
      if (failed) load(); // the index did not arrive last time: try again
      clearTimeout(S.timer);
      S.timer = setTimeout(function () { if (S === me) show(); }, 70);
    });
    if (S.form) S.form.addEventListener('submit', function (e) {
      e.preventDefault(); // the results are already on the page
      if (S !== me) return;
      clearTimeout(S.timer);
      show();
      input.blur(); // puts a phone's keyboard away so the results can be seen
    });
    if (S.clear) S.clear.addEventListener('click', function () { if (S !== me) return; input.value = ''; S.open = {}; show(); input.focus(); });

    var q = '';
    if (!onePage()) { try { q = new URLSearchParams(location.search).get('q') || ''; } catch (e) { /* old browser */ } }
    if (q) input.value = q.slice(0, 200);
    show();
    load();
    // A page swapped in without a reload does not get the box's autofocus: put the cursor there.
    var at = document.activeElement;
    if (!at || at === document.body || !document.contains(at) || (at.closest && at.closest('.mast, .tabbar'))) { try { input.focus({ preventScroll: true }); } catch (e) { /* fine */ } }
  }

  if (z.onPage) z.onPage(init); else init();
})();
