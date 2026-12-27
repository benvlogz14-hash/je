// Small charts drawn in SVG/HTML, theme colours only: Trend (line/area with a forecast part and a goal line),
// Stacked (bars stacked by series), Donut (shares), HBars (ranked bars). Hover shows the numbers.
import { html, useState } from './ui.js';

export const SERIES = ['var(--teal)', 'var(--gold)', 'var(--lav)', 'var(--rose)', 'var(--moss)', 'var(--sky)', 'var(--coral)', 'var(--slate)'];
export const colorOf = (i) => SERIES[i % SERIES.length];
const k = (v) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `$${(v / 1e3).toFixed(Math.abs(v) >= 1e4 ? 0 : 1)}K` : `$${Math.round(v)}`);
export const short = k;
const nice = (max) => { if (max <= 0) return 1; const p = 10 ** Math.floor(Math.log10(max)); const n = max / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };

/** points: [{ label, value, future, sub }]; goal: a line; height px. */
export function Trend({ points, goal = null, height = 220, fmt = k, color = 'var(--teal)' }) {
  const [hov, setHov] = useState(null);
  const W = 1000, H = height, L = 56, R = 14, T = 14, B = 28;
  const max = nice(Math.max(1, goal || 0, ...points.map((p) => p.value)) * 1.08);
  const x = (i) => L + (points.length < 2 ? 0 : (i * (W - L - R)) / (points.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const firstFut = points.findIndex((p) => p.future);
  const path = (from, to) => points.slice(from, to).map((p, i) => `${i ? 'L' : 'M'}${x(from + i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const solidEnd = firstFut < 0 ? points.length : firstFut;
  const area = `${path(0, solidEnd)} L${x(solidEnd - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return html`<div class="ch-wrap" onMouseLeave=${() => setHov(null)}>
    <svg viewBox=${`0 0 ${W} ${H}`} preserveAspectRatio="none" class="ch-svg" style=${{ height: H + 'px' }}>
      ${ticks.map((t) => html`<line x1=${L} x2=${W - R} y1=${y(t)} y2=${y(t)} class="ch-grid" />`)}
      ${solidEnd > 0 ? html`<path d=${area} fill=${color} opacity="0.12" />` : null}
      <path d=${path(0, solidEnd)} fill="none" stroke=${color} stroke-width="3" vector-effect="non-scaling-stroke" />
      ${firstFut > 0 ? html`<path d=${path(firstFut - 1, points.length)} fill="none" stroke=${color} stroke-width="3" stroke-dasharray="7 6" vector-effect="non-scaling-stroke" />` : null}
      ${goal ? html`<line x1=${L} x2=${W - R} y1=${y(goal)} y2=${y(goal)} stroke="var(--rose)" stroke-dasharray="4 5" vector-effect="non-scaling-stroke" />` : null}
      ${points.map((p, i) => html`<rect x=${x(i) - (W - L - R) / points.length / 2} y=${T} width=${(W - L - R) / Math.max(1, points.length)} height=${H - T - B} fill="transparent" onMouseEnter=${() => setHov(i)} />`)}
      ${hov != null ? html`<line x1=${x(hov)} x2=${x(hov)} y1=${T} y2=${H - B} class="ch-grid" /><circle cx=${x(hov)} cy=${y(points[hov].value)} r="5" fill=${color} />` : null}
    </svg>
    <div class="ch-ylab">${ticks.map((t) => html`<span style=${{ top: `${(y(t) / H) * 100}%` }}>${fmt(t)}</span>`)}</div>
    <div class="ch-xlab">${points.map((p, i) => (points.length <= 13 || i % 2 === 0 ? html`<span style=${{ left: `${(x(i) / W) * 100}%` }} class=${p.future ? 'fut' : ''}>${p.label}</span>` : null))}</div>
    ${goal ? html`<span class="ch-goal" style=${{ top: `${(y(goal) / H) * 100}%` }}>Goal ${fmt(goal)}</span>` : null}
    ${hov != null ? html`<div class="ch-tip" style=${{ left: `${(x(hov) / W) * 100}%` }}><b>${points[hov].label}${points[hov].future ? ' (planned)' : ''}</b><span>${fmt(points[hov].value)}</span>${points[hov].sub ? html`<span class="faint">${points[hov].sub}</span>` : null}</div>` : null}
  </div>`;
}

/** cols: [{ label, future, parts: [{ key, value }] }]; series: [{ key, name, color }]; line: optional [{value}] drawn over. */
export function Stacked({ cols, series, height = 220, fmt = k, line = null, lineName = '' }) {
  const [hov, setHov] = useState(null);
  const tot = (c) => c.parts.reduce((t, p) => t + Math.max(0, p.value), 0);
  const max = nice(Math.max(1, ...cols.map(tot), ...(line || []).map((l) => l.value)) * 1.05);
  const col = Object.fromEntries(series.map((s) => [s.key, s]));
  return html`<div class="ch-wrap" onMouseLeave=${() => setHov(null)}>
    <div class="ch-bars" style=${{ height: height + 'px' }}>
      ${cols.map((c, i) => html`<div class=${'ch-col' + (c.future ? ' fut' : '') + (hov === i ? ' on' : '')} onMouseEnter=${() => setHov(i)}>
        <div class="ch-stack" style=${{ height: `${(tot(c) / max) * 100}%` }}>${c.parts.filter((p) => p.value > 0).map((p) => html`<i style=${{ flex: p.value, background: col[p.key]?.color || 'var(--slate)' }} />`)}</div>
        ${line ? html`<b class="ch-dot" style=${{ bottom: `${(line[i].value / max) * 100}%` }} />` : null}
        <span class=${cols.length > 13 && i % 2 ? 'alt' : ''}>${c.label}</span></div>`)}
    </div>
    ${hov != null ? html`<div class="ch-tip" style=${{ left: `${((hov + 0.5) / cols.length) * 100}%` }}><b>${cols[hov].label}${cols[hov].future ? ' (planned)' : ''} · ${fmt(tot(cols[hov]))}</b>${cols[hov].parts.filter((p) => p.value > 0).sort((a, b) => b.value - a.value).slice(0, 8).map((p) => html`<span><i class="ch-key" style=${{ background: col[p.key]?.color }} />${col[p.key]?.name || p.key}: ${fmt(p.value)}</span>`)}${line ? html`<span class="faint">${lineName}: ${fmt(line[hov].value)}</span>` : null}</div>` : null}
  </div>`;
}

/** slices: [{ name, value, color }] */
export function Donut({ slices, size = 180, fmt = k, center = null, onPick = null }) {
  const [hov, setHov] = useState(null);
  const total = slices.reduce((t, s) => t + Math.max(0, s.value), 0) || 1;
  let a = -Math.PI / 2; const R = 80, r = 52;
  const arcs = slices.filter((s) => s.value > 0).map((s) => { const da = (s.value / total) * Math.PI * 2; const a0 = a; a += da; const big = da > Math.PI ? 1 : 0; const p = (ang, rad) => `${100 + rad * Math.cos(ang)},${100 + rad * Math.sin(ang)}`; return { s, d: da >= Math.PI * 2 - 1e-6 ? `M100,${100 - R} A${R},${R} 0 1 1 99.99,${100 - R} L99.99,${100 - r} A${r},${r} 0 1 0 100,${100 - r} Z` : `M${p(a0, R)} A${R},${R} 0 ${big} 1 ${p(a, R)} L${p(a, r)} A${r},${r} 0 ${big} 0 ${p(a0, r)} Z` }; });
  const h = hov != null ? arcs[hov]?.s : null;
  return html`<div class="ch-donut">
    <svg viewBox="0 0 200 200" style=${{ width: size + 'px', height: size + 'px' }}>${arcs.map((x, i) => html`<path d=${x.d} fill=${x.s.color} opacity=${hov == null || hov === i ? 1 : 0.35} onMouseEnter=${() => setHov(i)} onMouseLeave=${() => setHov(null)} onClick=${() => onPick?.(x.s)} style=${{ cursor: onPick ? 'pointer' : 'default' }} />`)}
      <text x="100" y="96" text-anchor="middle" class="ch-dc1">${h ? fmt(h.value) : center?.value ?? fmt(total)}</text><text x="100" y="116" text-anchor="middle" class="ch-dc2">${h ? `${Math.round((h.value / total) * 100)}% · ${String(h.name).slice(0, 16)}` : center?.label ?? 'total'}</text></svg>
    <div class="ch-legend">${slices.filter((s) => s.value > 0).sort((x, y) => y.value - x.value).map((s) => html`<div onClick=${() => onPick?.(s)} style=${{ cursor: onPick ? 'pointer' : 'default' }}><i class="ch-key" style=${{ background: s.color }} /><span class="grow ellipsis">${s.name}</span><b class="tnum">${Math.round((s.value / total) * 100)}%</b></div>`)}</div>
  </div>`;
}

/** rows: [{ name, value, color, sub }] ranked bars */
export function HBars({ rows, fmt = k, onPick = null }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<div class="ch-hbars">${rows.map((r) => html`<div class=${'ch-hrow' + (onPick ? ' click' : '')} onClick=${() => onPick?.(r)}><span class="ellipsis">${r.name}</span><div class="ch-htrack"><i style=${{ width: `${(Math.max(0, r.value) / max) * 100}%`, background: r.color || 'var(--teal)' }} /></div><b class="tnum">${fmt(r.value)}</b>${r.sub ? html`<span class="faint ellipsis" style="grid-column:2/4;font-size:var(--fs-xs)">${r.sub}</span>` : null}</div>`)}</div>`;
}
