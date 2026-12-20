// One page per story: /story/<slug>/
const { esc, url, time, dur, art, kicker, sectionName, storyCard, briefItem, sectionHead, readTime } = require('../lib/h');

const abs = (site, p) => (/^https?:/.test(p) ? p : site.url + p);
const has = (v) => typeof v === 'string' ? v.trim() !== '' : v != null;
const okDate = (iso) => (has(iso) && !isNaN(new Date(iso)) ? iso : '');

// The story's body: a list of blocks (see content/articles/*.json).
function block(site, b) {
  if (typeof b === 'string') return b.trim() ? `<p>${esc(b)}</p>` : '';
  if (!b || typeof b !== 'object') return '';
  if (has(b.h)) return `<h2>${esc(b.h)}</h2>`;
  if (has(b.quote)) return `<figure class="st-quote"><blockquote><p>${esc(b.quote)}</p></blockquote>${has(b.by) ? `<figcaption>${esc(b.by)}</figcaption>` : ''}</figure>`;
  if (has(b.video)) {
    const v = site.videos.find((x) => x.id === b.video);
    if (!v) return '';
    return `<a class="st-video" href="${url.video(v)}"><span class="st-video-art">${art(v, { label: 'video' })}<span class="play" aria-hidden="true"></span></span><span class="st-video-body"><span class="st-video-label">Watch <span aria-hidden="true">·</span> ${esc(dur(v.duration))}</span><strong>${esc(v.title)}</strong>${has(v.dek) ? `<span class="st-video-dek">${esc(v.dek)}</span>` : ''}</span></a>`;
  }
  if (Array.isArray(b.list)) {
    const items = b.list.filter(has);
    return items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '';
  }
  if (has(b.image)) {
    const cap = [has(b.caption) ? `<span>${esc(b.caption)}</span>` : '', has(b.credit) ? `<span class="st-credit">${esc(b.credit)}</span>` : ''].join(' ');
    return `<figure class="st-fig"><img src="${esc(b.image)}" alt="${esc(b.alt || '')}" loading="lazy" decoding="async">${cap.trim() ? `<figcaption>${cap}</figcaption>` : ''}</figure>`;
  }
  return '';
}

const icon = {
  link: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
};

