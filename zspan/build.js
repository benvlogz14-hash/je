#!/usr/bin/env node
// Builds the zspan site: reads content/, writes plain HTML into dist/. No dependencies.
//   node build.js          build once
//   node build.js --serve  build, then serve dist/ on http://localhost:4173 (rebuilds on change)
const fs = require('fs');
const path = require('path');
const root = __dirname;
const out = path.resolve(root, process.env.OUT || 'dist'); // OUT=dist-x lets several builds run side by side
// CONTENT=some/folder builds from another content folder (handy for trying things without touching content/).
const contentDir = path.resolve(root, process.env.CONTENT || 'content');
const inContent = (f) => path.join(contentDir, f.replace(/^content\//, ''));
const read = (f) => JSON.parse(fs.readFileSync(inContent(f), 'utf8'));
const write = (rel, text) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const copyDir = (from, to) => { if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true }); };

function load() {
  const site = read('content/site.json');
  const dir = inContent('content/articles');
  site.articles = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ slug: f.replace(/\.json$/, ''), ...read('content/articles/' + f) }))
    .sort((a, b) => new Date(b.updated || b.published) - new Date(a.updated || a.published));
  site.briefs = read('content/briefs.json').sort((a, b) => new Date(b.time) - new Date(a.time));
  site.videos = read('content/videos.json').sort((a, b) => new Date(b.published) - new Date(a.published));
  site.live = read('content/live.json');
  // Live coverage of one event (AP-style live updates pages): content/events/<url-name>.json
  const evDir = inContent('content/events');
  site.events = (fs.existsSync(evDir) ? fs.readdirSync(evDir) : []).filter((f) => f.endsWith('.json')).map((f) => {
    const e = { slug: f.replace(/\.json$/, ''), ...read('content/events/' + f) };
    e.entries = (e.entries || []).sort((a, b) => new Date(b.time) - new Date(a.time));
    e.updated = e.entries.length ? e.entries[0].time : (e.updated || e.started);
    return e;
  }).sort((a, b) => (b.status === 'live') - (a.status === 'live') || new Date(b.updated) - new Date(a.updated));
  site.liveEvents = site.events.filter((e) => e.status === 'live');
  site.buildId = Date.now().toString(36);
  // Topics come from each story's tags; a few catch-all tags are not topics.
  const notTopics = new Set(['sample', 'placeholder', 'lead']);
  const slugify = (t) => String(t).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const names = site.topicNames || {};
  site.topics = {};
  for (const a of site.articles) {
    const words = (a.body || []).map((b) => (typeof b === 'string' ? b : [b.h, b.quote, ...(b.list || [])].filter(Boolean).join(' '))).join(' ').split(/\s+/).filter(Boolean).length;
    a.readMins = Math.max(1, Math.round(words / 220));
    a.topics = [];
    for (const tag of a.tags || []) {
      const slug = slugify(tag);
      if (!slug || notTopics.has(slug)) continue;
      const t = site.topics[slug] || (site.topics[slug] = { slug, name: names[slug] || String(tag).charAt(0).toUpperCase() + String(tag).slice(1), articles: [] });
      t.articles.push(a);
      a.topics.push(t);
    }
  }
  // The trending line under the sections: live coverage first, then the topics picked in site.json.
  site.trending = (site.trending || []).map((t) => ({ label: t.label, href: t.href || `/topic/${slugify(t.topic || t.label)}/` }));
  site.sectionTopics = (id) => { const seen = new Set(); return site.articles.filter((a) => a.section === id).flatMap((a) => a.topics).filter((t) => !seen.has(t.slug) && seen.add(t.slug)); };
  // Front page order: stories with a "featured" number first (1 = the lead), then newest.
  site.front = [...site.articles].sort((a, b) => (a.featured || 99) - (b.featured || 99));
  site.bySection = (id) => site.articles.filter((a) => a.section === id);
  return site;
}

function build() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(root) && !k.includes('node_modules')) delete require.cache[k];
  const site = load();
  fs.rmSync(out, { recursive: true, force: true });
  const t = (name) => require('./templates/' + name);
  const pages = []; // every template returns [{ path: 'story/x/index.html', html }]
  for (const name of fs.readdirSync(path.join(root, 'templates')).filter((f) => f.endsWith('.js') && f !== 'layout.js')) {
    const made = t(name)(site, t('layout.js'));
    for (const p of [].concat(made || [])) { write(p.path, p.html); pages.push(p.path); }
  }
  const css = fs.readdirSync(path.join(root, 'css')).filter((f) => f.endsWith('.css')).sort().map((f) => fs.readFileSync(path.join(root, 'css', f), 'utf8')).join('\n');
  write('site.css', css);
  copyDir(path.join(root, 'js'), path.join(out, 'js'));
  copyDir(path.join(root, 'assets'), path.join(out, 'assets'));
  // Data the pages re-read while open (ticker, live player) without a full reload.
  const secName = (id) => (site.sections.find((x) => x.id === id) || { name: id || '' }).name;
  write('data/briefs.json', JSON.stringify(site.briefs.map((b) => ({ ...b, sectionName: secName(b.section) }))));
  write('data/live.json', JSON.stringify(site.live));
  for (const e of site.events) write(`data/events/${e.slug}.json`, JSON.stringify(e));
  console.log(`Built ${pages.length} pages into ${path.relative(root, out) || '.'}/`);
  return pages;
}

function serve(port = 4173) {
  const http = require('http');
  const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', xml: 'application/xml', mp4: 'video/mp4', txt: 'text/plain' };
  http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    let f = path.join(out, p);
    if (!f.startsWith(out)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404, { 'content-type': types.html }); return res.end(fs.existsSync(path.join(out, '404.html')) ? fs.readFileSync(path.join(out, '404.html')) : 'Not found'); }
    res.writeHead(200, { 'content-type': types[path.extname(f).slice(1)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  }).listen(port, () => console.log(`zspan is at http://localhost:${port}`));
  let timer;
  for (const d of ['content', 'content/articles', 'content/events', 'templates', 'css', 'js', 'lib'].filter((d) => fs.existsSync(path.join(root, d)))) fs.watch(path.join(root, d), () => { clearTimeout(timer); timer = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 150); });
}

if (require.main === module) { build(); if (process.argv.includes('--serve')) serve(Number(process.env.PORT) || 4173); }
module.exports = { build, load };
