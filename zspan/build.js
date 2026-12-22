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

// Content can be one file holding a list (content/briefs.json) and/or a folder with one file per item
// (content/briefs/<name>.json, what the browser editor at /admin/ writes). Both are read and merged.
function readList(name) {
  const items = [];
  const file = inContent(`content/${name}.json`);
  if (fs.existsSync(file)) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    items.push(...(Array.isArray(raw) ? raw : raw[name] || []));
  }
  const dir = inContent(`content/${name}`);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      items.push({ _file: f.replace(/\.json$/, ''), ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) });
    }
  }
  return items;
}
const shortHash = (text) => require('crypto').createHash('sha1').update(String(text)).digest('hex').slice(0, 8);
const TAKEN = new Set(['admin', 'assets', 'corrections', 'data', 'es', 'js', 'latest', 'live', 'live-updates', 'netlify', 'newsletter', 'people', 'saved', 'search', 'section', 'story', 'support', 'topic', 'vault', 'video', '404', 'index']);
const parts = require('./lib/parts'); // tables, galleries, tabs and the other bigger parts of a story
const isDraft = (x) => x && (x.draft === true || x.hidden === true);
// A story also stays off the site while it waits for someone to approve it, and until its time comes when it is
// scheduled (its "published" time is still ahead). netlify/functions/publish-due.mjs builds the site again at that time.
const now = Date.now(), due = [];
const later = (x) => { const at = x && x.published ? new Date(x.published).getTime() : NaN; if (!(at > now) || isDraft(x)) return false; due.push(at); return true; };
const waiting = (x) => { const r = x && x.review; return !!r && (r.state === 'waiting' || r.state === 'changes' || (r.state === 'approved' && !!r.byId && r.byId === r.okById)); }; // nobody approves their own story

// The browser editor writes story and live-entry bodies as typed blocks ({ type: 'paragraph', text }).
// Templates read the short form (a string is a paragraph, { h }, { quote, by }, ...), so turn one into the other.
function block(b) {
  if (typeof b === 'string' || !b || !b.type || parts.is(b)) return b;
  switch (b.type) {
    case 'paragraph': return b.size && b.text ? { p: b.text, size: b.size } : b.text || '';
    case 'subhead': return { h: b.text || '', ...(b.level === 3 ? { level: 3 } : {}), ...(b.size ? { size: b.size } : {}), ...(b.anchor ? { anchor: b.anchor } : {}) };
    case 'quote': return { quote: b.text || '', by: b.by || '', ...(b.size ? { size: b.size } : {}) };
    case 'list': return { list: (b.items || []).map((i) => (typeof i === 'string' ? i : i && i.text) || '').filter(Boolean), ...(b.numbered ? { numbered: true } : {}), ...(b.size ? { size: b.size } : {}) };
    case 'button': return { button: b.label || '', href: b.href || '' };
    case 'video': return { video: b.id || b.video || '' };
    case 'youtube': return { youtube: b.id || '', caption: b.caption || '', poster: b.poster || '' };
    case 'vimeo': return { vimeo: b.id || '', caption: b.caption || '', poster: b.poster || '' };
    case 'embed': return { embed: b.url || '', caption: b.caption || '' };
    case 'image': return { image: b.src || b.image || '', alt: b.alt || '', credit: b.credit || '', caption: b.caption || '' };
    default: { const { type, ...rest } = b; return rest; }
  }
}
const blocks = (list) => (Array.isArray(list) ? list.map(block).filter((b) => b !== '' && b != null) : []);
// Lists of short text from the editor can come back as [{ text }] instead of ['...'].
const texts = (list) => (Array.isArray(list) ? list.map((i) => (typeof i === 'string' ? i : i && (i.text || i.point)) || '').filter(Boolean) : list);

// zspañol, the Spanish edition (/es/). content/es/ holds Spanish versions of the words only, under the same file names
// as content/ (content/es/articles/<url-name>.json and so on). Each is laid over its English twin, so pictures, times,
// videos, links and anything not translated come from English and stay in step as the founders publish.
// Never taken from a Spanish file: the fields below (what a thing is, when, where it links, which picture or video).
const KEEP_ENGLISH = new Set(['slug', 'id', 'url', 'href', 'link', 'section', 'tags', 'format', 'featured', 'event', 'story', 'stories', 'videoId',
  'published', 'updated', 'started', 'time', 'date', 'status', 'kind', 'breaking', 'draft', 'hidden', 'duration', 'on', 'sample', 'loop',
  'src', 'hlsUrl', 'youtubeId', 'vimeoId', 'embedUrl', 'captions', 'image', 'imageCredit', 'poster', 'posterCredit', 'photo', 'email', 'former', 'where']);
