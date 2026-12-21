#!/usr/bin/env node
// Makes the Squarespace kit: the whole site as files to paste into a Squarespace site (version 7.1).
//   node squarespace.js   builds dist/ first, then writes squarespace/ (the guide is squarespace/README.md)
// What Squarespace gets:
//   upload/                  files to upload to Squarespace (they are then served at /s/<name>): zspan.css, zspan.js, pictures, videos
//   header-code.html         Code Injection, Header: the dark-mode switch, the stylesheet
//   footer-code.html         Code Injection, Footer: puts our page in place, the news data the ticker reads, the scripts
//   all-in-one/              the same two, with the stylesheet and scripts written inside (if Squarespace refuses a file)
//   pages/<url>.html         one per page: paste it into a Code Block on a blank page with that URL
//   pages.csv                every page: its title, URL, description and file, the main ones first
// Squarespace page addresses are one word (no slashes), so /story/x/ becomes /story-x and /es/section/world/ becomes
// /es-section-world. /search is Squarespace's own, so ours is /find. Links are changed to match, in the pages and in
// links the scripts make while you read.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = __dirname;
const src = path.join(root, process.env.OUT || 'dist');
const out = path.join(root, 'squarespace');
const FILES = process.env.SQS_FILES || '/s/'; // where Squarespace serves uploaded files
const SITE = (process.env.SQS_SITE || 'https://zspannetwork.com').replace(/\/+$/, '');

if (!process.env.SKIP_BUILD) execFileSync(process.execPath, [path.join(root, 'build.js')], { stdio: 'inherit', env: process.env });
const keep = new Set(['README.md']); // written by hand: kept when the kit is made again
if (fs.existsSync(out)) for (const f of fs.readdirSync(out)) if (!keep.has(f)) fs.rmSync(path.join(out, f), { recursive: true, force: true });
for (const d of ['upload', 'pages', 'all-in-one']) fs.mkdirSync(path.join(out, d), { recursive: true });

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
const rel = (f) => path.relative(src, f).split(path.sep).join('/');
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (rel, text) => fs.writeFileSync(path.join(out, rel), text);

