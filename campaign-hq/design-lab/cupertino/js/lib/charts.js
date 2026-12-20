// Hand-drawn SVG charts for the Cupertino take, coloured from the chart tokens.
// The real chart library comes later; names and props follow docs/UI-KIT.md.
import { html, useState, useRef, useEffect, useMemo, useId } from '/js/lib/html.js';

const toneVar = (tone, part = 'solid') => (tone ? `var(--${tone}-${part})` : 'var(--series-1)');

function useWidth(ref, fallback = 600) {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return w;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/* Smooth path through points (monotone cubic), so a curve never overshoots its data. */
function smooth(pts) {
  if (pts.length < 2) return '';
  const n = pts.length;
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; dy[i] = pts[i + 1][1] - pts[i][1]; m[i] = dy[i] / dx[i]; }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${pts[i][0] + h},${pts[i][1] + t[i] * h} ${pts[i + 1][0] - h},${pts[i + 1][1] - t[i + 1] * h} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  }
  return d;
}

export function Sparkline({ values = [], tone = 'sky', width = 96, height = 32, area, fluid, strokeTone, fillTone, class: c }) {
  const max = Math.max(...values), min = Math.min(...values);
  const W = fluid ? 400 : width;
  const pts = values.map((v, i) => [2 + (i / (values.length - 1)) * (W - 4), 3 + (1 - (v - min) / (max - min || 1)) * (height - 6)]);
  const d = smooth(pts);
  const last = pts[pts.length - 1];
  const stroke = strokeTone ? `var(--${strokeTone})` : toneVar(tone);
  const fill = fillTone ? `var(--${fillTone})` : toneVar(tone, 'soft');
  return html`<svg class=${'hq-spark ' + (c || '')} width=${fluid ? '100%' : width} height=${height} viewBox=${`0 0 ${W} ${height}`}
    preserveAspectRatio=${fluid ? 'none' : undefined} aria-hidden="true">
    ${area && html`<path d=${`${d}L${last[0]},${height}L${pts[0][0]},${height}Z`} fill=${fill} opacity="0.7" />`}
    <path d=${d} fill="none" stroke=${stroke} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
    ${!fluid && html`<circle cx=${last[0]} cy=${last[1]} r="2.6" fill=${stroke} />`}
  </svg>`;
}

