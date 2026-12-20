#!/usr/bin/env node
// Makes a click-around copy of the whole site that works from ONE page, for places that can only
// open a single page (a shared preview, a file opened from disk). The real site is still `node build.js`.
//   node preview.js   builds dist/ first, then writes dist-preview/
// The Spanish edition (zspañol, dist/es/) gets a page of its own, es.html: each page keeps its own header and
// menus, and the ES / EN switch goes from one to the other (index.html#story-x <-> es.html#es-story-x).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = __dirname;
const name = process.env.OUT || 'dist'; // OUT=dist-x builds dist-x/ and dist-x-preview/, so several can run side by side
const src = path.join(root, name);
const out = path.join(root, name + '-preview');

execFileSync(process.execPath, [path.join(root, 'build.js')], { stdio: 'inherit', env: { ...process.env, OUT: name } });
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'p'), { recursive: true });

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
const rel = (f) => path.relative(src, f).split(path.sep).join('/');
// Paths that start at the site's root become paths beside the one page.
const relHtml = (h) => h.replace(/(["'(]|&quot;|&#39;)\/(assets\/|js\/|data\/|site\.css)/g, '$1$2');
const relJs = (j) => j.replace(/(['"`])\/(data|assets|js)\//g, '$1$2/');
const relCss = (c) => c.replace(/url\((['"]?)\/assets\//g, 'url($1assets/');

const nameOf = (file) => {
  if (file === '404.html') return 'not-found';
  if (file === 'es/404.html') return 'es-not-found';
  const p = file.replace(/index\.html$/, '').replace(/\/+$/, '');
  return p ? p.replace(/\//g, '-') : 'home';
};

const routes = [], esRoutes = [];
const scripts = new Set();
let shell = '', esShell = '';
for (const f of walk(src).filter((f) => f.endsWith('.html'))) {
  const file = rel(f);
  const html = fs.readFileSync(f, 'utf8');
  const name = nameOf(file);
  if (!/^[a-z0-9-]+$/i.test(name)) { console.warn('Skipped (name not usable in a preview link): ' + file); continue; }
  const m = html.match(/<main id="main">([\s\S]*)<\/main>/);
  if (!m) continue;
  const title = (html.match(/<title>([\s\S]*?)<\/title>/) || [, 'zspan'])[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  // Which menu links are marked as the current page, anywhere in the frame around <main>.
  const frame = html.slice(0, html.indexOf('<main id="main">')) + html.slice(html.lastIndexOf('</main>'));
  const current = [...new Set([...frame.matchAll(/<a[^>]*href="([^"]+)"[^>]*aria-current="page"/g)].map((x) => x[1]))];
  for (const s of html.matchAll(/<script src="\/js\/([^"?]+)[^"]*"[^>]*><\/script>/g)) scripts.add(s[1]);
  // Where this page's ES / EN switch goes: the router points the header's switch there when the page is shown.
  const alt = (frame.match(/<a class="lang-link" href="([^"]+)"/) || [])[1] || '';
  fs.writeFileSync(path.join(out, 'p', name + '.json'), '[\n' + JSON.stringify({ title, current, alt, html: relHtml(m[1]) }) + '\n]\n');
  (file.startsWith('es/') ? esRoutes : routes).push(name);
  if (name === 'home') shell = html;
  if (name === 'es') esShell = html;
}
if (!shell) throw new Error('The home page is missing from dist/.');

// The one page: the home page, with every page script loaded once and the router last.
// ZSPAN_SHELL: this page's home and "not found" routes, and the other edition's page and routes.
const order = ['site.js', 'ticker.js', ...[...scripts].filter((s) => s !== 'site.js' && s !== 'ticker.js')];
function onePage(html, own, other) {
  const homeNav = [...new Set([...(html.slice(0, html.indexOf('<main id="main">')) + html.slice(html.lastIndexOf('</main>'))).matchAll(/<a[^>]*href="([^"]+)"[^>]*aria-current="page"/g)].map((x) => x[1]))];
  return relHtml(html
    .replace(/<script src="\/js\/[^"]+"[^>]*><\/script>\s*/g, '')
    .replace(/<link rel="canonical"[^>]*>\s*/, '').replace(/<link rel="alternate"[^>]*>\s*/g, '')
    .replace(/<title>[\s\S]*?<\/title>/, own.title)
    .replace('</body>', `<style>.pv-toast{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);background:#14121a;color:#fff;font-weight:800;font-size:13px;letter-spacing:.04em;padding:12px 18px;z-index:200}.is-target{scroll-margin-top:130px}</style>
<script>window.ZSPAN_ROUTES=${JSON.stringify(own.routes)};window.ZSPAN_HOME_NAV=${JSON.stringify(homeNav)};window.ZSPAN_SHELL=${JSON.stringify({ home: own.home, missing: own.missing, other })};</script>
${order.map((s) => `<script src="js/${s}" defer></script>`).join('\n')}
<script src="js/preview-router.js" defer></script>
</body>`));
}
const en = { page: 'index.html', routes, home: 'home', missing: 'not-found', title: '<title>Zspan news site mock-up</title>\n<meta name="claude:search" content="A click-around mock-up of the zspan news site: a white news front page with lavender accents, a live updates ticker, stories, live coverage pages, a video hub with a shorts viewer and a live TV page, in English and Spanish, with a dark mode. Open stories, sections, video and search from the menu. All stories are sample filler.">' };
const es = { page: 'es.html', routes: esRoutes, home: 'es', missing: 'es-not-found', title: '<title>zspañol: maqueta del sitio de noticias</title>\n<meta name="claude:search" content="A click-around mock-up of zspañol, the Spanish edition of the zspan news site. All stories are sample filler.">' };
fs.writeFileSync(path.join(out, 'index.html'), onePage(shell, en, esShell ? { page: es.page, routes: es.routes } : null));
if (esShell) fs.writeFileSync(path.join(out, 'es.html'), onePage(esShell, es, { page: en.page, routes: en.routes }));

fs.writeFileSync(path.join(out, 'site.css'), relCss(fs.readFileSync(path.join(src, 'site.css'), 'utf8')));
for (const dir of ['js', 'assets', 'data', 'es/data']) if (fs.existsSync(path.join(src, dir))) fs.cpSync(path.join(src, dir), path.join(out, dir), { recursive: true });
for (const f of walk(path.join(out, 'js'))) fs.writeFileSync(f, relJs(fs.readFileSync(f, 'utf8')));
fs.writeFileSync(path.join(out, 'js', 'preview-router.js'), fs.readFileSync(path.join(root, 'preview', 'router.js'), 'utf8'));
// Page data that carries site-root paths to pictures.
for (const d of ['data', 'es/data'].filter((d) => fs.existsSync(path.join(out, d)))) for (const f of walk(path.join(out, d)).filter((f) => f.endsWith('.json'))) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/"\/assets\//g, '"assets/'));
// Caption files go inside the pages that use them: some preview hosts refuse to serve .vtt files.
const vttDir = path.join(out, 'assets', 'video');
const vtt = {};
if (fs.existsSync(vttDir)) for (const f of fs.readdirSync(vttDir).filter((f) => f.endsWith('.vtt'))) {
  vtt[f] = 'data:text/vtt;base64,' + fs.readFileSync(path.join(vttDir, f)).toString('base64');
  fs.rmSync(path.join(vttDir, f));
}
if (Object.keys(vtt).length) for (const f of walk(out).filter((f) => /\.(html|json)$/.test(f))) {
  const text = fs.readFileSync(f, 'utf8');
  const next = text.replace(/\/?assets\/video\/([\w.-]+\.vtt)/g, (all, file) => vtt[file] || all);
  if (next !== text) fs.writeFileSync(f, next);
}

console.log(`Preview: ${routes.length} pages in ${name}-preview/ (open its index.html through any web server)${esRoutes.length ? `, and the ${esRoutes.length} Spanish pages from es.html` : ''}`);
