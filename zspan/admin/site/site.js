// Website access (/admin/site/, behind the second lock): every page of the site as it is, with its words made editable.
// Click any wording (a menu, a button, a heading) and type. What changes is saved to:
//   content/words.json      the site's own wording, by phrase and language (lib/i18n.js lays it over the built-in words)
//   content/site.json       the name, tagline, section names, newsletter words... (content/es/site.json in Spanish)
// Stories are opened in the live editor; About, Privacy and new pages in /admin/site/page/.
(function () {
  var IO = window.zsIO, frame, doc, lang = 'en', built = [], words = { en: {}, es: {} }, site = {}, sha = {}, list = [], own = [], undo = [], dirty = {}, busy = false, moving = false, leaving = false;
  var FIXED = [['/', 'Front page'], ['/latest/', 'Live updates'], ['/live-updates/', 'Live coverage'], ['/video/', 'Video'], ['/live/', 'Live TV'], ['/newsletter/', 'Newsletter'], ['/newsletter/thanks/', 'Newsletter thank-you'], ['/about/', 'About'], ['/privacy/', 'Privacy'], ['/corrections/', 'Corrections'], ['/search/', 'Search'], ['/404.html', 'Page not found']];
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var $ = function (s, r) { return (r || document).querySelector(s); }, all = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var flat = function (s) { return String(s).replace(/\s+/g, ' ').trim(); };
  function toast(html, ms) { all('.w-toast').forEach(function (x) { x.remove(); }); var t = document.createElement('div'); t.className = 'w-toast'; t.setAttribute('role', 'status'); t.innerHTML = html; document.body.appendChild(t); setTimeout(function () { t.remove(); }, ms || 6000); }
  function win(html) {
    var b = document.createElement('div'); b.className = 'w-back'; b.innerHTML = '<div class="w-win" role="dialog" aria-modal="true">' + html + '</div>'; document.body.appendChild(b);
    b.close = function () { b.remove(); }; b.onkeydown = function (e) { if (e.key === 'Escape') b.close(); }; b.onmousedown = function (e) { if (e.target === b) b.close(); };
    all('[data-close]', b).forEach(function (x) { x.onclick = b.close; }); var f = $('input, button', b); if (f) f.focus(); return b;
  }

  // ---- What a piece of text on the page is: { kind: 'word', keys } or { kind: 'site', path }
  var index;
  function makeIndex() {
    var exact = new Map(), shapes = [], put = function (text, it) { text = flat(text); if (!text) return; if (!exact.has(text)) exact.set(text, { word: [], site: [] }); var e = exact.get(text)[it.kind]; if (!e.some(function (x) { return x.id === it.id; })) e.push(it); };
    built.forEach(function (w) {
      var def = lang === 'es' ? w[2] : w[1]; if (!def) return;
      var it = { kind: 'word', id: w[0], def: def };
      [def, words[lang][w[0]]].forEach(function (t) {
        if (!t) return;
        if (!/\{\w+\}/.test(t)) return put(t, it);
        var names = [], solid = t.replace(/\{\w+\}/g, '').replace(/[^\p{L}]/gu, ''); if (solid.length < 3) return; // "{n}d" is a time the site works out
        var re = new RegExp('^' + flat(t).split(/(\{\w+\})/).map(function (p) { var m = /^\{(\w+)\}$/.exec(p); if (m) { names.push(m[1]); return '(.+?)'; } return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('') + '$');
        shapes.push({ re: re, names: names, it: it, solid: solid.length });
      });
    });
    var SKIP = /^(id|slug|topic|href|url|src|image|email|section)$/;
    (function walk(o, path) { Object.keys(o || {}).forEach(function (k) { var v = o[k], p = path.concat(Array.isArray(o) ? Number(k) : k); if (typeof v === 'string') { if (!SKIP.test(k)) put(v, { kind: 'site', id: JSON.stringify(p), path: p, def: v }); } else if (v && typeof v === 'object') walk(v, p); }); })(site[lang] || {}, []);
    shapes.sort(function (a, b) { return b.solid - a.solid; });
    index = { exact: exact, shapes: shapes };
  }
  function find(text) {
    var s = flat(text), e = index.exact.get(s);
    if (e) return { items: e.site.length ? e.site : e.word, text: s }; // the site's own names win over a phrase that reads the same
    for (var i = 0; i < index.shapes.length; i++) { var h = index.shapes[i], m = h.re.exec(s); if (m) return { items: [h.it], names: h.names, values: m.slice(1), text: s }; }
    return null;
  }

  // ---- Making the page editable
  function prepare() {
    doc = frame.contentDocument; makeIndex();
    var st = doc.createElement('style');
    st.textContent = '[data-zs]{cursor:text!important}[data-zs]:hover{outline:2px dashed #14121a;outline-offset:2px;background:rgba(255,255,255,.35)}[data-zs][contenteditable]{outline:3px solid #5a3ec8!important;outline-offset:2px;min-width:1ch}[data-zs] [data-var]{background:rgba(90,62,200,.18)}[data-zs-changed]{box-shadow:inset 0 -3px 0 #5a3ec8}';
    doc.head.appendChild(st);
    mark(doc.body);
    doc.addEventListener('click', click, true);
    doc.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); done(); save(); } var x = e.target.closest && e.target.closest('[data-zs][contenteditable]'); if (x && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') { x.innerHTML = x.zsWas; x.zsStop = true; } x.blur(); } }, true);
  }
  function mark(root) {
    var w = doc.createTreeWalker(root, 4, { acceptNode: function (n) { var p = n.parentElement; return !p || !n.nodeValue.trim() || p.closest('script, style, noscript, svg, title, [data-zs], textarea, option') ? 2 : 1; } }), n, nodes = [];
    while ((n = w.nextNode())) nodes.push(n);
    nodes.forEach(function (n) {
      var hit = find(n.nodeValue); if (!hit) return;
      var p = n.parentElement, el = p;
      if (p.childNodes.length > 1) { el = doc.createElement('span'); n.replaceWith(el); el.appendChild(n); }
      el.setAttribute('data-zs', hit.items.map(function (i) { return i.kind + ':' + i.id; }).join('\n')); el.zs = hit;
    });
  }
  function click(e) {
    var t = e.target.nodeType === 1 ? e.target : e.target.parentElement, x = t.closest('[data-zs]'), a = t.closest('a[href]');
    if (moving) { if (a) { var u = new URL(a.href, location.href); e.preventDefault(); if (u.origin === location.origin && !/^\/(admin|vault)/.test(u.pathname)) show(u.pathname); } return; }
    if (x && x.isContentEditable) return;
    if (!x && !a && !t.closest('button, summary, input, form')) return;
    if (!x && t.closest('button, summary, input') && !t.closest('form')) return; // menus still open
    e.preventDefault(); e.stopPropagation();
    if (x) return edit(x);
    var story = a && /^\/(?:es\/)?story\/([\w-]+)\//.exec(new URL(a.href, location.href).pathname);
    if (story) return toast('These words come from a story. <a href="/admin/write/?story=' + story[1] + '">Open the story</a>');
    if (a && /\/latest\/#b-/.test(a.getAttribute('href'))) return toast('This is a live update. <a href="/admin/#/collections/updates">Open Live updates</a>');
    if (a && /\/video\//.test(a.getAttribute('href'))) return toast('These words come from a video. <a href="/admin/#/collections/videos">Open Videos</a>');
    if (a && /\/live-updates\//.test(a.getAttribute('href'))) return toast('This comes from live coverage. <a href="/admin/#/collections/events">Open Live coverage</a>');
    toast('The site works this out by itself, so there is nothing to type here.');
  }
  function edit(x) {
    var hit = x.zs; x.zsWas = x.innerHTML; x.zsStop = false;
    if (hit.names) { // "Read all {name}": the filled-in words stay as they are, the rest can be typed
      var i = 0; x.innerHTML = tpl(hit).split(/(\{\w+\})/).map(function (p) { return /^\{\w+\}$/.test(p) ? '<span data-var="' + p.slice(1, -1) + '" contenteditable="false">' + esc(hit.values[i++]) + '</span>' : esc(p); }).join('');
    }
    x.setAttribute('contenteditable', hit.names ? 'true' : 'plaintext-only'); x.spellcheck = true; x.focus();
    var r = doc.createRange(); r.selectNodeContents(x); r.collapse(false); var s = doc.getSelection(); s.removeAllRanges(); s.addRange(r);
    x.onblur = function () { x.onblur = null; x.removeAttribute('contenteditable'); if (!x.zsStop) commit(x); else x.zsStop = false; };
  }
  function tpl(hit) { var it = hit.items[0]; return words[lang][it.id] || it.def; }
  function commit(x) {
    var hit = x.zs, text;
    if (hit.names) {
      var c = x.cloneNode(true); all('[data-var]', c).forEach(function (v) { v.replaceWith('{' + v.getAttribute('data-var') + '}'); }); text = flat(c.textContent);
      if (hit.names.some(function (n) { return text.indexOf('{' + n + '}') < 0; })) { x.innerHTML = x.zsWas; return toast('Keep the shaded part: the site fills it in. Nothing was changed.'); }
      if (text === flat(tpl(hit))) { x.innerHTML = x.zsWas; return; }
    } else { text = flat(x.textContent); if (text === hit.text) { x.innerHTML = x.zsWas; return; } }
    undo.push(JSON.stringify([words, site])); if (undo.length > 100) undo.shift();
    hit.items.forEach(function (it) {
      if (it.kind === 'word') { if (!text || text === it.def) delete words[lang][it.id]; else words[lang][it.id] = text; dirty.words = true; }
      else if (text) { var o = site[lang]; it.path.slice(0, -1).forEach(function (k) { o = o[k]; }); o[it.path[it.path.length - 1]] = text; dirty[lang] = true; }
    });
    if (!text && hit.items[0].kind === 'site') { x.innerHTML = x.zsWas; undo.pop(); return toast('This cannot be empty. You can take it out under Settings.'); }
    if (!text) { text = hit.items[0].def; toast('Back to the original words.'); }
    // The same words everywhere on this page
    var id = x.getAttribute('data-zs');
    all('[data-zs]', doc).forEach(function (y) { if (y.getAttribute('data-zs') !== id) return; var k = 0; y.textContent = y.zs.names ? text.replace(/\{\w+\}/g, function () { return y.zs.values[k++]; }) : text; y.zs.text = flat(y.textContent); y.setAttribute('data-zs-changed', ''); });
    state(); stash();
  }

  // ---- The bar
  function chrome() {
    document.getElementById('app').innerHTML = '<header class="w-top"><a class="w-mark" href="/admin/" title="All stories">zspan.</a><button class="b" data-do="back">‹ Stories</button><select aria-label="Page"></select><span class="w-state" role="status"></span><span class="w-gap"></span>'
      + '<button class="b w-wide" data-do="undo">Undo</button><span class="w-seg w-wide" role="group" aria-label="Preview size"><button data-w="" aria-pressed="true">Computer</button><button data-w="phone" aria-pressed="false">Phone</button></span>'
      + '<span class="w-seg" role="group" aria-label="Language"><button data-lang="en" aria-pressed="true">EN</button><button data-lang="es" aria-pressed="false">ES</button></span>'
      + '<button class="b" data-do="settings">Settings</button><button class="b line" data-do="new">New page</button><button class="b solid" data-do="save" disabled>Save</button></header>'
      + '<div class="w-bar" hidden></div><div class="w-tools"><span class="w-seg" style="border-color:var(--ink)" role="group" aria-label="What a click does"><button data-m="" aria-pressed="true" class="dk">Edit words</button><button data-m="1" aria-pressed="false" class="dk">Move around</button></span><span class="w-count" style="margin-left:12px">Click any words to change them. Press Enter when done.</span><span class="w-gap"></span><button class="b line" data-do="page" hidden>Rewrite this page</button></div>'
      + '<main class="w-stage"><iframe title="The website"></iframe></main>';
    frame = $('iframe'); frame.onload = function () { if (frame.contentDocument && frame.contentDocument.body && frame.src !== 'about:blank') prepare(); };
    all('[data-do]').forEach(function (b) { b.onclick = function () { done(); ({ back: function () { go('/admin/'); }, undo: back, settings: function () { go('/admin/site/settings/'); }, 'new': function () { go('/admin/site/page/?new=1'); }, save: save, page: function () { go('/admin/site/page/?page=' + slugNow()); } })[b.getAttribute('data-do')](); }; });
    all('[data-w]').forEach(function (b) { b.onclick = function () { all('[data-w]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); $('.w-stage').classList.toggle('is-phone', !!b.getAttribute('data-w')); }; });
    all('[data-m]').forEach(function (b) { b.onclick = function () { done(); moving = !!b.getAttribute('data-m'); all('[data-m]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); $('.w-count').textContent = moving ? 'Click links to move around the site.' : 'Click any words to change them. Press Enter when done.'; }; });
    all('[data-lang]').forEach(function (b) { b.onclick = function () { done(); lang = b.getAttribute('data-lang'); all('[data-lang]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); show(at); }; });
    $('select').onchange = function () { done(); show(this.value); };
    window.addEventListener('beforeunload', function (e) { if (any() && !leaving) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } });
  }
  var at = '/';
  var done = function () { var x = doc && $('[data-zs][contenteditable]', doc); if (x) x.blur(); };
  var was = {}; // each file as it was opened or last saved
  function check() { dirty = { words: JSON.stringify(words) !== was.words, en: JSON.stringify(site.en) !== was.en, es: !!site.es && JSON.stringify(site.es) !== was.es }; }
  function keep() { was = { words: JSON.stringify(words), en: JSON.stringify(site.en), es: JSON.stringify(site.es) }; check(); }
  var any = function () { return dirty.words || dirty.en || dirty.es; };
  var slugNow = function () { return at.replace(/^\/|\/$/g, ''); };
  function show(path) {
    at = path.replace(/^\/es(?=\/)/, ''); if (path !== at && lang === 'en') { lang = 'es'; } 
    all('[data-lang]').forEach(function (x) { x.setAttribute('aria-pressed', x.getAttribute('data-lang') === lang); });
    var s = $('select'); s.value = at; if (s.value !== at) { var o = document.createElement('option'); o.value = at; o.textContent = at; s.appendChild(o); s.value = at; }
    $('[data-do=page]').hidden = !(at === '/about/' || at === '/privacy/' || own.indexOf(slugNow()) > -1);
    frame.src = (lang === 'es' ? '/es' : '') + at;
  }
  function state(t) { check(); $('.w-state').textContent = t || (any() ? 'Not saved yet' : ''); $('[data-do=save]').disabled = busy || !any(); $('[data-do=undo]').disabled = !undo.length; }
  function back() { if (!undo.length) return; var o = JSON.parse(undo.pop()); words = o[0]; site = o[1]; state(); stash(); show(at); setTimeout(redo, 0); }
  // After an undo the page is loaded again; the words not on the site yet are put back on it.
  function redo() { frame.addEventListener('load', function f() { frame.removeEventListener('load', f); paint(); }); }
  function paint() { all('[data-zs]', doc).forEach(function (y) { var it = y.zs.items[0], t; if (it.kind === 'word') t = words[lang][it.id]; else { t = site[lang]; it.path.forEach(function (k) { t = t && t[k]; }); } if (!t) return; var k = 0; t = y.zs.names ? t.replace(/\{\w+\}/g, function () { return y.zs.values[k++]; }) : t; if (flat(y.textContent) !== flat(t)) { y.textContent = t; y.zs.text = flat(t); y.setAttribute('data-zs-changed', ''); } }); }
  function stash() { try { if (any()) localStorage.setItem('zs-site', JSON.stringify({ words: words, site: site, sha: sha, dirty: dirty, at: Date.now() })); else localStorage.removeItem('zs-site'); } catch (e) { /* no room */ } }
  function go(to) {
    if (!any()) { leaving = true; location.href = to; return; }
    var w = win('<h2>Save first?</h2><p>You changed words that are not saved.</p><div class="w-row"><button class="b solid" data-y>Save and go</button><button class="b line" data-n>Leave without saving</button><button class="b" data-close>Stay here</button></div>');
    $('[data-y]', w).onclick = async function () { w.close(); if (await save()) { leaving = true; location.href = to; } };
    $('[data-n]', w).onclick = function () { localStorage.removeItem('zs-site'); leaving = true; location.href = to; };
  }
  async function save(force) {
    if (busy || !any()) return true; busy = true; state('Saving…');
    var f = [], j = function (x) { return JSON.stringify(x, null, 2) + '\n'; }, k = function (n) { return force === true ? undefined : sha[n] || null; };
    if (dirty.words) f.push({ path: 'content/words.json', text: j(words), sha: k('words') });
    if (dirty.en) f.push({ path: 'content/site.json', text: j(site.en), sha: k('en') });
    if (dirty.es && site.es) f.push({ path: 'content/es/site.json', text: j(site.es), sha: k('es') });
    try {
      var out = await IO.save(f, 'Edit the website\'s words' + (IO.who() ? ' (by ' + IO.who() + ')' : ''));
      sha.words = out['content/words.json'] || sha.words; sha.en = out['content/site.json'] || sha.en; sha.es = out['content/es/site.json'] || sha.es;
      keep(); undo = []; busy = false; state('Saved'); localStorage.removeItem('zs-site'); toast('Saved. The site has it in about a minute.'); return true;
    } catch (e) {
      busy = false; state();
      if (e.code === 'changed') { var w = win('<h2>Someone else changed the site</h2><p>The site\'s words or settings were saved somewhere else after you opened this. Which should stay?</p><div class="w-row"><button class="b solid" data-m1>Keep mine</button><button class="b line" data-m2>Open theirs</button></div>'); $('[data-m1]', w).onclick = function () { w.close(); save(true); }; $('[data-m2]', w).onclick = function () { localStorage.removeItem('zs-site'); leaving = true; location.reload(); }; }
      else win('<h2>That did not work</h2><p>' + esc(e.message) + ' Nothing on the site changed, and your changes are still here.</p><div class="w-row"><button class="b line" data-close>OK</button></div>');
      return false;
    }
  }

  async function open() {
    document.getElementById('app').innerHTML = '<div class="w-note">Opening…</div>';
    try {
      await IO.start();
      var got = await Promise.all([IO.readJson('content/words.json'), IO.readJson('content/site.json'), IO.readJson('content/es/site.json'), IO.names('content/pages'), fetch('/admin/site/words.json', { cache: 'no-store' }).then(function (r) { return r.json(); })]);
      if (got[0]) { words = { en: got[0].data.en || {}, es: got[0].data.es || {} }; sha.words = got[0].sha; }
      site.en = got[1].data; sha.en = got[1].sha; if (got[2]) { site.es = got[2].data; sha.es = got[2].sha; }
      own = got[3]; built = got[4].words;
    } catch (e) {
      if (e.code === 'signin') try { sessionStorage.setItem('zs-return', location.href); } catch (x) { /* fine */ }
      document.getElementById('app').innerHTML = '<div class="w-note" role="alert">' + (e.code === 'signin' ? 'Sign in with GitHub first, then this opens by itself.' : esc(e.message)) + '<br><a class="b solid" href="/admin/">' + (e.code === 'signin' ? 'Sign in' : 'Go back') + '</a></div>'; return;
    }
    keep(); chrome();
    list = FIXED.concat((site.en.sections || []).map(function (s) { return ['/section/' + s.id + '/', 'Section: ' + s.name]; }), own.filter(function (n) { return n !== 'about' && n !== 'privacy'; }).map(function (n) { return ['/' + n + '/', 'Page: ' + n]; }));
    $('select').innerHTML = list.map(function (p) { return '<option value="' + esc(p[0]) + '">' + esc(p[1]) + '</option>'; }).join('');
    var old = null; try { old = JSON.parse(localStorage.getItem('zs-site') || 'null'); } catch (e) { /* none */ }
    if (old && old.words) {
      var bar = $('.w-bar'); bar.hidden = false; bar.innerHTML = '<span>You have changes here from ' + esc(new Date(old.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })) + ' that were not saved.</span><button class="b" data-r>Bring them back</button><button class="b" data-x>Throw them away</button>';
      $('[data-x]', bar).onclick = function () { localStorage.removeItem('zs-site'); bar.hidden = true; };
      $('[data-r]', bar).onclick = function () { bar.hidden = true; words = old.words; site = old.site; sha = old.sha; state(); paint(); };
    }
    show('/'); state();
  }
  open();
})();
