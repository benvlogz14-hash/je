// Three charts drawn by hand in SVG for the demo. Colours come from the tokens only.
import { html, cx, useState, useRef, useLayoutEffect, useMemo } from '/js/lib/html.js';
import { money, date as fmtDate, pct } from '/js/lib/format.js';

function useWidth(initial = 600) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    if (!ref.current) return;
    setW(ref.current.clientWidth);
    const ro = new ResizeObserver((e) => setW(Math.round(e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Monotone cubic curve through the points: smooth, never overshoots a day.
function smooth(pts) {
  const n = pts.length;
  if (n < 3) return pts.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join('');
  const dx = [], dy = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; dy[i] = pts[i + 1][1] - pts[i][1]; m[i] = dy[i] / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i][0] + h).toFixed(1)} ${(pts[i][1] + h * t[i]).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)} ${(pts[i + 1][1] - h * t[i + 1]).toFixed(1)} ${pts[i + 1][0].toFixed(1)} ${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

const niceMax = (v) => {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
};

export function AreaChart({ points = [], goal, height = 250, label = 'Chart' }) {
  const [ref, w] = useWidth();
  const [hi, setHi] = useState(null);
  const pad = { l: 46, r: 8, t: 18, b: 30 };
  const iw = Math.max(10, w - pad.l - pad.r), ih = height - pad.t - pad.b;
  const g = useMemo(() => {
    const max = niceMax(Math.max(...points.map((p) => p.y), goal ? goal.value : 0) * 1.08);
    const x = (i) => pad.l + (points.length < 2 ? iw / 2 : (i / (points.length - 1)) * iw);
    const y = (v) => pad.t + ih - (v / max) * ih;
    const pts = points.map((p, i) => [x(i), y(p.y)]);
    const line = smooth(pts);
    const area = line + `L${pts[pts.length - 1][0].toFixed(1)} ${pad.t + ih}L${pts[0][0].toFixed(1)} ${pad.t + ih}Z`;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: max * f, y: y(max * f) }));
    const nx = Math.min(points.length, w < 480 ? 4 : 6);
    const xt = Array.from({ length: nx }, (_, k) => Math.round((k / (nx - 1)) * (points.length - 1)));
    return { pts, line, area, ticks, xt, x, y };
  }, [points, w, height, goal && goal.value]);

  const pick = (clientX) => {
    const r = ref.current.getBoundingClientRect();
    const px = clientX - r.left - pad.l;
    const i = Math.round((px / iw) * (points.length - 1));
    setHi(Math.max(0, Math.min(points.length - 1, i)));
  };
  const onKey = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setHi((h) => (h == null ? points.length - 1 : Math.min(points.length - 1, h + 1))); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); setHi((h) => (h == null ? points.length - 1 : Math.max(0, h - 1))); }
    if (e.key === 'Escape') setHi(null);
  };
  const total = points.reduce((s, p) => s + p.y, 0);
  const p = hi != null ? points[hi] : null;
  const gy = goal ? g.y(goal.value) : 0;
  const goalText = goal ? goal.label : '';
  const gw = goalText.length * 6.7 + 20;
  return html`<div ref=${ref} class="hq-chart">
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img"
      aria-label=${`${label}: ${points.length} days, ${money(total)} in all.`}>
      ${g.ticks.map((t) => html`<g key=${t.v}>
        <line class="hq-chart__grid" x1=${pad.l} x2=${w - pad.r} y1=${t.y} y2=${t.y} />
        <text class="hq-chart__axis" x=${pad.l - 10} y=${t.y + 4} text-anchor="end">${t.v === 0 ? '$0' : '$' + (t.v / 100000).toFixed(t.v % 100000 ? 1 : 0) + 'K'}</text>
      </g>`)}
      ${g.xt.map((i) => html`<text key=${'x' + i} class="hq-chart__axis" x=${g.x(i)} y=${height - 8}
        text-anchor=${i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>${fmtDate(points[i].x)}</text>`)}
      <path class="hq-chart__area" d=${g.area} />
      <path class="hq-chart__line" d=${g.line} />
      ${goal ? html`<g>
        <line class="hq-chart__goal" x1=${pad.l} x2=${w - pad.r} y1=${gy} y2=${gy} />
        <rect class="hq-chart__goal-pill" x=${w - pad.r - gw} y=${gy - 26} width=${gw} height="22" rx="11" />
        <text class="hq-chart__goal-label" x=${w - pad.r - gw / 2} y=${gy - 11} text-anchor="middle">${goalText}</text>
      </g>` : null}
      ${p ? html`<g>
        <line class="hq-chart__rule" x1=${g.pts[hi][0]} x2=${g.pts[hi][0]} y1=${pad.t} y2=${pad.t + ih} />
        <circle class="hq-chart__dot" cx=${g.pts[hi][0]} cy=${g.pts[hi][1]} r="5.5" />
      </g>` : null}
      <rect class="hq-chart__hit" x=${pad.l} y=${pad.t} width=${iw} height=${ih} tabindex="0"
        aria-label=${`${label}. Use the left and right arrow keys to read each day.`}
        onPointerMove=${(e) => pick(e.clientX)} onPointerDown=${(e) => pick(e.clientX)} onPointerLeave=${() => setHi(null)}
        onKeyDown=${onKey} onBlur=${() => setHi(null)} />
    </svg>
    ${p ? html`<div class="hq-chart__tip" style=${{ left: Math.min(w - 70, Math.max(70, g.pts[hi][0])) + 'px', top: g.pts[hi][1] + 'px' }} aria-live="polite">
      <span>${fmtDate(p.x)}</span><strong>${money(p.y)}</strong>
      ${goal ? html`<em class=${p.y >= goal.value ? 'is-good' : 'is-bad'}>${p.y >= goal.value ? 'Above the pace' : money(goal.value - p.y) + ' under the pace'}</em>` : null}
    </div>` : null}
  </div>`;
}

