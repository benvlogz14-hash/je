// One page per story: /story/<slug>/
// Top to bottom: section, headline, a label when it is not plain news, summary, byline and times, share,
// the lead picture, "What to know", the story, then what is not known yet, sources, how it was reported,
// any correction, its topics, and "More coverage". A side column carries live updates and one ad slot.
const h = require('../lib/h');
const i18n = require('../lib/i18n');
const reader = require('../lib/reader');
const R = require('../lib/rich'); // **bold**, *italic*, [words](link) and text sizes
const parts = require('../lib/parts'); // tables, galleries, tabs, audio...
const words = (s, size) => R.sized(R.rich(s, h.href), size);
const { esc, url, time, dur, art, kicker, sectionName, storyCard, briefItem, sectionHead, fmtDate, t } = h;

const SHOW_AD_SLOT = true; // the grey "Advertisement" box in the side column. Set to false to take it off story pages.
const MORE = 4;            // stories under "More coverage"
const RAIL_BRIEFS = 5;     // newest live updates in the side column
const RAIL_STORIES = 4;    // "More in <section>" headlines in the side column

// Parts other people own (live coverage cards, the video player). The page works without them.
function optional(name) {
  try { return require(name); } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(name.replace('../', ''))) console.warn(`story: could not load ${name}: ${e.message}`);
    return {};
  }
}
const attempt = (what, fn) => { try { return fn() || ''; } catch (e) { console.warn(`story: ${what} failed: ${e.message}`); return ''; } };
const eventLib = optional('../lib/event');
const watchLib = optional('../lib/watch');

