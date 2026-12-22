// The live editor: a story (or, from the website editor, a page) opens looking like it does on the site, and you type on it.
//   /admin/write/?story=<name>    /admin/write/?new=1    /admin/site/page/?page=<name>    /admin/site/page/?new=1
// The page is drawn in a frame with the site's own /site.css. What you type is turned back into the same parts the boxes
// editor uses (paragraph, subhead, quote, list, image, video, ...), and everything else in the file is kept as it was.
(function () {
  var IO = window.zsIO, R = window.zsRich;
  var q = new URLSearchParams(location.search);
  var PAGE = location.pathname.indexOf('/admin/site/') === 0; // pages are part of website access (the second lock)
  var SIZES = ['s', '', 'l', 'xl', 'xxl'], SIZE_NAME = { s: 'Small', '': 'Normal', l: 'Large', xl: 'Bigger', xxl: 'Biggest' };
  var SCALE = { s: 0.84, l: 1.2, xl: 1.5, xxl: 2 }, HEAD_SCALE = { s: 0.84, l: 1.15, xl: 1.32, xxl: 1.55 };
  var SLOT = ['image', 'video', 'youtube', 'vimeo', 'embed', 'button'];

  var name = q.get(PAGE ? 'page' : 'story') || '', fresh = !name;
  if (name && !/^[\w-]+$/.test(name)) { name = ''; fresh = true; }
  var lang = 'en', file = { en: null, es: null }, sha = { en: null, es: null }, site = null, videos = [], esSite = null;
  var pics = {}, orig = { en: '', es: '' }, dirty = { en: false, es: false }, busy = false, frame, doc, body, hist = [], at = -1, timer, last = null;

  // ---------------------------------------------------------------- small helpers
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var all = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var clone = function (x) { return JSON.parse(JSON.stringify(x)); };
  var iso = function () { return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'); };
  var dir = PAGE ? 'pages' : 'articles', what = PAGE ? 'page' : 'story';
  var pathOf = function (l, n) { return 'content/' + (l === 'es' ? 'es/' : '') + dir + '/' + (n || name) + '.json'; };
  var keep = function () { return 'zs-write:' + what + ':' + (name || 'new'); };
  var pic = function (p) { return pics[p] ? pics[p].url : p; };

  // A window over the page. fields: html; returns the element. close() takes it away.
  function win(html) {
    var back = document.createElement('div'), from = document.activeElement;
    back.className = 'w-back';
    back.innerHTML = '<div class="w-win" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(back);
    back.close = function () { back.remove(); try { from && from.focus(); } catch (e) { /* gone */ } };
    back.addEventListener('mousedown', function (e) { if (e.target === back) back.close(); });
    back.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') back.close();
      if (e.key !== 'Tab') return;
      var f = all('button, input, select, textarea, a[href]', back).filter(function (x) { return x.offsetParent; }), a = document.activeElement;
      if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); } else if (e.shiftKey && a === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    });
    all('[data-close]', back).forEach(function (b) { b.onclick = back.close; });
    var first = $('input, select, textarea, button', back); if (first) first.focus();
    return back;
  }
  function toast(html, ms) {
    all('.w-toast').forEach(function (x) { x.remove(); });
    var t = document.createElement('div'); t.className = 'w-toast'; t.setAttribute('role', 'status'); t.innerHTML = html;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, ms || 6000);
  }
  function sorry(message, extra) { win('<h2>That did not work</h2><p>' + esc(message) + '</p><div class="w-row">' + (extra || '') + '<button class="b line" data-close>OK</button></div>'); }
  function stop(message, link, label) { document.getElementById('app').innerHTML = '<div class="w-note" role="alert">' + esc(message) + '<br><a class="b solid" href="' + link + '">' + esc(label) + '</a></div>'; }

  // ---------------------------------------------------------------- text <-> page
  // Bold, italic and links in an element, as [{ text, b, i, href }].
  function runs(el) {
    var out = [];
    (function walk(n, st) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { var t = c.nodeValue.replace(/[\u00a0\n\t]/g, ' ').replace(/\u200b/g, ''); if (t) { var l = out[out.length - 1]; if (l && l.b === st.b && l.i === st.i && l.href === st.href) l.text += t; else out.push({ text: t, b: st.b, i: st.i, href: st.href }); } }
        else if (c.nodeType === 1) {
          if (c.tagName === 'BR') { if (c.nextSibling && out.length) out[out.length - 1].text += ' '; continue; }
          walk(c, { b: st.b || /^(B|STRONG)$/.test(c.tagName), i: st.i || /^(I|EM)$/.test(c.tagName), href: c.tagName === 'A' ? c.getAttribute('href') || st.href : st.href });
        }
      }
    })(el, { b: false, i: false, href: '' });
    if (out.length) { out[0].text = out[0].text.replace(/^\s+/, ''); out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, ''); }
    return out.filter(function (r) { return r.text; });
  }
  // A space inside bold or italics at its edge is moved outside, so the marks always read back the same.
  function wrap(mark, s) { var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s); return m[2] ? m[1] + mark + m[2] + mark + m[3] : s; }
  function markup(list) {
    var group = function (rs, key, inner, make) { var s = ''; for (var i = 0; i < rs.length;) { var j = i; while (j < rs.length && rs[j][key] === rs[i][key]) j++; var part = inner(rs.slice(i, j)); s += rs[i][key] ? make(part, rs[i][key]) : part; i = j; } return s; };
    var build = function (safe, noI, noB) {
      var text = function (rs) { return rs.map(function (r) { return safe ? r.text.replace(/[\\*[\]]/g, '\\$&') : r.text; }).join(''); };
      var it = function (rs) { return noI ? text(rs) : group(rs, 'i', text, function (s) { return wrap('*', s); }); };
      var bo = function (rs) { return noB ? it(rs) : group(rs, 'b', it, function (s) { return wrap('**', s); }); };
      return group(rs0, 'href', bo, function (s, h) { return '[' + s + '](' + String(h).replace(/[()\s]/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29') + ')'; });
    };
    var rs0 = list;
    var flat = function (rs) { return rs.map(function (r) { return Array.from(r.text).filter(function (c) { return /\S/.test(c); }).map(function (c) { return c + (r.b ? 1 : 0) + (r.i ? 1 : 0) + (r.href || ''); }).join(''); }).join(''); };
    var want = flat(list), tries = [[false, false, false], [true, false, false], [true, true, false], [true, true, true]];
    for (var k = 0; k < tries.length; k++) { var s = build.apply(null, tries[k]); if (flat(R.tokens(s)) === want || k === tries.length - 1) return s.replace(/ {2,}/g, ' '); }
  }
  var textOf = function (el) { return el ? markup(runs(el)) : ''; };
  var plainOf = function (el) { return el ? el.textContent.replace(/[\u00a0\s\u200b]+/g, ' ').trim() : ''; };
  var html = function (s) { return R.tokens(s).map(function (k) { var x = esc(k.text); if (k.i) x = '<em>' + x + '</em>'; if (k.b) x = '<strong>' + x + '</strong>'; if (k.href) x = '<a href="' + esc(k.href) + '">' + x + '</a>'; return x; }).join('') || '<br>'; };

  // The short form ({ h }, { quote, by }, "text") that some files use, as typed parts.
  function typed(b) {
    if (typeof b === 'string') return { type: 'paragraph', text: b };
    if (!b || typeof b !== 'object' || b.type) return b;
    var r = Object.assign({}, b), k = function (type, from, to) { r = Object.assign({ type: type }, r); r[to] = r[from]; if (from !== to) delete r[from]; return r; };
    if ('p' in b) return k('paragraph', 'p', 'text');
    if ('h' in b) return k('subhead', 'h', 'text');
    if ('quote' in b) return k('quote', 'quote', 'text');
    if ('list' in b) return k('list', 'list', 'items');
    if ('image' in b) return k('image', 'image', 'src');
    if ('video' in b) return k('video', 'video', 'id');
    if ('youtube' in b) return k('youtube', 'youtube', 'id');
    if ('vimeo' in b) return k('vimeo', 'vimeo', 'id');
    if ('embed' in b) return k('embed', 'embed', 'url');
    if ('button' in b) return k('button', 'button', 'label');
    return b;
  }
  var items = function (l) { return (l || []).map(function (i) { return typeof i === 'string' ? i : i && (i.text || i.point || i.question) || ''; }); };

  function partHtml(b) {
    var s = b.size ? ' data-size="' + esc(b.size) + '"' : '', rest = Object.assign({}, b);
    ['type', 'text', 'by', 'items', 'size'].forEach(function (k) { delete rest[k]; });
    var more = Object.keys(rest).length ? " data-rest='" + esc(JSON.stringify(rest)) + "'" : '';
    if (b.type === 'paragraph') return '<p' + s + more + '>' + html(b.text) + '</p>';
    if (b.type === 'subhead') return '<h2' + s + more + '>' + html(b.text) + '</h2>';
    if (b.type === 'list') return '<ul' + s + more + '>' + (items(b.items).map(function (i) { return '<li>' + html(i) + '</li>'; }).join('') || '<li><br></li>') + '</ul>';
    if (b.type === 'quote') return '<figure class="st-quote"' + s + more + '><blockquote><p>' + html(b.text) + '</p></blockquote><figcaption data-ph="Who said it">' + (b.by ? esc(b.by) : '<br>') + '</figcaption></figure>';
    return '<figure class="zs-slot" contenteditable="false" tabindex="0" data-part="' + esc(JSON.stringify(b)) + '">' + slotHtml(b) + '</figure>';
  }
  function slotHtml(b) {
    var cap = function (x) { return x ? '<figcaption>' + x + '</figcaption>' : ''; }, label = function (k, t, c) { return '<div class="zs-card"><b>' + esc(k) + '</b><strong>' + esc(t) + '</strong>' + (c ? '<span>' + esc(c) + '</span>' : '') + '</div>'; };
    if (b.type === 'image') return '<img src="' + esc(pic(b.src || b.image || '')) + '" alt="">' + cap([b.caption && '<span>' + esc(b.caption) + '</span>', b.credit && '<span class="st-credit">' + esc(b.credit) + '</span>'].filter(Boolean).join(' '));
    if (b.type === 'video') { var v = videos.find(function (x) { return x.id === (b.id || b.video); }); return (v && v.poster ? '<img src="' + esc(v.poster) + '" alt="">' : '') + label('zspan video', v ? v.title : 'This video is no longer on the site'); }
    if (b.type === 'youtube') return (/^[\w-]{11}$/.test(b.id || '') && !/^SAMPLE/.test(b.id) ? '<img src="https://i.ytimg.com/vi/' + b.id + '/hqdefault.jpg" alt="" onerror="this.remove()">' : '') + label('YouTube video', b.caption || b.id || '');
    if (b.type === 'vimeo') return label('Vimeo video', b.caption || b.id || '');
    if (b.type === 'embed') return label('Post from another site', b.caption || b.url || '', b.caption ? b.url : '');
    if (b.type === 'button') return '<p class="pg-links"><span class="btn">' + esc(b.label || 'Button') + '</span></p>';
    return label('Part of the page', b.type || '');
  }

  function readBody() {
    var out = [];
    Array.prototype.forEach.call(body.children, function (el) {
      if (el.hasAttribute('data-part')) { out.push(JSON.parse(el.getAttribute('data-part'))); return; }
      var rest = {}; try { rest = JSON.parse(el.getAttribute('data-rest') || '{}'); } catch (e) { /* none */ }
      var size = el.getAttribute('data-size'), add = function (o) { if (size) o.size = size; for (var k in rest) if (!(k in o)) o[k] = rest[k]; out.push(o); };
      if (el.tagName === 'UL' || el.tagName === 'OL') { var li = all('li', el).map(textOf).filter(Boolean); if (li.length) add({ type: 'list', items: li }); return; }
      if (el.classList.contains('st-quote')) { var t = textOf($('blockquote', el)), by = plainOf($('figcaption', el)); if (t) add(by ? { type: 'quote', text: t, by: by } : { type: 'quote', text: t }); return; }
      var s = textOf(el);
      if (s) add({ type: el.tagName === 'H2' ? 'subhead' : 'paragraph', text: s });
    });
    return out;
  }

  // What is on the page now, laid over the file as it was opened (so nothing the page does not show is lost).
  function collect() {
    var d = clone(file[lang]);
    var set = function (k, v, always) { if (v || always || k in d) { if (v) d[k] = v; else if (k in d && !always) { if (Array.isArray(d[k])) d[k] = []; else delete d[k]; } else d[k] = v; } };
    set('title', plainOf($('[data-f=title]', doc)), true);
    set('titleSize', $('[data-f=title]', doc).getAttribute('data-size') || '');
    if (PAGE) {
      set('intro', textOf($('[data-f=intro]', doc)));
      set('note', textOf($('[data-f=note]', doc)));
    } else {
      set('dek', plainOf($('[data-f=dek]', doc)));
      set('dekSize', $('[data-f=dek]', doc).getAttribute('data-size') || '');
      set('author', plainOf($('[data-f=author]', doc)));
      ['keyPoints', 'unknowns'].forEach(function (k) { var ul = $('[data-l=' + k + ']', doc), l = ul ? all('li', ul).map(textOf).filter(Boolean) : []; if (l.length) d[k] = l; else if (k in d) d[k] = []; });
    }
    var now = readBody(), was = (file[lang].body || []);
    var same = function (l) { return JSON.stringify(l, function (k, v) { return v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce(function (o, x) { if (v[x] !== '') o[x] = v[x]; return o; }, {}) : v; }); };
    d.body = same(now) === same((Array.isArray(was) ? was : []).map(typed)) ? was : now; // untouched: exactly as it was
    return d;
  }

  // ---------------------------------------------------------------- drawing the page
  var EDIT_CSS = 'html{scroll-behavior:auto}.mast,.mtabs{position:static!important}.mast,.ticker,.foot,footer,.tabbar,.mtabs,.drawer,.breaking{pointer-events:none}.tabbar{display:none!important}'
    + '[contenteditable]{outline:0;cursor:text}[contenteditable=false]{cursor:default}'
    + '[data-f]:hover,[data-l]:hover{box-shadow:0 0 0 1px var(--line)}[data-f]:focus,[data-l]:focus{box-shadow:0 0 0 2px var(--lav)}'
    + '[data-ph]:empty::before,[data-ph].is-empty::before{content:attr(data-ph);color:var(--ink-3);opacity:.75;pointer-events:none;float:left;height:0}.pg-hero [data-ph].is-empty::before{color:inherit}'
    + '.st-body,.pg-body{min-height:40vh;padding-bottom:20vh}.is-on{box-shadow:-14px 0 0 -11px var(--lav)}'
    + '.st-key ul,.st-after ul{min-height:1.4em}'
    + '.zs-slot{position:relative;margin:1.7em 0;outline:2px solid transparent;outline-offset:4px;cursor:pointer!important}.zs-slot:hover{outline-color:var(--line)}.zs-slot:focus,.zs-slot.is-on{outline-color:var(--lav);box-shadow:none}.zs-slot img{display:block;width:100%;max-height:560px;object-fit:contain;background:var(--grey)}.zs-slot figcaption{margin-top:8px;font-size:13.5px;line-height:1.4;color:var(--ink-2)}.zs-slot::after{content:"Click to change";position:absolute;top:8px;right:8px;padding:5px 9px;background:#14121a;color:#fff;font:700 12px/1.2 Archivo,sans-serif;opacity:0}.zs-slot:hover::after,.zs-slot:focus::after{opacity:1}'
    + '.zs-card{display:flex;flex-direction:column;gap:5px;padding:18px 20px;background:var(--grey);border-left:4px solid var(--lav);font-size:15px;line-height:1.35;overflow-wrap:anywhere}.zs-card b{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}.zs-card strong{font-size:19px;font-weight:800}'
    + '.zs-add{display:inline-flex;align-items:center;min-height:38px;margin-top:18px;padding:0 14px;border:1px dashed var(--ink-3);background:none;color:var(--ink-2);font:700 14px/1 Archivo,sans-serif;cursor:pointer}.zs-add:hover{border-color:var(--ink);color:var(--ink)}'
    + '.zs-pic{display:grid;place-items:center;width:100%;min-height:200px;border:0;background:var(--grey);color:var(--ink-2);font:800 17px/1.3 Archivo,sans-serif;cursor:pointer}.zs-lead{cursor:pointer}.zs-lead:hover{outline:2px solid var(--lav);outline-offset:4px}'
    + '.zs-sec{border:0;background:none;padding:0;cursor:pointer}.zs-foot{margin-top:28px;padding:14px 0;border-top:1px solid var(--line);color:var(--ink-3);font-size:15px;max-width:700px}';

  async function shell() {
    var text = await fetch(lang === 'es' ? '/es/about/' : '/about/', { cache: 'no-store' }).then(function (r) { return r.text(); });
    var d = new DOMParser().parseFromString(text, 'text/html');
    all('script, noscript, meta[http-equiv]', d).forEach(function (x) { x.remove(); });
    var st = d.createElement('style'); st.textContent = EDIT_CSS; d.head.appendChild(st);
    var main = $('main', d) || d.body; main.innerHTML = '<div id="zs-page"></div>';
    all('a[href]', d).forEach(function (a) { a.tabIndex = -1; });
    await new Promise(function (done) { frame.onload = done; frame.srcdoc = '<!doctype html>' + d.documentElement.outerHTML; });
    doc = frame.contentDocument;
    doc.execCommand('defaultParagraphSeparator', false, 'p');
    listen();
  }

  var field = function (tag, cls, f, value, ph, size, rich) { return '<' + tag + ' class="' + cls + '" data-f="' + f + '" contenteditable="' + (rich ? 'true' : 'plaintext-only') + '" role="textbox" aria-label="' + esc(ph) + '" data-ph="' + esc(ph) + '"' + (size ? ' data-size="' + esc(size) + '"' : '') + '>' + (value ? (rich ? html(value) : esc(value)) : '') + '</' + tag + '>'; };
  var twin = function (k) { return lang === 'es' && file.en ? file.en[k] : file[lang][k]; }; // things that are the same in both languages

  function draw(d) {
    var parts = (Array.isArray(d.body) ? d.body : []).map(typed).filter(Boolean).map(partHtml).join('') || '<p><br></p>', page = $('#zs-page', doc);
    if (PAGE) {
      var hero = twin('look') !== 'plain';
      page.innerHTML = '<div class="wrap pg pg-custom"><header class="' + (hero ? 'pg-hero' : 'tr-head') + '">' + field('h1', hero ? 'pg-title' : 'tr-title', 'title', d.title, 'Page title', d.titleSize) + field('p', hero ? 'pg-hero-line' : 'tr-dek', 'intro', d.intro, 'One line under the title (optional)', '', true) + '</header><div class="pg-cols"><div class="pg-side"></div><div class="pg-body-wrap" style="min-width:0">'
        + '<p class="pg-draft" style="font-size:16.5px;margin-bottom:20px"' + (d.note ? '' : ' hidden') + '><b>Draft</b> ' + field('span', '', 'note', d.note, 'A note to readers at the top', '', true) + '</p>'
        + '<div class="pg-body" data-body contenteditable="true" role="textbox" aria-multiline="true" aria-label="The page">' + parts + '</div></div></div></div>';
    } else {
      var sec = (site.sections || []).find(function (s) { return s.id === twin('section'); });
      var lead = twin('image');
      var ul = function (k, ph) { return '<ul data-l="' + k + '" contenteditable="true" role="textbox" aria-label="' + ph + '">' + (items(d[k]).map(function (i) { return '<li>' + html(i) + '</li>'; }).join('')) + '</ul>'; };
      var kp = items(d.keyPoints).length, un = items(d.unknowns).length, es = lang === 'es';
      page.innerHTML = '<div class="wrap st"><div class="st-grid st-solo"><article class="st-main"><header class="st-head"><p class="st-kick"><button type="button" class="zs-sec kicker" data-section title="Change the section">' + esc(sec ? sec.name : 'Pick a section') + ' ▾</button></p>'
        + field('h1', 'st-title', 'title', d.title, 'Headline', d.titleSize) + field('p', 'st-dek', 'dek', d.dek, 'One or two sentences: what happened and why it matters', d.dekSize)
        + '<div class="st-meta"><div class="st-by">' + field('span', 'st-author', 'author', d.author, 'Who wrote it') + '<span class="st-times"><span data-reading></span></span></div></div></header>'
        + (lead ? '<figure class="st-lead zs-lead" data-lead tabindex="0" role="button" aria-label="Main picture. Press to change it"><img src="' + esc(pic(lead)) + '" alt="" style="width:100%;max-height:560px;object-fit:cover">' + ((d.imageCaption || twin('imageCredit')) ? '<figcaption>' + (d.imageCaption ? '<span>' + esc(d.imageCaption) + '</span> ' : '') + (twin('imageCredit') ? '<span class="st-credit">' + esc(twin('imageCredit')) + '</span>' : '') + '</figcaption>' : '') + '</figure>' : '<div class="st-lead"><button type="button" class="zs-pic" data-lead>+ Add the main picture</button></div>')
        + (kp ? '<section class="st-key"><h2>' + (es ? 'Lo que hay que saber' : 'What to know') + '</h2>' + ul('keyPoints', 'What to know') + '</section>' : '<button type="button" class="zs-add" data-addlist="keyPoints">+ What to know (the short version)</button>')
        + '<div class="st-body" data-body contenteditable="true" role="textbox" aria-multiline="true" aria-label="The story">' + parts + '</div>'
        + (un ? '<section class="st-after st-unknowns"><h2>' + (es ? 'Lo que aún no sabemos' : "What we don't know yet") + '</h2>' + ul('unknowns', "What we don't know yet") + '</section>' : '<button type="button" class="zs-add" data-addlist="unknowns">+ What we don\'t know yet</button>')
        + '<p class="zs-foot">Sources, topics, times, corrections, the front page spot and live coverage are under <b>Settings</b>.</p></article></div></div>';
    }
    body = $('[data-body]', doc);
    tidy(); sizes(); counts(); tools();
  }

  // Text sizes are drawn from the size the text has on the site, so they scale the same way there.
  function sizes() {
    all('[data-size], [style*="font-size"]', $('#zs-page', doc)).forEach(function (el) {
      if (el.closest('.pg-draft')) return;
      var t = el.classList.contains('st-quote') ? $('blockquote p', el) : el, s = el.getAttribute('data-size');
      t.style.fontSize = ''; t.style.lineHeight = '';
      if (!SCALE[s]) return;
      var head = /^H\d$/.test(el.tagName) || el.classList.contains('st-quote');
      t.style.fontSize = Math.round(parseFloat(doc.defaultView.getComputedStyle(t).fontSize) * (head ? HEAD_SCALE : SCALE)[s] * 10) / 10 + 'px';
      if (!head) t.style.lineHeight = { l: 1.45, xl: 1.3, xxl: 1.14 }[s] || '';
    });
  }
  function counts() {
    var words = 0, n = function (s) { return (R.plain(s).match(/[\p{L}\p{N}]+(?:['’.\-][\p{L}\p{N}]+)*/gu) || []).length; };
    var d = collect();
    [d.dek].concat(items(d.keyPoints), items(d.unknowns)).forEach(function (s) { words += n(s || ''); });
    var pictures = d.image ? 1 : 0;
    d.body.map(typed).forEach(function (b) { if (!b) return; [b.text, b.by, b.caption].concat(items(b.items)).forEach(function (s) { words += n(s || ''); }); if (b.type === 'image') pictures++; });
    var mins = Math.max(1, Math.round((words / (lang === 'es' ? 218 : 238)) + pictures / 6)); // the same sums as lib/reading.js
    var t = words + (words === 1 ? ' word' : ' words') + (PAGE ? '' : ' · ' + mins + ' min read'), r = $('[data-reading]', doc);
    $('.w-count').textContent = t; if (r) r.textContent = t;
    all('[data-ph]', doc).forEach(function (el) { el.classList.toggle('is-empty', !plainOf(el)); });
  }

  // Keeps the text made of proper parts whatever the browser did to it (loose text, boxes, copied styles).
  function tidy() {
    all('span:not([data-reading]), font, div', body).forEach(function (el) { if (el.closest('[data-part]')) return; if (el.tagName === 'DIV' && el.parentNode === body) return; while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el); el.remove(); });
    all('p[style], h2[style], li[style], b[style], strong[style], a[style]', body).forEach(function (el) { if (!el.closest('[data-size], [data-part]')) el.removeAttribute('style'); });
    var c = body.firstChild, p = null, next;
    while (c) {
      next = c.nextSibling;
      var block = c.nodeType === 1 && /^(P|H2|UL|FIGURE)$/.test(c.tagName);
      if (c.nodeType === 3 && !c.nodeValue.trim()) c.remove();
      else if (block) p = null;
      else if (c.nodeType === 1 && /^(DIV|H1|H3|H4|H5|H6|BLOCKQUOTE|OL)$/.test(c.tagName)) { p = null; var e = doc.createElement(c.tagName === 'OL' ? 'ul' : /^H/.test(c.tagName) ? 'h2' : 'p'); while (c.firstChild) e.appendChild(c.firstChild); c.replaceWith(e); }
      else { if (!p) { p = doc.createElement('p'); body.insertBefore(p, c); } p.appendChild(c); }
      c = next;
    }
    all('.st-quote', body).forEach(function (f) { if (!$('blockquote', f)) { var t = f.textContent, x = doc.createElement('p'); x.textContent = t; f.replaceWith(x); } else if (!$('blockquote p', f)) $('blockquote', f).innerHTML = '<p><br></p>'; });
    if (!body.children.length || body.lastElementChild.hasAttribute('data-part')) body.appendChild(doc.createElement('p')).innerHTML = '<br>';
    all('[data-l]', doc).forEach(function (ul) { if (!ul.children.length) ul.innerHTML = '<li><br></li>'; });
  }

  // ---------------------------------------------------------------- where you are, and undo
  function spot() { // the part the cursor is in: a child of the body, a field, or a list
    var on = doc.activeElement && doc.activeElement.closest('[data-part]'); if (on) return on;
    var s = doc.getSelection(), n = s && s.anchorNode;
    if (!n) return null;
    var el = n.nodeType === 1 ? n : n.parentElement;
    if (n === body) el = body.children[Math.min(s.anchorOffset, body.children.length - 1)] || body;
    if (body.contains(el) && el !== body) { while (el.parentNode !== body) el = el.parentNode; return el; }
    return el && el.closest ? el.closest('[data-f], [data-l]') : null;
  }
  function caret(el, offset) { // offset in letters from the start; -1: the end
    if (!el) return;
    var host = el.closest('[contenteditable=true], [contenteditable=plaintext-only]'); if (host) host.focus({ preventScroll: true });
    var r = doc.createRange(), s = doc.getSelection(), w = doc.createTreeWalker(el, 4), n, left = offset == null ? -1 : offset, end = null;
    if (el.hasAttribute('data-part')) { el.focus(); return; }
    while ((n = w.nextNode())) { end = n; if (left >= 0 && left <= n.length) { r.setStart(n, left); break; } if (left >= 0) left -= n.length; if (left < 0 && offset >= 0) break; }
    if (offset == null || offset < 0 || !n) { if (end) r.setStart(end, end.length); else r.setStart(el.querySelector('li, blockquote p') || el, 0); }
    r.collapse(true); s.removeAllRanges(); s.addRange(r);
  }
  function where() {
    var el = spot(), s = doc.getSelection(); if (!el) return null;
    if (el.hasAttribute('data-part') || !s.rangeCount) return { i: Array.prototype.indexOf.call(body.children, el), f: '', l: '', o: 0 };
    var r = doc.createRange(); r.selectNodeContents(el); try { r.setEnd(s.anchorNode, s.anchorOffset); } catch (e) { return null; }
    return { i: el.parentNode === body ? Array.prototype.indexOf.call(body.children, el) : -1, f: el.getAttribute('data-f') || '', l: el.getAttribute('data-l') || '', o: r.toString().length };
  }
  function snap(now) {
    clearTimeout(timer);
    var go = function () {
      var d = collect(), s = JSON.stringify(d);
      if (at >= 0 && hist[at].s === s) return;
      hist = hist.slice(0, at + 1); hist.push({ s: s, w: where() }); if (hist.length > 200) hist.shift(); at = hist.length - 1;
      dirty[lang] = s !== orig[lang] || fresh;
      state(); stash();
    };
    if (now) go(); else timer = setTimeout(go, 350);
  }
  function changed(now) { counts(); snap(now); }
  function travel(by) {
    snap(true);
    if (at + by < 0 || at + by >= hist.length) return;
    at += by;
    var h = hist[at], y = doc.defaultView.scrollY;
    draw(Object.assign(JSON.parse(h.s)));
    doc.defaultView.scrollTo(0, y);
    // Undo covers the picture and section too: they are part of the file.
    file[lang] = Object.assign(file[lang], pick(JSON.parse(h.s)));
    var w = h.w; if (w) caret(w.i >= 0 ? body.children[w.i] : w.f ? $('[data-f=' + w.f + ']', doc) : w.l ? $('[data-l=' + w.l + ']', doc) : null, w.o);
    dirty[lang] = h.s !== orig[lang]; state(); stash(); tools();
  }
  var pick = function (d) { var o = {}; ['image', 'imageAlt', 'imageCredit', 'imageCaption', 'section', 'look'].forEach(function (k) { if (k in d) o[k] = d[k]; }); return o; };

  // Work that is not saved is kept in this browser.
  function stash() {
    try {
      if (!dirty.en && !dirty.es) { localStorage.removeItem(keep()); return; }
      var o = { at: Date.now(), sha: sha, lang: lang, data: { en: dirty.en ? (lang === 'en' ? collect() : file.en) : null, es: dirty.es ? (lang === 'es' ? collect() : file.es) : null }, pics: pics };
      try { localStorage.setItem(keep(), JSON.stringify(o)); } catch (e) { o.pics = {}; localStorage.setItem(keep(), JSON.stringify(o)); }
    } catch (e) { /* no room or not allowed: saving still works */ }
  }

  // ---------------------------------------------------------------- the bars
  function chrome() {
    document.getElementById('app').innerHTML = '<header class="w-top"><a class="w-mark" href="/admin/" title="All stories">zspan.</a><button class="b" data-do="back">‹ ' + (PAGE ? 'Website' : 'Stories') + '</button><span class="w-state" role="status"></span><span class="w-gap"></span>'
      + '<button class="b w-wide" data-do="undo" title="Undo (Ctrl+Z)">Undo</button><button class="b w-wide" data-do="redo" title="Redo (Ctrl+Shift+Z)">Redo</button>'
      + '<span class="w-seg w-wide" role="group" aria-label="Preview size"><button data-w="" aria-pressed="true">Computer</button><button data-w="phone" aria-pressed="false">Phone</button></span>'
      + '<span class="w-seg" role="group" aria-label="Language"><button data-lang="en" aria-pressed="true" title="English">EN</button><button data-lang="es" aria-pressed="false" title="Spanish">ES</button></span>'
      + '<button class="b" data-do="settings">Settings</button><button class="b line" data-do="draft" hidden>Save draft</button><button class="b solid" data-do="save">Save</button></header>'
      + '<div class="w-bar" hidden></div>'
      + '<div class="w-tools" role="toolbar" aria-label="Writing tools"><select data-kind aria-label="Kind of text"><option value="p">Paragraph</option><option value="h2">Subhead</option><option value="quote">Quote</option><option value="ul">List</option></select><i class="sep"></i>'
      + '<button class="b" data-do="smaller" title="Smaller text" style="font-size:13px">A−</button><span class="w-size">Normal</span><button class="b" data-do="bigger" title="Bigger text" style="font-size:18px">A+</button><i class="sep"></i>'
      + '<button class="b" data-do="bold" title="Bold (Ctrl+B)"><b>B</b></button><button class="b" data-do="italic" title="Italic (Ctrl+I)"><em style="font-family:Georgia,serif">I</em></button><button class="b" data-do="link" title="Link (Ctrl+K)">Link</button><i class="sep"></i>'
      + '<button class="b" data-do="up" title="Move up" aria-label="Move up">↑</button><button class="b" data-do="down" title="Move down" aria-label="Move down">↓</button><button class="b" data-do="remove" title="Remove this part">Remove</button><i class="sep"></i>'
      + '<button class="b line" data-do="add">+ Add</button><span class="w-count"></span></div>'
      + '<main class="w-stage"><iframe title="The page you are editing"></iframe></main>';
    frame = $('iframe');
    all('[data-do]').forEach(function (b) { b.onmousedown = function (e) { if (b.closest('.w-tools')) e.preventDefault(); }; b.onclick = function () { act(b.getAttribute('data-do')); }; });
    all('[data-w]').forEach(function (b) { b.onclick = function () { all('[data-w]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); $('.w-stage').classList.toggle('is-phone', b.getAttribute('data-w') === 'phone'); setTimeout(sizes, 60); }; });
    all('[data-lang]').forEach(function (b) { b.onclick = function () { swap(b.getAttribute('data-lang')); }; });
    $('[data-kind]').onchange = function () { turn(this.value); };
    window.addEventListener('resize', function () { clearTimeout(sizes.t); sizes.t = setTimeout(sizes, 120); });
    window.addEventListener('beforeunload', function (e) { if ((dirty.en || dirty.es) && !leaving) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('keydown', keys);
  }
  var leaving = false;
  function state(text) {
    var off = fresh || !file.en || file.en.draft === true, any = dirty.en || dirty.es;
    $('.w-state').textContent = text || (any ? 'Not saved yet' : fresh ? 'New ' + what : off ? 'Saved · not on the site' : 'On the site');
    var s = $('[data-do=save]'), d = $('[data-do=draft]');
    s.textContent = off ? 'Publish' : 'Save'; d.hidden = !off; s.disabled = busy || (!any && !off); d.disabled = busy || !any;
    $('[data-do=undo]').disabled = at < 1; $('[data-do=redo]').disabled = at >= hist.length - 1;
  }
  function tools() {
    var el = spot(), inBody = !!el && el.parentNode === body, slot = inBody && el.hasAttribute('data-part'), f = el && el.getAttribute('data-f');
    all('.is-on', doc).forEach(function (x) { if (x !== el) x.classList.remove('is-on'); }); if (inBody) el.classList.add('is-on');
    if (el) last = el;
    var kind = $('[data-kind]'); kind.disabled = !inBody || slot;
    if (inBody && !slot) kind.value = el.tagName === 'H2' ? 'h2' : el.tagName === 'UL' ? 'ul' : el.classList.contains('st-quote') ? 'quote' : 'p';
    var can = el && !slot && (inBody || f === 'title' || f === 'dek'), size = el && el.getAttribute('data-size') || '';
    $('.w-size').textContent = can ? SIZE_NAME[size] : 'Text size';
    $('[data-do=smaller]').disabled = !can || size === 's'; $('[data-do=bigger]').disabled = !can || size === 'xxl';
    var words = el && !slot && (inBody || el.hasAttribute('data-l') || f === 'intro' || f === 'note');
    ['bold', 'italic', 'link'].forEach(function (k) { $('[data-do=' + k + ']').disabled = !words; });
    ['bold', 'italic'].forEach(function (k) { $('[data-do=' + k + ']').setAttribute('aria-pressed', words && k !== 'link' ? String(isOn(k)) : 'false'); });
    $('[data-do=up]').disabled = !inBody || !el.previousElementSibling; $('[data-do=down]').disabled = !inBody || !el.nextElementSibling; $('[data-do=remove]').disabled = !inBody;
  }
  function isOn(k) { var n = doc.getSelection().anchorNode, e = n && (n.nodeType === 1 ? n : n.parentElement); return !!(e && e.closest(k === 'bold' ? 'b, strong' : 'i, em')); }

  // ---------------------------------------------------------------- doing things
  function act(k) {
    if (k === 'undo') return travel(-1);
    if (k === 'redo') return travel(1);
    if (k === 'back') return leave(PAGE ? '/admin/site/' : '/admin/#/collections/stories');
    if (k === 'settings') return PAGE ? pageSettings() : settings();
    if (k === 'save') return save(false);
    if (k === 'draft') return save(true);
    if (k === 'add') return addMenu(spot() || last);
    var el = spot() || last; if (!el || !el.isConnected) return;
    if (k === 'bold' || k === 'italic') { doc.execCommand(k); changed(true); return tools(); }
    if (k === 'link') return link();
    if (k === 'bigger' || k === 'smaller') {
      var i = SIZES.indexOf(el.getAttribute('data-size') || '') + (k === 'bigger' ? 1 : -1); if (i < 0 || i >= SIZES.length) return;
      if (SIZES[i]) el.setAttribute('data-size', SIZES[i]); else { el.removeAttribute('data-size'); [el].concat(all('p', el)).forEach(function (x) { x.style.fontSize = ''; x.style.lineHeight = ''; }); }
      sizes(); changed(true); return tools();
    }
    if (el.parentNode !== body) return;
    if (k === 'up' && el.previousElementSibling) body.insertBefore(el, el.previousElementSibling);
    if (k === 'down' && el.nextElementSibling) body.insertBefore(el.nextElementSibling, el);
    if (k === 'remove') { var n = el.nextElementSibling || el.previousElementSibling; el.remove(); tidy(); n = n && n.isConnected ? n : body.firstElementChild; caret(n, 0); changed(true); return tools(); }
    caret(el, -1); el.scrollIntoView({ block: 'nearest' }); changed(true); tools();
  }
  function make(kind, inner) { var t = doc.createElement('template'); t.innerHTML = kind === 'quote' ? '<figure class="st-quote"><blockquote><p>' + inner + '</p></blockquote><figcaption data-ph="Who said it"><br></figcaption></figure>' : kind === 'ul' ? '<ul><li>' + inner + '</li></ul>' : '<' + kind + '>' + inner + '</' + kind + '>'; return doc.importNode(t.content.firstChild, true); }
  function turn(kind) {
    var el = spot() || last; if (!el || el.parentNode !== body || el.hasAttribute('data-part')) return;
    var w = where(), bits = el.tagName === 'UL' ? all('li', el).map(function (l) { return l.innerHTML; }) : [el.classList.contains('st-quote') ? $('blockquote p', el).innerHTML : el.innerHTML], made;
    if (kind === 'ul') made = [make('ul', bits[0])]; else made = bits.map(function (b) { return make(kind, b); });
    made.forEach(function (m) { body.insertBefore(m, el); if (el.getAttribute('data-size')) m.setAttribute('data-size', el.getAttribute('data-size')); });
    el.remove(); tidy(); sizes(); caret(made[0], w ? w.o : -1); changed(true); tools();
  }
  function link() {
    var s = doc.getSelection(), r = s.rangeCount && s.getRangeAt(0).cloneRange(), n = s.anchorNode, a = n && (n.nodeType === 1 ? n : n.parentElement).closest('a');
    if (!a && (!r || r.collapsed)) return toast('Select the words to link first.', 3500);
    var w = win('<h2>Link</h2><label>Address<input data-u placeholder="https://… or /about/" value="' + esc(a ? a.getAttribute('href') : '') + '"></label><p class="w-err" hidden></p><div class="w-row"><button class="b solid" data-ok>' + (a ? 'Change' : 'Add') + ' link</button>' + (a ? '<button class="b red" data-un>Remove link</button>' : '') + '<button class="b" data-close>Cancel</button></div>');
    var back = function () { w.close(); (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('[contenteditable]').focus(); s.removeAllRanges(); s.addRange(r); };
    var go = function () {
      var u = $('[data-u]', w).value.trim(); if (/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(u)) u = 'https://' + u; if (/^[^\s@:/]+@[^\s@]+\.\w+$/.test(u)) u = 'mailto:' + u;
      if (!/^(https?:\/\/\S+|mailto:\S+|tel:\S+|\/(?!\/)\S*|#[\w-]+)$/i.test(u)) { var e = $('.w-err', w); e.hidden = false; e.textContent = 'That does not look like an address. It starts with https://, or with / for one of our own pages.'; return; }
      back(); if (a) a.setAttribute('href', u); else doc.execCommand('createLink', false, u); changed(true);
    };
    $('[data-ok]', w).onclick = go; $('[data-u]', w).onkeydown = function (e) { if (e.key === 'Enter') go(); };
    if (a) $('[data-un]', w).onclick = function () { back(); while (a.firstChild) a.parentNode.insertBefore(a.firstChild, a); a.remove(); changed(true); };
  }

  // Puts a part after the one the cursor is in (or in its place when that one is an empty paragraph).
  function place(node, by) {
    var el = by && by.isConnected && by.parentNode === body ? by : body.lastElementChild;
    if (!el) body.appendChild(node); else el.after(node);
    if (el && el.tagName === 'P' && !plainOf(el)) el.remove();
    tidy(); sizes(); caret(node, node.hasAttribute('data-part') ? null : 0); node.scrollIntoView({ block: 'nearest' }); changed(true); tools();
  }
  function addMenu(by) {
    var opts = [['p', 'Paragraph', 'Plain text'], ['h2', 'Subhead', 'A heading inside the text'], ['quote', 'Quote', 'Big, with who said it'], ['ul', 'List', 'Short points'], ['image', 'Picture', 'From your computer or phone'], ['video', 'zspan video', 'One of our own'], ['youtube', 'YouTube', 'Paste the link'], ['vimeo', 'Vimeo', 'Paste the link'], ['embed', 'Social post', 'X, TikTok, Instagram…']];
    if (PAGE) opts.push(['button', 'Button', 'With a link']);
    var w = win('<h2>Add to the ' + what + '</h2><div class="w-pick">' + opts.map(function (o) { return '<button data-add="' + o[0] + '"><b>' + o[1] + '</b><span>' + o[2] + '</span></button>'; }).join('') + '</div><div class="w-row"><button class="b" data-close>Cancel</button></div>');
    all('[data-add]', w).forEach(function (b) { b.onclick = function () { var k = b.getAttribute('data-add'); w.close(); if (SLOT.indexOf(k) < 0) place(make(k, '<br>'), by); else slot({ type: k }, null, by); }; });
  }
  function slotNode(b) { var t = doc.createElement('template'); t.innerHTML = partHtml(b); return doc.importNode(t.content.firstChild, true); }

  // The window for a picture, a video, a post or a button. node: the one on the page (null: a new one, put after `by`).
  function slot(b, node, by) {
    b = clone(b);
    var t = b.type, title = { image: 'Picture', video: 'zspan video', youtube: 'YouTube video', vimeo: 'Vimeo video', embed: 'Social post', button: 'Button' }[t] || 'Part of the page';
    if (SLOT.indexOf(t) < 0) return toast('This part can only be changed under Settings.');
    var f = function (k, label, hint, v) { return '<label>' + label + (hint ? ' <small>' + hint + '</small>' : '') + '<input data-k="' + k + '" value="' + esc(v == null ? b[k] : v) + '"></label>'; }, words = lang === 'es';
    var fields = t === 'image' ? '<img data-show alt=""' + (b.src ? ' src="' + esc(pic(b.src)) + '"' : ' hidden') + '>' + (words ? '' : '<label>' + (b.src ? 'Use a different picture' : 'Choose a picture') + '<input type="file" accept="image/*" data-file></label>') + f('alt', 'What it shows', '(for people who can\'t see it)') + f('caption', 'Caption', '(optional)') + (words ? '' : f('credit', 'Credit', '(who took it)'))
      : t === 'video' ? '<label>Which video<select data-k="id">' + videos.map(function (v) { return '<option value="' + esc(v.id) + '"' + (v.id === b.id ? ' selected' : '') + '>' + esc(v.title) + '</option>'; }).join('') + '</select></label>'
      : t === 'youtube' || t === 'vimeo' ? f('id', 'Link', '(paste it from ' + title.split(' ')[0] + ')') + f('caption', 'Caption', '(optional)')
      : t === 'embed' ? f('url', 'Link to the post') + f('caption', 'What it says', '(shown before the post is opened)') : f('label', 'Words on the button') + f('href', 'Where it goes', '(https://… or /about/)');
    var w = win('<h2>' + title + '</h2>' + (t === 'video' && !videos.length ? '<p>There are no zspan videos yet. Add one under Videos first.</p>' : fields) + '<p class="w-err" hidden></p><div class="w-row"><button class="b solid" data-ok>' + (node ? 'Done' : 'Add') + '</button>' + (node ? '<button class="b red" data-del>Remove</button>' : '') + '<button class="b" data-close>Cancel</button></div>');
    var err = function (m) { var e = $('.w-err', w); e.hidden = false; e.textContent = m; };
    var fi = $('[data-file]', w); if (fi) fi.onchange = async function () { try { var p = await upload(fi.files[0]); b.src = p; var im = $('[data-show]', w); im.hidden = false; im.src = pic(p); } catch (e) { err(e.message); } };
    $('[data-ok]', w).onclick = function () {
      all('[data-k]', w).forEach(function (i) { var v = i.value.trim(), k = i.getAttribute('data-k'); if (v || k in b) b[k] = v; });
      if (t === 'image' && !b.src) return err('Choose a picture first.');
      if (t === 'video' && !b.id) return w.close();
      if (t === 'youtube') { var y = /(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{6,40})/.exec(b.id || ''); if (y) b.id = y[1]; if (!/^[\w-]{6,40}$/.test(b.id || '')) return err('Paste the link to the YouTube video.'); }
      if (t === 'vimeo') { var m = /vimeo\.com\/(?:.*\/)?(\d{4,14})/.exec(b.id || ''); if (m) b.id = m[1]; if (!/^\d{4,14}$/.test(b.id || '')) return err('Paste the link to the Vimeo video.'); }
      if (t === 'embed' && !/^https?:\/\/\S+$/.test(b.url || '')) return err('Paste the full link. It starts with https://');
      if (t === 'button' && (!b.label || !/^(https?:\/\/\S+|mailto:\S+|\/(?!\/)\S*|#\S+)$/.test(b.href || ''))) return err('A button needs words, and an address that starts with https:// or /');
      w.close(); var n = slotNode(b);
      if (node && node.isConnected) { node.replaceWith(n); n.focus(); changed(true); tools(); } else place(n, by);
    };
    if (node) $('[data-del]', w).onclick = function () { w.close(); node.remove(); tidy(); changed(true); tools(); };
  }
  async function upload(f) { if (!f) throw new Error('Choose a picture first.'); var p = await IO.picture(f); pics['/' + p.path] = p; return '/' + p.path; }

  // The main picture. The picture and its credit are the same in both languages; the words about it are not.
  function leadPicture() {
    var d = collect(), es = lang === 'es', src = twin('image');
    if (es && !src) return toast('Add the picture in English first. Spanish uses the same one.');
    var w = win('<h2>Main picture</h2><img data-show alt=""' + (src ? ' src="' + esc(pic(src)) + '"' : ' hidden') + '>' + (es ? '<p style="margin-top:10px">The picture itself is changed in English.</p>' : '<label>' + (src ? 'Use a different picture' : 'Choose a picture') + '<input type="file" accept="image/*" data-file></label>')
      + '<label>What it shows <small>(for people who can\'t see it)</small><input data-k="imageAlt" value="' + esc(d.imageAlt) + '"></label><label>Caption <small>(optional)</small><input data-k="imageCaption" value="' + esc(d.imageCaption) + '"></label>' + (es ? '' : '<label>Credit <small>(who took it)</small><input data-k="imageCredit" value="' + esc(d.imageCredit) + '"></label>')
      + '<p class="w-err" hidden></p><div class="w-row"><button class="b solid" data-ok>Done</button>' + (src && !es ? '<button class="b red" data-del>Remove picture</button>' : '') + '<button class="b" data-close>Cancel</button></div>');
    var fi = $('[data-file]', w); if (fi) fi.onchange = async function () { try { src = await upload(fi.files[0]); var im = $('[data-show]', w); im.hidden = false; im.src = pic(src); } catch (e) { var x = $('.w-err', w); x.hidden = false; x.textContent = e.message; } };
    var put = function (set) { d = Object.assign(collect(), set); Object.keys(set).forEach(function (k) { if (set[k] === '' ) delete d[k]; if (set[k] === '') delete file[lang][k]; else file[lang][k] = set[k]; }); w.close(); redraw(d); };
    $('[data-ok]', w).onclick = function () { var set = {}; all('[data-k]', w).forEach(function (i) { set[i.getAttribute('data-k')] = i.value.trim(); }); if (es) set.image = src; else set.image = src || ''; put(set); };
    if ($('[data-del]', w)) $('[data-del]', w).onclick = function () { put({ image: '', imageAlt: '', imageCaption: '', imageCredit: '' }); };
  }
  // Redraw after a change made in a window; the file on record is only its starting point, so mark it changed.
  function redraw(d) { var y = doc.defaultView.scrollY; draw(d); doc.defaultView.scrollTo(0, y); changed(true); state(); }
  function pickSection() {
    if (lang === 'es') return toast('The section is set in English.');
    var w = win('<h2>Section</h2><div class="w-pick">' + site.sections.map(function (s) { return '<button data-s="' + esc(s.id) + '"><b>' + esc(s.name) + '</b></button>'; }).join('') + '</div><div class="w-row"><button class="b" data-close>Cancel</button></div>');
    all('[data-s]', w).forEach(function (b) { b.onclick = function () { file.en.section = b.getAttribute('data-s'); w.close(); redraw(Object.assign(collect())); }; });
  }

  // ---------------------------------------------------------------- typing, keys, paste, drop
  function listen() {
    doc.addEventListener('input', function (e) { if (e.isComposing) return; tidy(); if (!body.contains(e.target) || e.target === body) sizes(); changed(); tools(); });
    doc.addEventListener('compositionend', function () { tidy(); changed(); });
    doc.addEventListener('selectionchange', tools);
    doc.addEventListener('keydown', keys);
    doc.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target : e.target.parentElement, a = t.closest('a'); if (a) e.preventDefault();
      var s = t.closest('[data-part]'); if (s) { s.focus(); return slot(JSON.parse(s.getAttribute('data-part')), s); }
      if (t.closest('[data-lead]')) return leadPicture();
      if (t.closest('[data-section]')) return pickSection();
      var add = t.closest('[data-addlist]');
      if (add) { var k = add.getAttribute('data-addlist'), d = collect(); d[k] = [' ']; draw(d); all('li', $('[data-l=' + k + ']', doc)).forEach(function (l) { l.innerHTML = '<br>'; }); caret($('[data-l=' + k + ']', doc), 0); }
    });
    doc.addEventListener('focusin', function (e) { var s = e.target.closest && e.target.closest('[data-part]'); if (s) { last = s; var r = doc.createRange(); r.selectNode(s); doc.getSelection().removeAllRanges(); all('.is-on', doc).forEach(function (x) { x.classList.remove('is-on'); }); s.classList.add('is-on'); tools(); } });
    doc.addEventListener('paste', paste);
    doc.addEventListener('dragover', function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') > -1) e.preventDefault(); });
    doc.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files[0]; if (!f) return; e.preventDefault();
      var t = e.target.closest ? e.target : e.target.parentElement;
      if (t.closest('[data-lead]') && !PAGE) return upload(f).then(function (p) { file[lang].image = p; redraw(Object.assign(collect(), { image: p })); }, function (x) { sorry(x.message); });
      var by = t; while (by && by.parentNode !== body) by = by.parentNode; addPicture(f, by);
    });
  }
  function addPicture(f, by) { if (lang === 'es') return toast('Add pictures in English. Spanish uses the same ones.'); upload(f).then(function (p) { place(slotNode({ type: 'image', src: p }), by || spot() || last); toast('Click the picture to add its caption and credit.'); }, function (e) { sorry(e.message); }); }
  function paste(e) {
    var c = e.clipboardData; if (!c) return;
    var f = Array.prototype.find.call(c.files || [], function (x) { return /^image\//.test(x.type); });
    var target = (e.target.nodeType === 1 ? e.target : e.target.parentElement);
    e.preventDefault();
    if (f && !c.getData('text/plain') && body.contains(target)) return addPicture(f);
    var inBody = body.contains(target), text = c.getData('text/plain'), rich = target.closest('[contenteditable=true]');
    if (!rich) return doc.execCommand('insertText', false, text.replace(/\s+/g, ' ').trim());
    // Only the words, bold, italics, links, subheads and lists come along, never fonts and colours from the other place.
    var out = [], h = c.getData('text/html');
    if (h) {
      var d = new DOMParser().parseFromString(h, 'text/html'); all('style, script, title, meta', d).forEach(function (x) { x.remove(); });
      all('b, strong', d).forEach(function (x) { if (/font-weight:\s*(normal|400)/.test(x.getAttribute('style') || '')) { while (x.firstChild) x.parentNode.insertBefore(x.firstChild, x); x.remove(); } }); // Google Docs wraps everything in one of these
      var BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,div,pre,td';
      var clean = function (el) { var s = markup(runs(el)); return s && html(s); };
      var walk = function (n) {
        var loose = null;
        Array.prototype.slice.call(n.childNodes).forEach(function (x) {
          if (x.nodeType === 1 && (x.matches(BLOCK) || x.querySelector(BLOCK) || /^(UL|OL|BR)$/.test(x.tagName))) {
            if (loose) { var l = clean(loose); if (l) out.push(['p', l]); loose = null; }
            if (/^(UL|OL)$/.test(x.tagName)) { var li = all('li', x).map(clean).filter(Boolean); if (li.length) out.push(['ul', li.join('</li><li>')]); }
            else if (x.querySelector(BLOCK)) walk(x);
            else { var s = clean(x); if (s) out.push([/^H\d$/.test(x.tagName) ? 'h2' : 'p', s]); }
          } else { loose = loose || d.createElement('p'); loose.appendChild(x.cloneNode(true)); }
        });
        if (loose) { var l2 = clean(loose); if (l2) out.push(['p', l2]); }
      };
      walk(d.body);
    }
    if (!out.length) out = text.split(/\s*\n\s*/).filter(function (s) { return s.trim(); }).map(function (s) { return ['p', esc(s.trim())]; });
    if (!out.length) return;
    var el = spot();
    if (!inBody || (out.length === 1 && out[0][0] !== 'ul') || (el && (el.tagName === 'UL' || el.classList.contains('st-quote')))) doc.execCommand('insertHTML', false, out.map(function (o) { return o[1].replace(/<\/?li>/g, ' '); }).join(' '));
    else {
      var by = el || body.lastElementChild, first = by && by.tagName === 'P' && !plainOf(by), node;
      out.forEach(function (o) { node = make(o[0], o[1]); by.after(node); if (first) { by.remove(); first = false; } by = node; });
      caret(by, -1); by.scrollIntoView({ block: 'nearest' });
    }
    tidy(); changed(true); tools();
  }
  function keys(e) {
    var mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), t = e.target.nodeType === 1 ? e.target : null;
    if ($('.w-back')) return;
    if (mod && k === 's') { e.preventDefault(); return $('[data-do=save]').disabled ? null : save(fresh || file.en.draft === true); }
    if (mod && k === 'z') { e.preventDefault(); return travel(e.shiftKey ? 1 : -1); }
    if (mod && k === 'y') { e.preventDefault(); return travel(1); }
    if (!t || t.ownerDocument !== doc) return;
    if (mod && k === 'k') { e.preventDefault(); return link(); }
    if (mod && (k === 'b' || k === 'i')) { e.preventDefault(); if (t.closest('[contenteditable=true]')) act(k === 'b' ? 'bold' : 'italic'); return; }
    if (mod && k === 'u') return e.preventDefault();
    var s = t.closest('[data-part]');
    if (s && !mod) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return slot(JSON.parse(s.getAttribute('data-part')), s); }
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); last = s; var n = s.nextElementSibling || s.previousElementSibling; s.remove(); tidy(); caret(n && n.isConnected ? n : body.lastElementChild, 0); changed(true); return tools(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); var g = e.key === 'ArrowDown' ? s.nextElementSibling : s.previousElementSibling; if (g) caret(g, e.key === 'ArrowDown' ? 0 : -1); return; }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && t.matches('[data-lead]')) { e.preventDefault(); return leadPicture(); }
    var f = t.closest('[data-f]');
    if (e.key === 'Enter' && f) { // Enter in the headline goes on to the next thing
      e.preventDefault(); var fs = all('[data-f]', doc).filter(function (x) { return x.offsetParent; }), nx = fs[fs.indexOf(f) + 1]; return nx ? caret(nx, -1) : caret(body.firstElementChild, 0);
    }
    if (!body.contains(doc.getSelection().anchorNode)) return;
    var el = spot(), empty = el && !plainOf(el), sel = doc.getSelection(), w = sel.isCollapsed ? where() : null;
    if (e.key === '/' && empty && el.tagName === 'P') { e.preventDefault(); return addMenu(el); }
    if (e.key === 'Enter' && el && el.classList.contains('st-quote')) {
      e.preventDefault(); var by = $('figcaption', el);
      if (!by.contains(sel.anchorNode)) return caret(by, 0);
      return place(make('p', '<br>'), el);
    }
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); return doc.execCommand('insertParagraph'); }
    if (e.key === 'Enter' && el && el.tagName === 'H2' && w && w.o >= el.textContent.length) { e.preventDefault(); return place(make('p', '<br>'), el); }
    if (e.key === 'Enter' && el && el.getAttribute('data-size')) setTimeout(function () { var n = spot(); if (n && n !== el && !plainOf(n)) { n.removeAttribute('data-size'); n.removeAttribute('style'); n.innerHTML = '<br>'; caret(n, 0); changed(); tools(); } }, 0); // the next paragraph is normal again
    if (e.key === 'Backspace' && w && w.o === 0) {
      var p = el.previousElementSibling;
      if (el.tagName === 'H2' || el.classList.contains('st-quote')) { e.preventDefault(); return turn('p'); }
      if (p && p.hasAttribute('data-part')) { e.preventDefault(); if (empty && el.nextElementSibling) el.remove(); return p.focus(); } // first press picks the picture, the next removes it
      if (p && p.classList.contains('st-quote') && !empty) { e.preventDefault(); return caret($('blockquote p', p), -1); }
    }
    if (e.key === 'Delete' && w && w.o >= el.textContent.length && el.nextElementSibling && el.nextElementSibling.hasAttribute('data-part')) { e.preventDefault(); el.nextElementSibling.focus(); }
  }

  // ---------------------------------------------------------------- saving
  function take() { clearTimeout(timer); var d = collect(); if (JSON.stringify(d) !== orig[lang]) dirty[lang] = true; file[lang] = d; }
  var dump = function (d) { return JSON.stringify(d, null, 2) + '\n'; };

  async function save(asDraft, force) {
    if (busy) return false;
    take();
    var en = file.en, first = fresh, was = clone(file.en);
    if (!en.title) { swapIf('en'); sorry(PAGE ? 'Give the page a title first.' : 'Write a headline first.'); return false; }
    if (!asDraft && !en.body.length && !PAGE) { sorry('The story has no text yet. Save it as a draft for now, or write something first.'); return false; }
    if (!asDraft && !PAGE && en.image && !en.imageAlt) toast('Tip: click the main picture and say what it shows, for people who can\'t see it.');
    busy = true; state('Saving…');
    try {
      var target = name;
      if (first) {
        var base = IO.slug(PAGE && en.address ? en.address : en.title) || what, taken = await IO.names('content/' + dir), stay = PAGE ? await reserved() : [];
        target = base; for (var i = 2; taken.indexOf(target) > -1 || stay.indexOf(target) > -1; i++) target = base + '-' + i;
        if (!PAGE) en.published = iso();
      }
      delete en.address;
      if (asDraft) en.draft = true;
      else if (en.draft) { en.draft = false; if (!PAGE && !first && !en.updated) en.published = iso(); } // it goes out now, not when it was started
      if (!PAGE && !asDraft && !first && was.draft !== true && $('[data-upd]') && $('[data-upd]').checked) en.updated = iso();
      var files = [];
      if (dirty.en || first || was.draft !== en.draft) files.push({ path: pathOf('en', target), text: dump(en), sha: force ? undefined : sha.en });
      if (file.es && dirty.es) files.push({ path: pathOf('es', target), text: dump(file.es), sha: force ? undefined : sha.es });
      if (!files.length) { busy = false; state(); return true; }
      var used = files.map(function (f) { return f.text; }).join('');
      Object.keys(pics).forEach(function (p) { if (!pics[p].saved && used.indexOf(p) > -1) files.push({ path: pics[p].path, base64: pics[p].base64 }); });
      var out = await IO.save(files, (first ? 'New ' : 'Edit ') + what + ': ' + target + (IO.who() ? ' (by ' + IO.who() + ')' : ''));
      localStorage.removeItem(keep());
      files.forEach(function (f) { if (f.base64) pics['/' + f.path].saved = true; });
      name = target; fresh = false;
      if (out[pathOf('en')]) sha.en = out[pathOf('en')]; if (out[pathOf('es')]) sha.es = out[pathOf('es')];
      dirty = { en: false, es: false };
      history.replaceState(null, '', location.pathname + '?' + what + '=' + encodeURIComponent(name));
      orig[lang] = JSON.stringify(collect()); hist = [{ s: orig[lang], w: where() }]; at = 0;
      busy = false; state(); updBox();
      var url = (lang === 'es' ? '/es' : '') + (PAGE ? '/' : '/story/') + name + '/';
      toast(asDraft ? 'Draft saved. It is not on the site.' : 'Saved. It is on the site in about a minute. <a href="' + url + '" target="_blank" rel="noopener">See it</a>', 9000);
      return true;
    } catch (e) {
      file.en = was; dirty.en = dirty.en || first; busy = false; state(); stash();
      if (e.code === 'changed') {
        var w = win('<h2>Someone else changed this</h2><p>This ' + what + ' was saved somewhere else after you opened it. Yours is safe here. Which one should be on the site?</p><div class="w-row"><button class="b solid" data-mine>Keep mine</button><button class="b line" data-theirs>Open theirs</button><button class="b" data-close>Go back</button></div>');
        $('[data-mine]', w).onclick = function () { w.close(); save(asDraft, true); };
        $('[data-theirs]', w).onclick = function () { localStorage.removeItem(keep()); leaving = true; location.reload(); };
      } else if (e.code === 'signin') sorry(e.message + ' What you wrote is kept in this browser and will be offered when you come back.', '<a class="b solid" href="/admin/">Sign in</a>');
      else sorry(e.message + ' Nothing on the site changed, and what you wrote is still here.');
      return false;
    }
  }
  async function reserved() { try { return (await fetch('/admin/site/words.json', { cache: 'no-store' }).then(function (r) { return r.json(); })).taken; } catch (e) { return []; } }
  // "Show as updated": only for a story that is already on the site.
  function updBox() {
    var old = $('.w-upd'); if (old) old.remove();
    if (PAGE || fresh || file.en.draft === true) return;
    var l = document.createElement('label'); l.className = 'b w-upd w-wide'; l.title = 'Readers see "Updated" with the time you save'; l.innerHTML = '<input type="checkbox" data-upd> Mark as updated'; $('[data-do=draft]').before(l);
  }
  function leave(to) {
    take(); state();
    if (!dirty.en && !dirty.es) { leaving = true; location.href = to; return; }
    var off = fresh || file.en.draft === true;
    var w = win('<h2>Save first?</h2><p>You have changes that are not saved.</p><div class="w-row"><button class="b solid" data-y>' + (off ? 'Save draft' : 'Save') + ' and go</button><button class="b line" data-n>Leave without saving</button><button class="b" data-close>Keep writing</button></div>');
    $('[data-y]', w).onclick = async function () { w.close(); if (await save(off)) { leaving = true; location.href = typeof to === 'function' ? to() : to; } };
    $('[data-n]', w).onclick = function () { localStorage.removeItem(keep()); leaving = true; location.href = typeof to === 'function' ? to() : to; };
  }
  // Settings: the boxes editor, for everything the page does not show (times, sources, topics, live coverage, ...).
  function settings() {
    var to = function () { return name ? '/admin/?boxes=1#/collections/stories/entries/' + name : '/admin/?boxes=1#/collections/stories/new'; };
    if (fresh) { take(); if (!file.en.title) return toast('Write a headline first, then open Settings.', 4000); dirty.en = true; }
    if (dirty.en || dirty.es) leave(to); else { take(); if (dirty.en || dirty.es) leave(to); else { leaving = true; location.href = to(); } }
  }
  function pageSettings() {
    take(); var d = file.en, builtIn = name === 'about' || name === 'privacy';
    var w = win('<h2>Page settings</h2>' + (fresh ? '<label>Web address <small>(empty: made from the title)</small><input data-k="address" value="' + esc(d.address) + '" placeholder="join-us"></label>' : '<p>Address: <b>/' + esc(name) + '/</b></p>')
      + '<label>Look<select data-k="look"><option value="lavender">Lavender block at the top</option><option value="plain"' + (d.look === 'plain' ? ' selected' : '') + '>Plain, white</option></select></label>'
      + '<label>One line for search engines and shared links<input data-k="description" value="' + esc(d.description) + '"></label>'
      + (builtIn ? '' : '<label class="tick"><input type="checkbox" data-c="menu"' + (d.menu ? ' checked' : '') + '>Link to it in the menu</label><label class="tick"><input type="checkbox" data-c="footer"' + (d.footer ? ' checked' : '') + '>Link to it at the bottom of every page</label>')
      + '<label class="tick"><input type="checkbox" data-c="note"' + (d.note ? ' checked' : '') + '>Show a Draft note to readers at the top</label>'
      + (!fresh && !builtIn ? '<label class="tick"><input type="checkbox" data-c="draft"' + (d.draft ? ' checked' : '') + '>Keep it off the site</label>' : '')
      + '<div class="w-row"><button class="b solid" data-ok>Done</button><button class="b" data-close>Cancel</button></div>');
    $('[data-ok]', w).onclick = function () {
      all('[data-k]', w).forEach(function (i) { var v = i.value.trim(), k = i.getAttribute('data-k'); if (v) d[k] = v; else delete d[k]; });
      all('[data-c]', w).forEach(function (i) { var k = i.getAttribute('data-c'); if (k === 'note') { if (i.checked) d.note = d.note || 'This page is still being written.'; else delete d.note; } else if (i.checked) d[k] = true; else delete d[k]; });
      dirty.en = true; w.close(); redraw(lang === 'en' ? d : file.es);
    };
  }

  // ---------------------------------------------------------------- English and Spanish
  function swapIf(l) { if (lang !== l) swap(l); }
  async function swap(to) {
    if (to === lang) return;
    take();
    if (to === 'es' && !file.es) {
      if (!file.en.title) return toast('Write it in English first.');
      var w = win('<h2>No Spanish version yet</h2><p>Until there is one, zspañol shows the English. Start with a copy of the English and write over it?</p><div class="w-row"><button class="b solid" data-ok>Start the Spanish version</button><button class="b" data-close>Not now</button></div>');
      $('[data-ok]', w).onclick = function () {
        var d = file.en, es = {}; ['title', 'titleSize', 'intro', 'note', 'description', 'dek', 'dekSize', 'image', 'imageAlt', 'imageCaption', 'author', 'keyPoints', 'body', 'unknowns', 'sources', 'method', 'correction'].forEach(function (k) { if (d[k] !== undefined) es[k] = clone(d[k]); });
        file.es = es; dirty.es = true; w.close(); go(to);
      };
      return;
    }
    go(to);
  }
  async function go(to) {
    lang = to; all('[data-lang]').forEach(function (x) { x.setAttribute('aria-pressed', x.getAttribute('data-lang') === to); });
    await shell(); draw(file[lang]); hist = [{ s: JSON.stringify(collect()), w: null }]; at = 0; if (!dirty[to]) orig[to] = hist[0].s; state();
  }

  // ---------------------------------------------------------------- opening
  // About and Privacy as they are on the site today, for the first time someone edits them.
  async function builtIn(l) {
    var d = new DOMParser().parseFromString(await fetch((l === 'es' ? '/es/' : '/') + name + '/', { cache: 'no-store' }).then(function (r) { return r.text(); }), 'text/html');
    all('main a[href^="/es/"]', d).forEach(function (a) { a.setAttribute('href', a.getAttribute('href').slice(3)); });
    var one = function (el) {
      if (el.tagName === 'UL') return { type: 'list', items: all('li', el).map(textOf) };
      var t = textOf(el), b = el.tagName === 'H2' ? { type: 'subhead', text: t } : { type: 'paragraph', text: t }; if (el.id) b.anchor = el.id; return b;
    };
    var note = $('.pg-draft', d), out = { title: plainOf($('.pg-title, .tr-title', d)), intro: textOf($('.pg-hero-line, .tr-dek', d)) };
    if (note) { var nb = $('b', note); if (nb) nb.remove(); out.note = textOf(note); }
    if (name === 'privacy') out.look = 'plain';
    var m = $('meta[name=description]', d); if (m) out.description = m.getAttribute('content');
    out.body = all('.pg-body > :not(.pg-draft), .tr-sec > *', d).map(one).filter(function (b) { return b.text || b.items; });
    return out;
  }

  async function open() {
    document.getElementById('app').innerHTML = '<div class="w-note">Opening…</div>';
    try {
      await IO.start();
      var got = await Promise.all([IO.readJson('content/site.json'), PAGE ? null : IO.names('content/videos')].concat(fresh ? [] : [IO.readJson(pathOf('en')), IO.readJson(pathOf('es'))]));
      site = (got[0] || { data: {} }).data; site.sections = site.sections || [];
      videos = (await Promise.all((got[1] || []).slice(0, 60).map(function (n) { return IO.readJson('content/videos/' + n + '.json').then(function (f) { return f && Object.assign({ id: n }, f.data); }, function () { return null; }); }))).filter(function (v) { return v && v.title; });
      if (fresh) { file.en = PAGE ? { title: '', body: [], menu: true } : { title: '', dek: '', section: (site.sections[0] || {}).id || '', author: IO.who() || 'zspan staff', published: iso(), body: [] }; }
      else {
        if (got[2]) { file.en = got[2].data; sha.en = got[2].sha; if (got[3]) { file.es = got[3].data; sha.es = got[3].sha; } }
        else if (PAGE && (name === 'about' || name === 'privacy')) { file.en = await builtIn('en'); file.es = await builtIn('es'); }
        else return stop('This ' + what + ' could not be found. It may have been deleted.', PAGE ? '/admin/site/' : '/admin/', 'Go back');
        ['en', 'es'].forEach(function (l) { if (file[l] && !Array.isArray(file[l].body)) file[l].body = String(file[l].body || '').split(/\n\s*\n/).filter(Boolean).map(function (t) { return { type: 'paragraph', text: t }; }); });
      }
    } catch (e) {
      if (e.code === 'signin') { try { sessionStorage.setItem('zs-return', location.href); } catch (x) { /* fine */ } return stop('Sign in with GitHub first, then this opens by itself.', '/admin/', 'Sign in'); }
      return stop(e.message, '/admin/', 'Go back');
    }
    chrome();
    await shell(); draw(file.en); orig.en = JSON.stringify(collect()); hist = [{ s: orig.en, w: null }]; at = 0;
    firstBoth = PAGE && !sha.en && !fresh; // About or Privacy for the first time: both languages are saved, so Spanish keeps its own words
    state(); updBox();
    if (fresh) caret($('[data-f=title]', doc), 0);
    var old = null; try { old = JSON.parse(localStorage.getItem(keep()) || 'null'); } catch (e) { /* none */ }
    if (old && old.data && (old.data.en || old.data.es)) {
      var bar = $('.w-bar'), when = new Date(old.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); bar.hidden = false;
      bar.innerHTML = '<span>You have unsaved work here from ' + esc(when) + '.</span><button class="b" data-r>Bring it back</button><button class="b" data-x>Throw it away</button>';
      $('[data-x]', bar).onclick = function () { localStorage.removeItem(keep()); bar.hidden = true; };
      $('[data-r]', bar).onclick = function () { bar.hidden = true; pics = old.pics || {}; if (old.data.en) { file.en = old.data.en; dirty.en = true; } if (old.data.es) { file.es = old.data.es; dirty.es = true; } sha = old.sha || sha; lang = 'x'; go(old.lang || 'en'); };
    }
  }
  var firstBoth = false;
  var saveNow = save;
  save = async function (a, b) { if (firstBoth) { dirty.es = !!file.es; dirty.en = true; } var ok = await saveNow(a, b); if (ok) firstBoth = false; return ok; };
  open();
})();
