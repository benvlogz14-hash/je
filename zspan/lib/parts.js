// The bigger parts of a story: tables, galleries, columns, tabs, audio and so on. One copy of the drawing, used by the
// site (templates/story.js) and by the live editor (build.js writes it to /admin/write/parts.js as window.zsParts), so
// what an editor sees is what readers get. js/parts.js adds the moving bits (slides, tabs, comparing, pages).
// Each part is { type, ... } in a content file. Plain paragraphs, subheads, quotes, lists and pictures live in story.js.
const R = require('./rich');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i === 'object') : []);
const LINK = /^(https?:\/\/\S+|mailto:\S+|tel:\S+|\/(?!\/)\S*|#[\w-]+)$/i, FILE = /^(https:\/\/\S+|\/(?!\/)\S*)$/i;
const pick = (v, all) => (all.includes(v) ? v : all[0]);
const same = (x) => x;

const ICONS = {
  star: 'M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.9 6.4 20l1.3-6.2L3 9.5l6.3-.7z', check: 'M4 12.5l5 5L20 6.5', alert: 'M12 3l9.5 17h-19zM12 10v4.5M12 17.2v.3', info: 'M3 3h18v18H3zM12 11v6M12 7.2v.3',
  phone: 'M7 2.5h10v19H7zM10.5 18.5h3', mail: 'M3 5h18v14H3zM3 6l9 7 9-7', pin: 'M12 21.5S5 14.6 5 9.6a7 7 0 0 1 14 0c0 5-7 11.9-7 11.9zM12 12a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8z', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5.4l3.4 2',
  calendar: 'M3.5 5h17v15.5h-17zM3.5 10h17M8 2.5V7M16 2.5V7', money: 'M12 2.5v19M16.8 6.6H9.9a2.9 2.9 0 0 0 0 5.6h4.2a2.9 2.9 0 0 1 0 5.6H6.8', heart: 'M12 20.5S3.5 15 3.5 9a4.6 4.6 0 0 1 8.5-2.4A4.6 4.6 0 0 1 20.5 9c0 6-8.5 11.5-8.5 11.5z', home: 'M3 11.5L12 4l9 7.5M5.5 10v10.5h13V10',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3a4.5 4.5 0 0 1 3.5 4.2V20', vote: 'M4 10.5h16v10H4zM7.5 10.5V3.5h9v7M10 7l1.5 1.5L14.3 5.7', law: 'M12 3v18M7 21h10M4 7h16M4 7l-2.5 7h5zM20 7l-2.5 7h5z', chart: 'M4 20.5V11M10 20.5V4M16 20.5v-7M2 20.5h20', globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18',
  bolt: 'M13 2.5L4.5 14H11l-1 7.5L19 10h-6.5z', sun: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3L19 19M5 19l1.7-1.7M17.3 6.7L19 5', book: 'M12 6v14.5M12 6C10 4.3 6.5 4 3 4v14.5c3.5 0 7 .3 9 2 2-1.7 5.5-2 9-2V4c-3.5 0-7 .3-9 2z', camera: 'M3 7h4.5L9 4.5h6L16.5 7H21v12.5H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
};
const icon = (n, size) => `<svg viewBox="0 0 24 24" width="${size || 24}" height="${size || 24}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="square" aria-hidden="true"><path d="${ICONS[n] || ICONS.star}"/></svg>`;

// ---- Math: everyday LaTeX (fractions, powers, roots, Greek letters, sums) as MathML, which browsers draw themselves
const SYM = { times: '×', cdot: '·', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', to: '→', rightarrow: '→', infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', in: '∈', cup: '∪', cap: '∩', ldots: '…', cdots: '⋯', percent: '%', '%': '%', '$': '$', '&': '&', '{': '{', '}': '}',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', Gamma: 'Γ', Theta: 'Θ', Pi: 'Π', Phi: 'Φ' };
function math(tex) {
  const s = String(tex || ''); let i = 0, depth = 0;
  const row = (x) => `<mrow>${x}</mrow>`;
  const space = () => { while (/\s/.test(s[i] || '')) i++; };
  function atom() {
    space(); const c = s[i]; if (c === undefined || c === '}') return '';
    if (c === '{') { i++; if (++depth > 40) return ''; const x = run(); depth--; if (s[i] === '}') i++; return row(x); }
    if (c === '\\') {
      const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i)); if (!m) { i++; return ''; } i += m[0].length; const n = m[1];
      if (n === 'frac') return `<mfrac>${atom() || row('')}${atom() || row('')}</mfrac>`;
      if (n === 'sqrt') { space(); if (s[i] === '[') { const e = s.indexOf(']', i); if (e > 0) { const k = s.slice(i + 1, e); i = e + 1; return `<mroot>${atom() || row('')}<mn>${esc(k)}</mn></mroot>`; } } return `<msqrt>${atom()}</msqrt>`; }
      if (n === 'text' || n === 'mathrm') { space(); if (s[i] === '{') { const e = s.indexOf('}', i); const t = s.slice(i + 1, e < 0 ? s.length : e); i = e < 0 ? s.length : e + 1; return `<mtext>${esc(t)}</mtext>`; } return ''; }
      if (n === 'left' || n === 'right' || n === ',' || n === ';' || n === ' ' || n === 'quad') return n === 'left' || n === 'right' ? '' : '<mspace width=".3em"/>';
      return SYM[n] ? (/^[α-ωΑ-Ω]$/u.test(SYM[n]) ? `<mi>${SYM[n]}</mi>` : `<mo>${esc(SYM[n])}</mo>`) : `<mi>${esc(n)}</mi>`;
    }
    const num = /^\d+(?:[.,]\d+)*/.exec(s.slice(i)); if (num) { i += num[0].length; return `<mn>${num[0]}</mn>`; }
    i++; return /\p{L}/u.test(c) ? `<mi>${esc(c)}</mi>` : c === '^' || c === '_' ? '' : `<mo>${esc(c === '-' ? '−' : c === '*' ? '×' : c)}</mo>`;
  }
  function run() {
    let out = '';
    while (i < s.length && s[i] !== '}') {
      const before = i; let base = atom(), up = '', down = ''; space();
      for (let k = 0; k < 2; k++) { if (s[i] === '^' && !up) { i++; up = atom() || row(''); space(); } else if (s[i] === '_' && !down) { i++; down = atom() || row(''); space(); } }
      if (up || down) base = base || row('');
      out += up && down ? `<msubsup>${base}${down}${up}</msubsup>` : up ? `<msup>${base}${up}</msup>` : down ? `<msub>${base}${down}</msub>` : base;
      if (i === before) i++;
    }
    return out;
  }
  let out = ''; while (i < s.length) { out += run(); if (s[i] === '}') i++; }
  return `<math display="block"><mrow>${out}</mrow></math>`;
}