// Lists matched by name (in the English order) rather than by position.
const MATCH = { sections: ['id'], trending: ['topic', 'href'], entries: ['id', 'time'], schedule: ['time'] };
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const topicMap = (x) => (Array.isArray(x) ? Object.fromEntries(x.filter(Boolean).map((t) => [String(t.slug || t.name).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''), t.name])) : isObj(x) ? x : {});
function over(en, es, field = '') {
  if (es == null) return en;
  if (field === 'body') return mediaFromEnglish(blocks(en), blocks(es));
  if (field === 'topicNames') return { ...topicMap(en), ...topicMap(es) };
  if (Array.isArray(en) && Array.isArray(es) && en.length && en.every(isObj) && es.every(isObj)) {
    const key = (MATCH[field] || []).find((k) => es.some((x) => x[k] != null));
    if (key) {
      const mine = new Map(es.filter((x) => x[key] != null).map((x) => [String(x[key]), x]));
      return en.map((x) => (x[key] != null && mine.has(String(x[key])) ? over(x, mine.get(String(x[key]))) : x));
    }
    return en.map((x, i) => (i < es.length ? over(x, es[i]) : x)); // by position: sources, corrections
  }
  if (isObj(en) && isObj(es)) {
    const out = { ...en };
    for (const k of Object.keys(es)) if (!KEEP_ENGLISH.has(k)) out[k] = over(en[k], es[k], k);
    // Words about a picture only while it is the same picture (a new English picture keeps its English words).
    for (const [pic, words] of [['image', ['imageAlt', 'imageCaption']], ['poster', ['posterAlt']]]) {
      if (es[pic] !== en[pic]) for (const w of words) if (w in es) { if (w in en) out[w] = en[w]; else delete out[w]; }
    }
    return out;
  }
  return Array.isArray(en) && !Array.isArray(es) ? en : es;
}
// A Spanish story body is used as written, but each picture or video in it comes from the English body (the same kind,
// in the same order), so a picture swapped in English is swapped in Spanish too. Its Spanish caption and alt text
// are kept while it is the same picture or video.
const MEDIA = ['video', 'image', 'youtube', 'vimeo', 'embed'];
const mediaKind = (b) => (isObj(b) ? MEDIA.find((k) => b[k]) || '' : '');
function mediaFromEnglish(en, es) {
  const pool = {}, seen = {};
  for (const b of en) { const k = mediaKind(b); if (k) (pool[k] = pool[k] || []).push(b); }
  return es.map((b) => {
    const k = mediaKind(b);
    if (!k) return b;
    seen[k] = (seen[k] || 0) + 1;
    const twin = (pool[k] || [])[seen[k] - 1];
    if (!twin) return null; // the English story no longer has it
    if (String(twin[k]) !== String(b[k])) return twin;
    const out = { ...twin };
    for (const w of ['alt', 'caption']) if (typeof b[w] === 'string' && b[w].trim()) out[w] = b[w];
    return out;
  }).filter(Boolean);
}

