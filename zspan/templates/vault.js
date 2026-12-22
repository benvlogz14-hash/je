// The vault: /vault/, the lock in front of the editor at /admin/. Three dials (1 to 100), an 8-digit number and two passwords.
// Its own small page, not the site's frame: no header, footer, ticker or links in. It is not in the sitemap or
// the search, and it tells search engines to stay away. The page only collects the answer; the check is done on
// Netlify's servers (netlify/functions/vault-open.mjs), and the editor's files are only served once the vault
// is open (netlify/edge-functions/vault-gate.js). Styles: css/60-vault.css. Script: js/vault.js.
// No inline script or style, so the strict security policy below can forbid both.
const { esc } = require('../lib/h');

const dial = (n) => `<div class="vt-dial" data-dial>
          <label class="vt-label" for="vt-d${n}">Dial ${n}</label>
          <span class="vt-num" data-num aria-hidden="true">50</span>
          <div class="vt-row">
            <button class="vt-step" type="button" data-step="-1" aria-label="Dial ${n}: one lower"><span aria-hidden="true">&minus;</span></button>
            <div class="vt-track"><span class="vt-fill" aria-hidden="true"></span><input class="vt-range" type="range" id="vt-d${n}" name="d${n}" min="1" max="100" step="1" value="50" aria-describedby="vt-dial-help"></div>
            <button class="vt-step" type="button" data-step="1" aria-label="Dial ${n}: one higher"><span aria-hidden="true">+</span></button>
          </div>
          <div class="vt-scale" aria-hidden="true"><span>1</span><span>100</span></div>
        </div>`;

const password = (n) => `<div class="vt-pw">
          <label class="vt-label" for="vt-p${n}">Password ${n}</label>
          <div class="vt-pw-row">
            <input class="vt-input" type="password" id="vt-p${n}" name="p${n}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="512">
            <button class="vt-show" type="button" data-show aria-controls="vt-p${n}"><span data-show-word>Show</span><span class="vt-sr"> password ${n}</span></button>
          </div>
        </div>`;

module.exports = function (site) {
  const v = esc(site.buildId || '');
  const name = esc(site.name || 'zspan');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Editor access | ${name}</title>
<meta name="theme-color" content="#b5a4e2">
<link rel="preload" href="/assets/fonts/Archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css?v=${v}">
<link rel="icon" href="/assets/brand/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
</head>
<body class="vt-page">
<header class="vt-band">
  <div class="vt-band-in">
    <a class="vt-mark" href="/" aria-label="${name} home">${name}<b>.</b></a>
    <p class="vt-band-label">Editor access</p>
  </div>
</header>
<main class="vt-main" id="vault">
  <div class="vt-wrap">
    <h1 class="vt-title">Open the editor</h1>
    <p class="vt-lead">Set the three dials, type your 8-digit number and both passwords. All of it has to be right, and the vault never says which part was wrong.</p>
    <noscript><div class="vt-note"><p class="vt-note-h">Turn on JavaScript</p><p>The vault needs it. Turn it on in your browser, then reload this page.</p></div></noscript>
    <div class="vt-note" id="vt-notice" role="status" hidden><p class="vt-note-h" id="vt-notice-h"></p><p id="vt-notice-p"></p></div>
    <div class="vt-note" id="vt-setup" hidden><p class="vt-note-h">Not set up yet</p><p>The vault has no combination yet, so the editor stays closed to everyone. To set it up, open tools/vault-setup.html from the site's files on your computer and follow the steps.</p></div>

    <section class="vt-open" id="vt-open" aria-labelledby="vt-open-h" hidden>
      <h2 class="vt-open-h" id="vt-open-h">The editor is open on this computer</h2>
      <p class="vt-open-p" id="vt-open-until">It stays open until you lock it, or for 8 hours.</p>
      <p><a class="btn vt-go" href="/admin/" id="vt-open-go">Go to the editor</a></p>
    </section>

    <form class="vt-form" id="vt-form" method="post" action="/vault/open" novalidate>
      <div class="vt-set" role="group" aria-labelledby="vt-dials-h">
        <h2 class="vt-set-h" id="vt-dials-h">Dials</h2>
        <div class="vt-dials">
        ${[1, 2, 3].map(dial).join('\n        ')}
        </div>
        <p class="vt-help" id="vt-dial-help">Each dial goes from 1 to 100. Drag it, or press &minus; and + (hold to go faster). On a keyboard, click a dial, then use the arrow keys, Page Up and Page Down for 10 at a time, or type its number.</p>
      </div>
      <div class="vt-set" role="group" aria-labelledby="vt-key-h">
        <h2 class="vt-set-h" id="vt-key-h">Number</h2>
        <div class="vt-key">
          <label class="vt-label" for="vt-n">8-digit number</label>
          <div class="vt-pw-row">
            <input class="vt-input vt-digits" type="password" id="vt-n" name="n" inputmode="numeric" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="12">
            <button class="vt-show" type="button" data-show aria-controls="vt-n"><span data-show-word>Show</span><span class="vt-sr"> the number</span></button>
          </div>
        </div>
      </div>
      <div class="vt-set" role="group" aria-labelledby="vt-pws-h">
        <h2 class="vt-set-h" id="vt-pws-h">Passwords</h2>
        <div class="vt-pws">
        ${[1, 2].map(password).join('\n        ')}
        </div>
      </div>
      <div class="vt-actions">
        <button class="btn vt-go" type="submit" id="vt-submit">Open the editor</button>
        <p class="vt-rule">After 5 wrong tries, the vault locks for 15 minutes.</p>
      </div>
      <div class="vt-status" id="vt-status" role="status" aria-live="polite"></div>
    </form>

    <section class="vt-foot" aria-labelledby="vt-foot-h">
      <h2 class="vt-set-h" id="vt-foot-h">Done editing?</h2>
      <p class="vt-foot-p">Lock closes the editor on this computer and makes it forget your GitHub sign-in here. The vault also closes by itself after 8 hours. On a shared computer, sign out of github.com as well.</p>
      <p><a class="btn btn-ghost" href="/vault/?lock=1" id="vt-lock">Lock the editor</a></p>
    </section>
  </div>
</main>
<script src="/js/vault.js?v=${v}" defer></script>
</body>
</html>
`;
  return [{ path: 'vault/index.html', html }];
};
