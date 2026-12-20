// Story page: the Copy link button and the phone's own Share sheet.
(function () {
  var box = document.querySelector('[data-share]');
  if (!box) return;
  // The address of this page as the reader sees it (without tracking extras), so it also works on a preview address.
  var link = /^https?:/.test(location.protocol) ? location.origin + location.pathname : (box.getAttribute('data-url') || location.href);
  var title = box.getAttribute('data-title') || document.title;
  var copy = box.querySelector('[data-copy]');
  var label = box.querySelector('[data-copy-label]');
  var status = box.querySelector('[data-copy-status]');
  var timer;

  // The button's words stay short so the row never jumps; screen readers hear the full line.
  function say(ok) {
    if (label) label.textContent = ok ? 'Copied' : 'Not copied';
    if (status) status.textContent = ok ? 'Link copied' : 'The link could not be copied';
    clearTimeout(timer);
    timer = setTimeout(function () { if (label) label.textContent = 'Copy link'; if (status) status.textContent = ''; }, 2200);
  }
  function oldCopy() {
    var t = document.createElement('textarea');
    t.value = link; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(t);
    say(ok);
  }
  if (copy) copy.addEventListener('click', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(function () { say(true); }, oldCopy);
    else oldCopy();
  });

  var native = box.querySelector('[data-native]');
  if (native && typeof navigator.share === 'function') {
    native.hidden = false;
    native.addEventListener('click', function () {
      navigator.share({ title: title, url: link }).catch(function () { /* closed without sharing */ });
    });
  }
})();