function load(lang = 'en') {
  const es = lang === 'es';
  const i18n = require('./lib/i18n');
  // In Spanish: the Spanish file laid over the English one. `mark`: note when there is none (shown with "En inglés").
  const spanish = (rel, en, mark) => {
    if (!es) return en;
    const f = path.join(contentDir, 'es', rel);
    if (!fs.existsSync(f)) { if (mark && en) en.inEnglish = true; return en; }
    try {
      const own = JSON.parse(fs.readFileSync(f, 'utf8')), both = over(en, own);
      if (own.title && both) for (const k of ['seoTitle', 'seoDescription']) if (!own[k]) delete both[k]; // never the English words for search engines on a Spanish story
      return both;
    } catch (e) { console.warn(`content/es/${rel}: could not be read (${e.message}), so the English is shown.`); if (mark && en) en.inEnglish = true; return en; }
  };
  const local = es ? i18n.localize : (p) => p; // links to our own pages stay inside /es/ in Spanish
  const site = spanish('site.json', read('content/site.json'));
  site.lang = lang;
  const dir = inContent('content/articles');
  site.articles = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => spanish('articles/' + f, { slug: f.replace(/\.json$/, ''), ...read('content/articles/' + f) }, true))
    .filter((a) => !isDraft(a) && !waiting(a) && !later(a))
    .map((a) => ({ ...a, body: blocks(a.body), keyPoints: texts(a.keyPoints), unknowns: texts(a.unknowns), tags: texts(a.tags) || [],
      ...(es && Array.isArray(a.sources) ? { sources: a.sources.map((s) => (isObj(s) && s.url ? { ...s, url: local(s.url) } : s)) } : {}) }))
    .sort((a, b) => new Date(b.updated || b.published) - new Date(a.updated || a.published));
  // One file per item: the Spanish file has the same name (content/es/briefs/<name>.json).
  const perFile = (kind) => (x) => (x._file ? spanish(`${kind}/${x._file}.json`, x, true) : (es && (x.inEnglish = true), x));
  site.briefs = readList('briefs').map(perFile('briefs')).filter((b) => !isDraft(b) && b.text && b.time)
    .map((b) => ({ ...b, id: String(b.id || b._file || shortHash(b.time + b.text)), ...(es && b.link ? { link: local(b.link) } : {}) }))
    .sort((a, b) => new Date(b.time) - new Date(a.time));
  site.videos = readList('videos').map(perFile('videos')).filter((v) => !isDraft(v))
    .map((v) => ({ ...v, id: String(v.id || v._file) }))
    .sort((a, b) => new Date(b.published) - new Date(a.published));
  for (const x of [...site.briefs, ...site.videos]) delete x._file;
  site.live = spanish('live.json', read('content/live.json'));
  // Live coverage of one event (AP-style live updates pages): content/events/<url-name>.json
  const evDir = inContent('content/events');
  site.events = (fs.existsSync(evDir) ? fs.readdirSync(evDir) : []).filter((f) => f.endsWith('.json')).map((f) => {
    const e = spanish('events/' + f, { slug: f.replace(/\.json$/, ''), ...read('content/events/' + f) }, true);
    if (es && e.next && e.next.href) e.next = { ...e.next, href: local(e.next.href) };
    e.summary = texts(e.summary); e.unknowns = texts(e.unknowns);
    e.entries = (e.entries || []).filter((x) => !isDraft(x))
      // An update without an id gets a time-based one in lib/event.js, so editing its text never changes its link.
      .map((x) => ({ ...x, body: blocks(x.body), id: x.id != null && String(x.id).trim() ? String(x.id) : '' }))
      .sort((a, b) => new Date(b.time) - new Date(a.time));
    e.updated = e.entries.length ? e.entries[0].time : (e.updated || e.started);
    return e;
  }).filter((e) => !isDraft(e))
    .sort((a, b) => (b.status === 'live') - (a.status === 'live') || new Date(b.updated) - new Date(a.updated));
  site.liveEvents = site.events.filter((e) => e.status === 'live');
  // Pages written in the website editor: content/pages/<name>.json (templates/custom.js draws them). A name that would
  // land on one of the site's own addresses is refused.
  const pgDir = inContent('content/pages');
  site.pages = (fs.existsSync(pgDir) ? fs.readdirSync(pgDir) : []).filter((f) => /^[a-z0-9][a-z0-9-]*\.json$/.test(f))
    .map((f) => ({ ...spanish('pages/' + f, JSON.parse(fs.readFileSync(path.join(pgDir, f), 'utf8')), true), slug: f.replace(/\.json$/, '') }))
    .filter((p) => { if (TAKEN.has(p.slug)) console.warn(`content/pages/${p.slug}.json: /${p.slug}/ is one of the site's own pages, so this one is left out.`); return p.title && !isDraft(p) && !TAKEN.has(p.slug); })
    .map((p) => ({ ...p, body: blocks(p.body) }));
  // The people on the site: content/people/<name>.json (templates/people.js; bylines link to them, lib/reader.js).
  const ppDir = inContent('content/people');
  site.people = (fs.existsSync(ppDir) ? fs.readdirSync(ppDir) : []).filter((f) => /^[a-z0-9][a-z0-9-]*\.json$/.test(f))
    .map((f) => { const p = JSON.parse(fs.readFileSync(path.join(ppDir, f), 'utf8')); return { ...spanish('people/' + f, p, true), byline: p.byline || p.name, sections: texts(p.sections) || [], slug: f.replace(/\.json$/, '') }; })
    .filter((p) => p.name && !isDraft(p)).sort((a, b) => (a.order || 99) - (b.order || 99) || a.name.localeCompare(b.name));
  site.buildId = Date.now().toString(36);
  // Topics come from each story's tags; a few catch-all tags are not topics.
  const notTopics = new Set(['sample', 'placeholder', 'lead']);
  const slugify = (t) => String(t).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // Topic display names: an object { slug: name } or, from the editor, a list [{ slug, name }].
  const names = Array.isArray(site.topicNames) ? Object.fromEntries(site.topicNames.map((t) => [slugify(t.slug || t.name), t.name])) : site.topicNames || {};
  site.topics = {};
  for (const a of site.articles) {
    // Word count and reading time from the story's own text (lib/reading.js); a story shown in English in zspañol reads at English speed.
    const reading = require('./lib/reading').readingTime(a, site.lang === 'es' && !a.inEnglish ? 'es' : 'en');
    a.words = reading.words;
    a.readSecs = reading.seconds;
    a.readMins = reading.minutes;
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
  site.trending = (site.trending || []).map((t) => ({ label: t.label, href: local(t.href || `/topic/${slugify(t.topic || t.label)}/`) }));
  if (es) { // a topic with no Spanish name shows its English one: say which, so they can be added to content/es/site.json
    let mine = {};
    try { mine = topicMap(JSON.parse(fs.readFileSync(path.join(contentDir, 'es', 'site.json'), 'utf8')).topicNames); } catch (e) { /* no Spanish settings yet */ }
    const left = Object.keys(site.topics).filter((s) => !mine[s]);
    if (left.length) console.warn(`zspañol: these topics have no Spanish name yet (topicNames in content/es/site.json): ${left.join(', ')}`);
  }
  site.sectionTopics = (id) => { const seen = new Set(); return site.articles.filter((a) => a.section === id).flatMap((a) => a.topics).filter((t) => !seen.has(t.slug) && seen.add(t.slug)); };
  // Front page order: stories with a "featured" number first (1 = the lead), then newest.
  site.front = [...site.articles].sort((a, b) => (a.featured || 99) - (b.featured || 99));
  site.bySection = (id) => site.articles.filter((a) => a.section === id);
  return site;
}

