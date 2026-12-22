// The two side panels of the live editor. Left: Blocks, Patterns, Media, Outline. Right: Story (status, picture, search
// engines, template, categories) and Block (everything about the part you picked). write.js hands over what it needs as `W`.
window.zsPanel = function (W) {
  var B = window.zsBlocks, P = window.zsParts, IO = window.zsIO, esc = W.esc, $ = W.$, all = W.all;
  var KIND = W.PAGE ? 'Page' : W.TEMPLATE ? 'Template' : 'Story', left = '', tab = 'story', shown = null, lib = null, find = '', by = null, dragging = null, folds = {};
  var L = $('.w-left'), R = $('.w-right');
  var FLAT = [].concat.apply([], B.groups.map(function (g) { return g[1]; }));
  var clone = function (x) { return JSON.parse(JSON.stringify(x)); };

  // ---------------------------------------------------------------- left: things to add
  function openLeft(which, place, search) {
    if (place !== undefined) by = place;
    left = left === which && search === undefined && place === undefined ? '' : which; L.hidden = !left; W.press('blocks', !!left && left !== 'outline'); W.press('outline', left === 'outline');
    if (left) { find = ''; drawLeft(); if (search !== undefined) $('.p-find', L).focus(); }
  }
  function drawLeft() {
    L.innerHTML = '<div class="p-tabs" role="tablist">' + [['blocks', 'Blocks'], ['patterns', 'Patterns'], ['media', 'Media'], ['outline', 'Outline']].map(function (t) { return '<button role="tab" aria-selected="' + (left === t[0]) + '" data-t="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '<button class="p-x" data-x aria-label="Close">×</button></div>'
      + (left === 'blocks' || left === 'patterns' ? '<input class="p-find" type="search" placeholder="Search" aria-label="Search" value="' + esc(find) + '">' : '') + '<div class="p-in"></div>';
    all('[data-t]', L).forEach(function (b) { b.onclick = function () { left = b.getAttribute('data-t'); find = ''; W.press('blocks', left !== 'outline'); W.press('outline', left === 'outline'); drawLeft(); }; });
    $('[data-x]', L).onclick = function () { openLeft(left); };
    var f = $('.p-find', L); if (f) { f.oninput = function () { find = f.value; fill(); }; f.onkeydown = function (e) { if (e.key === 'Enter') { var b = $('.p-in button', L); if (b) b.click(); } if (e.key === 'Escape') { openLeft(left); W.back(); } }; }
    fill();
  }
  function hit(words) { return !find.trim() || find.toLowerCase().trim().split(/\s+/).every(function (w) { return words.toLowerCase().indexOf(w) > -1; }); }
  function fill() {
    var box = $('.p-in', L); if (!box) return;
    if (left === 'blocks') {
      box.innerHTML = B.groups.map(function (g) {
        var l = g[1].filter(function (b) { return hit(b[1] + ' ' + b[3] + ' ' + g[0]); });
        return l.length ? '<h3>' + g[0] + '</h3><div class="p-grid">' + l.map(function (b) { return '<button draggable="true" data-b="' + b[0] + '">' + B.svg(b[2]) + '<span>' + esc(b[1]) + '</span></button>'; }).join('') + '</div>' : '';
      }).join('') || '<p class="p-none">Nothing called that. Try "photo", "table" or "video".</p>';
      all('[data-b]', box).forEach(function (b) {
        var k = b.getAttribute('data-b'); b.onclick = function () { add(k, by); };
        b.ondragstart = function (e) { dragging = function (at, before) { add(k, at, before); }; e.dataTransfer.setData('text/plain', ''); e.dataTransfer.effectAllowed = 'copy'; }; b.ondragend = drop0;
      });
    } else if (left === 'patterns') {
      box.innerHTML = '<p class="p-note">Ready-made parts. Click one, then write over it.</p>' + (B.patterns.map(function (p, i) { return hit(p[0]) ? '<button class="p-pat" data-p="' + i + '"><span class="p-thumb" aria-hidden="true"><span>' + p[1].map(preview).join('') + '</span></span><b>' + esc(p[0]) + '</b></button>' : ''; }).join('') || '<p class="p-none">No pattern called that.</p>');
      all('[data-p]', box).forEach(function (b) { b.onclick = function () { var at = by, l = clone(B.patterns[+b.getAttribute('data-p')][1]); by = null; at = at && at.isConnected ? at : W.spotBody(); W.many(l, at); }; });
    } else if (left === 'media') {
      box.innerHTML = '<label class="p-up">Upload pictures<input type="file" accept="image/*" multiple></label><p class="p-note">Everything uploaded to zspan. Click a picture to put it in the ' + KIND.toLowerCase() + '.</p><div class="p-lib">Looking…</div>';
      $('input', box).onchange = function () { uploadAll(this.files, function () { library($('.p-lib', L), addPic); }); };
      library($('.p-lib', box), addPic);
    } else outline();
  }
  function addPic(src) { W.place(W.slotNode({ type: 'image', src: src }), W.spotBody()); select('block'); }
  function preview(b) { return b.type === 'paragraph' ? '<p>' + esc(b.text.replace(/\*/g, '')) + '</p>' : b.type === 'subhead' ? '<h2>' + esc(b.text) + '</h2>' : b.type === 'list' ? '<ul>' + b.items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>' : P.draw(b, { edit: true }); }
  function add(k, at, before) {
    var d = FLAT.find(function (b) { return b[0] === k; }), node = d[4] ? W.slotNode(d[4]()) : W.make(k, '<br>');
    at = at && at.isConnected ? at : W.spotBody(); by = null; W.place(node, at, before);
    if (d[4]) { select('block'); } else W.back(node);
    if (matchMedia('(max-width: 1000px)').matches && left) openLeft(left);
  }
  function name(b) { // what a part is called
    if (b.type === 'cells') return ({ columns: 'Columns', grid: 'Grid', row: 'Row', stack: 'Stack', group: 'Group', accordion: 'Accordion', tabs: 'Tabs' })[b.look] || 'Boxes';
    if (b.type === 'gallery') return ({ grid: 'Gallery', tiled: 'Tiled gallery', slideshow: 'Slideshow', story: 'Story', compare: 'Image compare' })[b.look] || 'Gallery';
    return (B.forms[b.type] || ['Part of the page'])[0];
  }
  function outline() {
    var box = $('.p-in', L); if (!box) return;
    var kids = Array.prototype.slice.call(W.body.children), was = box.scrollTop;
    box.innerHTML = '<p class="p-note">Everything in the ' + KIND.toLowerCase() + ', in order. Drag to move it.</p><ol class="p-out">' + kids.map(function (el, i) {
      var part = el.getAttribute('data-part'), b = part && JSON.parse(part), kind = b ? name(b) : { P: 'Text', H2: 'Heading', H3: 'Small heading', UL: 'List', OL: 'Numbered list' }[el.tagName] || 'Quote';
      var t = (b ? b.title || b.caption || b.text || b.label || (b.items && b.items[0] && (b.items[0].title || b.items[0].label)) || '' : el.textContent).trim();
      return !b && !t ? '' : '<li class="p-' + el.tagName.toLowerCase() + (el === W.last ? ' is-on' : '') + '"><button draggable="true" data-i="' + i + '"><b>' + kind + '</b><span>' + esc(String(t).slice(0, 70)) + '</span></button></li>';
    }).join('') + '</ol>';
    box.scrollTop = was;
    all('[data-i]', box).forEach(function (b) {
      var el = kids[+b.getAttribute('data-i')], li = b.parentNode;
      b.onclick = function () { el.scrollIntoView({ block: 'center' }); W.caret(el, 0); outline(); };
      b.ondragstart = function (e) { e.dataTransfer.setData('text/plain', ''); e.dataTransfer.effectAllowed = 'all'; dragging = function (at, before) { if (at !== el) W.move(el, at, before); }; }; b.ondragend = drop0;
      li.ondragover = function (e) { if (!dragging) return; e.preventDefault(); var r = li.getBoundingClientRect(); li.className = li.className.replace(/ ?is-(before|after)/g, '') + (e.clientY < r.top + r.height / 2 ? ' is-before' : ' is-after'); };
      li.ondragleave = function () { li.className = li.className.replace(/ ?is-(before|after)/g, ''); };
      li.ondrop = function (e) { e.preventDefault(); var g = dragging, before = /is-before/.test(li.className); drop0(); if (g) g(el, before); outline(); };
    });
  }

  // Dragging onto the page itself: a line shows where it will land.
  function drop0() { dragging = null; var l = W.doc.getElementById('zs-line'); if (l) l.remove(); }
  function target(e) { var t = e.target.nodeType === 1 ? e.target : e.target.parentElement; while (t && t.parentNode !== W.body) t = t.parentElement; var box = W.body.getBoundingClientRect(); if (!t) { var k = Array.prototype.slice.call(W.body.children); t = k.find(function (x) { return x.getBoundingClientRect().bottom > e.clientY; }) || k[k.length - 1]; } var r = t.getBoundingClientRect(); return { el: t, before: e.clientY < r.top + r.height / 2, y: e.clientY < r.top + r.height / 2 ? r.top : r.bottom, x: box.left, w: box.width }; }
  function over(e) {
    if (!dragging) return false; e.preventDefault(); var t = target(e), l = W.doc.getElementById('zs-line');
    if (!l) { l = W.doc.createElement('div'); l.id = 'zs-line'; W.doc.body.appendChild(l); }
    l.style.cssText = 'position:fixed;z-index:99;height:4px;background:var(--lav);pointer-events:none;left:' + t.x + 'px;width:' + t.w + 'px;top:' + (t.y - 2) + 'px'; return true;
  }
  function dropped(e) { if (!dragging) return false; e.preventDefault(); var g = dragging, t = target(e); drop0(); g(t.el, t.before); return true; }

  // ---------------------------------------------------------------- pictures: upload, the library, a link
  async function library(box, picked) {
    try { if (!lib) lib = await IO.library(); } catch (e) { box.innerHTML = '<p class="p-none">' + esc(e.message) + '</p>'; return; }
    var fresh = Object.keys(W.pics).filter(function (p) { return /^image\//.test((W.pics[p].url || '').slice(5)) && !lib.some(function (x) { return x.path === p; }); }).map(function (p) { return { path: p, url: W.pics[p].url }; }).reverse(), l = fresh.concat(lib);
    if (!box.isConnected) return;
    box.innerHTML = l.length ? l.slice(0, 200).map(function (x, i) { return '<button data-l="' + i + '" title="' + esc(x.path.split('/').pop()) + '"><img src="' + esc(x.url) + '" alt="' + esc(x.path.split('/').pop()) + '" loading="lazy"></button>'; }).join('') : '<p class="p-none">No pictures yet. Upload the first one.</p>';
    all('[data-l]', box).forEach(function (b) { var x = l[+b.getAttribute('data-l')], im = $('img', b); im.onerror = function () { if (x.raw && im.src !== x.raw) im.src = x.raw; }; b.onclick = function () { if (!W.pics[x.path] && x.url !== x.path) W.pics[x.path] = { path: x.path.slice(1), url: x.url, saved: true }; picked(x.path); }; });
  }
  async function uploadAll(files, done, kind) {
    var out = [], bad = ''; files = Array.prototype.slice.call(files || []); if (!files.length) return; W.toast('Getting ' + (files.length > 1 ? files.length + ' files' : 'it') + ' ready…', 60000);
    for (var i = 0; i < files.length; i++) try { out.push(await W.upload(files[i], kind)); } catch (e) { bad = e.message; }
    W.toast(bad ? esc(bad) : 'Added. It goes to the site when you save.', bad ? 8000 : 3000); if (out.length) done(out);
  }
  function choose(kind, many, done) { var i = document.createElement('input'); i.type = 'file'; i.multiple = !!many; i.accept = kind === 'sound' ? 'audio/*' : kind === 'file' ? '' : 'image/*'; i.onchange = function () { uploadAll(i.files, done, kind); }; i.click(); }
  function fromLibrary(done) { var w = W.win('<h2>Media library</h2><div class="p-lib is-big">Looking…</div><div class="w-row"><button class="b" data-close>Cancel</button></div>'); library($('.p-lib', w), function (p) { w.close(); done([p]); }); }
  function fromLink(kind, done) {
    var w = W.win('<h2>Paste a link</h2><p>' + (kind === 'image' ? 'The address of the picture itself. Use one you are allowed to use: it stays on the other site, and disappears here if they remove it. Uploading is safer.' : 'The address of the file itself.') + '</p><label>Link<input data-u placeholder="https://…"></label><p class="w-err" hidden></p><div class="w-row"><button class="b solid" data-ok>Use it</button><button class="b" data-close>Cancel</button></div>');
    var go = function () { var u = $('[data-u]', w).value.trim(); if (!/^(https:\/\/\S+\.\S+|\/(?!\/)\S+)$/.test(u)) { var e = $('.w-err', w); e.hidden = false; e.textContent = 'Paste the full link. It starts with https://'; return; } w.close(); done([u]); };
    $('[data-ok]', w).onclick = go; $('[data-u]', w).onkeydown = function (e) { if (e.key === 'Enter') go(); };
  }
  // The buttons in an empty part on the page (Upload / Media library / Paste a link), and its link box
  function fillPart(node, how, value) {
    var b = JSON.parse(node.getAttribute('data-part')), kind = b.type === 'audio' ? 'sound' : b.type === 'file' ? 'file' : 'image', many = b.type === 'gallery' || b.type === 'audio';
    var put = function (l) { if (many) b.items = (b.items || []).concat(l.map(function (p) { return { src: p }; })); else { b.src = l[0]; if (kind === 'file') { var f = W.pics[l[0]]; b.name = b.name || (f && f.name) || ''; if (f && f.size) b.size = f.size; } } set(node, b); W.changed(true); shown = null; select('block'); };
    if (how === 'up') choose(kind, many, put); if (how === 'lib') fromLibrary(put); if (how === 'url') fromLink(kind, put);
    if (how === 'files') uploadAll(value, put, kind);
    if (how === 'link') { b[b.type === 'embed' ? 'url' : 'id'] = value; var bad = W.fix(b); if (bad) return W.toast(bad, 5000); delete b.hint; set(node, b); W.changed(true); shown = null; select('block'); }
  }
  function set(node, b) { node.setAttribute('data-part', JSON.stringify(b)); node.innerHTML = W.slotHtml(b); }

  // ---------------------------------------------------------------- forms: fields that change an object as you type
  // changed(redraw): called after each change; redraw is true when the form itself has to be drawn again.
  function field(o, f, key) {
    var k = f[0], label = f[1], kind = f[2], more = f[3], v = o[k] == null ? '' : o[k], at = ' data-f="' + key + '"', hint = typeof more === 'string' && kind !== 'text' ? '<small>' + esc(more) + '</small>' : '', ph = typeof more === 'string' && kind === 'text' ? ' placeholder="' + esc(more) + '"' : '';
    if (kind === 'text' || kind === 'url' || kind === 'youtube' || kind === 'vimeo') return '<label>' + label + hint + '<input' + at + ph + ' value="' + esc(v) + '"' + (kind === 'text' ? '' : ' inputmode="url"') + '></label>';
    if (kind === 'area' || kind === 'mono') return '<label>' + label + hint + '<textarea' + at + (kind === 'mono' ? ' class="is-mono" spellcheck="false" wrap="off"' : '') + ' rows="' + Math.min(10, Math.max(3, String(v).split('\n').length + 1)) + '">' + esc(v) + '</textarea></label>';
    if (kind === 'tick') return '<label class="tick"><input type="checkbox"' + at + (v || (v === '' && k === 'head') ? ' checked' : '') + '>' + label + '</label>';
    if (kind === 'pick') return '<div class="p-pick" role="group" aria-label="' + label + '"><span>' + label + '</span><div>' + more.map(function (m, i) { return '<button type="button"' + at + ' data-v="' + m[0] + '" aria-pressed="' + (v === m[0] || (!v && !i)) + '">' + esc(m[1]) + '</button>'; }).join('') + '</div></div>';
    if (kind === 'video') return '<label>' + label + '<select' + at + '><option value="">Pick one</option>' + W.videos.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === v ? ' selected' : '') + '>' + esc(x.title) + '</option>'; }).join('') + '</select></label>';
    if (kind === 'icon') return '<div class="p-pick"><span>' + label + '</span><div class="p-icons">' + P.ICONS.map(function (n) { return '<button type="button"' + at + ' data-v="' + n + '" aria-pressed="' + (n === (v || 'star')) + '" title="' + n + '">' + P.icon(n, 22) + '</button>'; }).join('') + '</div></div>';
    if (kind === 'picture' || kind === 'sound' || kind === 'file') return '<div class="p-file"' + at + '><span>' + label + '</span>' + (v ? kind === 'picture' ? '<img src="' + esc(W.pic(v)) + '" alt="">' : '<b>' + esc(String(v).split('/').pop()) + '</b>' : '') + '<div><button type="button" class="b line" data-h="up">' + (v ? 'Replace' : 'Upload') + '</button>' + (kind === 'picture' ? '<button type="button" class="b" data-h="lib">Library</button>' : '') + '<button type="button" class="b" data-h="url">Link</button>' + (v ? '<button type="button" class="b red" data-h="no">Remove</button>' : '') + '</div></div>';
    if (kind === 'table') return '<div class="p-table"' + at + '><span>' + label + '</span><div><table>' + v.map(function (r, y) { return '<tr>' + r.map(function (c, x) { return '<td><input data-c="' + y + ',' + x + '" value="' + esc(c) + '" aria-label="Row ' + (y + 1) + ', column ' + (x + 1) + '"></td>'; }).join('') + '</tr>'; }).join('') + '</table></div><p><button type="button" class="b line" data-g="r+">+ Row</button><button type="button" class="b line" data-g="c+">+ Column</button><button type="button" class="b" data-g="r-">− Row</button><button type="button" class="b" data-g="c-">− Column</button></p><small>Tip: copy cells from Excel or Google Sheets and paste them into the first box.</small></div>';
    if (kind === 'rows') return '<div class="p-rows"' + at + '><span>' + label + '</span>' + (v || []).map(function (r, i) { return '<details' + (folds[key + i] === false || (folds[key + i] === undefined && i > 1) ? '' : ' open') + ' data-r="' + i + '"><summary>' + (r.src && more.fields[0][2] === 'picture' ? '<img src="' + esc(W.pic(r.src)) + '" alt="">' : '') + '<b>' + esc(String(r.title || r.label || r.caption || r.text || more.name + ' ' + (i + 1)).slice(0, 34)) + '</b><button type="button" data-m="up" aria-label="Move up">↑</button><button type="button" data-m="down" aria-label="Move down">↓</button><button type="button" data-m="x" aria-label="Remove">×</button></summary>' + more.fields.map(function (x) { return field(r, x, key + '.' + i + '.' + x[0]); }).join('') + '</details>'; }).join('') + '<button type="button" class="b line" data-m="add">+ Add a ' + more.name + '</button></div>';
    return '';
  }
  function form(host, o, fields, changed) {
    var redraw = function () { host.innerHTML = fields.map(function (f) { return field(o, f, f[0]); }).join(''); };
    var reach = function (path) { var p = path.split('.'), x = o, f = fields.find(function (y) { return y[0] === p[0]; }); while (p.length > 2) { x = x[p[0]][+p[1]]; f = f[3].fields.find(function (y) { return y[0] === p[2]; }); p = p.slice(2); } return { o: x, k: p[0], f: f }; };
    var val = function (r, v) { if (v === '' || v === undefined) { if (r.k in r.o) r.o[r.k] = ''; } else r.o[r.k] = v; };
    redraw();
    host.oninput = function (e) {
      var c = e.target.getAttribute('data-c'), h = e.target.closest('[data-f]'); if (!h) return; var r = reach(h.getAttribute('data-f'));
      if (c) { c = c.split(','); r.o[r.k][+c[0]][+c[1]] = e.target.value; } else if (e.target.type === 'checkbox') r.o[r.k] = e.target.checked; else val(r, e.target.value);
      var d = e.target.closest('[data-r]'); if (d) { var x = r.o; $('summary b', d).textContent = String(x.title || x.label || x.caption || x.text || '').slice(0, 34) || '…'; }
      changed(false, r.k);
    };
    host.onchange = function (e) { if (e.target.getAttribute('data-f')) changed(false, reach(e.target.getAttribute('data-f')).k, true); };
    host.addEventListener('toggle', function (e) { var d = e.target; if (d.matches && d.matches('[data-r]')) folds[d.parentNode.getAttribute('data-f') + d.getAttribute('data-r')] = d.open; }, true);
    host.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return; var h = b.closest('[data-f]'); if (!h) return; var r = reach(h.getAttribute('data-f'));
      if (b.hasAttribute('data-v')) { r.o[r.k] = b.getAttribute('data-v'); all('button', b.parentNode).forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); return changed(false, r.k, true); }
      var how = b.getAttribute('data-h'), kind = r.f[2] === 'picture' ? 'image' : r.f[2];
      if (how) { var put = function (l) { r.o[r.k] = l[0]; if (kind === 'file') { var f = W.pics[l[0]]; if (f) { r.o.size = f.size || ''; r.o.name = r.o.name || f.name; } } redraw(); changed(false, r.k, true); }; if (how === 'up') choose(kind, false, put); if (how === 'lib') fromLibrary(put); if (how === 'url') fromLink(kind, put); if (how === 'no') { r.o[r.k] = ''; redraw(); changed(false, r.k, true); } return; }
      var g = b.getAttribute('data-g'), t = r.o[r.k];
      if (g) { if (g === 'r+') t.push(t[0].map(function () { return ''; })); if (g === 'c+') t.forEach(function (x) { x.push(''); }); if (g === 'r-' && t.length > 1) t.pop(); if (g === 'c-' && t[0].length > 1) t.forEach(function (x) { x.pop(); }); redraw(); return changed(false, r.k, true); }
      var m = b.getAttribute('data-m'); if (!m) return; e.preventDefault();
      var more = r.f[3]; r.o[r.k] = r.o[r.k] || []; t = r.o[r.k];
      if (m === 'add') {
        if (more.many) return choose(more.many === 'sound' ? 'sound' : 'image', true, function (l) { l.forEach(function (p) { t.push({ src: p }); }); redraw(); changed(false, r.k, true); });
        t.push({}); folds[h.getAttribute('data-f') + (t.length - 1)] = true; redraw(); var last = all('[data-r]', host).pop(); if (last && $('input', last)) $('input', last).focus();
      } else { var i = +b.closest('[data-r]').getAttribute('data-r'), it = t.splice(i, 1)[0]; if (m === 'up') t.splice(Math.max(0, i - 1), 0, it); if (m === 'down') t.splice(i + 1, 0, it); redraw(); }
      changed(false, r.k, true);
    };
    host.onpaste = function (e) { // a copied spreadsheet lands in the cells
      var c = e.target.getAttribute && e.target.getAttribute('data-c'), text = e.clipboardData.getData('text/plain'); if (!c || !/\t|\n./.test(text)) return; e.preventDefault();
      var r = reach(e.target.closest('.p-table').getAttribute('data-f')), t = r.o[r.k], p = c.split(',').map(Number), rows = text.replace(/\r?\n$/, '').split(/\r?\n/).slice(0, 200).map(function (l) { return l.split('\t').slice(0, 20); });
      var w = Math.max(t[0].length, p[1] + Math.max.apply(null, rows.map(function (l) { return l.length; }))), n = Math.max(t.length, p[0] + rows.length);
      while (t.length < n) t.push([]); t.forEach(function (x) { while (x.length < w) x.push(''); }); rows.forEach(function (l, y) { l.forEach(function (v, x) { t[p[0] + y][p[1] + x] = v.trim(); }); }); redraw(); changed(false, r.k, true);
    };
  }

  // ---------------------------------------------------------------- right: the part you picked
  function select(which) { if (which) tab = which; if (R.hidden) { R.hidden = false; W.press('settings', true); } shown = null; drawRight(); }
  function openRight(which) { if (!R.hidden && (!which || which === tab)) { R.hidden = true; W.press('settings', false); return; } tab = which || tab; shown = null; R.hidden = false; W.press('settings', true); drawRight(); }
  function drawRight(quiet) { // quiet: the cursor moved; only draw again when it is another part
    if (left === 'outline') outline();
    if (R.hidden) return;
    var el = W.spotBody();
    if (quiet && (tab === 'story' || shown === el)) return;
    if (quiet && R.contains(document.activeElement) && document.activeElement !== document.body) return;
    shown = el; var was = R.scrollTop;
    R.innerHTML = '<div class="p-tabs" role="tablist"><button role="tab" data-t="story" aria-selected="' + (tab === 'story') + '">' + KIND + '</button><button role="tab" data-t="block" aria-selected="' + (tab === 'block') + '">Block</button><button class="p-x" data-x aria-label="Close">×</button></div><div class="p-in"></div>';
    all('[data-t]', R).forEach(function (b) { b.onclick = function () { tab = b.getAttribute('data-t'); shown = null; drawRight(); }; });
    $('[data-x]', R).onclick = function () { openRight(tab); };
    var box = $('.p-in', R);
    if (tab === 'block') block(box, el); else story(box);
    R.scrollTop = was;
  }
  function block(box, el) {
    if (!el) { box.innerHTML = '<p class="p-note">Click any part of the ' + KIND.toLowerCase() + ' to change it here.</p>'; return; }
    var part = el.getAttribute('data-part'), foot = '<div class="p-foot"><button class="b line" data-d="copy">Duplicate</button><button class="b red" data-d="x">Remove</button></div>';
    if (!part) {
      box.innerHTML = '<h2>' + ({ P: 'Paragraph', H2: 'Heading', H3: 'Small heading', UL: 'List', OL: 'Numbered list' }[el.tagName] || 'Quote') + '</h2><p class="p-note">Write on the page. Bold, italic, links and the kind of text are in the bar above it.</p><div class="p-pick"><span>Text size</span><div>' + [['s', 'Small'], ['', 'Normal'], ['l', 'Large'], ['xl', 'Bigger'], ['xxl', 'Biggest']].map(function (s) { return '<button data-s="' + s[0] + '" aria-pressed="' + ((el.getAttribute('data-size') || '') === s[0]) + '">' + s[1] + '</button>'; }).join('') + '</div></div>' + foot;
      all('[data-s]', box).forEach(function (b) { b.onclick = function () { W.size(el, b.getAttribute('data-s')); shown = null; drawRight(); }; });
    } else {
      var b = JSON.parse(part), f = B.forms[b.type] || ['Part of the page', []], fields = f[1];
      if (W.lang === 'es' && b.type === 'image') fields = fields.filter(function (x) { return x[0] !== 'src' && x[0] !== 'credit'; });
      box.innerHTML = '<h2>' + name(b) + '</h2><div class="p-form"></div><p class="w-err" hidden></p>' + foot;
      var host = $('.p-form', box); if (!fields.length) host.innerHTML = '<p class="p-note">' + (b.type === 'pagebreak' ? 'Everything after this goes on the next page of the story.' : 'Nothing to change here.') + '</p>';
      else form(host, b, fields, function (redraw, k, done) {
        if (!el.isConnected) return; var c = clone(b), bad = k === 'id' || k === 'url' ? W.fix(c) : '', e = $('.w-err', box); e.hidden = !bad || !done; e.textContent = bad || ''; if (!bad && (k === 'id' || k === 'url')) b[k] = c[k];
        delete b.hint; set(el, b); $('h2', box).textContent = name(b); W.changed(!!done);
      });
    }
    $('[data-d=copy]', box).onclick = function () { var n = W.doc.importNode(el, true); n.classList.remove('is-on'); W.place(n, el); };
    $('[data-d=x]', box).onclick = function () { W.remove(el); };
  }

  // ---------------------------------------------------------------- right: the whole story
  function sect(id, title, html, open) { var o = folds['s-' + id]; return '<details class="p-sect" data-sect="' + id + '"' + ((o === undefined ? open : o) ? ' open' : '') + '><summary>' + title + '</summary><div>' + html + '</div></details>'; }
  var stamp = function (t) { return new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var localTime = function (t) { var d = new Date(t); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  function mini(t) { // a small drawing of a template
    var b = (t.body || []).slice(0, 9).map(function (x) { var k = x.type || 'paragraph'; return '<i class="m-' + (k === 'subhead' ? 'h' : k === 'image' || k === 'gallery' || k === 'cover' ? 'pic' : k === 'cells' ? 'box' : k === 'quote' || k === 'pullquote' ? 'q' : 'p') + '"></i>'; }).join('') || '<i class="m-p"></i><i class="m-p"></i><i class="m-p"></i>';
    return '<span class="p-mini is-' + (t.layout || 'standard') + '" aria-hidden="true"><i class="m-t"></i><i class="m-lead"></i>' + b + '</span>';
  }
  function story(box) {
    var en = W.file.en, d = W.collect(), s = W.status(), es = W.lang === 'es', html = '';
    if (!W.PAGE && !W.TEMPLATE) {
      var r = en.review || {}, mine = W.mine(), future = en.published && new Date(en.published) > new Date();
      var say = { 'new': 'New story, not saved yet', draft: 'Draft. Not on the site.', changes: 'Changes asked for', waiting: 'Waiting for approval', approved: 'Approved', scheduled: 'Scheduled', live: 'On the site' }[s];
      var line = s === 'waiting' ? 'Sent by ' + esc(r.by) + ', ' + stamp(r.at) + (mine ? '. Someone else has to approve it.' : '. Read it, then decide.') : s === 'changes' ? esc(r.okBy) + ' sent it back. See the notes below.' : s === 'scheduled' ? 'Goes out ' + stamp(en.published) + (r.okBy ? '. Approved by ' + esc(r.okBy) : '') : s === 'live' && r.okBy ? 'Approved by ' + esc(r.okBy) + ', ' + stamp(r.okAt) : s === 'draft' && W.site.needsApproval ? 'A second person approves every story.' : '';
      var when = s === 'live' ? '<p class="p-line"><span>Published</span><b>' + stamp(en.published) + '</b></p>' : '<div class="p-pick"><span>When it goes out</span><div><button data-when="now" aria-pressed="' + !future + '">' + (W.site.needsApproval || r.state === 'waiting' ? 'When approved' : 'Right away') + '</button><button data-when="at" aria-pressed="' + !!future + '">At a set time</button></div></div><label class="p-at"' + (future ? '' : ' hidden') + '>Date and time <small>(' + esc(Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ')) + ')</small><input type="datetime-local" data-at value="' + (future ? localTime(en.published) : '') + '"></label>';
      var btn = [];
      if (s === 'waiting') { if (mine) btn.push(['withdraw', 'Take it back', 'line']); else btn.push(['approve', future ? 'Approve and schedule' : 'Approve and publish', 'solid'], ['changes', 'Ask for changes', 'line']); }
      else if (s === 'draft' || s === 'new' || s === 'changes') { if (!W.site.needsApproval) btn.push(['go', future ? 'Schedule' : 'Publish now', 'solid']); btn.push(['send', 'Send for approval', W.site.needsApproval ? 'solid' : 'line']); }
      else if (s === 'scheduled') btn.push(['resched', 'Save the new time', 'solid'], ['hold', 'Take it off the schedule', 'line']);
      else if (s === 'live') btn.push(['hold', 'Take it off the site', 'line']);
      var notes = (r.notes || []).map(function (n) { return '<li><b>' + esc(n.by) + '</b> <small>' + stamp(n.at) + '</small><p>' + esc(n.text) + '</p></li>'; }).join('');
      html += sect('status', 'Status', '<p class="p-status is-' + s + '"><b>' + say + '</b>' + (line ? '<span>' + line + '</span>' : '') + '</p>' + when + '<div class="p-btns">' + btn.map(function (b) { return '<button class="b ' + b[2] + '" data-go="' + b[0] + '">' + b[1] + '</button>'; }).join('') + '</div>'
        + '<div class="p-notes"><span>Notes for each other <small>(readers never see them)</small></span>' + (notes ? '<ul>' + notes + '</ul>' : '') + '<textarea data-note rows="2" placeholder="Like: check the second quote" aria-label="A note"></textarea><button class="b line" data-addnote>Add note</button></div>', true);
      html += sect('about', 'Story', (W.fresh ? '<label>Web address <small>(empty: made from the headline)</small><input data-e="address" value="' + esc(en.address) + '" placeholder="like: rent-vote-explained"></label>' : '<p class="p-line"><span>Address</span><b>/story/' + esc(W.name) + '/</b></p>')
        + '<label>Author<input data-k="author" list="p-people" value="' + esc(d.author) + '"><datalist id="p-people">' + W.people.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist></label><label>Summary <small>(under the headline)</small><textarea data-k="dek" rows="3">' + esc(d.dek) + '</textarea></label><p><a href="#" data-boxes>Sources, live coverage, corrections and the rest</a></p>', true);
    }
    if (W.TEMPLATE) html += sect('about', 'Template', '<p class="p-note">Stories started from this template open with what is on this page. Write short prompts, like "What happened, in two sentences."</p>', true);
    if (W.PAGE) html += sect('about', 'Page', '<div class="p-form" data-page></div>', true);
    if (!W.PAGE) {
      html += sect('pic', 'Main picture', '<div class="p-form" data-pic></div>', !!en.image);
      html += sect('tpl', W.TEMPLATE ? 'Layout' : 'Template', '<div class="p-pick p-lay"><span>Layout</span><div>' + [['', 'Standard'], ['wide', 'Big picture'], ['focus', 'Focus']].map(function (l) { return '<button data-lay="' + l[0] + '" aria-pressed="' + ((en.layout || '') === l[0]) + '">' + mini({ layout: l[0] }) + l[1] + '</button>'; }).join('') + '</div></div>' + (W.TEMPLATE ? '' : '<div class="p-tpl" data-tpls><p class="p-note">Looking…</p></div>'), true);
      if (!W.TEMPLATE) {
        var topics = W.topics(), on = (en.tags || []).map(String);
        html += sect('cat', 'Categories', '<div class="p-pick"><span>Section</span><div>' + (W.site.sections || []).map(function (x) { return '<button data-sec="' + esc(x.id) + '" aria-pressed="' + (x.id === en.section) + '">' + esc(x.name) + '</button>'; }).join('') + '</div></div><div class="p-pick"><span>Topics</span><div>' + topics.map(function (x) { return '<button data-top="' + esc(x[0]) + '" aria-pressed="' + (on.indexOf(x[0]) > -1) + '">' + esc(x[1]) + '</button>'; }).join('') + '</div></div><label>Another topic<input data-newtop placeholder="Type it, press Enter"></label>', true);
      }
    }
    if (!W.TEMPLATE) html += sect('seo', 'Search engines and sharing', '<label>Title for Google <small data-n="t"></small><input data-seo="seoTitle" value="' + esc(d.seoTitle) + '" placeholder="' + esc(d.title) + '"></label><label>Description <small data-n="d"></small><textarea rows="3" data-seo="' + (W.PAGE ? 'description' : 'seoDescription') + '" placeholder="' + esc(W.PAGE ? d.intro : d.dek) + '">' + esc(W.PAGE ? d.description : d.seoDescription) + '</textarea></label><button class="b line" data-prev>View previews</button>', false);
    box.innerHTML = html;
    box.addEventListener('toggle', function (e) { var x = e.target.getAttribute && e.target.getAttribute('data-sect'); if (x) folds['s-' + x] = e.target.open; }, true);

    var both = function (k, v) { W.setEn(k, v); };
    all('[data-go]', box).forEach(function (b) { b.onclick = function () { var k = b.getAttribute('data-go'), n = $('[data-note]', box); if (n.value.trim()) W.note(n.value.trim()); else if (k === 'changes') { n.focus(); return W.toast('Write what should change in the note first.', 4000); } var a = $('[data-at]', box); if (a && !$('.p-at', box).hidden && !time()) return; W.go(k === 'resched' ? 'go' : k); }; });
    var time = function () { var a = $('[data-at]', box), t = new Date(a.value); if (!a.value || isNaN(t)) { W.toast('Pick the date and time first.', 4000); a.focus(); return false; } if (t <= new Date()) { W.toast('That time has already passed. Pick a later one.', 4000); a.focus(); return false; } both('published', t.toISOString().replace(/\.\d{3}Z$/, 'Z')); return true; };
    all('[data-when]', box).forEach(function (b) { b.onclick = function () { var at = b.getAttribute('data-when') === 'at'; if (at) { all('[data-when]', box).forEach(function (x) { x.setAttribute('aria-pressed', x === b); }); $('.p-at', box).hidden = false; var a = $('[data-at]', box); if (!a.value) { var t = new Date(Date.now() + 864e5); t.setHours(9, 0, 0, 0); a.value = localTime(t); } time(); a.focus(); } else both('published', new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')); W.state(); shown = null; drawRight(); }; });
    var a = $('[data-at]', box); if (a) a.onchange = function () { if (time()) { W.state(); shown = null; drawRight(); } };
    if ($('[data-addnote]', box)) $('[data-addnote]', box).onclick = function () { var n = $('[data-note]', box); if (!n.value.trim()) return n.focus(); W.note(n.value.trim()); W.go('note'); };
    all('[data-k]', box).forEach(function (i) { i.oninput = function () { W.setText(i.getAttribute('data-k'), i.value); }; });
    all('[data-e]', box).forEach(function (i) { i.oninput = function () { var v = i.value.trim(); if (v) W.file.en[i.getAttribute('data-e')] = v; else delete W.file.en[i.getAttribute('data-e')]; }; });
    if ($('[data-boxes]', box)) $('[data-boxes]', box).onclick = function (e) { e.preventDefault(); W.boxes(); };
    all('[data-lay]', box).forEach(function (b) { b.onclick = function () { both('layout', b.getAttribute('data-lay')); W.redraw(); shown = null; drawRight(); }; });
    all('[data-sec]', box).forEach(function (b) { b.onclick = function () { both('section', b.getAttribute('data-sec')); W.redraw(); shown = null; drawRight(); }; });
    var tag = function (t) { var l = (W.file.en.tags || []).map(String), i = l.indexOf(t); if (i > -1) l.splice(i, 1); else l.push(t); both('tags', l); shown = null; drawRight(); };
    all('[data-top]', box).forEach(function (b) { b.onclick = function () { tag(b.getAttribute('data-top')); }; });
    if ($('[data-newtop]', box)) $('[data-newtop]', box).onkeydown = function (e) { var t = IO.slug(this.value); if (e.key === 'Enter' && t && (W.file.en.tags || []).indexOf(t) < 0) tag(t); };
    var ph = $('[data-pic]', box);
    if (ph) { var o = { image: en.image || '', imageAlt: d.imageAlt || '', imageCaption: d.imageCaption || '', imageCredit: en.imageCredit || '' }, pf = [['image', 'Picture', 'picture'], ['imageAlt', 'What it shows', 'text', "For people who can't see it"], ['imageCaption', 'Caption', 'text'], ['imageCredit', 'Credit', 'text', 'Who took it']]; form(ph, o, es ? pf.slice(1, 3) : pf, function (x, k, done) { if (k === 'image' || k === 'imageCredit') both(k, o[k]); else W.set(k, o[k]); if (done) W.redraw(); }); ph.ondragover = function (e) { e.preventDefault(); }; ph.ondrop = function (e) { e.preventDefault(); if (!es) uploadAll([].slice.call(e.dataTransfer.files, 0, 1), function (l) { both('image', l[0]); W.redraw(); shown = null; drawRight(); }); }; }
    var pg = $('[data-page]', box);
    if (pg) {
      var own = W.name === 'about' || W.name === 'privacy', po = { address: en.address || '', look: en.look || 'lavender', menu: !!en.menu, footer: !!en.footer, note: !!d.note, draft: !!en.draft };
      form(pg, po, [W.fresh ? ['address', 'Web address', 'text', 'Empty: made from the title'] : null, ['look', 'Look', 'pick', [['lavender', 'Lavender block on top'], ['plain', 'Plain, white']]], own ? null : ['menu', 'Link to it in the menu', 'tick'], own ? null : ['footer', 'Link to it at the bottom of every page', 'tick'], ['note', 'Show a Draft note to readers at the top', 'tick'], W.fresh || own ? null : ['draft', 'Keep it off the site', 'tick']].filter(Boolean), function (x, k, done) {
        if (k === 'note') { W.set('note', po.note ? 'This page is still being written.' : ''); W.redraw(); } else if (k === 'address') { if (po.address) en.address = po.address; else delete en.address; } else { both(k, po[k] || ''); if (k === 'look') W.redraw(); W.state(); }
      });
    }
    var count = function () { var t = $('[data-seo=seoTitle]', box); if (!t) return; var x = all('[data-seo]', box)[1], n = (t.value || t.placeholder).length, m = (x.value || x.placeholder).length; $('[data-n=t]', box).textContent = n + ' of 60 letters' + (n > 60 ? ': the end is cut off' : ''); $('[data-n=d]', box).textContent = m + ' of 155 letters' + (m > 155 ? ': the end is cut off' : ''); };
    all('[data-seo]', box).forEach(function (i) { i.oninput = function () { W.set(i.getAttribute('data-seo'), i.value.trim()); count(); }; }); count();
    if ($('[data-prev]', box)) $('[data-prev]', box).onclick = previews;
    if ($('[data-tpls]', box)) templates($('[data-tpls]', box));
  }
  function previews() {
    var d = W.collect(), t = d.seoTitle || d.title || 'Headline', x = (W.PAGE ? d.description || d.intro : d.seoDescription || d.dek) || '', host = String(W.site.url || 'https://zspan').replace(/^https?:\/\//, '').replace(/\/$/, ''), im = W.file.en.image;
    var cut = function (s, n) { s = String(s).replace(/[*_]/g, ''); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s; };
    W.win('<h2>Previews</h2><p>Roughly how it looks. Google and the apps choose the last details themselves.</p><h3>Google</h3><div class="p-goog"><small>' + esc(host) + ' › ' + (W.PAGE ? '' : 'story › ') + esc(W.name || 'new') + '</small><b>' + esc(cut(t + ' | zspan', 62)) + '</b><span>' + esc(cut(x, 155)) + '</span></div><h3>Shared on X, Instagram or in a message</h3><div class="p-share">' + (im ? '<img src="' + esc(W.pic(im)) + '" alt="">' : '<div>zspan.</div>') + '<small>' + esc(host) + '</small><b>' + esc(cut(t, 90)) + '</b><span>' + esc(cut(x, 110)) + '</span></div><div class="w-row"><button class="b solid" data-close>Done</button></div>');
  }

  // ---------------------------------------------------------------- templates
  var tpls = null;
  async function loadTpls() { if (!tpls) tpls = (await Promise.all((await IO.names('content/templates')).map(function (n) { return IO.readJson('content/templates/' + n + '.json').then(function (f) { return f && Object.assign({ id: n }, f.data); }, function () { return null; }); }))).filter(Boolean).sort(function (a, b) { return (a.order || 99) - (b.order || 99); }); return tpls; }
  async function templates(box) {
    var l; try { l = await loadTpls(); } catch (e) { box.innerHTML = '<p class="p-none">' + esc(e.message) + '</p>'; return; }
    if (!box.isConnected) return; var cur = l.find(function (t) { return t.id === W.file.en.template; });
    box.innerHTML = '<label>Start from<select data-tpl><option value="">Blank</option>' + l.map(function (t) { return '<option value="' + esc(t.id) + '"' + (t === cur ? ' selected' : '') + '>' + esc(t.title) + '</option>'; }).join('') + '</select></label><div class="p-tplrow">' + (cur ? '<button class="b line" data-edit>Edit</button>' : '') + '<button class="b line" data-new>Create new</button><button class="b" data-from>Make one from this story</button></div>';
    $('select', box).onchange = function () { var id = this.value; useTpl(l.find(function (t) { return t.id === id; }) || null); };
    if (cur) $('[data-edit]', box).onclick = function () { W.leave('/admin/write/?template=' + encodeURIComponent(cur.id)); };
    $('[data-new]', box).onclick = function () { W.leave('/admin/write/?template=&new=1'); };
    $('[data-from]', box).onclick = function () {
      var w = W.win('<h2>New template</h2><p>It keeps the layout and the parts of this story, words included. Edit it afterwards to turn the words into prompts.</p><label>Name<input data-u placeholder="Like: Council meeting"></label><div class="w-row"><button class="b solid" data-ok>Make it</button><button class="b" data-close>Cancel</button></div>');
      $('[data-ok]', w).onclick = async function () { var n = $('[data-u]', w).value.trim(), d = W.collect(); if (!n) return $('[data-u]', w).focus(); w.close(); var o = { title: n }; ['dek', 'keyPoints', 'unknowns', 'body'].forEach(function (k) { if (d[k] && d[k].length) o[k] = d[k]; }); if (W.file.en.layout) o.layout = W.file.en.layout; var id = IO.slug(n) + '-' + Date.now().toString(36).slice(-4); try { await IO.save([{ path: 'content/templates/' + id + '.json', text: JSON.stringify(o, null, 2) + '\n', sha: null }], 'New template: ' + n); tpls = null; W.toast('Template saved.'); templates(box); } catch (e) { W.sorry(e.message); } };
    };
  }
  function useTpl(t) {
    var d = W.collect(), empty = !d.body.some(function (b) { return b.text || b.items || b.src; }) && !(d.keyPoints || []).length;
    var apply = function (text) { W.setEn('template', t ? t.id : ''); W.setEn('layout', t && t.layout || ''); var n = W.collect(); if (text) { ['dek', 'keyPoints', 'unknowns', 'body'].forEach(function (k) { if (t && t[k] && (k !== 'dek' || !n.dek)) n[k] = clone(t[k]); }); if (!t) n.body = []; } W.redraw(n); shown = null; drawRight(); };
    if (empty) return apply(true); if (!t) return apply(false);
    var w = W.win('<h2>Use "' + esc(t.title) + '"?</h2><p>This story already has text.</p><div class="w-row"><button class="b solid" data-lay>Only the layout</button><button class="b line" data-all>Replace the text too</button><button class="b" data-close>Cancel</button></div>');
    $('[data-lay]', w).onclick = function () { w.close(); apply(false); }; $('[data-all]', w).onclick = function () { w.close(); apply(true); };
  }
  async function start() { // a new story: what to start from
    var l; try { l = await loadTpls(); } catch (e) { return; } if (!l.length || $('.w-back')) return;
    var w = W.win('<h2>Start with</h2><div class="p-start"><button data-i="">' + mini({}) + '<b>Blank</b><span>Just start writing</span></button>' + l.map(function (t, i) { return '<button data-i="' + i + '">' + mini(t) + '<b>' + esc(t.title) + '</b><span>' + esc(t.about || '') + '</span></button>'; }).join('') + '</div>');
    all('[data-i]', w).forEach(function (b) { b.onclick = function () { w.close(); var i = b.getAttribute('data-i'); if (i) useTpl(l[+i]); W.first(); }; });
  }

  return { left: openLeft, right: openRight, select: select, moved: function () { drawRight(true); }, refresh: function () { shown = null; drawRight(); }, over: over, dropped: dropped, fill: fillPart, start: start, dragging: function () { return !!dragging; } };
};
