// /search/ plus the small index it reads (data/search.json). js/search.js does the searching in the browser.
const { esc, url, sectionName } = require('../lib/h');

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') : s; };
const words = (body) => (Array.isArray(body) ? body : [body]).map((p) => (typeof p === 'string' ? p : p && (p.h || p.quote || p.text || ''))).filter(Boolean).join(' ');

module.exports = function (site, layout) {
  const sec = (id) => (id ? sectionName(site, id) : '');
  // Short keys keep the file small: t title, d dek, s section, k tags and author, b body text, at time, u address, n length (s).
  const index = {
    stories: (site.articles || []).filter((a) => a && a.title).map((a) => ({
      t: a.title, d: a.dek || '', s: sec(a.section), k: [].concat(a.tags || [], a.author || []).join(' '),
      b: clip([].concat(a.keyPoints || []).join(' ') + ' ' + words(a.body), 600), at: a.updated || a.published || '', u: url.story(a),
    })),
    videos: (site.videos || []).filter((v) => v && v.title && v.id).map((v) => ({
      t: v.title, d: v.dek || '', s: sec(v.section), at: v.published || '', u: url.video(v), n: Math.round(v.duration || 0),
    })),
    briefs: (site.briefs || []).filter((b) => b && b.text && b.id != null).map((b) => ({
      t: b.text, s: sec(b.section), at: b.time || '', u: `${url.latest()}#b-${encodeURIComponent(b.id)}`, x: b.breaking ? 1 : 0,
    })),
  };

  const browse = site.sections.map((s) => `<a class="sr-chip" href="${url.section(s.id)}">${esc(s.name)}</a>`).join('') +
    `<a class="sr-chip" href="${url.videos()}">Video</a><a class="sr-chip" href="${url.latest()}">Live updates</a>`;

  const body = `<div class="wrap sr">
<h1 class="sr-title">Search</h1>
<form class="sr-form" role="search" action="/search/" method="get" data-sr-form>
<label class="sr-label" for="sr-q">Search zspan</label>
<div class="sr-box">
<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>
<input class="sr-input" id="sr-q" name="q" type="search" placeholder="Search stories, video and updates" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" autofocus>
<button class="sr-clear" type="button" data-sr-clear aria-label="Clear the search" hidden>×</button>
</div>
</form>
<p class="sr-status" data-sr-status role="status" aria-live="polite"></p>
<div class="sr-results" data-sr-results></div>
<div class="sr-idle" data-sr-idle>
<p class="sr-hint" data-sr-hint>Type a word or two. Results show up as you type.</p>
<noscript><p class="sr-hint">Search needs JavaScript switched on. You can still browse by section below.</p></noscript>
<p class="sr-browse-h">Or browse</p>
<div class="sr-browse">${browse}</div>
</div>
</div>`;

  return [
    { path: 'search/index.html', html: layout(site, { title: 'Search', description: 'Search zspan stories, video and live updates.', path: '/search/', body, scripts: ['search.js'], head: '<meta name="robots" content="noindex">' }) },
    { path: 'data/search.json', html: JSON.stringify(index) },
  ];
};