const CELLS = ['columns', 'group', 'row', 'stack', 'grid', 'accordion', 'tabs'], PICS = ['grid', 'tiled', 'slideshow', 'story', 'compare'];
const TYPES = ['table', 'code', 'pre', 'verse', 'math', 'pullquote', 'cells', 'gallery', 'cover', 'mediatext', 'audio', 'file', 'icon', 'buttons', 'separator', 'spacer', 'more', 'pagebreak'];
const is = (b) => !!b && typeof b === 'object' && TYPES.includes(b.type);

// ctx: { t: translate, href: our own links in this language, pic: a picture's address, edit: true in the editor (empty parts show too) }
function draw(b, ctx) {
  const c = ctx || {}, t = c.t || same, href = c.href || same, src = c.pic || same;
  const rich = (s) => R.rich(s, href);
  const paras = (s) => String(s || '').split(/\n\s*\n|\n/).filter((x) => x.trim()).map((x) => `<p>${rich(x.trim())}</p>`).join('');
  const link = (u) => { const s = String(u || '').trim(); return LINK.test(s) ? href(s) : ''; };
  const out = (u) => (/^https?:/i.test(u) ? ' target="_blank" rel="noopener noreferrer"' : '');
  const img = (p, lazy = true) => (p && FILE.test(src(p)) || c.edit && p ? `<img src="${esc(src(p))}" alt="${esc((c.alt || ''))}"${lazy ? ' loading="lazy" decoding="async"' : ''}>` : '');
  const pictured = (o) => (o.src ? img(o.src).replace('alt=""', `alt="${esc(o.alt || '')}"`) : '');
  const cap = (s, credit) => (s || credit ? `<figcaption>${s ? `<span>${rich(s)}</span>` : ''}${credit ? ` <span class="st-credit">${esc(credit)}</span>` : ''}</figcaption>` : '');
  const empty = (words) => (c.edit ? `<div class="pt-empty">${esc(words)}</div>` : '');
  switch (b.type) {
    case 'table': {
      const rows = (Array.isArray(b.rows) ? b.rows : []).filter(Array.isArray); if (!rows.length) return empty('Table');
      const head = b.head !== false, n = Math.max(...rows.map((r) => r.length)), num = (x) => /^[\s$€£+\-−]*[\d.,]+\s*(%|[kmbn]{1,2})?$/i.test(String(x || ''));
      const right = Array.from({ length: n }, (_, k) => rows.slice(head ? 1 : 0).some((r) => r[k]) && rows.slice(head ? 1 : 0).every((r) => !r[k] || num(r[k])));
      const cell = (tag, x, k) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}${right[k] ? ' class="pt-num"' : ''}>${rich(x)}</${tag}>`;
      const line = (tag) => (r) => `<tr>${Array.from({ length: n }, (_, k) => cell(tag, r[k] || '', k)).join('')}</tr>`;
      return `<figure class="pt-table"><div class="pt-scroll" tabindex="0">\n<table>${head ? `<thead>${line('th')(rows[0])}</thead>` : ''}<tbody>${rows.slice(head ? 1 : 0).map(line('td')).join('')}</tbody></table></div>${cap(b.caption)}</figure>`;
    }
    case 'code': return b.text || c.edit ? `<pre class="pt-code"><code>${esc(b.text || (c.edit ? 'Code' : ''))}</code></pre>` : '';
    case 'pre': return b.text || c.edit ? `<pre class="pt-pre">${esc(b.text || 'Text that keeps its spaces')}</pre>` : '';
    case 'verse': return b.text || c.edit ? `<div class="pt-verse">${rich(b.text || 'A poem, line by line')}</div>` : '';
    case 'math': return b.text ? `<div class="pt-math">${math(b.text)}</div>${b.caption ? `<p class="pt-cap">${rich(b.caption)}</p>` : ''}` : empty('Formula, like \\frac{a}{b}');
    case 'pullquote': return b.text || c.edit ? `<aside class="pt-pull"><p>${rich(b.text || 'The line you want people to remember')}</p>${b.by ? `<span>${esc(b.by)}</span>` : ''}</aside>` : '';
    case 'cells': {
      const look = pick(b.look, CELLS), items = list(b.items).filter((x) => c.edit || x.title || x.text || x.src); if (!items.length) return empty('Nothing in it yet');
      if (look === 'accordion') return `<div class="pt-acc">${items.map((x, i) => `<details${b.open && !i ? ' open' : ''}><summary>${rich(x.title || (c.edit ? 'Title' : '…'))}</summary><div>${pictured(x)}${paras(x.text)}</div></details>`).join('')}</div>`;
      if (look === 'tabs') return `<div class="pt-tabs" data-pt-tabs>${items.map((x) => `<section><h3>${rich(x.title || (c.edit ? 'Tab' : '…'))}</h3><div>${pictured(x)}${paras(x.text)}</div></section>`).join('')}</div>`;
      return `<div class="pt-cells pt-${look} pt-n${Math.min(4, items.length)} pt-bg-${pick(b.back, ['none', 'grey', 'colour', 'outline'])}">${items.map((x) => `<div class="pt-cell">${pictured(x)}${x.title ? `<h3>${rich(x.title)}</h3>` : ''}${paras(x.text)}${c.edit && !x.title && !x.text && !x.src ? '<p class="pt-hint">Empty box</p>' : ''}</div>`).join('')}</div>`;
    }
    case 'gallery': {
      const look = pick(b.look, PICS), items = list(b.items).filter((x) => x.src); if (!items.length) return empty('Add pictures');
      if (look === 'compare') return items.length < 2 ? empty('Add a second picture to compare') : `<figure class="pt-compare" data-pt-compare><div class="pt-cmp">${pictured(items[0])}<div class="pt-cmp-top">${pictured(items[1])}</div><span class="pt-cmp-a">${esc(items[1].caption || t('After'))}</span><span class="pt-cmp-b">${esc(items[0].caption || t('Before'))}</span><i aria-hidden="true"></i><input type="range" min="0" max="100" value="50" aria-label="${esc(t('Slide to compare the two pictures'))}"></div>${cap(b.caption)}</figure>`;
      const slides = look === 'slideshow' || look === 'story';
      const pics = items.map((x) => `<figure>${pictured(x)}${cap(x.caption, x.credit)}</figure>`).join('');
      return `<figure class="pt-gal pt-gal-${look} pt-n${Math.min(4, items.length)}"${slides ? ` data-pt-slides aria-roledescription="${esc(t('slideshow'))}"` : ''}><div class="pt-gal-in"${slides ? ' tabindex="0"' : ''}>${pics}</div>${slides ? `<div class="pt-gal-nav" hidden><button type="button" data-prev aria-label="${esc(t('Previous picture'))}">‹</button><span aria-live="polite"></span><button type="button" data-next aria-label="${esc(t('Next picture'))}">›</button></div>` : ''}${cap(b.caption)}</figure>`;
    }
    case 'cover': return b.src || b.title || c.edit ? `<div class="pt-cover${b.src ? '' : ' is-plain'}">${pictured(b)}${b.title || b.text || !b.src ? `<div>${b.title || c.edit && !b.src ? `<h3>${rich(b.title || 'Words over a picture')}</h3>` : ''}${paras(b.text)}</div>` : ''}</div>` : '';
    case 'mediatext': return b.src || b.text || b.title || c.edit ? `<div class="pt-media${b.side === 'right' ? ' is-right' : ''}"><div class="pt-media-pic">${pictured(b) || empty('Picture')}</div><div>${b.title ? `<h3>${rich(b.title)}</h3>` : ''}${paras(b.text) || (c.edit ? '<p class="pt-hint">Words beside the picture</p>' : '')}</div></div>` : '';
    case 'audio': {
      const items = list(b.items).filter((x) => x.src && (FILE.test(src(x.src)) || c.edit)); if (!items.length) return empty('Add a sound file');
      return `<figure class="pt-audio${items.length > 1 ? ' is-list' : ''}"${items.length > 1 ? ' data-pt-playlist' : ''}>${items.map((x, i) => `<div>${x.title ? `<strong>${items.length > 1 ? `${i + 1}. ` : ''}${esc(x.title)}</strong>` : ''}<audio controls preload="none" src="${esc(src(x.src))}"${x.title ? ` aria-label="${esc(x.title)}"` : ''}></audio></div>`).join('')}${cap(b.caption)}</figure>`;
    }
    case 'file': { const u = b.src && (FILE.test(src(b.src)) || c.edit) ? src(b.src) : ''; if (!u) return empty('Add a file'); const ext = (/\.(\w{2,5})$/.exec(b.src) || [])[1] || ''; return `<p class="pt-file"><a href="${esc(u)}" download><span>${icon('book')}</span><strong>${esc(b.name || t('Download'))}</strong><small>${esc([ext.toUpperCase(), b.size].filter(Boolean).join(' · '))}</small></a></p>`; }
    case 'icon': return `<div class="pt-icon">${icon(b.name, 40)}${b.title ? `<strong>${rich(b.title)}</strong>` : ''}${paras(b.text)}</div>`;
    case 'buttons': { const items = list(b.items).filter((x) => x.label && link(x.href) || c.edit); if (!items.length) return empty('Buttons'); return `<p class="pt-buttons">${items.map((x) => { const u = link(x.href); return `<a class="btn${x.look === 'outline' ? ' btn-ghost' : ''}" href="${esc(u || '#')}"${out(u)}>${esc(x.label || 'Button')}</a>`; }).join('')}</p>`; }
    case 'separator': return `<hr class="pt-hr pt-hr-${pick(b.look, ['line', 'thick', 'squares'])}">`;
    case 'spacer': return `<div class="pt-space pt-space-${pick(b.size, ['m', 's', 'l'])}" aria-hidden="true"></div>`;
    case 'more': return `<div class="pt-more" data-pt-more>${c.edit ? `<span class="pt-mark">${esc(b.label || 'Keep reading')} · the rest opens with a button</span>` : `<button type="button" class="btn" hidden>${esc(b.label || t('Keep reading'))}</button>`}</div>`;
    case 'pagebreak': return `<div class="pt-page" data-pt-page>${c.edit ? '<span class="pt-mark">Page break</span>' : ''}</div>`;
    default: return '';
  }
}

// The words readers read in a part, and its pictures: for word counts, reading times and search.
function words(b) {
  if (!is(b)) return [];
  if (b.type === 'code' || b.type === 'math' || b.type === 'more') return [b.caption].filter(Boolean);
  const out = [b.title, b.text, b.by, b.caption, b.type === 'file' ? b.name : '', b.type === 'icon' ? '' : ''];
  if (b.type === 'table') (Array.isArray(b.rows) ? b.rows : []).filter(Array.isArray).forEach((r) => out.push(...r));
  list(b.items).forEach((x) => out.push(x.title, x.text, x.caption));
  return out.filter((x) => typeof x === 'string' && x.trim());
}
const pictures = (b) => (!is(b) ? 0 : (b.src && b.type !== 'file' ? 1 : 0) + (b.type === 'audio' ? 0 : list(b.items).filter((x) => x.src).length));

module.exports = { draw, words, pictures, is, icon, ICONS: Object.keys(ICONS), TYPES, math };