// The Spanish edition is every page again under es/, except these: the editor's lock, and files that exist once.
const ENGLISH_ONLY = new Set(['vault.js']);
const ONCE = new Set(['robots.txt', 'sitemap.xml']);

function build() {
  for (const k of Object.keys(require.cache)) if (k.startsWith(root) && !k.includes('node_modules')) delete require.cache[k];
  const i18n = require('./lib/i18n');
  i18n.setWords(fs.existsSync(inContent('content/words.json')) ? read('content/words.json') : null); // wording changed in the website editor
  i18n.use('en');
  const site = load();
  fs.rmSync(out, { recursive: true, force: true });
  const t = (name) => require('./templates/' + name);
  const pages = []; // every template returns [{ path: 'story/x/index.html', html }]
  // One edition: its pages, then the data its pages re-read while open (ticker, live player) without a full reload.
  const draw = (s, prefix) => {
    i18n.use(s.lang, s);
    for (const name of fs.readdirSync(path.join(root, 'templates')).filter((f) => f.endsWith('.js') && f !== 'layout.js')) {
      if (prefix && ENGLISH_ONLY.has(name)) continue;
      const made = t(name)(s, t('layout.js'));
      for (const p of [].concat(made || [])) { if (prefix && ONCE.has(p.path)) continue; write(prefix + p.path, p.html); pages.push(prefix + p.path); }
    }
    const secName = (id) => (s.sections.find((x) => x.id === id) || { name: id || '' }).name;
    write(prefix + 'data/briefs.json', JSON.stringify(s.briefs.map((b) => ({ ...b, sectionName: secName(b.section) }))));
    write(prefix + 'data/live.json', JSON.stringify(s.live));
    for (const e of s.events) write(`${prefix}data/events/${e.slug}.json`, JSON.stringify(e));
  };
  draw(site, '');
  const css = fs.readdirSync(path.join(root, 'css')).filter((f) => f.endsWith('.css')).sort().map((f) => fs.readFileSync(path.join(root, 'css', f), 'utf8')).join('\n');
  write('site.css', css);
  copyDir(path.join(root, 'js'), path.join(out, 'js'));
  copyDir(path.join(root, 'assets'), path.join(out, 'assets'));
  copyDir(path.join(root, 'admin'), path.join(out, 'admin')); // the browser editor (Decap CMS), when present
  // zspañol: the same site in Spanish under /es/ (content/es/ laid over content/, words from lib/i18n.js).
  const es = load('es');
  es.buildId = site.buildId; // one stamp for the files both editions share
  draw(es, 'es/');
  i18n.use('en');
  // What the website editor works from: every phrase in both languages, and the site's own pages.
  if (fs.existsSync(path.join(root, 'admin'))) write('admin/site/words.json', JSON.stringify({ words: [...i18n.used].map(([k, v]) => [k, v.en || '', v.es || '']), taken: [...TAKEN] }));
  // The desk (/admin/desk/): where every story stands. It is behind the same lock as the rest of /admin/.
  if (fs.existsSync(path.join(root, 'admin'))) write('admin/desk/stories.json', JSON.stringify(fs.readdirSync(path.join(root, 'content/articles')).filter((f) => f.endsWith('.json')).map((f) => { const a = JSON.parse(fs.readFileSync(path.join(root, 'content/articles', f), 'utf8')), r = a.review || {}; return { id: f.slice(0, -5), title: a.title, author: a.author, section: a.section, published: a.published, updated: a.updated, draft: a.draft === true, review: { state: r.state, by: r.by, byId: r.byId, at: r.at, okBy: r.okBy } }; })));
  write('data/schedule.json', JSON.stringify({ times: [...new Set(due)].sort().map((t) => new Date(t).toISOString()) }));
  if (fs.existsSync(path.join(root, 'admin'))) write('admin/write/parts.js', `window.zsParts = (function () { var module = { exports: {} }, require = function () { return window.zsRich; };\n${fs.readFileSync(path.join(root, 'lib/parts.js'), 'utf8')}\nreturn module.exports; })();\n`);
  if (fs.existsSync(path.join(root, 'admin'))) write('admin/write/rich.js', `window.zsRich = (function () { var module = { exports: {} };\n${fs.readFileSync(path.join(root, 'lib/rich.js'), 'utf8')}\nreturn module.exports; })();\n`);
  if (i18n.missing.size) console.warn(`zspañol: ${i18n.missing.size} interface phrase(s) have no Spanish yet (add them to lib/i18n.js): ${[...i18n.missing].map((s) => JSON.stringify(s)).join(', ')}`);
  console.log(`Built ${pages.length} pages into ${path.relative(root, out) || '.'}/`);
  return pages;
}

