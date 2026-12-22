// Story page: the Copy link button, the phone's own Share sheet, and videos from other sites,
// which load only when the reader presses play.
// The start-up is in init(): js/site.js runs it now and again whenever a page is swapped in without a reload.
(function () {
  var timer = 0, timerEl = null; // the "Copied" message going back to "Copy link"

  // The address a reader would pass on: this page as they see it, without tracking extras.
  // In the click-around preview every page shares one address, so the story's own address is used there.
  // The page's language (js/site.js): Spanish words on the Spanish pages, English as written here otherwise.
  function t(s) { return window.zspan && window.zspan.t ? window.zspan.t(s) : s; }
  function linkOf(box) {
    var own = box.getAttribute('data-url') || '';
    if (window.ZSPAN_ROUTES && own) return own;
    return /^https?:$/.test(location.protocol) ? location.origin + location.pathname : (own || location.href);
  }

  function share(box) {
    if (box.getAttribute('data-st-on')) return; // already set up
    box.setAttribute('data-st-on', '1');
    var copy = box.querySelector('[data-st-copy]'); // not [data-copy]: js/player.js answers every press on one of those
    var label = box.querySelector('[data-st-copy-label]');
    var status = box.querySelector('[data-st-copy-status]');

    // The button's words stay short so the row never jumps; screen readers hear the full line.
    function say(ok) {
      if (label) label.textContent = ok ? t('Copied') : t('Not copied');
      if (status) status.textContent = ok ? t('Link copied') : t('The link could not be copied');
      clearTimeout(timer);
      timerEl = box;
      timer = setTimeout(function () {
        timerEl = null;
        if (label) label.textContent = t('Copy link');
        if (status) status.textContent = '';
      }, 2200);
    }
    function oldCopy() {
      var t = document.createElement('textarea');
      t.value = linkOf(box); t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(t);
      say(ok);
    }
    if (copy) copy.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(linkOf(box)).then(function () { say(true); }, oldCopy);
      else oldCopy();
    });

    var own = box.querySelector('[data-native]');
    if (own && typeof navigator.share === 'function') {
      own.hidden = false;
      own.addEventListener('click', function () {
        navigator.share({ title: box.getAttribute('data-title') || document.title, url: linkOf(box) }).catch(function () { /* closed without sharing */ });
      });
    }
  }

  // "Cite this story": opens a box with the story in every citation style (js/cite.js), each with its own Copy.
  function citing(btn) {
    if (btn.getAttribute('data-st-on')) return;
    btn.setAttribute('data-st-on', '1');
    var box = document.getElementById(btn.getAttribute('aria-controls'));
    btn.addEventListener('click', function () {
      var C = window.zspanCite;
      if (!C || !box) return;
      if (!box.firstChild) {
        var story = JSON.parse(box.getAttribute('data-story'));
        story.url = C.address(story.url);
        C.STYLES.forEach(function (x) {
          var made = C.make(x[0], story), row = document.createElement('div'), copy = document.createElement('button'), words = document.createElement(x[0] === 'bibtex' ? 'pre' : 'p'), name = document.createElement('h3');
          row.className = 'ct-row'; name.textContent = t(x[1]); words.innerHTML = made.html; words.className = 'ct-text';
          if (x[0] === 'bibtex') { words.tabIndex = 0; words.setAttribute('role', 'region'); words.setAttribute('aria-label', 'BibTeX'); }
          copy.type = 'button'; copy.className = 'ct-copy'; copy.textContent = t('Copy'); copy.setAttribute('aria-label', t('Copy {style}').replace('{style}', t(x[1])));
          var tell = document.createElement('span'); tell.className = 'st-sr'; tell.setAttribute('role', 'status');
          copy.addEventListener('click', function () {
            var done = function (ok) { copy.textContent = tell.textContent = ok ? t('Copied') : t('Not copied'); setTimeout(function () { copy.textContent = t('Copy'); tell.textContent = ''; }, 1800); };
            C.copy(x[0] === 'bibtex' ? '<pre>' + made.html + '</pre>' : made.html, made.text).then(function () { done(true); }, function () { done(false); });
          });
          row.append(name, copy, words, tell); box.appendChild(row);
        });
        var note = document.createElement('p'); note.className = 'ct-note';
        note.textContent = t("Today is the date you read it. Check the result against your school or publisher's guide."); box.appendChild(note);
      }
      box.hidden = !box.hidden;
      btn.setAttribute('aria-expanded', String(!box.hidden));
    });
  }

  // Only these players may be put on the page.
  var PLAYER = /^https:\/\/((www\.youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/|open\.spotify\.com\/embed\/\w+\/)[\w-]+|w\.soundcloud\.com\/player\/|geo\.dailymotion\.com\/player\.html)\?/;

  function embed(fig) {
    if (fig.getAttribute('data-st-on')) return;
    fig.setAttribute('data-st-on', '1');
    var go = fig.querySelector('[data-st-embed-go]'), frame = fig.querySelector('.st-embed-frame');
    var src = fig.getAttribute('data-src') || '';
    if (!go || !frame || !PLAYER.test(src)) return; // without this it stays a plain link to the video's own page
    go.setAttribute('role', 'button');
    function play() {
      var f = document.createElement('iframe');
      f.src = src;
      f.title = fig.getAttribute('data-title') || t('Video');
      f.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
      f.setAttribute('allowfullscreen', '');
      f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.textContent = '';
      frame.appendChild(f);
      fig.classList.add('is-on');
      try { f.focus(); } catch (e) { /* fine */ }
    }
    go.addEventListener('click', function (e) {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab was asked for: the link opens the video's own page
      e.preventDefault();
      play();
    });
    go.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); play(); }
    });
  }

  function init() {
    // A message timer whose button has left the page has nothing to put back.
    if (timerEl && !document.documentElement.contains(timerEl)) { clearTimeout(timer); timer = 0; timerEl = null; }
    var boxes = document.querySelectorAll('[data-share]'), videos = document.querySelectorAll('[data-st-embed]');
    if (!boxes.length && !videos.length) return; // not a story page
    for (var i = 0; i < boxes.length; i++) share(boxes[i]);
    for (var j = 0; j < videos.length; j++) embed(videos[j]);
    document.querySelectorAll('[data-cite]').forEach(citing);
  }

  if (window.zspan && typeof window.zspan.onPage === 'function') window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
