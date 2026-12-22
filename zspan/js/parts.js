// The moving bits of a story's bigger parts (lib/parts.js): slides, tabs, comparing two pictures, a playlist, "Keep reading"
// and pages. Without JavaScript everything is simply shown, one thing under another.
(function () {
  var t = function (s, v) { return window.zspan && window.zspan.t ? window.zspan.t(s, v) : s; };
  var each = function (sel, fn) { [].forEach.call(document.querySelectorAll(sel), function (el) { if (el.getAttribute('data-pt-on')) return; el.setAttribute('data-pt-on', '1'); fn(el); }); };
  var count = 0;

  function slides(box) {
    var row = box.querySelector('.pt-gal-in'), nav = box.querySelector('.pt-gal-nav'), n = row.children.length; if (n < 2) return;
    var prev = nav.querySelector('[data-prev]'), next = nav.querySelector('[data-next]'), say = nav.querySelector('span');
    nav.hidden = false;
    var step = function () { return n > 1 ? row.children[1].offsetLeft - row.children[0].offsetLeft : row.clientWidth; };
    var at = function () { return row.scrollLeft + row.clientWidth >= row.scrollWidth - 4 ? n - 1 : Math.round(row.scrollLeft / step()); };
    var show = function () { var i = at(); say.textContent = (i + 1) + ' / ' + n; prev.disabled = row.scrollLeft < 4; next.disabled = i === n - 1; };
    var go = function (d) { row.scrollTo({ left: Math.max(0, Math.round(row.scrollLeft / step()) + d) * step(), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
    prev.onclick = function () { go(-1); }; next.onclick = function () { go(1); };
    row.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); } });
    row.addEventListener('scroll', show, { passive: true }); show();
  }
  function tabs(box) {
    var secs = [].slice.call(box.children), bar = document.createElement('div'), id = 'pt-tab-' + (++count) + '-';
    bar.className = 'pt-tabbar'; bar.setAttribute('role', 'tablist');
    var pick = function (i, focus) { secs.forEach(function (s, k) { s.hidden = k !== i; var b = bar.children[k]; b.setAttribute('aria-selected', String(k === i)); b.tabIndex = k === i ? 0 : -1; }); if (focus) bar.children[i].focus(); };
    secs.forEach(function (s, i) {
      var b = document.createElement('button'); b.type = 'button'; b.id = id + i; b.textContent = s.querySelector('h3').textContent; b.setAttribute('role', 'tab');
      s.id = id + 'p' + i; b.setAttribute('aria-controls', s.id); s.setAttribute('role', 'tabpanel'); s.setAttribute('aria-labelledby', b.id); b.onclick = function () { pick(i); };
      b.onkeydown = function (e) { var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); pick((i + d + secs.length) % secs.length, true); } }; bar.appendChild(b);
    });
    box.insertBefore(bar, box.firstChild); box.classList.add('is-on'); pick(0);
  }
  function compare(box) { var c = box.querySelector('.pt-cmp'), r = c.querySelector('input'); r.oninput = function () { c.style.setProperty('--at', r.value + '%'); }; }
  function playlist(box) {
    var l = [].slice.call(box.querySelectorAll('audio'));
    l.forEach(function (a, i) {
      a.addEventListener('play', function () { l.forEach(function (x) { if (x !== a) x.pause(); x.parentNode.classList.toggle('is-now', x === a); }); });
      a.addEventListener('ended', function () { if (l[i + 1]) l[i + 1].play(); });
    });
  }
  // The parts after a mark, up to the next page or the end of the story. They stay where they are and are only hidden.
  function rest(mark) { var l = [], n = mark; while ((n = n.nextElementSibling) && !n.hasAttribute('data-pt-page') && !n.classList.contains('pt-pages')) l.push(n); return l; }
  var hide = function (l, on) { l.forEach(function (x) { x.classList.toggle('pt-off', on); }); };
  function goTo(el) { if (el) { el.tabIndex = -1; el.focus({ preventScroll: true }); } }
  function more(mark) { var b = mark.querySelector('button'), l = rest(mark); if (!b || !l.length) return; l.forEach(function (x) { x.classList.add('pt-more-off'); }); b.hidden = false; b.onclick = function () { l.forEach(function (x) { x.classList.remove('pt-more-off'); }); mark.remove(); goTo(l[0]); }; }
  function pages(body) {
    var marks = [].slice.call(body.children).filter(function (x) { return x.hasAttribute('data-pt-page'); }); if (!marks.length) return;
    var first = []; for (var n = body.firstElementChild; n && n !== marks[0]; n = n.nextElementSibling) first.push(n);
    var all = [first].concat(marks.map(rest)).filter(function (l) { return l.length; }), nav = document.createElement('nav'); marks.forEach(function (m) { m.remove(); }); if (all.length < 2) return;
    nav.className = 'pt-pages'; nav.setAttribute('aria-label', t('Pages of this story'));
    var next = document.createElement('button'); next.type = 'button'; next.textContent = t('Next page');
    var show = function (i, move) { all.forEach(function (l, k) { hide(l, k !== i); if (k === i) nav.children[k].setAttribute('aria-current', 'page'); else nav.children[k].removeAttribute('aria-current'); }); next.hidden = i === all.length - 1; next.onclick = function () { show(i + 1, true); }; if (move) { goTo(all[i][0]); body.scrollIntoView({ block: 'start' }); window.scrollBy(0, -140); } };
    all.forEach(function (l, k) { var b = document.createElement('button'); b.type = 'button'; b.textContent = k + 1; b.onclick = function () { show(k, true); }; nav.appendChild(b); });
    nav.appendChild(next); body.appendChild(nav); show(0);
  }
  function init() { each('[data-pt-slides]', slides); each('[data-pt-tabs]', tabs); each('[data-pt-compare]', compare); each('[data-pt-playlist]', playlist); each('[data-pt-more]', more); each('.st-body, .pg-body', pages); }
  if (window.zspan && typeof window.zspan.onPage === 'function') window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
