// The second lock: six passwords, checked by the server (POST /vault/site, netlify/functions/vault-open.mjs).
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var N = 6, busy = false, box = $('ac-pws');
  for (var i = 1; i <= N; i++) {
    var d = document.createElement('div'); d.className = 'vt-pw';
    d.innerHTML = '<label class="vt-label" for="ac-' + i + '">Password ' + i + '</label><div class="vt-pw-row"><input class="vt-input" type="password" id="ac-' + i + '" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="512"><button class="vt-show" type="button" aria-controls="ac-' + i + '">Show</button></div>';
    box.appendChild(d);
    d.querySelector('button').onclick = function () { var x = $(this.getAttribute('aria-controls')), on = x.type === 'password'; x.type = on ? 'text' : 'password'; this.textContent = on ? 'Hide' : 'Show'; };
  }
  var inputs = [].slice.call(box.querySelectorAll('input'));
  var say = function (t) { $('ac-status').textContent = t; };
  function note(h, p, go) { $('ac-note').hidden = false; $('ac-note-h').textContent = h; $('ac-note-p').textContent = p; $('ac-note-go').hidden = !go; $('ac-form').hidden = true; }
  function shut(seconds) { var at = new Date(Date.now() + seconds * 1000); note('Shut for now', 'There were two wrong guesses from this connection, so website access is closed here until ' + at.toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' }) + '. The story editor still works, and so does website access from any other connection. If it was not you who tried, make new codes for both locks.'); }
  function clear() { inputs.forEach(function (x) { x.value = ''; x.type = 'password'; }); [].forEach.call(box.querySelectorAll('button'), function (b) { b.textContent = 'Show'; }); }

  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  fetch('/vault/status', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (s) {
    if (!s) { if (local) note('On your own computer', 'The locks only exist once the site is on Netlify, so there is nothing to unlock here.', true); return; }
    if (!s.open) { location.replace('/vault/'); return; }
    if (s.site && s.site.open) note('Website access is open', 'It stays open on this computer for an hour after you opened it.', true);
    else if (s.site && !s.site.ready) note('Not set up yet', 'Website access has no passwords yet, so it is closed to everyone. Open tools/vault-setup.html from the site\'s files, make the website access codes at the bottom, and put them into Netlify.');
  });

  $('ac-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    for (var i = 0; i < N; i++) if (!inputs[i].value.trim()) { say('Type password ' + (i + 1) + '.'); inputs[i].focus(); return; }
    busy = true; $('ac-go').setAttribute('aria-disabled', 'true'); say('Checking. This takes a moment.');
    fetch('/vault/site', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', cache: 'no-store', body: JSON.stringify({ passwords: inputs.map(function (x) { return x.value; }) }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); }, function () { return { status: 'offline' }; })
      .then(function (d) {
        busy = false; $('ac-go').removeAttribute('aria-disabled');
        if (d.status === 'open') { clear(); say('Right. Opening the website editor.'); location.assign('/admin/site/'); return; }
        if (d.status === 'locked' || (d.status === 'wrong' && d.retryAfter)) { clear(); shut(Number(d.retryAfter) || 86400); return; }
        if (d.status === 'wrong') { say('Not right. You have one guess left before website access shuts here for 24 hours. Check each password against your paper.'); return; }
        if (d.status === 'closed') { location.replace('/vault/'); return; }
        if (d.status === 'setup') { note('Not set up yet', 'Website access has no passwords yet, so it is closed to everyone.'); return; }
        say(d.status === 'offline' ? 'The lock could not be reached. Check your internet connection, then try again.' : 'Something went wrong. Reload the page and try again.');
      });
  });
  window.addEventListener('pagehide', clear);
})();
