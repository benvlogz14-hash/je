// Citations for a story, worked out from its own headline, byline and dates. One copy of the rules, used by
// "Cite this story" at the end of every story, by "Copy all citations" on the Saved page, and by the build for bylines.
//   zspanCite.make('mla', story) -> { html, text }     zspanCite.authors('A and B') -> [{ name, org }]
//   story: { title, author, published, updated, url, site, lang }. Dates are New York dates, as printed on the site.
(function (root) {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var STYLES = [['apa', 'APA 7'], ['mla', 'MLA 9'], ['chicago', 'Chicago 17'], ['note', 'Chicago footnote'], ['harvard', 'Harvard'], ['bibtex', 'BibTeX']];
  var MONTHS = {
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
  };
  var MLA_MONTHS = { en: ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'], es: ['ene.', 'feb.', 'mar.', 'abr.', 'mayo', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'] };
  var PARTICLES = /^(da|das|de|del|della|der|di|dos|du|el|la|las|le|los|ten|ter|van|von|bin|ibn|al)$/i;
  var SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
  var ORG = /(^|\s)(staff|newsroom|team|desk|editors|redacción|equipo|agency|agencia)(\s|$)|\snews$|^associated press$|^zspa[nñ](ol)?\.?$/i;

  // "Ana Ruiz, Bo Lee and Cy Diaz" -> three names. "Jr." after a comma stays with its name.
  function authors(value) {
    var s = String(value || '').replace(/\s+/g, ' ').replace(/^\s*(by|por)\s+/i, '').trim();
    if (!s) return [];
    return s.replace(/,\s*(Jr|Sr|II|III|IV)\b\.?/g, ' $1').split(/\s*,\s*(?:(?:and|y|e|&)\s+)?|\s+(?:and|y|&)\s+/).map(function (n) { return n.trim(); }).filter(Boolean)
      .map(function (n) { return { name: n, org: ORG.test(n) }; });
  }
  function parts(a) { // { first, last, suffix }
    var w = a.name.split(' '), suffix = '';
    if (w.length > 2 && SUFFIX.test(w[w.length - 1])) suffix = w.pop().replace(/^(jr|sr)\.?$/i, function (m, x) { return x.charAt(0).toUpperCase() + x.slice(1).toLowerCase() + '.'; });
    if (w.length < 2) return { first: '', last: a.name, suffix: '' };
    var i = w.length - 1;
    while (i > 1 && PARTICLES.test(w[i - 1])) i--;
    return { first: w.slice(0, i).join(' '), last: w.slice(i).join(' '), suffix: suffix };
  }
  var initials = function (first) { return first.split(/\s+/).filter(Boolean).map(function (n) { return n.split('-').filter(Boolean).map(function (x) { return x.charAt(0).toUpperCase() + '.'; }).join('-'); }).join(' '); };
  var inverted = function (a) { if (a.org) return a.name; var p = parts(a); return p.first ? p.last + ', ' + p.first + (p.suffix ? ', ' + p.suffix : '') : p.last; };
  var short = function (a, gap) { if (a.org) return a.name; var p = parts(a); return p.first ? p.last + ', ' + (gap ? initials(p.first) : initials(p.first).replace(/ /g, '')) + (p.suffix ? ', ' + p.suffix : '') : p.last; };

  function day(iso) { // the New York date of a time
    var d = iso instanceof Date ? iso : iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return null;
    var p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d).forEach(function (x) { p[x.type] = Number(x.value); });
    return { y: p.year, m: p.month - 1, d: p.day, iso: p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.day).padStart(2, '0') };
  }
  // Headline capitals, for MLA and Chicago. Only words written all in small letters change, so U.S., iPhone and NASA stay.
  var SMALL = /^(a|an|and|as|at|but|by|for|from|if|in|into|nor|of|off|on|onto|or|over|per|so|the|to|up|via|vs|with|yet)$/;
  function capitals(title) {
    var w = title.split(' ');
    return w.map(function (x, i) {
      var bare = x.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!/^\p{Ll}[\p{Ll}'’-]*$/u.test(bare)) return x;
      if (i && i < w.length - 1 && SMALL.test(bare) && !/[:.?!]$/.test(w[i - 1])) return x;
      return x.replace(/(^|[^\p{L}'’])(\p{Ll})(\p{L}*)/gu, function (m, before, c, rest, at) { return at && SMALL.test(c + rest) ? m : before + c.toUpperCase() + rest; });
    }).join(' ');
  }
  // _italics_ are written as [italic, words]; everything else is a plain string.
  function out(list) {
    return {
      html: list.map(function (x) { return Array.isArray(x) ? '<i>' + esc(x[1]) + '</i>' : esc(x); }).join(''),
      text: list.map(function (x) { return Array.isArray(x) ? x[1] : x; }).join('')
    };
  }
  var it = function (s) { return ['i', s]; };
  var endStop = function (s) { return /[.?!…]["”']?$/.test(s) ? '' : '.'; };

  function make(style, story, now) {
    var es = /^es/i.test(story.lang || ''), L = es ? 'es' : 'en', M = MONTHS[L], and = es ? 'y' : 'and';
    var title = String(story.title || '').replace(/\s+/g, ' ').trim(), site = story.site || 'zspan', url = story.url || '';
    var who = authors(story.author), pub = day(story.published) || day(story.updated), upd = day(story.updated), seen = day(now || new Date());
    if (upd && pub && upd.iso <= pub.iso) upd = null;
    var head = es ? title : capitals(title);
    var inner = function (s) { return es ? s : s.replace(/“([^”]*)”/g, '‘$1’').replace(/"([^"]*)"/g, '‘$1’'); }; // quote marks inside quote marks
    var dmy = function (d) { return es ? d.d + ' de ' + M[d.m] + ' de ' + d.y : d.d + ' ' + M[d.m] + ' ' + d.y; };
    var mdy = function (d) { return es ? dmy(d) : M[d.m] + ' ' + d.d + ', ' + d.y; };
    var list = function (names, sep, last) { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + (names.length > 2 ? sep : '') + ' ' + last + ' ' + names[names.length - 1]; };
    var n, x, d;

    if (style === 'apa') { // the last update counts as the date
      d = upd || pub;
      n = who.map(function (a) { return short(a, true); });
      if (n.length > 20) n = n.slice(0, 19).concat('… ' + n[n.length - 1]);
      x = n.length > 1 ? n.slice(0, -1).join(', ') + (es ? ' y ' : ', & ') + n[n.length - 1] : n.join('');
      var when = '(' + (d ? d.y + ', ' + (es ? d.d + ' de ' + M[d.m] : M[d.m] + ' ' + d.d) : es ? 's. f.' : 'n.d.') + ').';
      var t0 = [it(title), endStop(title) + ' '];
      return out((x ? [x + endStop(x) + ' ' + when + ' '].concat(t0) : t0.concat(when + ' ')).concat(who.length === 1 && who[0].name === site ? url : site + '. ' + url));
    }
    if (style === 'mla') {
      who = who.filter(function (a) { return !(a.org && a.name.toLowerCase().indexOf('zspa') > -1); }); // a publisher's own staff is left out
      x = !who.length ? '' : who.length === 1 ? inverted(who[0]) : who.length === 2 ? inverted(who[0]) + ', ' + and + ' ' + who[1].name : inverted(who[0]) + ', et al.';
      d = upd || pub;
      return out([(x ? x + endStop(x) + ' ' : '') + '“' + inner(head) + endStop(head) + '” ', it(site), (d ? ', ' + (upd ? (es ? 'actualizado el ' : 'updated ') : '') + d.d + ' ' + MLA_MONTHS[L][d.m] + ' ' + d.y : '') + ', ' + url.replace(/^https?:\/\//, '') + '. ' + (es ? 'Consultado el ' : 'Accessed ') + seen.d + ' ' + MLA_MONTHS[L][seen.m] + ' ' + seen.y + '.']);
    }
    if (style === 'chicago' || style === 'note') {
      var note = style === 'note';
      if (note) x = who.length > 3 ? who[0].name + ' et al.' : list(who.map(function (a) { return a.name; }), ',', and);
      else { n = who.map(function (a, i) { return i ? a.name : inverted(a); }); if (n.length > 10) n = n.slice(0, 7).concat('et al.'); x = n.length > 10 || n[n.length - 1] === 'et al.' ? n.join(', ') : n.length === 2 ? n[0] + ', ' + and + ' ' + n[1] : list(n, ',', and); }
      var access = (es ? 'consultado el ' : 'accessed ') + mdy(seen); // needed only when the story has no date
      if (note) return out([(x ? x + ', ' : '') + '“' + inner(head) + (/[?!]$/.test(head) ? '' : ',') + '” ', it(site), (pub ? ', ' + mdy(pub) : '') + (upd ? (es ? ', última modificación ' : ', last modified ') + mdy(upd) : '') + (pub ? '' : ', ' + access) + ', ' + url + '.']);
      return out([(x ? x + endStop(x) + ' ' : '') + '“' + inner(head) + endStop(head) + '” ', it(site), (pub ? ', ' + mdy(pub) : '') + '. ' + (upd ? (es ? 'Última modificación ' : 'Last modified ') + mdy(upd) + '. ' : '') + (pub ? '' : access.charAt(0).toUpperCase() + access.slice(1) + '. ') + url + '.']);
    }
    if (style === 'harvard') {
      d = upd || pub;
      n = who.map(function (a) { return short(a, false); });
      x = n.length > 3 ? n[0] + ' et al.' : list(n, '', and);
      var y = ' (' + (d ? d.y : es ? 's.f.' : 'no date') + ') ', q = '‘' + title.replace(/[“”"]/g, '"') + '’', tail = [', ' + (d ? d.d + (es ? ' de ' : ' ') + M[d.m] + '. ' : '').replace(/^$/, '') + (es ? 'Disponible en: ' : 'Available at: ') + url + ' (' + (es ? 'Consultado: ' : 'Accessed: ') + dmy(seen) + ').'];
      return out((x ? [x + y + q + ', '] : [q + y.replace(/ $/, '') + ', ']).concat([it(site)], d ? tail : [tail[0].replace(/^, /, '. ')]));
    }
    // BibTeX: works in both BibTeX and BibLaTeX
    var tex = function (s) { return String(s).replace(/\\/g, '\\textbackslash ').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde ').replace(/\^/g, '\\textasciicircum '); };
    var ascii = function (s) { return s.normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toLowerCase(); };
    var word = (title.split(/\s+/).map(ascii).filter(function (w) { return w.length > 3; })[0]) || 'story', key = (who[0] ? ascii(who[0].org ? who[0].name : parts(who[0]).last) : ascii(site)) + (pub ? pub.y : '') + word;
    var by = who.map(function (a) { return a.org ? '{' + tex(a.name) + '}' : (function (p) { return tex(p.last) + (p.suffix ? ', ' + p.suffix : '') + (p.first ? ', ' + tex(p.first) : ''); })(parts(a)); }).join(' and ');
    d = upd || pub;
    var rows = [['author', by && '{' + by + '}'], ['title', '{{' + tex(title) + '}}'], ['howpublished', '{' + tex(site) + '}'], ['year', d && '{' + d.y + '}'], ['month', d && ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'][d.m]], ['day', d && '{' + d.d + '}'], ['url', '{' + url + '}'], ['note', '{' + (es ? 'Consultado: ' : 'Accessed: ') + seen.iso + '}']].filter(function (r) { return r[1]; });
    var bib = '@misc{' + key + ',\n' + rows.map(function (r) { return '  ' + r[0] + ' = ' + r[1]; }).join(',\n') + '\n}';
    return { html: esc(bib), text: bib };
  }

  // Copies words with their italics (for Word and Google Docs) and as plain text (for everything else).
  function copy(html, text) {
    var old = function () {
      var box = document.createElement('div'); box.innerHTML = html; box.style.cssText = 'position:fixed;left:-9999px;white-space:pre-wrap'; document.body.appendChild(box);
      var s = getSelection(), r = document.createRange(), ok = false; r.selectNodeContents(box); s.removeAllRanges(); s.addRange(r);
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      s.removeAllRanges(); box.remove(); return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
    };
    if (!navigator.clipboard) return old();
    if (window.ClipboardItem && navigator.clipboard.write) return navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]).catch(old);
    return navigator.clipboard.writeText(text).catch(old);
  }

  // The story's public address. While the site's own address is still a stand-in (zspan.example), the one the reader is on.
  function address(url) { return /^https?:\/\/[^/]+\.example(?=\/|$)/.test(url) && /^https?:$/.test(location.protocol) ? url.replace(/^https?:\/\/[^/]+/, location.origin) : url; }

  var api = { make: make, address: address, authors: authors, STYLES: STYLES, copy: copy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.zspanCite = api;
})(typeof window !== 'undefined' ? window : this);