export function LineChart({ series = [], height = 240, area = true, yFormat = (v) => v, xFormat = (x) => x, tipFormat, goal, onPoint, label = 'Chart', class: c }) {
  const box = useRef(null);
  const w = useWidth(box);
  const [hover, setHover] = useState(null);
  const s0 = series[0] || { points: [] };
  const n = s0.points.length;
  const pad = { l: 8, r: 54, t: 14, b: 28 };
  const iw = w - pad.l - pad.r, ih = height - pad.t - pad.b;
  const max = niceMax(Math.max(...series.flatMap((s) => s.points.map((p) => p.y)), goal ? goal.value * 1.08 : 0));
  const X = (i) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * iw);
  const Y = (v) => pad.t + (1 - v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const xticks = useMemo(() => {
    const want = Math.max(2, Math.min(6, Math.floor(iw / 110)));
    const out = [];
    for (let k = 0; k < want; k++) out.push(Math.round((k / (want - 1)) * (n - 1)));
    return [...new Set(out)];
  }, [n, iw]);
  const pick = (clientX) => {
    const r = box.current.getBoundingClientRect();
    const i = Math.round(((clientX - r.left - pad.l) / iw) * (n - 1));
    const j = Math.max(0, Math.min(n - 1, i));
    setHover(j);
    onPoint && onPoint(s0.points[j]);
  };
  const onKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const cur = hover == null ? n - 1 : hover;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : Math.max(0, Math.min(n - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    setHover(j);
  };
  const hp = hover != null ? s0.points[hover] : null;
  const tipLeft = hover != null ? Math.max(70, Math.min(w - 70, X(hover))) : 0;
  const latest = s0.points[n - 1];
  return html`<div class=${'hq-chart ' + (c || '')} ref=${box} style=${{ height: height + 'px' }}>
    <svg width=${w} height=${height} role="img" tabindex="0" aria-label=${`${label}. Use the left and right arrow keys to read each day.`}
      onPointerMove=${(e) => pick(e.clientX)} onPointerDown=${(e) => pick(e.clientX)} onPointerLeave=${() => setHover(null)}
      onKeyDown=${onKey} onBlur=${() => setHover(null)}>
      ${ticks.map((t, i) => html`<g key=${i}>
        <line x1=${pad.l} x2=${pad.l + iw} y1=${Y(t)} y2=${Y(t)} stroke="var(--grid)" stroke-width="1" stroke-dasharray=${i === 0 ? '' : '2 4'} />
        <text x=${pad.l + iw + 10} y=${Y(t) + 4} class="hq-chart-axis">${yFormat(t)}</text>
      </g>`)}
      ${xticks.map((i) => html`<text key=${i} x=${X(i)} y=${height - 8} class="hq-chart-axis" text-anchor=${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>${xFormat(s0.points[i].x)}</text>`)}
      ${series.map((s, si) => {
        const pts = s.points.map((p, i) => [X(i), Y(p.y)]);
        const d = smooth(pts);
        return html`<g key=${si}>
          ${area && html`<path d=${`${d}L${X(n - 1)},${Y(0)}L${X(0)},${Y(0)}Z`} fill=${toneVar(s.tone || 'sky', 'soft')} opacity="0.75" />`}
          <path d=${d} fill="none" stroke=${toneVar(s.tone || 'sky')} stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round" />
        </g>`;
      })}
      ${goal && html`<g class="hq-chart-goal">
        <line x1=${pad.l} x2=${pad.l + iw} y1=${Y(goal.value)} y2=${Y(goal.value)} stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="5 5" />
        <rect x=${pad.l + iw + 4} y=${Y(goal.value) - 10} width=${pad.r - 4} height="20" rx="10" fill="var(--surface)" stroke="var(--separator)" />
        <text x=${pad.l + iw + 4 + (pad.r - 4) / 2} y=${Y(goal.value) + 4} text-anchor="middle" class="hq-chart-goal-text">${yFormat(goal.value)}</text>
      </g>`}
      ${hover == null && latest && html`<circle cx=${X(n - 1)} cy=${Y(latest.y)} r="4.5" fill="var(--surface)" stroke=${toneVar(s0.tone || 'sky')} stroke-width="2.5" />`}
      ${hp && html`<g>
        <line x1=${X(hover)} x2=${X(hover)} y1=${pad.t} y2=${pad.t + ih} stroke="var(--ink-3)" stroke-width="1" />
        <circle cx=${X(hover)} cy=${Y(hp.y)} r="5.5" fill="var(--surface)" stroke=${toneVar(s0.tone || 'sky')} stroke-width="2.5" />
      </g>`}
    </svg>
    ${hp && html`<div class="hq-chart-tip" style=${{ left: tipLeft + 'px' }}>
      <span class="hq-chart-tip-x">${xFormat(hp.x, true)}</span>
      <strong>${(tipFormat || yFormat)(hp.y)}</strong>
      ${goal && html`<span class=${hp.y >= goal.value ? 'is-good' : 'is-under'}>${hp.y >= goal.value ? 'Above the pace you need' : 'Below the pace you need'}</span>`}
    </div>`}
  </div>`;
}

/* Horizontal bar list: the Apple way to show a ranking (label, bar, value). */
export function BarChart({ data = [], horizontal = true, yFormat = (v) => v, onBar, total, class: c }) {
  const max = Math.max(...data.map((d) => d.value));
  const sum = total || data.reduce((a, d) => a + d.value, 0);
  return html`<div class=${'hq-barlist ' + (c || '')} role="list">
    ${data.map((d) => html`<button key=${d.label} type="button" role="listitem" class="hq-barlist-row" onClick=${() => onBar && onBar(d)}
      aria-label=${`${d.label}: ${yFormat(d.value)}, ${Math.round((d.value / sum) * 100)} percent`}>
      <span class="hq-barlist-label">${d.label}</span>
      <span class="hq-barlist-track"><span class="hq-barlist-fill" style=${{ width: (d.value / max) * 100 + '%', background: toneVar(d.tone, 'solid') }}></span></span>
      <span class="hq-barlist-value">${yFormat(d.value)}</span>
      <span class="hq-barlist-pct">${Math.round((d.value / sum) * 100)}%</span>
    </button>`)}
  </div>`;
}

export function Donut({ data = [], centerLabel, centerValue, size = 168, thickness = 22, legend = true, format = (v) => v, class: c }) {
  const [hi, setHi] = useState(null);
  const sum = data.reduce((a, d) => a + d.value, 0);
  const r = (size - thickness) / 2, C = 2 * Math.PI * r, gap = data.length > 1 ? 3 : 0;
  let acc = 0;
  const arcs = data.map((d) => {
    const len = (d.value / sum) * C;
    const a = { d, len: Math.max(0, len - gap), off: -acc };
    acc += len;
    return a;
  });
  const shown = hi != null ? data[hi] : null;
  return html`<div class=${'hq-donut ' + (c || '')}>
    <div class="hq-donut-fig" style=${{ width: size + 'px', height: size + 'px' }}>
      <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} role="img" aria-label=${data.map((d) => `${d.label} ${format(d.value)}`).join(', ')}>
        <g transform=${`rotate(-90 ${size / 2} ${size / 2})`}>
          ${arcs.map((a, i) => html`<circle key=${a.d.label} cx=${size / 2} cy=${size / 2} r=${r} fill="none"
            stroke=${toneVar(a.d.tone)} stroke-width=${hi === i ? thickness + 4 : thickness}
            stroke-dasharray=${`${a.len} ${C - a.len}`} stroke-dashoffset=${a.off}
            opacity=${hi == null || hi === i ? 1 : 0.35} class="hq-donut-arc"
            onPointerEnter=${() => setHi(i)} onPointerLeave=${() => setHi(null)} />`)}
        </g>
      </svg>
      <div class="hq-donut-center">
        <span>${shown ? shown.label : centerLabel}</span>
        <strong>${shown ? format(shown.value) : centerValue}</strong>
      </div>
    </div>
    ${legend && html`<ul class="hq-legend">
      ${data.map((d, i) => html`<li key=${d.label}>
        <button type="button" onPointerEnter=${() => setHi(i)} onPointerLeave=${() => setHi(null)} onFocus=${() => setHi(i)} onBlur=${() => setHi(null)}
          aria-label=${`${d.label}: ${format(d.value)}`}>
          <i style=${{ background: toneVar(d.tone) }}></i><span>${d.label}</span><b>${Math.round((d.value / sum) * 100)}%</b>
        </button></li>`)}
    </ul>`}
  </div>`;
}

export function Legend({ items = [] }) {
  return html`<ul class="hq-legend is-row">${items.map((d) => html`<li key=${d.label}><span class="hq-legend-item"><i style=${{ background: toneVar(d.tone) }}></i><span>${d.label}</span></span></li>`)}</ul>`;
}
