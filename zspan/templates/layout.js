// The frame around every page: top strip, logo, sections, the live ticker, footer.
const { esc, url, time, art, t, href } = require('../lib/h');
const { signupForm } = require('../lib/newsletter');
const i18n = require('../lib/i18n');

module.exports = function layout(site, { title, description, path = '/', body, active = '', type = 'website', image = '', scripts = [], head = '' }) {
  const full = title ? `${title} | ${site.name}` : `${site.name}: ${site.tagline}`;
  const live = site.live || {};
  const cur = (on) => (on ? ' aria-current="page"' : '');
  // zspañol: every page exists in English and in Spanish (under /es/). ES / EN in the header goes to the same page in
  // the other language (js/site.js remembers the choice in the nf_lang cookie for netlify.toml's home page rule).
  const es = i18n.current() === 'es';
  const enPath = i18n.english(path), esPath = i18n.spanish(path);
  const other = enPath === '/404.html' ? (es ? '/' : '/es/') : es ? enPath : esPath;
  const otherAttrs = `hreflang="${es ? 'en' : 'es'}" lang="${es ? 'en' : 'es'}" data-lang="${es ? 'en' : 'es'}"`;

  // One tab per section. Each opens a panel: its topics on the left, its newest stories on the right.
  const tab = (s) => {
    const stories = site.bySection(s.id).slice(0, 3);
    const topics = site.sectionTopics(s.id).slice(0, 6);
    return `<li class="nav-item">
<a class="nav-link" href="${url.section(s.id)}"${cur(active === s.id)}>${esc(s.name)}</a><button class="nav-caret" type="button" aria-expanded="false" aria-controls="panel-${s.id}" aria-label="${esc(t('Open the {name} menu', { name: s.name }))}"></button>
<div class="nav-panel" id="panel-${s.id}"><div class="wrap nav-panel-in">
<div class="np-topics"><a class="np-all" href="${url.section(s.id)}">${esc(t('All {name}', { name: s.name }))} <span aria-hidden="true">→</span></a>${topics.map((tp) => `<a href="${url.topic(tp)}">${esc(tp.name)}</a>`).join('')}</div>
<div class="np-stories">${stories.map((a) => `<a class="np-story" href="${url.story(a)}">${art(a, { ratio: '16x9' })}<span class="np-title"${a.inEnglish ? ' lang="en"' : ''}>${esc(a.title)}</span></a>`).join('') || `<p class="np-empty">${t('Stories in this section will show up here.')}</p>`}</div>
</div></div>
</li>`;
  };
  const more = `<li class="nav-item nav-more">
<a class="nav-link" href="${url.videos()}"${cur(active === 'video' || active === 'live')}>${t('More')}</a><button class="nav-caret" type="button" aria-expanded="false" aria-controls="panel-more" aria-label="${esc(t('Open the More menu'))}"></button>
<div class="nav-panel" id="panel-more"><div class="wrap nav-panel-in np-more">
<div class="np-topics"><span class="np-label">${t('Watch')}</span><a href="${url.live()}">${t('Live TV')}</a><a href="${url.videos()}">${t('Video')}</a></div>
<div class="np-topics"><span class="np-label">${t('Follow')}</span><a href="${url.latest()}">${t('Live updates')}</a><a href="${url.events()}">${t('Live coverage')}</a><a href="${href('/search/')}">${t('Search')}</a></div>
<div class="np-topics"><span class="np-label">${esc(site.name)}</span><a href="${href('/about/')}">${t('About')}</a><a href="${href('/about/#standards')}">${t('Standards and corrections')}</a><a href="${href('/about/#contact')}">${t('Contact and tips')}</a></div>
</div></div>
</li>`;

  // The trending line: anything live first (red dot), then the topics picked in content/site.json.
  const trend = [
    ...(site.liveEvents || []).map((e) => `<a class="trend-live" href="${url.event(e)}"><i aria-hidden="true"></i>${esc(t('Live: {name}', { name: e.short || e.title }))}</a>`),
    ...(site.trending || []).map((tr) => `<a href="${esc(tr.href)}">${esc(tr.label)}</a>`),
  ].join('');

  const tick = site.briefs.slice(0, 10).map((b) => `<a class="tick" href="${url.latest()}#b-${esc(b.id)}">${time(b.time, 'tick-time')}<span${b.inEnglish ? ' lang="en"' : ''}>${esc(b.text)}</span></a>`).join('');

  // The full menu (the three lines button): every section with its topics, plus Watch and About.
  const drawer = site.sections.map((s) => {
    const topics = site.sectionTopics(s.id).slice(0, 6);
    return `<div class="dr-sec"><div class="dr-head"><a href="${url.section(s.id)}">${esc(s.name)}</a>${topics.length ? `<button class="dr-toggle" type="button" aria-expanded="false" aria-label="${esc(t('Show {name} topics', { name: s.name }))}"></button>` : ''}</div>${topics.length ? `<div class="dr-links">${topics.map((tp) => `<a href="${url.topic(tp)}">${esc(tp.name)}</a>`).join('')}</div>` : ''}</div>`;
  }).join('') + `<div class="dr-sec dr-open"><div class="dr-head"><a href="${url.videos()}">${t('Watch')}</a></div><div class="dr-links"><a href="${url.live()}">${t('Live TV')}</a><a href="${url.videos()}">${t('Video')}</a><a href="${url.latest()}">${t('Live updates')}</a><a href="${url.events()}">${t('Live coverage')}</a></div></div>
<div class="dr-sec dr-open"><div class="dr-head"><a href="${href('/about/')}">${esc(site.name)}</a></div><div class="dr-links"><a href="${href('/about/')}">${t('About')}</a><a href="${href('/about/#standards')}">${t('Standards and corrections')}</a><a href="${href('/about/#contact')}">${t('Contact and tips')}</a><a href="${href('/search/')}">${t('Search')}</a></div></div>
<div class="dr-sec dr-lang-sec"><div class="dr-head"><a class="dr-lang" href="${esc(other)}" ${otherAttrs}>${es ? 'English' : 'Español'}</a></div></div>`;

  const nav = site.sections.map((s) => `<a href="${url.section(s.id)}">${esc(s.name)}</a>`).join('');

  // Phones and tablets: the sections as a row of tabs you can swipe, always in reach under the logo.
  const mtabs = [
    `<a href="${url.home()}"${cur(enPath === '/')}>${t('Top')}</a>`,
    ...(site.liveEvents || []).map((e) => `<a class="mtab-live" href="${url.event(e)}"${cur(path === url.event(e))}><i aria-hidden="true"></i>${esc(t('Live: {name}', { name: e.short || e.title }))}</a>`),
    ...site.sections.map((s) => `<a href="${url.section(s.id)}"${cur(active === s.id)}>${esc(s.name)}</a>`),
  ].join('');
  // Phones: an app-style bar at the thumb. One tap to the news, the updates, video, live TV and search.
  const at = (...starts) => cur(starts.some((p) => (p === '/' ? enPath === '/' : enPath.startsWith(p))));
  // Thin, round outlines; the page you are on gets the solid version (.f fills in, .k is cut out of it; css/00-base.css).
  const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const tabbar = `<nav class="tabbar" aria-label="${esc(t('Quick links'))}">
<a href="${url.home()}"${at('/')}>${icon('<path class="f" d="M4 10.6c0-.6.3-1.1.7-1.5l6-5.1a2 2 0 0 1 2.6 0l6 5.1c.4.4.7.9.7 1.5V18a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18z"/><path class="k" d="M9.7 20.3v-4.6a2.3 2.3 0 0 1 4.6 0v4.6"/>')}<span>${t('Home')}</span></a>
<a href="${url.latest()}"${at('/latest/', '/live-updates/')}>${icon('<path class="f" d="M13.2 3.4 5.3 13a.8.8 0 0 0 .6 1.3h5l-1 6.1c-.1.7.8 1.1 1.2.6l7.7-9.5a.8.8 0 0 0-.6-1.3h-4.9l1-6.2c.2-.7-.7-1.1-1.1-.6z"/>')}<span>${t('Updates')}</span></a>
<a href="${url.videos()}"${at('/video/')}>${icon('<circle class="f" cx="12" cy="12" r="8.8"/><path class="k" d="M10.2 9.1v5.8c0 .4.4.6.7.4l4.6-2.9a.5.5 0 0 0 0-.8l-4.6-2.9c-.3-.2-.7 0-.7.4z"/>')}<span>${t('Watch|tab')}</span></a>
<a class="tabbar-live${live.on ? ' is-on' : ''}" href="${url.live()}"${at('/live/')}>${icon('<circle class="f" cx="12" cy="12" r="1.9"/><path d="M8.3 8.3a5.2 5.2 0 0 0 0 7.4M15.7 8.3a5.2 5.2 0 0 1 0 7.4M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>')}<span>${t('Live TV|tab')}</span></a>
<a href="${href('/search/')}"${at('/search/')}>${icon('<circle cx="11" cy="11" r="6.8"/><path d="m20 20-4.1-4.1"/>')}<span>${t('Search')}</span></a>
</nav>`;
  // Search engines: the same page in both languages (x-default: the English one, where the home page sends everyone else).
  const alternates = `<link rel="alternate" hreflang="en" href="${esc(site.url + enPath)}">
<link rel="alternate" hreflang="es" href="${esc(site.url + esPath)}">
<link rel="alternate" hreflang="x-default" href="${esc(site.url + enPath)}">
<meta property="og:locale" content="${es ? 'es_US' : 'en_US'}">
<meta property="og:locale:alternate" content="${es ? 'en_US' : 'es_US'}">`;
  return `<!doctype html>
<html lang="${es ? 'es' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description || site.description)}">
<link rel="canonical" href="${esc(site.url + path)}">
${alternates}
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:type" content="${esc(type)}">
<meta property="og:title" content="${esc(title || site.name)}">
<meta property="og:description" content="${esc(description || site.description)}">
<meta property="og:image" content="${esc((image || '/assets/brand/og-default.jpg').startsWith('http') ? image : site.url + (image || '/assets/brand/og-default.jpg'))}">
<meta name="twitter:card" content="summary_large_image">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#b5a4e2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#b5a4e2" media="(prefers-color-scheme: dark)">
<script>(function(r){r.setAttribute('data-js','');try{var h=r.getAttribute('data-theme'),t=localStorage.getItem('zspan-theme');if(h)r.setAttribute('data-theme-host',h);if(t==='dark'||t==='light'){r.setAttribute('data-theme',t);h=t}if(h==='dark'||h==='light')document.querySelector('meta[name="color-scheme"]').setAttribute('content',h)}catch(e){}})(document.documentElement)</script>
<script src="/js/theme.js?v=${site.buildId}" defer></script>
<link rel="preload" href="/assets/fonts/Archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site.css?v=${site.buildId}">
<link rel="icon" href="/assets/brand/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/assets/brand/favicon-48.png" sizes="48x48" type="image/png">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<link rel="manifest" href="/assets/brand/site.webmanifest">
<meta name="apple-mobile-web-app-title" content="${esc(site.name)}">
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)}" href="${href('/feed.xml')}">
${es ? `<script type="application/json" id="zspan-words">${i18n.forScripts()}</script>\n` : ''}${head}
</head>
<body>
<a class="skip" href="#main">${t('Skip to the news')}</a>
<header class="mast">
  <div class="wrap mast-in">
    <a class="logo" href="${url.home()}" aria-label="${esc(t('{name} home', { name: site.name }))}">${esc(i18n.brand())}<b>.</b></a>
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="drawer" aria-label="${esc(t('All sections'))}"><i></i><i></i><i></i></button>
    <nav class="nav" aria-label="${esc(t('Sections'))}"><ul>${site.sections.map(tab).join('')}${more}</ul></nav>
    <div class="mast-tools">
      <button class="theme-btn" type="button" aria-pressed="false" aria-label="${esc(t('Switch to dark mode'))}" data-theme-toggle><svg class="ic-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.6A8.4 8.4 0 1 1 9.4 4a6.6 6.6 0 0 0 10.6 10.6z"/></svg><svg class="ic-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4 7 7M17 17l1.6 1.6M5.4 18.6 7 17M17 7l1.6-1.6"/></svg></button>
      <a class="lang-link" href="${esc(other)}" ${otherAttrs} title="${es ? 'Read in English' : 'Leer en español'}"><span aria-hidden="true">${es ? 'EN' : 'ES'}</span><span class="lang-sr">${es ? 'English' : 'Español'}</span></a>
      <a class="search-link" href="${href('/search/')}" aria-label="${esc(t('Search'))}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg></a>
      <a class="live-pill${live.on ? ' is-on' : ''}" href="${url.live()}"${cur(active === 'live')} data-on="${esc(t('Watch live|pill'))}" data-off="${esc(t('Live TV|pill'))}"><i aria-hidden="true"></i>${live.on ? t('Watch live|pill') : t('Live TV|pill')}</a>
    </div>
  </div>
  <nav class="mtabs" aria-label="${esc(t('Sections'))}"><div class="mtabs-in" data-mtabs>${mtabs}</div></nav>
  <div class="drawer" id="drawer" hidden><div class="wrap drawer-in"><div class="dr-trend"><span class="np-label">${t('Trending')}</span>${trend}</div>${drawer}</div></div>
</header>
<div class="trend">
  <div class="wrap trend-in">
    <nav class="trend-links" aria-label="${esc(t('Trending'))}"><span class="trend-label">${t('Trending')}</span>${trend}</nav>
    <span class="trend-date" data-today></span>
  </div>
</div>
<div class="ticker" role="region" aria-label="${esc(t('Live updates'))}">
  <div class="wrap ticker-in">
    <a class="ticker-label" href="${url.latest()}"><i aria-hidden="true"></i>${t('Live updates')}</a>
    <div class="ticker-view"><div class="ticker-track" data-ticker>${tick}${tick}</div></div>
  </div>
</div>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <div class="foot-brand"><a class="logo" href="${url.home()}">${esc(i18n.brand())}<b>.</b></a><p>${esc(site.tagline)}</p>
      <div class="foot-nl"><h3 class="foot-nl-h"><a href="${href('/newsletter/')}">${esc((site.newsletter || {}).name || 'The Morning Span')}</a></h3>${signupForm(site, { id: 'foot-nl' })}</div>
    </div>
    <nav class="foot-nav" aria-label="${esc(t('Footer'))}">
      <div><h3>${t('Sections')}</h3>${nav}</div>
      <div><h3>${t('Watch and follow')}</h3><a href="${url.live()}">${t('Live TV')}</a><a href="${url.videos()}">${t('Video')}</a><a href="${url.latest()}">${t('Live updates')}</a><a href="${url.events()}">${t('Live coverage')}</a></div>
      <div><h3>${esc(i18n.brand())}</h3><a href="${href('/newsletter/')}">${t('Newsletter')}</a><a href="${href('/about/')}">${t('About')}</a><a href="${href('/about/#standards')}">${t('Standards')}</a><a href="${href('/corrections/')}">${t('Corrections')}</a><a href="${href('/about/#contact')}">${t('Contact and tips')}</a><a href="${href('/privacy/')}">${t('Privacy')}</a><a href="${href('/feed.xml')}">RSS</a></div>
    </nav>
  </div>
  <div class="wrap foot-legal">© ${new Date().getFullYear()} ${esc(site.name)}. ${t('All rights reserved.')}</div>
</footer>
${tabbar}
<script src="/js/site.js?v=${site.buildId}" defer></script>
<script src="/js/ticker.js?v=${site.buildId}" defer></script>
${scripts.map((s) => `<script src="/js/${s}?v=${site.buildId}" defer></script>`).join('\n')}
</body>
</html>`;
};