function page(site, a, layout) {
  const link = site.url + url.story(a);
  const secName = a.section ? sectionName(site, a.section) : '';
  const published = okDate(a.published) || okDate(a.updated);
  const modified = okDate(a.updated) || published;
  const updated = okDate(a.published) && new Date(modified) - new Date(published) > 60000 ? modified : ''; // shown only when it really changed
  const q = encodeURIComponent;

  const share = `<div class="st-share" role="group" aria-label="Share this story" data-share data-url="${esc(link)}" data-title="${esc(a.title)}">
      <button type="button" class="st-share-btn st-share-main" data-native hidden>${icon.share}<span>Share</span></button>
      <button type="button" class="st-share-btn" data-copy>${icon.link}<span data-copy-label>Copy link</span></button>
      <a class="st-share-btn" href="https://x.com/intent/tweet?url=${q(link)}&amp;text=${q(a.title || '')}" target="_blank" rel="noopener noreferrer">X<span class="st-sr"> (opens in a new tab)</span></a>
      <a class="st-share-btn" href="https://wa.me/?text=${q((a.title || '') + ' ' + link)}" target="_blank" rel="noopener noreferrer">WhatsApp<span class="st-sr"> (opens in a new tab)</span></a>
      <span class="st-sr" role="status" aria-live="polite" data-copy-status></span>
    </div>`;

  const lead = has(a.image)
    ? `<figure class="st-lead">${art(a, { eager: true })}${has(a.imageCredit) ? `<figcaption><span class="st-credit">${esc(a.imageCredit)}</span></figcaption>` : ''}</figure>`
    : `<div class="st-lead st-lead-ph">${art(a, { label: secName || site.name })}</div>`;

  const points = (Array.isArray(a.keyPoints) ? a.keyPoints : []).filter(has);
  const key = points.length ? `<aside class="st-key" aria-labelledby="st-key-h"><h2 id="st-key-h">Key points</h2><ul>${points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></aside>` : '';
  const blocks = Array.isArray(a.body) ? a.body : typeof a.body === 'string' ? a.body.split(/\n\s*\n/) : [];
  const body = blocks.map((b) => block(site, b)).filter(Boolean).join('\n');
  const tags = (Array.isArray(a.tags) ? a.tags : []).filter(has);
  // Topic pages (/topic/<name>/) come from the tags in build.js; without them a tag opens the search page.
  const topics = Array.isArray(a.topics) && url.topic
    ? a.topics.map((t) => ({ name: t.name, href: url.topic(t) }))
    : tags.map((t) => ({ name: t, href: `/search/?q=${encodeURIComponent(t)}` }));
  const mins = Number(a.readMins) > 0 ? Math.round(a.readMins) : 0;
  const read = !mins ? '' : typeof readTime === 'function' ? readTime(a) : `<span class="read">${mins} min read</span>`; // the same "3 min read" the cards show

  // Right rail: live updates, then more from the same section (or the newest stories when there are none).
  const others = site.articles.filter((x) => x.slug !== a.slug);
  const same = others.filter((x) => a.section && x.section === a.section);
  const railList = (same.length ? same : others).slice(0, 4);
  const shown = new Set(railList.map((x) => x.slug));
  const keep = [...same, ...others.filter((x) => !same.includes(x))].filter((x) => !shown.has(x.slug)).slice(0, 4);
  const briefs = site.briefs.slice(0, 5);

  const rail = briefs.length || railList.length ? `<aside class="st-rail" aria-label="More news">
      ${briefs.length ? `<section class="st-rail-box">${sectionHead('Live updates', url.latest())}<ol class="briefs" data-briefs data-limit="5">${briefs.map((b) => briefItem(site, b)).join('')}</ol></section>` : ''}
      ${railList.length ? `<section class="st-rail-box">${same.length ? sectionHead('More in ' + secName, url.section(a.section)) : sectionHead('Latest stories')}<div class="st-rail-list${same.length ? ' st-rail-same' : ''}">${railList.map((x) => storyCard(site, x, 'text')).join('')}</div></section>` : ''}
    </aside>` : '';

  const html = `<div class="wrap st">
  <div class="st-grid${rail ? '' : ' st-solo'}">
    <article class="st-main">
      <header class="st-head">
        ${kicker(site, a.section)}
        <h1 class="st-title">${esc(a.title)}</h1>
        ${has(a.dek) ? `<p class="st-dek">${esc(a.dek)}</p>` : ''}
        <div class="st-meta">
          <p class="st-by">${has(a.author) ? `<span class="st-author">By ${esc(a.author)}</span>` : ''}${published || read ? `<span class="st-times">${published ? `<span>Published ${time(published)}</span>` : ''}${updated ? `<span>Updated ${time(updated)}</span>` : ''}${read}</span>` : ''}</p>
          ${share}
        </div>
      </header>
      ${lead}
      ${key}
      ${body ? `<div class="st-body">\n${body}\n      </div>` : ''}
      ${topics.length ? `<nav class="st-tags" aria-label="Topics in this story"><span class="st-tags-label">Topics</span>${topics.map((t) => `<a href="${esc(t.href)}">${esc(t.name)}</a>`).join('')}</nav>` : ''}
    </article>
    ${rail}
  </div>
</div>
${keep.length ? `<section class="wrap st-more" aria-label="Keep reading">${sectionHead('Keep reading')}<div class="st-more-grid">${keep.map((x) => storyCard(site, x, 'std')).join('')}</div></section>` : ''}`;

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: a.title || '',
    mainEntityOfPage: link,
    url: link,
    publisher: { '@type': 'Organization', name: site.name, url: site.url },
  };
  if (has(a.dek)) ld.description = a.dek;
  if (published) ld.datePublished = published;
  if (modified) ld.dateModified = modified;
  if (has(a.image)) ld.image = [abs(site, a.image)];
  if (secName) ld.articleSection = secName;
  if (topics.length) ld.keywords = topics.map((t) => t.name).join(', ');
  if (mins) ld.timeRequired = `PT${mins}M`;
  if (has(a.author)) ld.author = { '@type': /\b(staff|newsroom|team|desk)\b/i.test(a.author) || a.author === site.name ? 'Organization' : 'Person', name: a.author };
  const head = [
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
    published ? `<meta property="article:published_time" content="${esc(published)}">` : '',
    modified ? `<meta property="article:modified_time" content="${esc(modified)}">` : '',
    secName ? `<meta property="article:section" content="${esc(secName)}">` : '',
    '<noscript><style>.st-share [data-copy]{display:none}</style></noscript>', // Copy link needs JavaScript; the plain share links still work
  ].filter(Boolean).join('\n');

  return {
    path: `story/${a.slug}/index.html`,
    html: layout(site, { title: a.title, description: has(a.dek) ? a.dek : '', path: url.story(a), body: html, active: a.section || '', type: 'article', image: has(a.image) ? a.image : '', scripts: ['story.js'], head }),
  };
}

module.exports = function (site, layout) {
  return site.articles.map((a) => page(site, a, layout));
};
