// The front page: lead story + next stories + live updates, the Watch band, then a block per section.
const { esc, url, storyCard, videoCard, briefItem, sectionHead } = require('../lib/h');

const BRIEFS = 7;   // newest briefs in the right rail
const NEXT = 4;     // stories beside the lead
const PER_SEC = 4;  // stories in each section block
const FULL = 3;     // newest full-length videos beside the live card
const SHORTS = 12;  // shorts in the scrolling row

const list = (x) => (Array.isArray(x) ? x : []);

// 1. Lead story | next stories | live updates
function top(site) {
  const front = list(site.front);
  const lead = front[0];
  const next = front.slice(1, 1 + NEXT);
  const briefs = list(site.briefs).slice(0, BRIEFS);
  const points = lead ? list(lead.keyPoints).filter((p) => typeof p === 'string' && p.trim()).slice(0, 3) : [];

  const leadHtml = lead
    ? `<div class="hm-lead">${storyCard(site, lead, 'lead')}${points.length ? `<ul class="hm-points" aria-label="Key points">${points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</div>`
    : '<div class="hm-lead hm-empty"><p>No stories yet. Check back soon.</p></div>';

  // The first of the next stories gets a picture, the rest are headlines only.
  const nextHtml = next.length
    ? `<section class="hm-next" aria-labelledby="hm-next-h"><h2 class="hm-vh" id="hm-next-h">Top stories</h2><div class="hm-next-list">${next.map((a, i) => storyCard(site, a, i === 0 ? 'std' : 'text')).join('')}</div></section>`
    : '';

  // js/ticker.js keeps any [data-briefs] list fresh while the page is open.
  // In the page the order is lead, stories, updates (how it reads on a wide screen); the CSS grid puts updates second on phones.
  const rail = `<aside class="hm-rail" aria-labelledby="hm-rail-h">
<header class="hm-rail-head"><h2 id="hm-rail-h"><i aria-hidden="true"></i>Live updates</h2></header>
<ol class="briefs" data-briefs data-limit="${BRIEFS}">${briefs.map((b) => briefItem(site, b)).join('')}</ol>
<p class="hm-rail-none">No updates yet today.</p>
<a class="more hm-rail-more" href="${url.latest()}">See all updates <span aria-hidden="true">→</span></a>
</aside>`;

  return `<div class="wrap"><h1 class="hm-vh">${esc(site.name)}: the latest news</h1><div class="hm-top${next.length ? '' : ' hm-top-2'}">${leadHtml}${nextHtml}${rail}</div></div>`;
}

// 2. Watch band: the live player card, the newest full videos, a row of shorts
function watch(site) {
  const live = site.live || {};
  const videos = list(site.videos);
  const full = videos.filter((v) => v.kind !== 'short').slice(0, FULL);
  const shorts = videos.filter((v) => v.kind === 'short').slice(0, SHORTS);
  const title = live.title || `${site.name} Live`;
  const badge = live.on
    ? '<span class="hm-live-badge is-on"><i aria-hidden="true"></i>Live</span>'
    : '<span class="hm-live-badge">Live 24/7 · Coming soon</span>';
  const note = live.on
    ? (live.now || 'On air now. The news, around the clock.')
    : (live.note || 'Our 24/7 stream is on its way.');

  const card = `<a class="hm-live${full.length ? '' : ' hm-live-wide'}" href="${url.live()}">
<span class="hm-live-screen">${badge}<span class="hm-live-play" aria-hidden="true"></span><span class="hm-live-mark${title.length > 16 ? ' is-long' : ''}" aria-hidden="true">${esc(title)}</span></span>
<span class="hm-live-body"><strong class="hm-live-title">${esc(title)}</strong><span class="hm-live-note">${esc(note)}</span><span class="hm-live-cta">${live.on ? 'Watch live' : 'Go to the live page'} <span aria-hidden="true">→</span></span></span>
</a>`;

  const side = full.length
    ? `<div class="hm-watch-list"><p class="hm-label hm-label-inv">Latest video</p>${full.map((v) => videoCard(site, v, 'std')).join('')}</div>`
    : '';

  const row = shorts.length
    ? `<div class="hm-shorts"><p class="hm-label hm-label-inv" id="hm-shorts-h">Shorts</p><ul class="hm-shorts-row" role="list" aria-labelledby="hm-shorts-h">${shorts.map((v) => `<li>${videoCard(site, v, 'short')}</li>`).join('')}</ul></div>`
    : '';

  return `<section class="hm-watch" aria-label="Watch"><div class="wrap">
${sectionHead('Watch', url.videos(), 'All video')}
<div class="hm-watch-top">${card}${side}</div>
${row}
</div></section>`;
}

// 3. A block per section that has stories. Sections with three or more stories get the full width
// (three layouts, taken in turn); sections with one or two sit side by side in pairs.
function sections(site) {
  const shown = new Set(list(site.front).slice(0, 1 + NEXT).map((a) => a.slug));
  const groups = [];
  for (const s of list(site.sections)) {
    const all = list(site.bySection(s.id));
    if (!all.length) continue;
    // Stories not already at the top of the page come first.
    groups.push({ s, stories: [...all.filter((a) => !shown.has(a.slug)), ...all.filter((a) => shown.has(a.slug))].slice(0, PER_SEC) });
  }

  const head = (s) => sectionHead(s.name, url.section(s.id));
  const block = (cls, s, inner) => `<section class="hm-sec ${cls}" aria-label="${esc(s.name)}">\n${head(s)}\n${inner}\n</section>`;

  let turn = 0;
  const full = ({ s, stories }) => {
    const [first, ...rest] = stories;
    if (!rest.length) return block('hm-sec-solo', s, `<div class="hm-sec-grid"><div class="hm-sec-main">${storyCard(site, first, 'std', { dek: true })}</div></div>`);
    if (rest.length === 1) return block('hm-sec-duo', s, `<div class="hm-sec-grid"><div class="hm-sec-main">${storyCard(site, first, 'std', { dek: true })}</div><div class="hm-sec-list">${storyCard(site, rest[0], 'text', { dek: true })}</div></div>`);
    const v = 'abc'[turn++ % 3];
    const others = rest.map((a) => storyCard(site, a, v === 'b' ? 'row' : 'text', v === 'b' ? {} : { dek: true })).join('');
    return block(`hm-sec-${v}`, s, `<div class="hm-sec-grid"><div class="hm-sec-main">${storyCard(site, first, 'std', { dek: true })}</div><div class="hm-sec-list">${others}</div></div>`);
  };
  const half = ({ s, stories }) => block('hm-sec-half', s, `<div class="hm-half">${storyCard(site, stories[0], 'row', { ratio: '16x9' })}${stories[1] ? storyCard(site, stories[1], 'text') : ''}</div>`);

  const out = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i], n = groups[i + 1];
    if (g.stories.length <= 2 && n && n.stories.length <= 2) { out.push(`<div class="hm-pair">${half(g)}${half(n)}</div>`); i++; }
    else out.push(full(g));
  }
  return out.length ? `<div class="wrap hm-secs">${out.join('\n')}</div>` : '';
}

module.exports = function (site, layout) {
  const lead = list(site.front)[0];
  const body = [top(site), watch(site), sections(site)].join('\n');
  return [{ path: 'index.html', html: layout(site, { title: '', description: site.description, path: '/', body, active: 'home', image: (lead && lead.image) || '' }) }];
};
