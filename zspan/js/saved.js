// Saved stories: the Save buttons on stories and cards, the small menu that puts a story in the reader's own groups,
// and the Saved page (/saved/). Everything stays in this browser (localStorage 'zspan-saved'); nothing is sent anywhere.
//   { stories: { id: { id, title, section, image, author, published, updated, url, lang, site, at } }, groups: [{ id, name, ids }] }
(function () {
  var KEY = 'zspan-saved', bound = false, pop = null, undo = null, blocked = false, style = 'apa';
  function t(s, v) { return window.zspan && window.zspan.t ? window.zspan.t(s, v) : String(s).replace(/\{(\w+)\}/g, function (m, k) { return v && v[k] != null ? v[k] : m; }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function read() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(KEY)); } catch (e) { d = null; }
    d = d && typeof d === 'object' ? d : {};
    return { stories: d.stories && typeof d.stories === 'object' && !Array.isArray(d.stories) ? d.stories : {}, groups: (Array.isArray(d.groups) ? d.groups : []).filter(function (g) { return g && g.id && Array.isArray(g.ids); }) };
  }
  function write(d) {
    try { localStorage.setItem(KEY, JSON.stringify(d)); blocked = false; } catch (e) { blocked = true; }
    paint();
    return !blocked;
  }
  function group(d, id) { return d.groups.filter(function (g) { return g.id === id; })[0]; }
  function addGroup(d, name) { // returns the group, a new one or the one that already has the name
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return null;
    var was = d.groups.filter(function (g) { return g.name.toLowerCase() === name.toLowerCase(); })[0];
    if (was) return was;
    var g = { id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name, ids: [] };
    d.groups.push(g);
    return g;
  }
  function drop(d, id) { delete d.stories[id]; d.groups.forEach(function (g) { g.ids = g.ids.filter(function (x) { return x !== id; }); }); }
  function storyOf(btn) { try { return JSON.parse(btn.getAttribute('data-save')); } catch (e) { return null; } }

  // Every Save button shows whether its story is saved.
  function paint() {
    var d = read();
    document.querySelectorAll('[data-save]').forEach(function (b) {
      var s = storyOf(b), on = !!(s && d.stories[s.id]), label = b.querySelector('[data-save-label]');
      b.setAttribute('aria-pressed', String(on));
      if (label) label.textContent = on ? t('Saved') : t('Save');
    });
    page();
  }

  // ---- The menu under a Save (or Groups) button
  function close(back) {
    if (!pop) return;
    var from = pop.from; pop.el.remove(); pop = null;
    from.removeAttribute('aria-expanded');
    if (back) { var again = from.isConnected ? from : document.querySelector('[data-groups="' + from.getAttribute('data-groups') + '"]'); if (again) again.focus(); }
  }
  function place() {
    var r = pop.from.getBoundingClientRect(), w = pop.el.offsetWidth, h = pop.el.offsetHeight, room = document.documentElement.clientWidth;
    pop.el.style.left = Math.max(12, Math.min(r.left, room - w - 12)) + window.scrollX + 'px';
    var up = r.bottom + 6 + h > window.innerHeight && r.top - h - 6 > 70;
    pop.el.style.top = (up ? r.top - h - 6 : r.bottom + 6) + window.scrollY + 'px';
  }
  function open(from, id) {
    close();
    var el = document.createElement('div');
    el.className = 'sav-pop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', t('Your groups'));
    document.body.appendChild(el);
    pop = { el: el, from: from, id: id };
    from.setAttribute('aria-expanded', 'true');
    fill();
    el.querySelector('input').focus({ preventScroll: true });
  }
  function fill() {
    var d = read(), id = pop.id;
    pop.el.innerHTML = '<p class="sav-pop-h" role="status">' + esc(blocked ? t('This browser is not letting us save. Private windows and strict settings can block it.') : t('Saved in this browser')) + '</p>'
      + (blocked ? '' : (d.groups.length ? '<ul class="sav-pop-list" aria-label="' + esc(t('Your groups')) + '">' + d.groups.map(function (g) { return '<li><label><input type="checkbox" data-in="' + esc(g.id) + '"' + (g.ids.indexOf(id) > -1 ? ' checked' : '') + '><span>' + esc(g.name) + '</span></label></li>'; }).join('') + '</ul>' : ''))
      + '<form class="sav-new"' + (blocked ? ' hidden' : '') + '><label for="sav-new-name">' + esc(t('New group')) + '</label><div><input id="sav-new-name" type="text" maxlength="60" autocomplete="off" placeholder="' + esc(t('Like: History paper')) + '"><button type="submit" class="btn">' + esc(t('Add')) + '</button></div></form>'
      + '<div class="sav-pop-end"><a href="' + esc((window.zspan && window.zspan.href || String)('/saved/')) + '">' + esc(t('See all saved')) + '</a><button type="button" data-unsave>' + esc(blocked ? t('Close') : t('Remove from saved')) + '</button></div>';
    place();
  }

  // ---- The Saved page
  function current(d) { var id = decodeURIComponent(location.hash.slice(1)); return group(d, id) || null; }
  function listed(d, g) {
    var all = g ? g.ids.map(function (id) { return d.stories[id]; }).filter(Boolean) : Object.keys(d.stories).map(function (id) { return d.stories[id]; });
    return all.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  }
  // The story as a citation needs it: the full address, on the site the reader is on when the settings still hold a stand-in.
  function full(s) {
    var box = document.querySelector('[data-saved-page]');
    return { title: s.title, author: s.author, published: s.published, updated: s.updated, lang: s.lang, site: s.site || (window.zspan ? window.zspan.brand : 'zspan'), url: window.zspanCite.address((box && box.getAttribute('data-site-url') || '') + s.url) };
  }
  function page() {
    var box = document.querySelector('[data-saved-page]');
    if (!box || !window.zspanCite) return;
    var d = read(), g = current(d), items = listed(d, g), held = document.activeElement && box.contains(document.activeElement) ? document.activeElement.getAttribute('data-k') : '';
    var tab = function (id, name, n) { return '<a class="sav-tab" href="#' + esc(id) + '" data-k="tab-' + esc(id) + '"' + ((g ? g.id : 'all') === id ? ' aria-current="page"' : '') + '>' + esc(name) + ' <span>' + n + '</span></a>'; };
    var day = function (iso) { var x = new Date(iso); return iso && !isNaN(x) ? x.toLocaleDateString(window.zspan ? window.zspan.locale : 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : ''; };
    box.innerHTML = (blocked ? '<p class="pg-draft" role="alert">' + esc(t('This browser is not letting us save. Private windows and strict settings can block it.')) + '</p>' : '')
      + '<nav class="sav-tabs" aria-label="' + esc(t('Groups')) + '">' + tab('all', t('All saved'), Object.keys(d.stories).length) + d.groups.map(function (x) { return tab(x.id, x.name, x.ids.filter(function (i) { return d.stories[i]; }).length); }).join('') + '<button type="button" class="sav-tab sav-tab-new" data-act="new" data-k="new">+ ' + esc(t('New group')) + '</button></nav>'
      + '<form class="sav-name" data-name hidden><label for="sav-name-in">' + esc(t('Name of the group')) + '</label><div><input id="sav-name-in" type="text" maxlength="60" autocomplete="off"><button class="btn" type="submit">' + esc(t('Save')) + '</button><button class="btn btn-ghost" type="button" data-act="noname">' + esc(t('Close')) + '</button></div></form>'
      + '<p class="sav-note" role="status" data-note>' + (undo ? esc(undo.words) + ' <button type="button" data-act="undo" data-k="undo">' + esc(t('Undo')) + '</button>' : '') + '</p>'
      + (g || items.length ? '<div class="sav-bar">' + (g ? '<h2>' + esc(g.name) + '</h2>' : '')
        + (items.length ? '<span class="sav-bar-cite"><label class="sav-style"><span>' + esc(t('Citation style')) + '</span><select data-style data-k="style">' + window.zspanCite.STYLES.map(function (x) { return '<option value="' + x[0] + '"' + (x[0] === style ? ' selected' : '') + '>' + esc(t(x[1])) + '</option>'; }).join('') + '</select></label><button type="button" class="btn" data-act="cites" data-k="cites">' + esc(t('Copy all citations')) + '</button><button type="button" class="btn btn-ghost" data-act="links" data-k="links">' + esc(t('Copy links')) + '</button></span>' : '')
        + (g ? '<span class="sav-bar-group"><button type="button" data-act="rename" data-k="rename">' + esc(t('Rename')) + '</button><button type="button" data-act="delete" data-k="delete">' + esc(t('Delete group')) + '</button></span>' : '') + '</div>' : '')
      + (items.length ? '<ul class="sav-list">' + items.map(function (s) {
        var url = /^\/(?!\/)/.test(s.url || '') ? s.url : '/', img = /^(https?:\/\/|\/(?!\/))/.test(s.image || '') ? s.image : '', mine = d.groups.filter(function (x) { return x.ids.indexOf(s.id) > -1; });
        return '<li class="sav-item"><a class="sav-art" href="' + esc(url) + '" tabindex="-1" aria-hidden="true"><span class="art r-4x3">' + (img ? '<img src="' + esc(img) + '" alt="" loading="lazy">' : '') + '</span></a><div class="sav-item-b"><p class="kicker">' + esc(s.section) + '</p><h3 class="card-title"><a href="' + esc(url) + '" lang="' + (s.lang === 'es' ? 'es' : 'en') + '">' + esc(s.title) + '</a></h3><p class="card-meta">' + [s.author, day(s.published || s.updated)].filter(Boolean).map(esc).join(' · ') + '</p>' + (mine.length && !g ? '<p class="sav-in">' + mine.map(function (x) { return '<a href="#' + esc(x.id) + '">' + esc(x.name) + '</a>'; }).join('') + '</p>' : '')
          + '<p class="sav-acts"><button type="button" data-groups="' + esc(s.id) + '" data-k="g-' + esc(s.id) + '" aria-label="' + esc(t('Groups: {title}', { title: s.title })) + '">' + esc(t('Groups')) + '</button><button type="button" data-act="' + (g ? 'out' : 'remove') + '" data-id="' + esc(s.id) + '" data-k="r-' + esc(s.id) + '" aria-label="' + esc(t('Remove: {title}', { title: s.title })) + '">' + esc(g ? t('Remove from group') : t('Remove')) + '</button></p></div></li>';
      }).join('') + '</ul>'
        : '<div class="sav-none"><h2>' + esc(g ? t('Nothing in this group yet') : t('Nothing saved yet')) + '</h2><p>' + esc(g ? t('Open All saved and press Groups on a story to add it.') : t('Press Save on any story and it will be waiting here.')) + '</p><p><a class="btn" href="' + (g ? '#all' : esc((window.zspan ? window.zspan.href : String)('/'))) + '">' + esc(g ? t('All saved') : t('Go to the front page')) + '</a></p></div>');
    if (held) { var again = [].filter.call(box.querySelectorAll('[data-k]'), function (x) { return x.getAttribute('data-k') === held; })[0] || box.querySelector('[data-k="undo"]') || box.querySelector('.sav-tab[aria-current]'); if (again) again.focus({ preventScroll: true }); }
  }
  // Something was removed: keep what there was, for Undo.
  function change(words, fn) { var was = JSON.stringify(read()), d = read(); fn(d); undo = { words: words, was: was, hash: location.hash }; write(d); }
  function said(btn, ok) { var was = btn.getAttribute('data-was') || btn.textContent; btn.setAttribute('data-was', was); btn.textContent = ok ? t('Copied') : t('Not copied'); setTimeout(function () { btn.textContent = was; }, 1800); }

  function act(btn) {
    var what = btn.getAttribute('data-act'), box = btn.closest('[data-saved-page]'), d = read(), g = current(d), id = btn.getAttribute('data-id'), form = box.querySelector('[data-name]');
    if (what === 'new' || what === 'rename') {
      form.hidden = false; form.setAttribute('data-name', what);
      var input = form.querySelector('input'); input.value = what === 'rename' && g ? g.name : ''; input.focus(); input.select();
    } else if (what === 'noname') { form.hidden = true; box.querySelector('[data-k="' + form.getAttribute('data-name') + '"]').focus(); }
    else if (what === 'remove') change(t('Removed.'), function (x) { drop(x, id); });
    else if (what === 'out') change(t('Removed.'), function (x) { var y = group(x, g.id); y.ids = y.ids.filter(function (z) { return z !== id; }); });
    else if (what === 'delete') { change(t('Group deleted. Its stories are still saved.'), function (x) { x.groups = x.groups.filter(function (y) { return y.id !== g.id; }); }); history.replaceState(null, '', '#all'); page(); }
    else if (what === 'undo' && undo) { var u = undo; undo = null; history.replaceState(null, '', u.hash || '#all'); write(JSON.parse(u.was)); }
    else if (what === 'cites') {
      // A reading list goes in alphabetical order; footnotes keep the order on the page.
      var made = listed(d, g).map(function (s) { return window.zspanCite.make(style, full(s)); });
      if (style !== 'note') made.sort(function (a, b) { var k = function (x) { return x.text.replace(/^[^\p{L}\p{N}@]+/u, '').replace(/^(the|an?|el|la|los|las|un|una) /i, ''); }; return k(a).localeCompare(k(b)); });
      var html = made.map(function (m) { return style === 'bibtex' ? '<pre>' + m.html + '</pre>' : '<p>' + m.html + '</p>'; }).join(''), text = made.map(function (m) { return m.text; }).join('\n\n');
      window.zspanCite.copy(html, text).then(function () { said(btn, true); }, function () { said(btn, false); });
    } else if (what === 'links') {
      var all = listed(d, g).map(full);
      window.zspanCite.copy(all.map(function (s) { return '<p><a href="' + esc(s.url) + '">' + esc(s.title) + '</a></p>'; }).join(''), all.map(function (s) { return s.title + '\n' + s.url; }).join('\n\n')).then(function () { said(btn, true); }, function () { said(btn, false); });
    }
  }

  function bind() {
    bound = true;
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target : null;
      if (!el) return;
      var b = el.closest('[data-save], [data-groups]');
      if (b) {
        e.preventDefault();
        if (pop && pop.from === b) return close(true);
        var s = b.hasAttribute('data-save') ? storyOf(b) : null, id = s ? s.id : b.getAttribute('data-groups');
        if (s) { var d = read(); if (!d.stories[s.id]) { s.at = Date.now(); d.stories[s.id] = s; write(d); } }
        return open(b, id);
      }
      if (pop && el.closest('[data-unsave]')) { var x = read(), gone = pop.id; if (!blocked) { if (pop.from.hasAttribute('data-groups')) { close(true); return change(t('Removed.'), function (y) { drop(y, gone); }); } drop(x, gone); write(x); } return close(true); }
      if (pop && !pop.el.contains(el)) close();
      var a = el.closest('[data-saved-page] [data-act]');
      if (a) act(a);
    });
    document.addEventListener('change', function (e) {
      var el = e.target;
      if (el.hasAttribute && el.hasAttribute('data-style')) { style = el.value; try { localStorage.setItem('zspan-cite', style); } catch (x) { /* only this visit */ } return; }
      if (!pop || !el.hasAttribute || !el.hasAttribute('data-in')) return;
      var d = read(), g = group(d, el.getAttribute('data-in'));
      if (!g) return;
      g.ids = g.ids.filter(function (x) { return x !== pop.id; });
      if (el.checked) g.ids.push(pop.id);
      write(d);
    });
    document.addEventListener('submit', function (e) {
      var f = e.target, input = f.querySelector && f.querySelector('input'), d = read();
      if (pop && pop.el.contains(f)) {
        e.preventDefault();
        var g = addGroup(d, input.value);
        if (!g) return input.focus();
        if (g.ids.indexOf(pop.id) < 0) g.ids.push(pop.id);
        write(d); fill(); pop.el.querySelector('#sav-new-name').focus({ preventScroll: true });
      } else if (f.hasAttribute('data-name')) {
        e.preventDefault();
        var name = input.value.replace(/\s+/g, ' ').trim(), renaming = f.getAttribute('data-name') === 'rename', now = current(d);
        if (!name) return input.focus();
        if (d.groups.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && !(renaming && x === now); })) { f.parentNode.querySelector('[data-note]').textContent = t('You already have a group with that name.'); return input.focus(); }
        undo = null;
        if (renaming && now) now.name = name; else history.pushState(null, '', '#' + addGroup(d, name).id);
        write(d);
        var on = document.querySelector('.sav-tab[aria-current]'); if (on) on.focus();
      }
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && pop) { e.stopPropagation(); close(true); } });
    document.addEventListener('focusin', function (e) { if (pop && !pop.el.contains(e.target) && e.target !== pop.from) close(); });
    window.addEventListener('resize', function () { if (pop) place(); });
    window.addEventListener('hashchange', function () { if (document.querySelector('[data-saved-page]')) { undo = null; page(); } });
    window.addEventListener('storage', function (e) { if (e.key === KEY) { undo = null; paint(); } });
    window.addEventListener('pageshow', function (e) { if (e.persisted) paint(); }); // the Back button
  }

  function init() {
    close();
    try { style = localStorage.getItem('zspan-cite') || style; } catch (e) { /* the first style */ }
    if (!bound) bind();
    if (window.zspanCite || !document.querySelector('[data-saved-page]')) paint();
    else document.addEventListener('DOMContentLoaded', paint); // cite.js comes after this file
  }
  if (window.zspan && window.zspan.onPage) window.zspan.onPage(init); else init();
})();
