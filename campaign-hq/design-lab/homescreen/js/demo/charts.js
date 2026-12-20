// Three charts drawn by hand in SVG for this design take: an area chart with a goal line, a bar list and a donut.
// The real chart library comes later; the look (tokens, tooltip, focus) is what is being judged here.
import { html, useState, useRef, useLayoutEffect } from '/js/lib/html.js';
import { cx } from '/js/ui/index.js';

function useWidth() {
  const ref = useRef();
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    setW(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export function AreaChart({ points = [], tone = 'mint', goal, height = 220, yFormat = String, xFormat = String, tipFormat, label = 'Chart' }) {
  const [ref, w] = useWidth();
  const [hover, setHover] = useState(null);
  const left = 44, right = 8, top = 14, bottom = 26;
  const iw = Math.max(10, w - left - right), ih = height - top - bottom;
  const maxY = niceMax(Math.max(...points.map((p) => p.y), goal ? goal.value * 1.12 : 0));
  const x = (i) => left + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v) => top + ih - (v / maxY) * ih;
  const ticks = [0, maxY / 2, maxY];
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)} ${top + ih} L${x(0).toFixed(1)} ${top + ih} Z`;
  const step = points.length > 40 ? 30 : points.length > 10 ? 7 : 1;
  const xl = points.map((p, i) => ({ i, p })).filter(({ i }) => (points.length - 1 - i) % step === 0 && i > (points.length > 10 ? 2 : -1));

  const pick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const i = Math.round(((px - left) / iw) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  };
  const onKey = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const cur = hover == null ? points.length - 1 : hover;
      setHover(Math.max(0, Math.min(points.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Escape') setHover(null);
  };
  const hp = hover != null ? points[hover] : null;
  const total = points.reduce((a, p) => a + p.y, 0);

  return html`<div class=${cx('hq-chart', `hq-tone-${tone}`)} ref=${ref} tabindex="0" role="img"
    aria-label=${`${label}. ${points.length} days, ${yFormat(total)} in all. Use the arrow keys to read each day.`}
    onKeyDown=${onKey} onBlur=${() => setHover(null)}>
    ${w > 0 && html`<svg width=${w} height=${height} onPointerMove=${pick} onPointerLeave=${() => setHover(null)} style="touch-action: pan-y">
      ${ticks.map((t) => html`<line class="hq-chart__grid" x1=${left} x2=${left + iw} y1=${y(t)} y2=${y(t)} />
        <text class="hq-chart__axis-label" x=${left - 8} y=${y(t) + 4} text-anchor="end">${yFormat(t)}</text>`)}
      <path class="hq-chart__area" d=${area} />
      <path class="hq-chart__line" d=${line} />
      ${goal && html`<line class="hq-chart__goal" x1=${left} x2=${left + iw} y1=${y(goal.value)} y2=${y(goal.value)} />
        <text class="hq-chart__goal-label" x=${left + iw} y=${y(goal.value) - 7} text-anchor="end">${goal.label}</text>`}
      ${xl.map(({ i, p }) => html`<text class="hq-chart__axis-label" x=${x(i)} y=${height - 6} text-anchor=${i === points.length - 1 ? 'end' : 'middle'}>${xFormat(p.x)}</text>`)}
      ${hp && html`<line class="hq-chart__cursor" x1=${x(hover)} x2=${x(hover)} y1=${top} y2=${top + ih} />
        <circle class="hq-chart__dot" cx=${x(hover)} cy=${y(hp.y)} r="5" />`}
    </svg>`}
    ${hp && html`<div class="hq-chart__tip" style=${{ left: Math.max(70, Math.min(w - 70, x(hover))) + 'px', top: y(hp.y) + 'px' }}>
      <strong>${(tipFormat || yFormat)(hp.y)}</strong>${xFormat(hp.x, true)}
      ${goal && html`<br />${hp.y >= goal.value ? 'Above the pace' : `${(tipFormat || yFormat)(goal.value - hp.y)} under the pace`}`}
    </div>`}
  </div>`;
}

export function BarList({ data = [], format = String, onBar }) {
  const max = Math.max(...data.map((d) => d.value));
  const total = data.reduce((a, d) => a + d.value, 0);
  return html`<ul class="hq-barlist" role="list">
    ${data.map((d) => html`<li class=${cx('hq-barlist__row', `hq-tone-${d.tone || 'sky'}`)}>
      <span class="hq-barlist__label">${d.label}</span>
      <span class="hq-barlist__value">${format(d.value)} <span style="color: var(--ink-3); font-weight: 500">${Math.round((d.value / total) * 100)}%</span></span>
      <span class="hq-barlist__track" aria-hidden="true"><span class="hq-barlist__fill" style=${{ width: (d.value / max) * 100 + '%' }}></span></span>
    </li>`)}
  </ul>`;
}

export function Donut({ data = [], size = 132, stroke = 18, centerValue, centerLabel, legend = true, format = String }) {
  const [hi, setHi] = useState(null);
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const total = data.reduce((a, d) => a + d.value, 0);
  const gap = data.length > 1 ? 3 : 0;
  let acc = 0;
  return html`<div class="hq-donut">
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} role="img"
      aria-label=${data.map((d) => `${d.label} ${Math.round((d.value / total) * 100)}%`).join(', ')}>
      <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke="var(--surface-2)" stroke-width=${stroke} />
      ${data.map((d, i) => {
        const len = (d.value / total) * c;
        const el = html`<circle class=${cx('hq-donut__seg', `hq-tone-${d.tone}`)} cx=${size / 2} cy=${size / 2} r=${r} fill="none"
          stroke="var(--t-solid)" stroke-width=${stroke} stroke-linecap="round"
          stroke-dasharray=${`${Math.max(0.1, len - gap - stroke * 0.0)} ${c}`} stroke-dashoffset=${-acc}
          transform=${`rotate(-90 ${size / 2} ${size / 2})`} style=${{ opacity: hi == null || hi === i ? 1 : 0.35 }}
          onPointerEnter=${() => setHi(i)} onPointerLeave=${() => setHi(null)} />`;
        acc += len;
        return el;
      })}
      <text x="50%" y="48%" text-anchor="middle" class="hq-donut__center-value">${hi != null ? Math.round((data[hi].value / total) * 100) + '%' : centerValue}</text>
      <text x="50%" y="62%" text-anchor="middle" class="hq-donut__center-label">${hi != null ? data[hi].label : centerLabel}</text>
    </svg>
    ${legend && html`<ul class="hq-legend" role="list">
      ${data.map((d, i) => html`<li class=${cx('hq-legend__item', `hq-tone-${d.tone}`)} onPointerEnter=${() => setHi(i)} onPointerLeave=${() => setHi(null)}>
        <span class="hq-legend__sw"></span><span>${d.label}</span><strong>${format(d.value)}</strong></li>`)}
    </ul>`}
  </div>`;
}