function serve(port = 4173) {
  const http = require('http');
  const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', xml: 'application/xml', mp4: 'video/mp4', webm: 'video/webm', vtt: 'text/vtt', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', webmanifest: 'application/manifest+json', yml: 'text/yaml', txt: 'text/plain' };
  http.createServer((req, res) => {
    // Form posts (the newsletter) only work once the site is on Netlify. Say so instead of pretending.
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { 'content-type': 'text/plain', allow: 'GET, HEAD' }); return res.end('Forms work once the site is on Netlify.'); }
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    let f = path.join(out, p);
    if (!f.startsWith(out)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { const nf = path.join(out, /^\/es\//.test(p) ? 'es/404.html' : '404.html'); res.writeHead(404, { 'content-type': types.html }); return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'Not found'); }
    const type = types[path.extname(f).slice(1)] || 'application/octet-stream';
    const size = fs.statSync(f).size;
    // Video players (Safari above all) ask for pieces of a file: answer byte-range requests.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store' });
      return fs.createReadStream(f, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  }).listen(port, () => console.log(`zspan is at http://localhost:${port}`));
  let timer;
  for (const d of ['content', 'content/articles', 'content/events', 'content/briefs', 'content/videos', 'content/pages', 'content/people', 'content/es', 'content/es/people', 'content/es/pages', 'content/es/articles', 'content/es/events', 'content/es/briefs', 'content/es/videos', 'templates', 'css', 'js', 'lib'].filter((d) => fs.existsSync(path.join(root, d)))) fs.watch(path.join(root, d), () => { clearTimeout(timer); timer = setTimeout(() => { try { build(); } catch (e) { console.error(e.message); } }, 150); });
}

if (require.main === module) { build(); if (process.argv.includes('--serve')) serve(Number(process.env.PORT) || 4173); }
module.exports = { build, load };