export function BarList({ data = [], selected, onSelect, format = money }) {
  const max = Math.max(...data.map((d) => d.value));
  return html`<div class="hq-bars" role="list">
    ${data.map((d) => html`<button type="button" role="listitem" key=${d.label}
      class=${cx('hq-bars__row', d.other && 'is-other', selected === d.label && 'is-on')}
      aria-pressed=${selected === d.label ? 'true' : 'false'}
      aria-label=${`${d.label}: ${format(d.value)}. Show only these donations.`}
      onClick=${() => onSelect && onSelect(selected === d.label ? null : d.label)}>
      <span class="hq-bars__label">${d.label}</span>
      <span class="hq-bars__track"><span class="hq-bars__bar" style=${{ width: (d.value / max) * 100 + '%' }}></span></span>
      <span class="hq-bars__value">${format(d.value)}</span>
    </button>`)}
  </div>`;
}

export function Donut({ data = [], size = 168, stroke = 26, centerLabel = 'In all', format = money }) {
  const [on, setOn] = useState(null);
  const total = data.reduce((s, d) => s + d.value, 0);
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const gap = 3;
  let acc = 0;
  const segs = data.map((d) => {
    const len = (d.value / total) * c;
    const s = { ...d, len: Math.max(0, len - gap), off: -acc };
    acc += len;
    return s;
  });
  const cur = on != null ? data[on] : null;
  return html`<div class="hq-donut">
    <div class="hq-donut__fig" style=${{ width: size + 'px', height: size + 'px' }}>
      <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} role="img" aria-label=${'Money by channel: ' + data.map((d) => `${d.label} ${money(d.value)}`).join(', ')}>
        <g transform=${`rotate(-90 ${size / 2} ${size / 2})`}>
          ${segs.map((s, i) => html`<circle key=${s.label} class=${cx('hq-donut__seg', on === i && 'is-on')} cx=${size / 2} cy=${size / 2} r=${r}
            stroke=${s.color} stroke-width=${on === i ? stroke + 6 : stroke} stroke-dasharray=${`${s.len} ${c - s.len}`} stroke-dashoffset=${s.off}
            onPointerEnter=${() => setOn(i)} onPointerLeave=${() => setOn(null)} />`)}
        </g>
      </svg>
      <div class="hq-donut__center">
        <strong>${cur ? pct(cur.value / total) : format(total)}</strong>
        <span>${cur ? cur.label : centerLabel}</span>
      </div>
    </div>
    <div class="hq-legend">
      ${data.map((d, i) => html`<button type="button" key=${d.label} class=${cx('hq-legend__item', on === i && 'is-on')}
        onPointerEnter=${() => setOn(i)} onPointerLeave=${() => setOn(null)} onFocus=${() => setOn(i)} onBlur=${() => setOn(null)}
        onClick=${() => setOn(on === i ? null : i)} aria-pressed=${on === i ? 'true' : 'false'}>
        <span class="hq-legend__sw" style=${{ background: d.color }}></span>
        <span>${d.label}</span><b>${format(d.value)}</b><i>${pct(d.value / total)}</i>
      </button>`)}
    </div>
  </div>`;
}
