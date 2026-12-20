#!/usr/bin/env node
// Makes a click-around copy of the whole site that works from ONE page, for places that can only
// open a single page (a shared preview, a file opened from disk). The real site is still `node build.js`.
//   node preview.js   builds dist/ first, then writes dist-preview/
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
  const p = file.replace(/index\.html$/, '').replace(/\/+$/, '');
  return p ? p.replace(/\//g, '-') : 'home';
};

const routes = [];
const scripts = new Set();
let shell = '';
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
  fs.writeFileSync(path.join(out, 'p', name + '.json'), '[\n' + JSON.stringify({ title, current, html: relHtml(m[1]) }) + '\n]\n');
  routes.push(name);
  if (name === 'home') shell = html;
}
if (!shell) throw new Error('The home page is missing from dist/.');

// The one page: the home page, with every page script loaded once and the router last.
const order = ['site.js', 'ticker.js', ...[...scripts].filter((s) => s !== 'site.js' && s !== 'ticker.js')];
const homeNav = [...new Set([...(shell.slice(0, shell.indexOf('<main id="main">')) + shell.slice(shell.lastIndexOf('</main>'))).matchAll(/<a[^>]*href="([^"]+)"[^>]*aria-current="page"/g)].map((x) => x[1]))];
shell = shell
  .replace(/<script src="\/js\/[^"]+"[^>]*><\/script>\s*/g, '')
  .replace(/<link rel="canonical"[^>]*>\s*/, '').replace(/<link rel="alternate"[^>]*>\s*/, '')
  .replace(/<title>[\s\S]*?<\/title>/, '<title>Zspan news site mock-up</title>\n<meta name="claude:search" content="A click-around mock-up of the zspan news site: a white news front page with lavender accents, a live updates ticker, stories, live coverage pages, a video hub and a live TV page. Open stories, sections, video and search from the menu. All stories are sample filler.">')
  .replace('</body>', `<style>.pv-toast{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);background:#14121a;color:#fff;font-weight:800;font-size:13px;letter-spacing:.04em;padding:12px 18px;z-index:200}.is-target{scroll-margin-top:130px}</style>
<script>window.ZSPAN_ROUTES=${JSON.stringify(routes)};window.ZSPAN_HOME_NAV=${JSON.stringify(homeNav)};</script>
${order.map((s) => `<script src="js/${s}" defer></script>`).join('\n')}
<script src="js/preview-router.js" defer></script>
</body>`);
fs.writeFileSync(path.join(out, 'index.html'), relHtml(shell));

fs.writeFileSync(path.join(out, 'site.css'), relCss(fs.readFileSync(path.join(src, 'site.css'), 'utf8')));
for (const dir of ['js', 'assets', 'data']) if (fs.existsSync(path.join(src, dir))) fs.cpSync(path.join(src, dir), path.join(out, dir), { recursive: true });
for (const f of walk(path.join(out, 'js'))) fs.writeFileSync(f, relJs(fs.readFileSync(f, 'utf8')));
fs.writeFileSync(path.join(out, 'js', 'preview-router.js'), fs.readFileSync(path.join(root, 'preview', 'router.js'), 'utf8'));
// Page data that carries site-root paths to pictures.
for (const f of walk(path.join(out, 'data')).filter((f) => f.endsWith('.json'))) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/"\/assets\//g, '"assets/'));

console.log(`Preview: ${routes.length} pages in ${name}-preview/ (open its index.html through any web server)`);