// One page address in Squarespace form. The same function runs in the browser (it is copied into zspan.js).
function sqUrl(p) {
  var m = /^([^?#]*)(.*)$/.exec(String(p));
  var where = m[1], rest = m[2];
  if (where.charAt(0) !== '/' || where.charAt(1) === '/' || /^\/(s|assets|data|js|es\/data)\//.test(where) || /\.[a-z0-9]{2,5}$/i.test(where)) return p;
  var parts = where.split('/').filter(Boolean);
  if (parts[0] === 'search') parts[0] = 'find';
  if (parts[0] === 'es' && parts[1] === 'search') parts[1] = 'find';
  return '/' + parts.join('-') + rest;
}

// Pictures and videos: uploaded files all sit side by side, so only the file name is kept (they are all different).
const used = new Set();
const vtt = {};
for (const f of walk(path.join(src, 'assets', 'video')).filter((f) => f.endsWith('.vtt'))) vtt[path.basename(f)] = 'data:text/vtt;base64,' + fs.readFileSync(f).toString('base64');
const assetRe = /\/assets\/(?:[\w-]+\/)*([\w.-]+\.(?:webp|jpe?g|png|gif|svg|mp4|webm|vtt|woff2))/g;
const assets = (text) => text.replace(assetRe, (all, file) => {
  if (vtt[file]) return vtt[file];
  used.add(file);
  return FILES + file;
});
const fullUrls = (text) => text
  .replace(/https:\/\/zspan\.example(\/[^"'\s<)]*)?/g, (all, p) => SITE + (p ? sqUrl(p) : '/'))
  // Share links carry the address written for a link (https%3A%2F%2F...).
  .replace(/https%3A%2F%2Fzspan\.example((?:%2F[\w.~-]*)*)/g, (all, p) => encodeURIComponent(SITE + (p ? sqUrl(decodeURIComponent(p)) : '/')));
const links = (html) => html.replace(/(\s(?:href|action)=")(\/[^"]*)"/g, (all, a, p) => a + sqUrl(p.replace(/&amp;/g, '&')).replace(/&/g, '&amp;') + '"');

const skip = (file) => /^(es\/)?(admin|vault|newsletter\/thanks)\//.test(file) || !file.endsWith('.html');
const slugOf = (file) => {
  if (file === '404.html') return 'not-found';
  if (file === 'es/404.html') return 'es-not-found';
  const p = file.replace(/index\.html$/, '');
  return p ? sqUrl('/' + p).slice(1) : 'home';
};
const unent = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const kindOf = (file) => {
  const f = file.replace(/^es\//, '');
  if (f === 'index.html') return [1, 'Front page'];
  if (/^(section|latest|live|video|search)\/index\.html$/.test(f) || /^section\//.test(f) || f === 'live-updates/index.html') return [2, 'Main pages'];
  if (/^(story|live-updates)\//.test(f)) return [3, 'Stories and live coverage'];
  if (/^video\//.test(f)) return [4, 'Videos'];
  if (/^topic\//.test(f)) return [6, 'Topic pages'];
  return [5, 'About, newsletter and the rest'];
};

const rows = [];
const sizes = [];
let themeScript = '';
for (const f of walk(src)) {
  const file = rel(f);
  if (skip(file)) continue;
  const html = read(f);
  const [, bodyAttrs = '', body] = html.match(/<body([^>]*)>([\s\S]*)<\/body>/) || [];
  const bodyClass = (bodyAttrs.match(/class="([^"]*)"/) || [, ''])[1];
  if (!body) continue;
  const slug = slugOf(file);
  const es = /^\s*<html lang="es/.test(html.slice(html.indexOf('<html'))) || file.startsWith('es/');
  const title = unent((html.match(/<title>([\s\S]*?)<\/title>/) || [, 'zspan'])[1]);
  const desc = unent((html.match(/<meta name="description" content="([^"]*)"/) || [, ''])[1]);
  if (!themeScript) themeScript = (html.match(/<script>(\(function\(r\)\{r\.setAttribute\('data-js'[\s\S]*?)<\/script>/) || [])[1] || '';
  const words = (html.match(/<script type="application\/json" id="zspan-words">[\s\S]*?<\/script>/) || [''])[0];
  const ld = [...html.slice(0, html.indexOf('<body')).matchAll(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g)].map((m) => m[0]).join('\n');
  let page = body
    .replace(/<script src="[^"]*"[^>]*><\/script>\s*/g, '') // the scripts come once, from the footer code
    .replace(/<script>[\s\S]*?<\/script>\s*/g, ''); // plain inline scripts (JSON blocks have a type and stay)
  // Newsletter page: room for Squarespace's own sign-up box (see README). Without one, our form stays and sends you here.
  if (/^(es\/)?newsletter\/index\.html$/.test(file)) page = page.replace(/<form class="nl-form nl-form-big"[\s\S]*?<\/form>/, (form) => `<div class="sqs-slot" data-sqs-slot>${form}</div>`);
  // No RSS feed on Squarespace pages: the footer link goes.
  page = page.replace(/<a href="\/(es\/)?feed\.xml">[^<]*<\/a>/g, '');
  page = links(fullUrls(assets(page)));
  const block = `<!-- zspan page: ${slug}. Paste all of this into a Code Block on the page whose URL is /${slug}${slug === 'home' ? ', then Set as homepage' : ''} -->\n`
    + `<div id="zspan-page" data-lang="${es ? 'es' : 'en'}"${bodyClass ? ` data-body-class="${bodyClass}"` : ''} hidden>\n${words}\n${fullUrls(assets(ld))}\n${page.trim()}\n</div>\n`;
  write(`pages/${slug}.html`, block);
  sizes.push(block.length);
  const [order, group] = kindOf(file);
  rows.push({ order, group, title, slug, url: '/' + slug + (slug === 'home' ? ' (then Set as homepage)' : ''), desc, es, file: `pages/${slug}.html`, kb: Math.ceil(Buffer.byteLength(block) / 1024) });
}
rows.sort((a, b) => a.order - b.order || a.es - b.es || a.slug.localeCompare(b.slug));
const csv = (v) => '"' + String(v).replace(/"/g, '""') + '"';
write('pages.csv', ['Step,Group,Edition,Page title (SEO title),URL slug,SEO description,Paste this file,Size (KB)']
  .concat(rows.map((r, i) => [i + 1, r.group, r.es ? 'zspañol' : 'English', r.title, r.url, r.desc, r.file, r.kb].map(csv).join(','))).join('\n') + '\n');

// News data the scripts read (ticker, latest, live pages, search), inside the footer code. Pasting a new footer code
// is how the ticker gets new briefs on Squarespace.
const data = {};
for (const d of ['data', 'es/data']) if (fs.existsSync(path.join(src, d))) for (const f of walk(path.join(src, d)).filter((f) => f.endsWith('.json'))) {
  data[rel(f)] = JSON.parse(fullUrls(assets(read(f))));
}

// The stylesheet: fonts written inside it (no separate font files to upload or to be blocked), plus what keeps
// Squarespace's own type styles off our pages.
const font = (name) => 'data:font/woff2;base64,' + fs.readFileSync(path.join(src, 'assets', 'fonts', name)).toString('base64');
let css = read(path.join(src, 'site.css'))
  .replace("url('/assets/fonts/Archivo.woff2')", `url('${font('Archivo.woff2')}')`)
  .replace("url('/assets/fonts/Archivo-Italic-Wide.woff2')", `url('${font('Archivo-Italic-Wide.woff2')}')`);
if (/\/assets\/fonts\//.test(css)) throw new Error('A font in site.css was not packed in.');
css = assets(css);
// Dark mode follows the device only on our own pages (where the header sits right in <body>); here it sits in #zspan-app.
const hasMast = css.split(':has(> body > .mast)').length - 1;
if (hasMast < 1) throw new Error('site.css changed: update the dark-mode selector in squarespace.js.');
css = css.split(':has(> body > .mast)').join(':has(> body > #zspan-app > .mast)');
const guard = `/* zspan on Squarespace: Squarespace's own type styles stay off our pages (ours, further down, still win). */
:where(#zspan-app) :is(h1, h2, h3, h4, h5, h6, p, a, li, ul, ol, blockquote, figure, figcaption, small, strong, em, b, i, span, button, input, select, textarea, label, time, div, section, article, header, footer, nav, aside, main, table, td, th, dl, dt, dd) {
  font-family: revert; font-size: revert; font-weight: revert; font-style: revert; letter-spacing: revert; line-height: revert;
  text-transform: revert; text-decoration: revert; color: revert; text-align: revert; text-shadow: revert; }
:where(#zspan-app) :is(h4, h5, h6, blockquote, figure, dl, dd) { margin: revert; }
#zspan-app { background: var(--bg); color: var(--ink); font: 400 17px/1.5 var(--sans); min-height: 100vh;
  letter-spacing: normal; word-spacing: normal; text-transform: none; text-align: left; text-shadow: none; -webkit-font-smoothing: antialiased; }
html.zspan-take, html.zspan-take body { background: var(--bg); }
.sqs-slot .sqs-block { padding: 0; }
/* Squarespace's Newsletter block, dressed like our sign-up form. */
.sqs-slot.has-block { max-width: 560px; margin-top: 8px; }
#zspan-app .sqs-slot.has-block > form { display: none; }
#zspan-app .sqs-slot .sqs-block form { display: flex; flex-wrap: wrap; align-items: stretch; gap: 0; margin: 0; }
#zspan-app .sqs-slot :is(.newsletter-form-header, .newsletter-form-field-label, legend) { display: none; }
#zspan-app .sqs-slot :is(.newsletter-form-body, .newsletter-form-field-wrapper, .newsletter-form-fields-wrapper, .form-item, fieldset) { display: contents; }
#zspan-app .sqs-slot :is(input[type="email"], input[type="text"]) { flex: 1 1 200px; min-width: 0; height: 56px; margin: 0; padding: 0 14px; border: 2px solid var(--ink); border-right: 0;
  background: var(--surface); color: var(--ink); font: 600 16px var(--sans); }
#zspan-app .sqs-slot :is(button, input[type="submit"]) { height: 56px; margin: 0; padding: 0 22px; border: 0; background: var(--ink); color: var(--bg);
  font: 800 13px var(--sans); letter-spacing: .08em; text-transform: uppercase; white-space: nowrap; cursor: pointer; }
#zspan-app .sqs-slot :is(.newsletter-form-footnote, .form-submission-text) { flex-basis: 100%; margin-top: 10px; font-size: 13px; color: var(--ink-2); }
`;
css = css.replace(/(\n:root \{)/, '\n' + guard + '$1');
if (!css.includes('zspan on Squarespace')) throw new Error('Could not place the Squarespace styles in site.css.');
write('upload/zspan.css', css);

// The scripts, one file, in the order the pages load them, after a small part that makes them work on Squarespace.
const order = ['theme.js', 'site.js', 'ticker.js', 'story.js', 'player.js', 'shorts.js', 'latest.js', 'search.js', 'event.js', 'live.js'];
const have = fs.readdirSync(path.join(src, 'js')).filter((f) => f.endsWith('.js') && f !== 'vault.js');
for (const f of have) if (!order.includes(f)) order.push(f);
const shim = `/* zspan on Squarespace (made by squarespace.js). */
(function () {
  var sqUrl = ${sqUrl.toString()};
  window.zspanSqUrl = sqUrl;
  // Links the scripts make (or ones left in older form) go to the Squarespace page.
  var fix = function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var h = a.getAttribute('href'), n = h && sqUrl(h);
    if (n && n !== h) a.setAttribute('href', n);
  };
  ['pointerdown', 'focusin', 'click', 'auxclick', 'contextmenu'].forEach(function (k) { document.addEventListener(k, fix, true); });
  // The news data comes with the page (window.ZSPAN_DATA, in the footer code) instead of from /data/ files.
  var data = window.ZSPAN_DATA || {}, real = window.fetch && window.fetch.bind(window);
  if (real) window.fetch = function (url, opts) {
    var u = typeof url === 'string' ? url : url && url.url;
    var m = u && /^(?:https?:\\/\\/[^/]+)?\\/?((?:es\\/)?data\\/[\\w\\/.-]+\\.json)(?:[?#].*)?$/.exec(u);
    if (m && data[m[1]] && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve(new Response(JSON.stringify(data[m[1]]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return real(url, opts);
  };
  // Newsletter: Squarespace takes the sign-ups (its Newsletter block on the newsletter page). Our boxes elsewhere go there.
  window.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.hasAttribute || !form.hasAttribute('data-newsletter')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    var es = document.documentElement.getAttribute('lang') === 'es';
    var slot = document.querySelector('[data-sqs-slot].has-block');
    if (slot) { var box = slot.querySelector('input[type="email"], input[name="email"]'); if (box) { box.focus(); box.scrollIntoView({ block: 'center' }); } return; }
    location.href = es ? '/es-newsletter' : '/newsletter';
  }, true);
})();
`;
let js = shim + order.map((f) => `\n/* ---- ${f} ---- */\n` + assets(read(path.join(src, 'js', f)))).join('\n');
// latest.js: a click on a brief link while on the Latest page scrolls to it; the link is now /latest#b-... (or /es-latest#b-...).
const before = js;
js = js.replace('/^(?:\\/es)?\\/latest\\/#b-(.+)$/', '/^(?:\\/es[\\/-])?\\/?latest\\/?#b-(.+)$/');
if (js === before) throw new Error('latest.js changed: update the brief-link pattern in squarespace.js.');
write('upload/zspan.js', js);

// Uploads: every picture and video the pages, data, stylesheet and scripts use.
for (const file of used) {
  const from = walk(path.join(src, 'assets')).find((f) => path.basename(f) === file);
  if (!from) throw new Error('Missing asset: ' + file);
  fs.copyFileSync(from, path.join(out, 'upload', file));
}

// Code Injection.
const take = `(function(){var r=document.documentElement;try{if(window.top===window.self&&!/[?&]zspan=off\\b/.test(location.search))r.classList.add('zspan-take')}catch(e){}`
  // Spanish browsers opening the front page for the first time go to zspañol (a choice made with ES / EN is kept).
  + `try{if(location.pathname==='/'&&!/(^|; )nf_lang=/.test(document.cookie)&&/^es\\b/i.test(navigator.language||'')&&r.classList.contains('zspan-take'))location.replace('/es')}catch(e){}})();`;
const headStyle = `<style>html.zspan-take body:has(#zspan-page) #siteWrapper,html.zspan-take body:has(#zspan-app) #siteWrapper{display:none!important}</style>`;
const headTop = `<!-- zspan: Code Injection, HEADER. Paste all of this. -->
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#b5a4e2">
<script>${take}</script>
<script>${themeScript}</script>
${headStyle}
`;
const mover = `(function(){var r=document.documentElement,p=document.getElementById('zspan-page');if(!p||!r.classList.contains('zspan-take'))return;`
  + `r.setAttribute('lang',p.getAttribute('data-lang')==='es'?'es':'en');var app=document.createElement('div');app.id='zspan-app';`
  + `var bc=p.getAttribute('data-body-class');if(bc)document.body.className+=' '+bc;`
  + `while(p.firstChild)app.appendChild(p.firstChild);document.body.insertBefore(app,document.body.firstChild);`
  + `var slot=app.querySelector('[data-sqs-slot]'),b=slot&&document.querySelector('#siteWrapper .sqs-block-newsletter, #siteWrapper .newsletter-block');`
  + `if(b){slot.appendChild(b);slot.classList.add('has-block')}})();`;
const dataScript = `<script>window.ZSPAN_DATA=${JSON.stringify(data).replace(/</g, '\\u003c')};</script>`;
const footTop = `<!-- zspan: Code Injection, FOOTER. Paste all of this. To give the ticker new briefs, paste a new copy. -->
<script>${mover}</script>
${dataScript}
`;
write('header-code.html', headTop + `<link rel="stylesheet" href="${FILES}zspan.css">\n`);
write('footer-code.html', footTop + `<script src="${FILES}zspan.js"></script>\n`);
write('all-in-one/header-code.html', headTop + `<style>\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>\n`);
write('all-in-one/footer-code.html', footTop + `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>\n`);

const kb = (f) => Math.round(fs.statSync(path.join(out, f)).size / 1024);
console.log(`Squarespace kit in squarespace/: ${rows.length} pages (largest ${Math.round(Math.max(...sizes) / 1024)} KB), ${used.size + 2} files to upload `
  + `(zspan.css ${kb('upload/zspan.css')} KB, zspan.js ${kb('upload/zspan.js')} KB), footer code ${kb('footer-code.html')} KB.`);
