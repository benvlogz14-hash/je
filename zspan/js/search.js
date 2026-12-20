// The search page: reads /data/search.json once, then finds matches as you type.
(function () {
  var input = document.getElementById('sr-q'), out = document.querySelector('[data-sr-results]');
  if (!input || !out) return;
  var form = document.querySelector('[data-sr-form]'), status = document.querySelector('[data-sr-status]');
  var idle = document.querySelector('[data-sr-idle]'), hint = document.querySelector('[data-sr-hint]'), clear = document.querySelector('[data-sr-clear]');
  var z = window.zspan || {};
  var index = null, failed = false, open = {};
  var GROUPS = [['stories', 'Stories', 8], ['videos', 'Video', 4], ['briefs', 'Updates', 6]];

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function fold(s) { s = String(s || '').toLowerCase(); return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s; }
  function wordsOf(q) {
    var seen = {};
    return fold(q).split(/[^a-z0-9\u00c0-\uffff]+/).filter(function (w) { if (!w || seen[w]) return false; seen[w] = 1; return true; }).slice(0, 8);
  }
  // How well one word matches one piece of text: whole word, start of a word, or anywhere in it.
  function hit(text, w) {
    var i = text.indexOf(w), best = 0;
    while (i > -1 && best < 3) {
      var start = i === 0 || !/[a-z0-9]/.test(text.charAt(i - 1)), end = i + w.length >= text.length || !/[a-z0-9]/.test(text.charAt(i + w.length));
      best = Math.max(best, start && end ? 3 : start ? 2 : w.length > 2 ? 1 : 0);
      i = text.indexOf(w, i + 1);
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
  function find(list, words) {
    return list.map(function (it) { return { it: it, s: score(it, words) }; }).filter(function (r) { return r.s > 0; })
      .sort(function (a, b) { return b.s - a.s || new Date(b.it.at) - new Date(a.it.at); }).map(function (r) { return r.it; });
  }

  // Text with the matched words in <mark>, built from text nodes only (nothing is read as HTML).
  function marked(text, words) {
    var box = document.createDocumentFragment(), src = String(text || ''), low = fold(src), spans = [];
    if (low.length !== src.length) { box.appendChild(document.createTextNode(src)); return box; }
    words.forEach(function (w) {
      var i = low.indexOf(w);
      while (i > -1) {
        if (w.length > 2 || i === 0 || !/[a-z0-9]/.test(low.charAt(i - 1))) spans.push([i, i + w.length]);
        i = low.indexOf(w, i + 1);
      }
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
  // A short piece of the story text around the first matched word, for when the match is not in the title or dek.
  function snippet(it, words) {
    for (var i = 0; i < words.length; i++) {
      if (it._t.indexOf(words[i]) > -1 || it._d.indexOf(words[i]) > -1) continue;
      var at = it._b.indexOf(words[i]);
      if (at < 0 || it._b.length !== it.b.length) continue;
      var from = Math.max(0, at - 60), to = Math.min(it.b.length, at + 110);
      if (from > 0) from = it.b.indexOf(' ', from) + 1;
      return (from > 0 ? '... ' : '') + it.b.slice(from, to).trim() + (to < it.b.length ? ' ...' : '');
    }
    return '';
  }
  function dur(sec) { return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }
  function safe(u) { return typeof u === 'string' && /^\/(?!\/)/.test(u) ? u : '/'; }

  function row(kind, it, words) {
    var li = el('li', 'sr-item sr-' + kind), meta = el('p', 'sr-meta');
    if (it.s) meta.appendChild(el('span', 'kicker', it.s));
    if (kind === 'videos') meta.appendChild(el('span', 'sr-kind', 'Video' + (it.n ? ' · ' + dur(it.n) : '')));
    if (it.x) meta.appendChild(el('b', 'tag-breaking', 'Breaking'));
    if (it.at && z.briefTime) meta.appendChild(z.briefTime(it.at, 'sr-time'));
    var a = el('a', 'sr-link');
    a.href = safe(it.u);
    a.appendChild(marked(it.t, words));
    if (kind === 'briefs') {
      li.appendChild(meta);
      var p = el('p', 'sr-brief'); p.appendChild(a); li.appendChild(p);
    } else {
      li.appendChild(meta);
      var h = el('h3', 'sr-head'); h.appendChild(a); li.appendChild(h);
      var more = it.d || '', snip = kind === 'stories' ? snippet(it, words) : '';
      if (more) { var d = el('p', 'sr-dek'); d.appendChild(marked(more, words)); li.appendChild(d); }
      if (snip) { var s = el('p', 'sr-snip'); s.appendChild(marked(snip, words)); li.appendChild(s); }
    }
    return li;
  }

  function show() {
    var q = input.value.trim(), words = wordsOf(q);
    if (clear) clear.hidden = !input.value;
    try { history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname); } catch (e) { /* fine */ }
    out.textContent = '';
    if (!words.length) {
      status.textContent = '';
      idle.hidden = false;
      hint.textContent = failed ? 'Search could not load just now. Check your connection and try again.' : 'Type a word or two. Results show up as you type.';
      return;
    }
    if (!index) {
      status.textContent = failed ? '' : 'Searching...';
      idle.hidden = !failed;
      if (failed) hint.textContent = 'Search could not load just now. Check your connection and try again.';
      return;
    }
    var total = 0, box = document.createDocumentFragment();
    GROUPS.forEach(function (g) {
      var found = find(index[g[0]] || [], words);
      if (!found.length) return;
      total += found.length;
      var sec = el('section', 'sr-group'), head = el('h2', 'sr-group-h', g[1] + ' '), list = el('ol', 'sr-list');
      head.appendChild(el('span', 'sr-count', String(found.length)));
      var all = open[g[0]] || found.length <= g[2] + 2;
      found.slice(0, all ? found.length : g[2]).forEach(function (it) { list.appendChild(row(g[0], it, words)); });
      sec.appendChild(head);
      sec.appendChild(list);
      if (!all) {
        var btn = el('button', 'btn btn-ghost sr-more', 'Show all ' + found.length);
        btn.type = 'button';
        btn.addEventListener('click', function () { open[g[0]] = 1; show(); });
        sec.appendChild(btn);
      }
      box.appendChild(sec);
    });
    out.appendChild(box);
    if (z.times) z.times(out);
    idle.hidden = total > 0;
    status.textContent = total ? (total === 1 ? '1 result' : total + ' results') + ' for \u201c' + q + '\u201d' : '';
    if (!total) hint.textContent = 'Nothing found for \u201c' + q + '\u201d. Check the spelling, or try fewer or different words.';
  }

  function prep(list) {
    (list || []).forEach(function (it) { it._t = fold(it.t); it._d = fold(it.d); it._s = fold(it.s); it._k = fold(it.k); it._b = fold(it.b); });
    return list || [];
  }

  var timer;
  input.addEventListener('input', function () { open = {}; clearTimeout(timer); timer = setTimeout(show, 70); });
  if (form) form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(timer); show(); input.blur(); });
  if (clear) clear.addEventListener('click', function () { input.value = ''; open = {}; show(); input.focus(); });

  var q = '';
  try { q = new URLSearchParams(location.search).get('q') || ''; } catch (e) { /* old browser */ }
  if (q) input.value = q.slice(0, 200);
  show();
  fetch('/data/search.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (data) {
    index = { stories: prep(data.stories), videos: prep(data.videos), briefs: prep(data.briefs) };
    show();
  }).catch(function () { failed = true; show(); });
})();
