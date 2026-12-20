// The frame around every page: top strip, logo, sections, the live ticker, footer.
const { esc, url, time, art } = require('../lib/h');
const { signupForm } = require('../lib/newsletter');

module.exports = function layout(site, { title, description, path = '/', body, active = '', type = 'website', image = '', scripts = [], head = '' }) {
  const full = title ? `${title} | ${site.name}` : `${site.name}: ${site.tagline}`;
  const live = site.live || {};
  const cur = (on) => (on ? ' aria-current="page"' : '');

  // One tab per section. Each opens a panel: its topics on the left, its newest stories on the right.
  const tab = (s) => {
    const stories = site.bySection(s.id).slice(0, 3);
    const topics = site.sectionTopics(s.id).slice(0, 6);
    return `<li class="nav-item">
<a class="nav-link" href="${url.section(s.id)}"${cur(active === s.id)}>${esc(s.name)}</a><button class="nav-caret" type="button" aria-expanded="false" aria-controls="panel-${s.id}" aria-label="Open the ${esc(s.name)} menu"></button>
<div class="nav-panel" id="panel-${s.id}"><div class="wrap nav-panel-in">
<div class="np-topics"><a class="np-all" href="${url.section(s.id)}">All ${esc(s.name)} <span aria-hidden="true">→</span></a>${topics.map((t) => `<a href="${url.topic(t)}">${esc(t.name)}</a>`).join('')}</div>
<div class="np-stories">${stories.map((a) => `<a class="np-story" href="${url.story(a)}">${art(a, { ratio: '16x9' })}<span class="np-title">${esc(a.title)}</span></a>`).join('') || '<p class="np-empty">Stories in this section will show up here.</p>'}</div>
</div></div>
</li>`;
  };
  const more = `<li class="nav-item nav-more">
<a class="nav-link" href="${url.videos()}"${cur(active === 'video' || active === 'live')}>More</a><button class="nav-caret" type="button" aria-expanded="false" aria-controls="panel-more" aria-label="Open the More menu"></button>
<div class="nav-panel" id="panel-more"><div class="wrap nav-panel-in np-more">
<div class="np-topics"><span class="np-label">Watch</span><a href="${url.live()}">Live TV</a><a href="${url.videos()}">Video</a></div>
<div class="np-topics"><span class="np-label">Follow</span><a href="${url.latest()}">Live updates</a><a href="${url.events()}">Live coverage</a><a href="/search/">Search</a></div>
<div class="np-topics"><span class="np-label">${esc(site.name)}</span><a href="/about/">About</a><a href="/about/#standards">Standards and corrections</a><a href="/about/#contact">Contact and tips</a></div>
</div></div>
</li>`;

  // The trending line: anything live first (red dot), then the topics picked in content/site.json.
  const trend = [
    ...(site.liveEvents || []).map((e) => `<a class="trend-live" href="${url.event(e)}"><i aria-hidden="true"></i>Live: ${esc(e.short || e.title)}</a>`),
    ...(site.trending || []).map((t) => `<a href="${esc(t.href)}">${esc(t.label)}</a>`),
  ].join('');

  const tick = site.briefs.slice(0, 10).map((b) => `<a class="tick" href="${url.latest()}#b-${esc(b.id)}">${time(b.time, 'tick-time')}<span>${esc(b.text)}</span></a>`).join('');

  // The full menu (the three lines button): every section with its topics, plus Watch and About.
  const drawer = site.sections.map((s) => {
    const topics = site.sectionTopics(s.id).slice(0, 6);
    return `<div class="dr-sec"><div class="dr-head"><a href="${url.section(s.id)}">${esc(s.name)}</a>${topics.length ? `<button class="dr-toggle" type="button" aria-expanded="false" aria-label="Show ${esc(s.name)} topics"></button>` : ''}</div>${topics.length ? `<div class="dr-links">${topics.map((t) => `<a href="${url.topic(t)}">${esc(t.name)}</a>`).join('')}</div>` : ''}</div>`;
  }).join('') + `<div class="dr-sec dr-open"><div class="dr-head"><a href="${url.videos()}">Watch</a></div><div class="dr-links"><a href="${url.live()}">Live TV</a><a href="${url.videos()}">Video</a><a href="${url.latest()}">Live updates</a><a href="${url.events()}">Live coverage</a></div></div>
<div class="dr-sec dr-open"><div class="dr-head"><a href="/about/">${esc(site.name)}</a></div><div class="dr-links"><a href="/about/">About</a><a href="/about/#standards">Standards and corrections</a><a href="/about/#contact">Contact and tips</a><a href="/search/">Search</a></div></div>`;

  const nav = site.sections.map((s) => `<a href="${url.section(s.id)}">${esc(s.name)}</a>`).join('');

  // Phones and tablets: the sections as a row of tabs you can swipe, always in reach under the logo.
  const mtabs = [
    `<a href="/"${cur(path === '/')}>Top</a>`,
    ...(site.liveEvents || []).map((e) => `<a class="mtab-live" href="${url.event(e)}"${cur(path === url.event(e))}><i aria-hidden="true"></i>Live: ${esc(e.short || e.title)}</a>`),
    ...site.sections.map((s) => `<a href="${url.section(s.id)}"${cur(active === s.id)}>${esc(s.name)}</a>`),
  ].join('');
  // Phones: an app-style bar at the thumb. One tap to the news, the updates, video, live TV and search.
  const at = (...starts) => cur(starts.some((p) => (p === '/' ? path === '/' : path.startsWith(p))));
  const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const tabbar = `<nav class="tabbar" aria-label="Quick links">
<a href="/"${at('/')}>${icon('<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/>')}<span>Home</span></a>
<a href="${url.latest()}"${at('/latest/', '/live-updates/')}>${icon('<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>')}<span>Updates</span></a>
<a href="${url.videos()}"${at('/video/')}>${icon('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9.2 5 2.8-5 2.8z" fill="currentColor"/>')}<span>Watch</span></a>
<a class="tabbar-live${live.on ? ' is-on' : ''}" href="${url.live()}"${at('/live/')}>${icon('<circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.6 4.6a10.5 10.5 0 0 0 0 14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8"/>')}<span>Live TV</span></a>
<a href="/search/"${at('/search/')}>${icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>')}<span>Search</span></a>
</nav>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description || site.description)}">
<link rel="canonical" href="${esc(site.url + path)}">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:type" content="${esc(type)}">
<meta property="og:title" content="${esc(title || site.name)}">
<meta property="og:description" content="${esc(description || site.description)}">
<meta property="og:image" content="${esc((image || '/assets/brand/og-default.jpg').startsWith('http') ? image : site.url + (image || '/assets/brand/og-default.jpg'))}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#b5a4e2">
<link rel="preload" href="/assets/fonts/Archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css?v=${site.buildId}">
<link rel="icon" href="/assets/brand/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/assets/brand/favicon-48.png" sizes="48x48" type="image/png">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<link rel="manifest" href="/assets/brand/site.webmanifest">
<meta name="apple-mobile-web-app-title" content="${esc(site.name)}">
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)}" href="/feed.xml">
${head}
</head>
<body>
<a class="skip" href="#main">Skip to the news</a>
<header class="mast">
  <div class="wrap mast-in">
    <a class="logo" href="/" aria-label="${esc(site.name)} home">zspan<b>.</b></a>
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="drawer" aria-label="All sections"><i></i><i></i><i></i></button>
    <nav class="nav" aria-label="Sections"><ul>${site.sections.map(tab).join('')}${more}</ul></nav>
    <div class="mast-tools">
      <a class="search-link" href="/search/" aria-label="Search"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg></a>
      <a class="live-pill${live.on ? ' is-on' : ''}" href="${url.live()}"${cur(active === 'live')} data-on="Watch live" data-off="Live TV"><i aria-hidden="true"></i>${live.on ? 'Watch live' : 'Live TV'}</a>
    </div>
  </div>
  <nav class="mtabs" aria-label="Sections"><div class="mtabs-in" data-mtabs>${mtabs}</div></nav>
  <div class="drawer" id="drawer" hidden><div class="wrap drawer-in"><div class="dr-trend"><span class="np-label">Trending</span>${trend}</div>${drawer}</div></div>
</header>
<div class="trend">
  <div class="wrap trend-in">
    <nav class="trend-links" aria-label="Trending"><span class="trend-label">Trending</span>${trend}</nav>
    <span class="trend-date" data-today></span>
  </div>
</div>
<div class="ticker" role="region" aria-label="Live updates">
  <div class="wrap ticker-in">
    <a class="ticker-label" href="${url.latest()}"><i aria-hidden="true"></i>Live updates</a>
    <div class="ticker-view"><div class="ticker-track" data-ticker>${tick}${tick}</div></div>
  </div>
</div>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <div class="foot-brand"><a class="logo" href="/">zspan<b>.</b></a><p>${esc(site.tagline)}</p>
      <div class="foot-nl"><h3 class="foot-nl-h"><a href="/newsletter/">${esc((site.newsletter || {}).name || 'The Morning Span')}</a></h3>${signupForm(site, { id: 'foot-nl' })}</div>
    </div>
    <nav class="foot-nav" aria-label="Footer">
      <div><h3>Sections</h3>${nav}</div>
      <div><h3>Watch and follow</h3><a href="${url.live()}">Live TV</a><a href="${url.videos()}">Video</a><a href="${url.latest()}">Live updates</a><a href="${url.events()}">Live coverage</a></div>
      <div><h3>zspan</h3><a href="/newsletter/">Newsletter</a><a href="/about/">About</a><a href="/about/#standards">Standards</a><a href="/corrections/">Corrections</a><a href="/about/#contact">Contact and tips</a><a href="/privacy/">Privacy</a><a href="/feed.xml">RSS</a></div>
    </nav>
  </div>
  <div class="wrap foot-legal">© ${new Date().getFullYear()} ${esc(site.name)}. All rights reserved.</div>
</footer>
${tabbar}
<script src="/js/site.js?v=${site.buildId}" defer></script>
<script src="/js/ticker.js?v=${site.buildId}" defer></script>
${scripts.map((s) => `<script src="/js/${s}?v=${site.buildId}" defer></script>`).join('\n')}
</body>
</html>`;
};