const list = (x) => (Array.isArray(x) ? x : []);
const has = (v) => (typeof v === 'string' ? v.trim() !== '' : v != null && v !== false);
const texts = (x) => (Array.isArray(x) ? x : has(x) ? [x] : []).filter((s) => typeof s === 'string' && s.trim());
const okDate = (iso) => (has(iso) && !isNaN(new Date(iso)) ? iso : '');
const abs = (site, p) => (/^https?:/.test(p) ? p : site.url + p);
// Only a web address, or a path on this site, may become a link.
function safeUrl(u) {
  if (typeof u !== 'string') return '';
  const s = u.trim();
  if (/^\/(?!\/)/.test(s)) return s;
  try { const x = new URL(s); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch (e) { return ''; }
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const newTab = 'target="_blank" rel="noopener noreferrer"';
const opens = () => `<span class="st-sr">${t(' (opens in a new tab)')}</span>`;

// Stories that are not plain news say so under the headline ("format" in the story file).
const FORMATS = {
  explainer: { label: 'Explainer', says: 'The background you need to follow this story.', type: 'BackgroundNewsArticle' },
  analysis: { label: 'Analysis', says: "A reporter's reading of the facts.", type: 'AnalysisNewsArticle' },
  opinion: { label: 'Opinion', says: "The writer's own view, not our news reporting.", type: 'OpinionNewsArticle' },
  'fact-check': { label: 'Fact check', says: 'A claim, tested against the evidence.', type: 'NewsArticle' },
};
// The words are written in English here; t() gives the Spanish edition its own (lib/i18n.js).
const formatOf = (a) => { const f = FORMATS[String(a.format || '').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/^factcheck$/, 'fact-check')]; return f ? { ...f, label: t(f.label), says: t(f.says) } : null; };

const icon = {
  link: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/></svg>',
};

// ---- Things from other sites: nothing loads from them until the reader asks ----

// A YouTube or Vimeo id, taken from the id itself or from a pasted link.
function youtubeId(v) {
  const s = String(v == null ? '' : v).trim();
  if (/^[\w-]{6,20}$/.test(s)) return s;
  try {
    const u = new URL(s), host = u.hostname.replace(/^(www|m|music)\./, '');
    const ok = (x) => (/^[\w-]{6,20}$/.test(x || '') ? x : '');
    if (host === 'youtu.be') return ok(u.pathname.split('/')[1]);
    if (/^youtube(-nocookie)?\.com$/.test(host)) return ok(u.searchParams.get('v')) || ok((u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1]);
  } catch (e) { /* not a link */ }
  return '';
}
function vimeoId(v) {
  const s = String(v == null ? '' : v).trim();
  if (/^\d{4,12}$/.test(s)) return s;
  try { const u = new URL(s); if (/(^|\.)vimeo\.com$/.test(u.hostname)) return (u.pathname.match(/\/(\d{4,12})(?:\/|$)/) || [])[1] || ''; } catch (e) { /* not a link */ }
  return '';
}

// A video from YouTube or Vimeo. It is a plain link until the reader presses play; js/story.js then puts the player in its place.
// Links to other players: { name, open, src, tall }
function foreign(link) {
  const u = new URL(link), host = u.hostname.replace(/^www\./, ''); let m;
  if (host === 'open.spotify.com' && (m = /^\/(?:intl-\w+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/.exec(u.pathname))) return { name: 'Spotify', open: link, src: `https://open.spotify.com/embed/${m[1]}/${m[2]}?utm_source=oembed`, tall: m[1] === 'track' || m[1] === 'episode' ? 152 : 352 };
  if (/(^|\.)soundcloud\.com$/.test(host) && u.pathname.split('/').filter(Boolean).length > 1) return { name: 'SoundCloud', open: link, src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(link)}&auto_play=true&visual=false`, tall: 166 };
  if ((host === 'dailymotion.com' && (m = /^\/video\/([a-z0-9]+)/i.exec(u.pathname))) || (host === 'dai.ly' && (m = /^\/([a-z0-9]+)/i.exec(u.pathname)))) return { name: 'Dailymotion', open: link, src: `https://geo.dailymotion.com/player.html?video=${m[1]}` };
  if (host === 'youtube.com' && (m = /^[\w-]{10,60}$/.exec(u.searchParams.get('list') || ''))) return { name: 'YouTube', open: link, src: `https://www.youtube-nocookie.com/embed/videoseries?list=${m[0]}&autoplay=1` };
  return null;
}
function player(kind, id, b) {
  if (!kind) return '';
  const p = kind.src ? kind : kind === 'vimeo'
    ? { name: 'Vimeo', open: `https://vimeo.com/${id}`, src: `https://player.vimeo.com/video/${id}?autoplay=1&dnt=1` }
    : { name: 'YouTube', open: `https://www.youtube.com/watch?v=${id}`, src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0` };
  const cap = has(b.caption) ? String(b.caption) : '';
  const poster = typeof b.poster === 'string' && /^\/(?!\/)/.test(b.poster.trim()) ? b.poster.trim() : ''; // a picture of our own, never one fetched from the video site
  return `<figure class="st-embed st-embed-video" data-st-embed data-src="${esc(p.src)}" data-title="${esc(cap || t('{name} video', { name: p.name }))}">
<div class="st-embed-frame${p.tall ? ` st-embed-sound st-embed-${p.tall}` : ''}">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" decoding="async">` : ''}<a class="st-embed-go" href="${esc(p.open)}" ${newTab} data-st-embed-go aria-label="${esc(cap ? t('Play the {name} video: {caption}', { name: p.name, caption: cap }) : t('Play the {name} video', { name: p.name }))}"><span class="play" aria-hidden="true"></span><span class="st-embed-name">${p.name}</span><span class="st-embed-hint">${p.tall ? t('Press play to load it') : t('Press play to load the video')}</span></a></div>
<figcaption>${cap ? `<span class="st-embed-cap">${esc(cap)}</span>` : ''}<span class="st-embed-note">${t('Nothing loads from {name} until you press play. After that, {name} may set cookies.', { name: p.name })}</span><a class="st-embed-open" href="${esc(p.open)}" ${newTab}>${t('Open on {name}', { name: p.name })}${opens()}</a></figcaption>
</figure>`;
}

// A post on a social site: a labelled card that opens the post in a new tab. Their scripts are never loaded.
const SOCIAL = [
  [/(^|\.)(x|twitter)\.com$/, 'X', 'Post on X'],
  [/(^|\.)tiktok\.com$/, 'TikTok', 'Video on TikTok'],
  [/(^|\.)instagram\.com$/, 'Instagram', 'Post on Instagram'],
  [/(^|\.)threads\.(net|com)$/, 'Threads', 'Post on Threads'],
  [/(^|\.)bsky\.app$/, 'Bluesky', 'Post on Bluesky'],
  [/(^|\.)facebook\.com$/, 'Facebook', 'Post on Facebook'],
  [/(^|\.)reddit\.com$/, 'Reddit', 'Post on Reddit'],
];
function postCard(link, b) {
  const host = hostOf(link);
  const known = SOCIAL.find((s) => s[0].test(host));
  const name = known ? known[1] : host;
  const cap = has(b.caption) ? String(b.caption) : '';
  return `<figure class="st-embed st-embed-post">
<a class="st-embed-card" href="${esc(link)}" ${newTab}><span class="st-embed-ic" aria-hidden="true">${icon.out}</span><span class="st-embed-text"><span class="st-embed-name">${esc(known ? t(known[2]) : t('On {host}', { host }))}</span>${cap ? `<strong class="st-embed-cap">${esc(cap)}</strong>` : ''}<span class="st-embed-open">${esc(t('Open on {name}', { name }))}${opens()}</span><span class="st-embed-note">${esc(t('Opens in a new tab. Nothing from {name} loads on this page.', { name }))}</span></span></a>
</figure>`;
}

// Our own video, inside the story. lib/watch draws the player when it is there; otherwise a card that links to the video's page.
function ownVideo(site, v) {
  if (typeof watchLib.inlineVideo === 'function') {
    const html = attempt('inlineVideo', () => watchLib.inlineVideo(site, v));
    if (html) return `<div class="st-watch">${html}</div>`;
  }
  return `<a class="st-video" href="${url.video(v)}"><span class="st-video-art">${art(v, { label: 'video' })}<span class="play" aria-hidden="true"></span></span><span class="st-video-body"><span class="st-video-label">${t('Watch')} <span aria-hidden="true">·</span> ${esc(dur(v.duration))}</span><strong>${esc(v.title)}</strong>${has(v.dek) ? `<span class="st-video-dek">${esc(v.dek)}</span>` : ''}</span></a>`;
}

// ---- The story's body: a list of blocks (see content/articles/*.json) ----
function block(site, b) {
  if (typeof b === 'string') return b.trim() ? `<p>${words(b)}</p>` : '';
  if (!b || typeof b !== 'object') return '';
  if (parts.is(b)) return parts.draw(b, { t, href: h.href });
  if (has(b.p)) return `<p>${words(b.p, b.size)}</p>`;
  if (has(b.h)) return b.level === 3 ? `<h3>${words(b.h, b.size)}</h3>` : `<h2>${words(b.h, b.size)}</h2>`;
  if (has(b.quote)) return `<figure class="st-quote"><blockquote><p>${words(b.quote, b.size)}</p></blockquote>${has(b.by) ? `<figcaption>${esc(b.by)}</figcaption>` : ''}</figure>`;
  if (has(b.youtube)) { const id = youtubeId(b.youtube); return id ? player('youtube', id, b) : ''; }
  if (has(b.vimeo)) { const id = vimeoId(b.vimeo); return id ? player('vimeo', id, b) : ''; }
  if (has(b.embed)) {
    const link = safeUrl(b.embed);
    if (!link || link.charAt(0) === '/') return '';
    const yt = /(^|\.)(youtube(-nocookie)?\.com|youtu\.be)$/.test(hostOf(link)) ? youtubeId(link) : '';
    if (yt) return player('youtube', yt, b);
    const vm = vimeoId(link);
    return vm ? player('vimeo', vm, b) : player(foreign(link), '', b) || postCard(link, b);
  }
  if (has(b.video)) {
    const v = list(site.videos).find((x) => x.id === b.video);
    return v ? ownVideo(site, v) : '';
  }
  if (Array.isArray(b.list)) {
    const items = texts(b.list);
    return items.length ? `<${b.numbered ? 'ol' : 'ul'}>${items.map((i) => `<li>${words(i, b.size)}</li>`).join('')}</${b.numbered ? 'ol' : 'ul'}>` : '';
  }
  if (has(b.image)) {
    const cap = [has(b.caption) ? `<span>${esc(b.caption)}</span>` : '', has(b.credit) ? `<span class="st-credit">${esc(b.credit)}</span>` : ''].filter(Boolean).join(' ');
    return `<figure class="st-fig"><img src="${esc(b.image)}" alt="${esc(b.alt || '')}" loading="lazy" decoding="async">${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
  }
  return '';
}

// ---- After the story: what is not known, sources, how it was reported, corrections ----
function afterStory(a) {
  const unknowns = texts(a.unknowns);
  const sources = list(a.sources).map((s) => (typeof s === 'string' ? { label: s } : s)).filter((s) => s && typeof s === 'object')
    .map((s) => ({ link: safeUrl(s.url), label: has(s.label) ? String(s.label) : hostOf(safeUrl(s.url)) })).filter((s) => has(s.label));
  const method = texts(a.method);
  const fixes = (Array.isArray(a.correction) ? a.correction : has(a.correction) ? [a.correction] : [])
    .map((c) => (typeof c === 'string' ? { text: c } : c)).filter((c) => c && has(c.text)).map((c) => ({ text: String(c.text), date: okDate(c.date) }));
  const html = [
    unknowns.length ? `<section class="st-after st-unknowns" aria-labelledby="st-unk-h"><h2 id="st-unk-h">${t("What we don't know yet")}</h2><ul>${unknowns.map((u) => `<li>${words(u)}</li>`).join('')}</ul></section>` : '',
    sources.length ? `<section class="st-after st-sources" aria-labelledby="st-src-h"><h2 id="st-src-h">${t('Sources')}</h2><ul>${sources.map((s) => {
      const host = s.link && s.link.charAt(0) !== '/' ? hostOf(s.link) : ''; // set when the link leaves this site
      return `<li>${s.link ? `<a href="${esc(s.link)}"${host ? ` ${newTab}` : ''}>${esc(s.label)}${host ? opens() : ''}</a>${host && host !== s.label ? ` <span class="st-src-site">${esc(host)}</span>` : ''}` : esc(s.label)}</li>`;
    }).join('')}</ul></section>` : '',
    method.length ? `<section class="st-after st-method" aria-labelledby="st-how-h"><h2 id="st-how-h">${t('How we reported this')}</h2>${method.map((m) => `<p>${esc(m)}</p>`).join('')}</section>` : '',
    fixes.length ? `<aside class="st-fix" id="correction" aria-labelledby="st-fix-h"><h2 id="st-fix-h">${fixes.length > 1 ? t('Corrections') : t('Correction')}</h2>${fixes.map((c) => `<p>${c.date ? `<time datetime="${esc(c.date)}">${esc(fmtDate(c.date))}</time> ` : ''}${esc(c.text)}</p>`).join('')}<p class="st-fix-all"><a class="more" href="${h.href('/corrections/')}">${t('Every correction we have made')} <span aria-hidden="true">→</span></a></p></aside>` : '',
  ].filter(Boolean).join('\n');
  return { html, fixes };
}

// Stories about the same thing: sharing a topic first, then the same section.
function related(site, a) {
  const seen = new Set([a.slug]), out = [];
  const add = (x) => { if (x && x.slug && !seen.has(x.slug)) { seen.add(x.slug); out.push(x); } };
  for (const t of list(a.topics)) list(t.articles).forEach(add);
  if (has(a.section)) list(site.articles).filter((x) => x.section === a.section).forEach(add);
  return out;
}
// The live coverage a story belongs to: the story names it ("event": "<event url-name>") or the event lists the story.
const liveEventOf = (site, a) => list(site.liveEvents).find((e) => e && (a.event === e.slug || e.story === a.slug || list(e.stories).includes(a.slug))) || null;

const adSlot = () => (SHOW_AD_SLOT ? `<div class="st-ad" role="complementary" aria-label="${esc(t('Advertisement'))}"><p class="st-ad-label">${t('Advertisement')}</p><div class="st-ad-box"></div></div>` : '');

function page(site, a, layout) {
  const link = site.url + url.story(a);
  const secName = has(a.section) ? sectionName(site, a.section) : '';
  const published = okDate(a.published) || okDate(a.updated);
  const modified = okDate(a.updated) || published;
  const updated = okDate(a.published) && new Date(modified) - new Date(published) > 60000 ? modified : ''; // shown only when it really changed
  const format = formatOf(a);
  const q = encodeURIComponent;

  const share = `<div class="st-share" role="group" aria-label="${esc(t('Share this story'))}" data-share data-url="${esc(link)}" data-title="${esc(a.title)}">
      <button type="button" class="btn st-btn" data-native hidden>${icon.share}<span>${t('Share')}</span></button>
      <button type="button" class="btn btn-ghost st-btn" data-st-copy>${icon.link}<span data-st-copy-label>${t('Copy link')}</span></button>
      <a class="btn btn-ghost st-btn" href="https://x.com/intent/tweet?url=${q(link)}&amp;text=${q(a.title || '')}" ${newTab}>X${opens()}</a>
      <a class="btn btn-ghost st-btn" href="https://wa.me/?text=${q(`${a.title || ''} ${link}`)}" ${newTab}>WhatsApp${opens()}</a>
      ${h.saveButton(site, a)}
      <span class="st-sr" role="status" aria-live="polite" data-st-copy-status></span>
    </div>`;

  const picNote = [has(a.imageCaption) ? `<span>${esc(a.imageCaption)}</span>` : '', has(a.imageCredit) ? `<span class="st-credit">${esc(a.imageCredit)}</span>` : ''].filter(Boolean).join(' ');
  const lead = has(a.image)
    ? `<figure class="st-lead">${art(a, { eager: true })}${picNote ? `<figcaption>${picNote}</figcaption>` : ''}</figure>`
    : `<div class="st-lead st-lead-ph">${art(a, { label: secName || site.name })}</div>`;

  const points = texts(a.keyPoints);
  const key = points.length ? `<section class="st-key" aria-labelledby="st-key-h"><h2 id="st-key-h">${t('What to know')}</h2><ul>${points.map((p) => `<li>${words(p)}</li>`).join('')}</ul></section>` : '';
  const blocks = Array.isArray(a.body) ? a.body : typeof a.body === 'string' ? a.body.split(/\n\s*\n/) : [];
  const body = blocks.map((b) => block(site, b)).filter(Boolean).join('\n');
  const after = afterStory(a);
  const tags = texts(a.tags);
  // Topic pages (/topic/<name>/) come from the tags in build.js; without them a tag opens the search page.
  const topics = Array.isArray(a.topics) && url.topic
    ? a.topics.filter((t) => t && has(t.slug)).map((t) => ({ name: t.name || t.slug, href: url.topic(t) }))
    : tags.map((tg) => ({ name: tg, href: `${h.href('/search/')}?q=${q(tg)}` }));
  const read = (!(Number(a.readMins) > 0) ? '' : typeof h.readTime === 'function' ? h.readTime(a) : `<span class="read">${Math.round(a.readMins)} min read</span>`) // the same "3 min read" the cards show
    + (Number(a.words) > 0 ? `<span class="words">${esc(h.n(a.words, '1 word', '{n} words', { n: h.num ? h.num(a.words) : a.words }))}</span>` : ''); // and how long it is
  const fixed = after.fixes.length ? `<a class="st-fixed" href="#correction">${after.fixes[0].date ? esc(t('Corrected {date}', { date: fmtDate(after.fixes[0].date) })) : t('Corrected')}</a>` : '';

  // "More coverage": stories that share a topic, then the same section, then the top stories, so the row is always full.
  // With next to nothing related it is called "More top stories". With fewer than three to show, a plain list instead of a row.
  const rel = related(site, a);
  const moreLabel = rel.length >= 2 ? t('More coverage') : t('More top stories');
  const more = [];
  for (const x of [...rel, ...list(site.front || site.articles)]) {
    if (more.length >= MORE) break;
    if (x && has(x.slug) && x.slug !== a.slug && !more.includes(x)) more.push(x);
  }
  // Side column: live coverage this story belongs to, live updates, the ad slot, then more from the same section.
  const shown = new Set([a.slug, ...more.map((x) => x.slug)]);
  const same = list(site.articles).filter((x) => has(a.section) && x.section === a.section && !shown.has(x.slug)).slice(0, RAIL_STORIES);
  const latest = same.length ? [] : list(site.articles).filter((x) => !shown.has(x.slug)).slice(0, RAIL_STORIES);
  const ev = liveEventOf(site, a);
  const evCard = ev && typeof eventLib.eventCard === 'function' ? attempt('eventCard', () => eventLib.eventCard(site, ev)) : '';
  const briefs = list(site.briefs).slice(0, RAIL_BRIEFS);
  const boxes = [
    evCard ? `<section class="st-rail-box st-rail-live" aria-label="${esc(t('Live coverage'))}">${evCard}</section>` : '',
    briefs.length ? `<section class="st-rail-box">${sectionHead(t('Live updates'), url.latest())}<ol class="briefs" data-briefs data-limit="${RAIL_BRIEFS}">${briefs.map((b) => briefItem(site, b)).join('')}</ol></section>` : '',
    adSlot(),
    same.length || latest.length ? `<section class="st-rail-box st-rail-stories">${same.length ? sectionHead(t('More in {name}', { name: secName }), url.section(a.section)) : sectionHead(t('Latest stories'))}<div class="st-rail-list${same.length ? ' st-rail-same' : ''}">${(same.length ? same : latest).map((x) => storyCard(site, x, 'text')).join('')}</div></section>` : '',
  ].filter(Boolean);
  const rail = boxes.length ? `<aside class="st-rail" aria-label="${esc(t('More news'))}">\n      ${boxes.join('\n      ')}\n    </aside>` : '';

  // How the page is laid out ("layout" in the story file): standard, wide (the picture across the whole page), focus (one calm column).
  const look = ['wide', 'focus'].includes(a.layout) ? a.layout : '';
  const html = `<div class="wrap st${look ? ` st-${look}` : ''}">
  <div class="st-grid${rail && !look ? '' : ' st-solo'}">
    <article class="st-main"${h.lang(a)}>
      <header class="st-head">
        <p class="st-kick">${kicker(site, a.section)}${ev && url.event ? `<a class="st-live" href="${url.event(ev)}"><i aria-hidden="true"></i>${t('Live updates|event')}<span class="st-sr">: ${esc(ev.shortTitle || ev.title || '')}</span></a>` : ''}</p>
        <h1 class="st-title">${R.sized(esc(a.title), a.titleSize)}</h1>
        ${h.inEnglish(a) ? `<p class="st-format st-en" lang="es"><b>${esc(t('In English'))}</b> <span>${esc(t('This story has no Spanish version yet.'))}</span></p>
        ` : ''}${format ? `<p class="st-format"><b>${esc(format.label)}</b> <span>${esc(format.says)}</span></p>` : ''}
        ${has(a.dek) ? `<p class="st-dek">${R.sized(esc(a.dek), a.dekSize)}</p>` : ''}
        <div class="st-meta">
          <p class="st-by">${has(a.author) ? `<span class="st-author">${reader.byline(site, a)}</span>` : ''}${published || read || fixed ? `<span class="st-times">${published ? `<span>${t('Published')} ${time(published)}</span>` : ''}${updated ? `<span>${t('Updated')} ${time(updated)}</span>` : ''}${read}${fixed}</span>` : ''}</p>
          ${share}
        </div>
      </header>
      ${lead}
      ${key}
      ${body ? `<div class="st-body">\n${body}\n      </div>` : ''}
      ${after.html}
      ${topics.length ? `<nav class="st-tags" aria-label="${esc(t('Topics in this story'))}"><span class="st-tags-label">${t('Topics')}</span>${topics.map((t) => `<a href="${esc(t.href)}">${esc(t.name)}</a>`).join('')}</nav>` : ''}
      ${reader.end(site, a)}
    </article>
    ${more.length ? `<section class="st-more" aria-labelledby="st-more-h"><h2 class="st-more-h" id="st-more-h">${moreLabel}</h2>${more.length >= 3
      ? `<div class="st-more-grid${more.length === 3 ? ' st-more-3' : ''}">${more.map((x) => storyCard(site, x, 'std')).join('')}</div>`
      : `<div class="st-more-list">${more.map((x) => storyCard(site, x, 'text', { dek: true })).join('')}</div>`}</section>` : ''}
    ${look ? '' : rail}
  </div>
</div>`;

  const ld = {
    '@context': 'https://schema.org',
    '@type': format ? format.type : 'NewsArticle',
    headline: a.title || '',
    mainEntityOfPage: link,
    url: link,
    publisher: { '@type': 'Organization', name: site.name, url: site.url },
  };
  if (has(a.dek)) ld.description = a.dek;
  if (i18n.current() === 'es') ld.inLanguage = h.inEnglish(a) ? 'en' : 'es';
  if (published) ld.datePublished = published;
  if (modified) ld.dateModified = modified;
  if (has(a.image)) ld.image = [abs(site, a.image)];
  if (secName) ld.articleSection = secName;
  if (topics.length) ld.keywords = topics.map((t) => t.name).join(', ');
  if (Number(a.readMins) > 0) ld.timeRequired = `PT${Math.round(a.readMins)}M`;
  if (Number(a.words) > 0) ld.wordCount = a.words;
  if (has(a.author)) ld.author = reader.ld(site, a);
  if (after.fixes.length) ld.correction = after.fixes.map((c) => ({ '@type': 'CorrectionComment', text: c.text, ...(c.date ? { datePublished: c.date } : {}) }));
  const head = [
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
    published ? `<meta property="article:published_time" content="${esc(published)}">` : '',
    modified ? `<meta property="article:modified_time" content="${esc(modified)}">` : '',
    secName ? `<meta property="article:section" content="${esc(secName)}">` : '',
    '<noscript><style>.st-share [data-st-copy]{display:none}</style></noscript>', // Copy link needs JavaScript; the plain share links still work
  ].filter(Boolean).join('\n');

  return {
    path: `story/${a.slug}/index.html`,
    html: layout(site, { title: has(a.seoTitle) ? a.seoTitle : a.title, description: has(a.seoDescription) ? a.seoDescription : has(a.dek) ? a.dek : '', path: url.story(a), body: html, active: a.section || '', type: 'article', image: has(a.image) ? a.image : '', scripts: ['cite.js', 'story.js', ...(blocks.some(parts.is) ? ['parts.js'] : [])], head }),
  };
}

module.exports = function (site, layout) {
  return list(site.articles).map((a) => page(site, a, layout));
};
module.exports.block = block; // pages written in the website editor use the same parts (templates/custom.js)
module.exports.FORMATS = FORMATS; // the About page explains the same labels
