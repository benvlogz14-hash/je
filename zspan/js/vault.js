// The vault page (/vault/): the dials, the passwords, the answer from the server, and Lock.
// Nothing here knows the combination or decides whether an answer is right: the page sends the six parts
// to /vault/open (a Netlify Function) and shows what the server says. Nothing is remembered between visits.
(function () {
  'use strict';

  var EDITOR_SIGN_INS = ['decap-cms-user', 'netlify-cms-user', 'gotrue.user']; // where the editor keeps its sign-in
  var WAIT_KEY = 'zspan-vault-wait';

  function init() {
    var form = document.getElementById('vt-form');
    if (!form || form.hasAttribute('data-ready')) return;
    form.setAttribute('data-ready', '');

    var status = document.getElementById('vt-status');
    var submit = document.getElementById('vt-submit');
    var num = document.getElementById('vt-n');
    var pw = [document.getElementById('vt-p1'), document.getElementById('vt-p2')];
    var dials = Array.prototype.map.call(form.querySelectorAll('[data-dial]'), setupDial);
    var busy = false;
    var lockedUntil = 0;
    var timer = null;
    var shownMinutes = null;

    function say(text, kind) {
      clearTimeout(timer);
      shownMinutes = null;
      status.className = 'vt-status' + (kind ? ' is-' + kind : '');
      status.textContent = text || '';
    }
    // Bring the answer into view: on a laptop screen it can sit just below the bottom edge.
    function reveal() {
      if (status.textContent) status.scrollIntoView({ block: 'nearest' });
    }
    // A message at the top of the page (after Lock)
    function notice(title, text) {
      document.getElementById('vt-notice').hidden = false; // shown first, then filled, so screen readers announce it
      setTimeout(function () {
        document.getElementById('vt-notice-h').textContent = title;
        document.getElementById('vt-notice-p').textContent = text;
      }, 50);
    }
    function setBlocked(on) {
      if (on) submit.setAttribute('aria-disabled', 'true');
      else submit.removeAttribute('aria-disabled');
    }

    // Show / Hide for each password
    Array.prototype.forEach.call(form.querySelectorAll('[data-show]'), function (btn) {
      var input = document.getElementById(btn.getAttribute('aria-controls'));
      var word = btn.querySelector('[data-show-word]');
      btn.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        word.textContent = show ? 'Hide' : 'Show';
      });
    });
    function hidePasswords(clear) {
      [num].concat(pw).forEach(function (input) {
        input.type = 'password';
        if (clear) input.value = '';
      });
      Array.prototype.forEach.call(form.querySelectorAll('[data-show-word]'), function (w) { w.textContent = 'Show'; });
    }

    // Locked out: a red block with the minutes left (read out once a minute) and a clock (not read out)
    function lockFor(seconds) {
      lockedUntil = Date.now() + seconds * 1000;
      try { sessionStorage.setItem(WAIT_KEY, String(lockedUntil)); } catch (e) {}
      tick();
    }
    function tick() {
      clearTimeout(timer);
      var left = lockedUntil - Date.now();
      if (left <= 0) {
        lockedUntil = 0;
        try { sessionStorage.removeItem(WAIT_KEY); } catch (e) {}
        setBlocked(false);
        say('You can try again now.');
        return;
      }
      setBlocked(true);
      var minutes = Math.ceil(left / 60000);
      if (minutes !== shownMinutes || !status.classList.contains('is-locked')) {
        shownMinutes = minutes;
        status.className = 'vt-status is-locked';
        status.innerHTML = '';
        var msg = document.createElement('span');
        msg.textContent = 'Too many wrong tries. The vault is locked on this connection. Try again in ' +
          (left < 60000 ? 'less than a minute.' : minutes + (minutes === 1 ? ' minute.' : ' minutes.'));
        var clock = document.createElement('span');
        clock.className = 'vt-wait';
        clock.setAttribute('aria-hidden', 'true');
        status.appendChild(msg);
        status.appendChild(clock);
      }
      var s = Math.ceil(left / 1000);
      status.querySelector('.vt-wait').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      timer = setTimeout(tick, (left % 1000) + 30);
    }
    try {
      var saved = Number(sessionStorage.getItem(WAIT_KEY));
      if (saved > Date.now()) { lockedUntil = saved; tick(); }
    } catch (e) {}

    // Where to go once the vault opens: the editor, keeping its own place (#/collections/...) if it had one
    function editorAddress() {
      return '/admin/' + (/^#\/[\w\-\/.%]*$/.test(location.hash) ? location.hash : '');
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      if (lockedUntil > Date.now()) { tick(); reveal(); return; }
      if (submit.getAttribute('aria-disabled') === 'true') return;
      var digits = num.value.replace(/[\s-]+/g, '');
      if (!/^[0-9]{8}$/.test(digits)) {
        say(digits ? 'The number has 8 digits. You typed ' + digits.length + (/^[0-9]+$/.test(digits) ? '.' : ', and some are not digits.') : 'Type your 8-digit number.');
        num.focus();
        return;
      }
      for (var i = 0; i < pw.length; i++) {
        if (!pw[i].value.trim()) {
          say('Type password ' + (i + 1) + '.');
          pw[i].focus();
          return;
        }
      }
      busy = true;
      setBlocked(true);
      submit.textContent = 'Checking';
      say('Checking the combination. This takes a moment.');
      reveal();
      var body = JSON.stringify({ dials: dials.map(function (d) { return d.value(); }), number: digits, passwords: pw.map(function (p) { return p.value; }) });
      fetch('/vault/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, credentials: 'same-origin', cache: 'no-store' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) { answer(res.status, data || {}); });
        })
        .catch(function () { answer(0, {}); });
    });

    function answer(code, data) {
      settle(code, data);
      reveal();
    }
    function settle(code, data) {
      busy = false;
      submit.textContent = 'Open the editor';
      setBlocked(false);
      if (code === 200 && data.status === 'open') {
        hidePasswords(true);
        dials.forEach(function (d) { d.set(50); });
        say('Right. Opening the editor.');
        submit.textContent = 'Opening';
        setBlocked(true);
        // The browser must keep the vault's cookie, or the editor would just send it back here.
        fetch('/vault/status', { cache: 'no-store', credentials: 'same-origin' })
          .then(function (res) { return res.ok ? res.json() : null; })
          .catch(function () { return null; })
          .then(function (s) {
            if (s && s.ready && !s.open) {
              submit.textContent = 'Open the editor';
              setBlocked(false);
              say('That was right, but this browser did not keep the vault\'s cookie. Allow cookies for this site in the browser\'s settings, then try again.');
              reveal();
              return;
            }
            location.assign(editorAddress());
          });
        return;
      }
      if (code === 200 && data.status === 'wrong') {
        if (data.retryAfter) { lockFor(Number(data.retryAfter)); return; }
        var left = Number(data.left);
        say('That combination is not right.' + (left > 0 ? ' ' + left + (left === 1 ? ' try' : ' tries') + ' left before a 15-minute lock.' : ''));
        return;
      }
      if (code === 200 && data.status === 'locked') { lockFor(Number(data.retryAfter) || 900); return; }
      if (code === 200 && data.status === 'setup') { showSetup(); return; }
      if (code === 0) { say('The vault could not be reached. Check your internet connection, then try again.'); return; }
      if (code === 404 || code === 405) { say('The vault only works on the live site, once it is on Netlify. On your own computer there is nothing to unlock.'); return; }
      say('Something went wrong. Reload the page and try again.');
    }

    function showSetup() {
      document.getElementById('vt-setup').hidden = false;
      setBlocked(true);
      say('');
    }
    function showOpen(until) {
      var when = until ? new Date(until) : null;
      var note = document.getElementById('vt-open-until');
      if (when && !isNaN(when)) note.textContent = 'It stays open until ' + when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ', or until you lock it.';
      document.getElementById('vt-open-go').setAttribute('href', editorAddress());
      document.getElementById('vt-open').hidden = false;
      form.hidden = true;
    }

    // Just locked (the server cleared the cookie and sent us back here): also make the editor forget its sign-in
    var params = new URLSearchParams(location.search);
    if (params.has('locked')) {
      EDITOR_SIGN_INS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
      notice('Locked', 'The editor is closed on this computer and has forgotten your sign-in here. To open it again, enter the combination.');
      try { history.replaceState(null, '', '/vault/' + location.hash); } catch (e) {}
    } else if (params.has('lock')) {
      notice('Not locked', 'Locking works once the site is on Netlify. On your own computer there is nothing to lock.');
    }

    // Is the vault set up, and is it already open on this computer? (Only the server can tell: the cookie is hidden.)
    fetch('/vault/status', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (s) {
        if (!s || typeof s.ready !== 'boolean') return;
        if (!s.ready) showSetup();
        else if (s.open) showOpen(s.until);
      })
      .catch(function () {});

    // Leaving the page: no passwords left behind in the browser's page memory
    window.addEventListener('pagehide', function () { hidePasswords(true); });
  }

  // One dial: the slider, the big number, minus and plus (hold to repeat), arrows, Page Up/Down, Home/End and typed digits.
  function setupDial(root) {
    var input = root.querySelector('input[type="range"]');
    var num = root.querySelector('[data-num]');
    var track = root.querySelector('.vt-track');
    var typed = '';
    var typedAt = 0;
    function paint() {
      num.textContent = input.value;
      track.style.setProperty('--f', String((Number(input.value) - 1) / 99));
    }
    function set(v) {
      var n = Math.min(100, Math.max(1, Math.round(Number(v) || 1)));
      input.value = String(n);
      paint();
    }
    input.addEventListener('input', paint);
    input.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var v = Number(input.value);
      var next = null;
      switch (e.key) {
        case 'ArrowRight': case 'ArrowUp': next = v + (e.shiftKey ? 10 : 1); break;
        case 'ArrowLeft': case 'ArrowDown': next = v - (e.shiftKey ? 10 : 1); break;
        case 'PageUp': next = v + 10; break;
        case 'PageDown': next = v - 10; break;
        case 'Home': next = 1; break;
        case 'End': next = 100; break;
        default:
          if (/^[0-9]$/.test(e.key)) {
            // Typed digits within a second of each other make one number; past 100, the newest digits count.
            var now = Date.now();
            typed = (now - typedAt < 1200 ? typed : '') + e.key;
            typedAt = now;
            while (typed.length > 1 && (Number(typed) > 100 || typed.charAt(0) === '0')) typed = typed.slice(1);
            if (Number(typed) >= 1) next = Number(typed);
            e.preventDefault();
          }
      }
      if (next !== null) { e.preventDefault(); set(next); }
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-step]'), function (btn) {
      var by = Number(btn.getAttribute('data-step'));
      holdToRepeat(btn, function () { set(Number(input.value) + by); });
    });
    paint();
    return { value: function () { return Number(input.value); }, set: set };
  }

  // A tap moves one step; holding the button keeps going, faster and faster.
  function holdToRepeat(btn, step) {
    var wait = null;
    var ignoreClickUntil = 0;
    var repeats = 0;
    function stop() {
      if (wait) { clearTimeout(wait); wait = null; }
      if (repeats) ignoreClickUntil = Date.now() + 400; // the click that ends a hold is not one more step
      repeats = 0;
    }
    function again() {
      repeats++;
      step();
      wait = setTimeout(again, Math.max(40, 130 - repeats * 8));
    }
    btn.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (wait) clearTimeout(wait);
      repeats = 0;
      ignoreClickUntil = 0;
      wait = setTimeout(again, 450);
    });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach(function (t) { btn.addEventListener(t, stop); });
    btn.addEventListener('click', function () {
      if (Date.now() < ignoreClickUntil) return;
      step();
    });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); }); // a long press on a phone should not open a menu
  }

  if (window.zspan && window.zspan.onPage) window.zspan.onPage(init);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
