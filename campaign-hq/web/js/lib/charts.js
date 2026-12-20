// Charts for Campaign HQ, drawn by hand in SVG (and a little HTML) in the "Pastel rooms" style: flat pastel fills, a
// line one step deeper than its fill, hairline grids, a white tooltip card, and colours only from the tokens.
//
//   import { LineChart, BarChart, Donut, Sparkline, Heatmap, Funnel, StateTiles, Legend, BarList } from '/js/lib/charts.js';
//
// Colours: a series or item `tone` is a tone name (mint, sky, ...), a meaning (good, warn, bad, info), 'series-3', 'other'
// or nothing. Nothing means the room's own colour for a single series, and --series-1..8 in order for several.
// Every chart: tooltips on hover and on keyboard focus (arrow keys move), a text description for screen readers, and a
// calm message when there is nothing to draw. Negative numbers, one point and very large numbers are handled.

import { html, useState, useRef, useLayoutEffect, useMemo } from '/js/lib/html.js';
import { date as fmtDate, num, pct } from '/js/lib/format.js';

const TONE_NAMES = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];
const MEANING = { good: 'good', warn: 'warn', bad: 'bad', info: 'info' };
const cx = (...a) => a.filter(Boolean).join(' ');

/** Fill colour (CSS) for a tone; i picks --series-(i+1) when no tone is given and `auto` is set. */
export function fillOf(tone, i = 0, auto = false) {
  if (TONE_NAMES.includes(tone)) return `var(--${tone}-solid)`;
  if (MEANING[tone]) return `var(--${tone})`;
  if (/^series-\d$/.test(tone || '')) return `var(--${tone})`;
  if (tone === 'other') return 'var(--series-other)';
  if (tone === 'accent' || (!tone && !auto)) return 'var(--accent)';
  if (tone && /^(#|rgb|hsl|var\()/.test(tone)) return tone;
  return `var(--series-${(i % 8) + 1})`;
}
/** Line colour: one step deeper than the fill so thin strokes reach 3:1 on white. */
export function lineOf(tone, i = 0, auto = false) {
  if (TONE_NAMES.includes(tone)) return `color-mix(in srgb, var(--${tone}-solid) 72%, var(--${tone}-ink))`;
  if (MEANING[tone]) return `color-mix(in srgb, var(--${tone}) 80%, var(--${tone}-ink))`;
  if (tone === 'accent' || (!tone && !auto)) return 'var(--accent-line)';
  return fillOf(tone, i, auto);
}

/** 1234 -> "1.2K", 3400000 -> "3.4M". */
export function compact(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '';
  const v = Number(n); const a = Math.abs(v);
  const s = v < 0 ? '-' : '';
  const f = (x, u) => `${s}${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}${u}`;
  if (a >= 1e12) return f(a / 1e12, 'T');
  if (a >= 1e9) return f(a / 1e9, 'B');
  if (a >= 1e6) return f(a / 1e6, 'M');
  if (a >= 1e4) return f(a / 1e3, 'K');
  return num(v);
}

const isDay = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x);
const xText = (x, fmt) => (fmt ? fmt(x) : isDay(x) ? fmtDate(x) : String(x ?? ''));

function useWidth(initial = 560) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(Math.max(120, Math.round(el.clientWidth || initial)));
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((e) => { const cw = Math.round(e[0].contentRect.width); if (cw > 0) setW(Math.max(120, cw)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Round numbers for an axis covering [lo, hi]; always includes 0 when the data crosses it. */
export function niceTicks(lo, hi, count = 4) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1, ticks: [0, 1] };
  if (lo === hi) { if (hi === 0) { hi = 1; } else if (hi > 0) { lo = 0; } else { hi = 0; } }
  const span = hi - lo;
  const raw = span / count;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return { min, max, ticks };
}

// Monotone cubic through points: smooth, and it never overshoots a day.
function smooth(pts) {
  const n = pts.length;
  if (n === 0) return '';
  if (n < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
  const dx = []; const dy = []; const m = []; const t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6; dy[i] = pts[i + 1][1] - pts[i][1]; m[i] = dy[i] / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i][0] + h).toFixed(1)} ${(pts[i][1] + h * t[i]).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)} ${(pts[i + 1][1] - h * t[i + 1]).toFixed(1)} ${pts[i + 1][0].toFixed(1)} ${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

function NoData({ height, children }) {
  return html`<div class="hq-chart hq-chart--empty" style=${{ minHeight: `${height}px` }} role="img" aria-label=${children}>
    <span class="hq-chart__nodata">${children}</span>
  </div>`;
}

function Tip({ x, y, w, children }) {
  return html`<div class="hq-chart__tip" style=${{ left: `${Math.min(w - 80, Math.max(80, x))}px`, top: `${y}px` }} aria-hidden="true">${children}</div>`;
}

// ------------------------------------------------------------------------------------------------ Line chart

/**
 * series: [{ name, tone, points: [{ x, y }] }]. x is a date string or a label; series are read by position.
 * goal: { value, label } draws a dotted pace line with a label pill. annotations: [{ x, label }].
 */
export function LineChart({
  series = [], height = 260, area = true, stacked = false, yFormat = compact, xFormat, goal, annotations = [], onPoint,
  label = 'Line chart', class: klass, style,
}) {
  const [ref, w] = useWidth();
  const [hi, setHi] = useState(null);
  const list = (series || []).filter((s) => s && Array.isArray(s.points));
  const n = Math.max(0, ...list.map((s) => s.points.length));
  const multi = list.length > 1;
  const g = useMemo(() => {
    if (!n) return null;
    const pad = { l: 8, r: 10, t: 18, b: 30 };
    // Values, stacked if asked.
    const vals = list.map((s) => s.points.map((p) => (Number.isFinite(Number(p && p.y)) ? Number(p.y) : null)));
    const shown = stacked ? vals.map((row, si) => row.map((v, i) => vals.slice(0, si + 1).reduce((a, r) => a + (r[i] || 0), 0))) : vals;
    const flat = shown.flat().filter((v) => v !== null);
    const lo = Math.min(0, ...flat, goal ? goal.value : 0);
    const hiV = Math.max(...flat, goal ? goal.value : -Infinity, lo + 1e-9);
    const ax = niceTicks(lo, hiV * (hiV > 0 ? 1.04 : 1));
    const labels = ax.ticks.map((t) => yFormat(t));
    pad.l = Math.min(84, 14 + Math.max(...labels.map((s) => String(s).length)) * 7.2);
    const iw = Math.max(10, w - pad.l - pad.r); const ih = height - pad.t - pad.b;
    const x = (i) => pad.l + (n < 2 ? iw / 2 : (i / (n - 1)) * iw);
    const y = (v) => pad.t + ih - ((v - ax.min) / (ax.max - ax.min || 1)) * ih;
    const base = y(Math.max(ax.min, Math.min(ax.max, 0)));
    const paths = shown.map((row, si) => {
      const pts = row.map((v, i) => (v === null ? null : [x(i), y(v)])).filter(Boolean);
      const line = smooth(pts);
      let fill = '';
      if (pts.length > 1) {
        if (stacked && si > 0) {
          const below = shown[si - 1].map((v, i) => [x(i), y(v || 0)]).reverse();
          fill = `${line}L${below.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L')}Z`;
        } else fill = `${line}L${pts[pts.length - 1][0].toFixed(1)} ${base}L${pts[0][0].toFixed(1)} ${base}Z`;
      }
      return { pts, line, fill, row };
    });
    const nx = Math.min(n, w < 420 ? 3 : w < 640 ? 4 : 6);
    const xt = n === 1 ? [0] : Array.from({ length: nx }, (_, k) => Math.round((k / (nx - 1)) * (n - 1)));
    return { pad, iw, ih, x, y, ax, labels, paths, xt, base };
  }, [JSON.stringify(list.map((s) => s.points)), w, height, stacked, goal && goal.value]);

  if (!g) return html`<${NoData} height=${height}>No numbers to show yet.<//>`;
  const xs = list[0].points.map((p) => p && p.x);
  const xOf = (i) => (list.find((s) => s.points[i]) || list[0]).points[i]?.x;
  const pick = (clientX) => {
    const r = ref.current.getBoundingClientRect();
    const i = n < 2 ? 0 : Math.round(((clientX - r.left - g.pad.l) / g.iw) * (n - 1));
    setHi(Math.max(0, Math.min(n - 1, i)));
  };
  const onKey = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { e.preventDefault(); setHi((h) => (h === null ? (step > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, h + step)))); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(n - 1); }
    else if (e.key === 'Escape') setHi(null);
    else if ((e.key === 'Enter' || e.key === ' ') && onPoint && hi !== null) { e.preventDefault(); onPoint({ x: xOf(hi), index: hi, values: list.map((s) => s.points[hi]?.y) }); }
  };
  const gy = goal ? g.y(goal.value) : 0;
  const gw = goal && goal.label ? String(goal.label).length * 6.6 + 22 : 0;
  const summary = `${label}. ${list.map((s) => {
    const ys = s.points.map((p) => Number(p.y)).filter(Number.isFinite);
    return `${s.name || 'Values'}: ${ys.length} points from ${yFormat(Math.min(...ys))} to ${yFormat(Math.max(...ys))}`;
  }).join('. ')}.`;
  const tipX = hi !== null ? g.x(hi) : 0;
  const tipY = hi !== null ? Math.min(...g.paths.map((p) => (p.row[hi] === null || p.row[hi] === undefined ? Infinity : g.y(p.row[hi])))) : 0;

  return html`<div ref=${ref} class=${cx('hq-chart', klass)} style=${style}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label=${summary}>
      ${g.ax.ticks.map((t, i) => html`<g key=${`t${i}`}>
        <line class=${cx('hq-chart__grid', t === 0 && g.ax.min < 0 && 'is-zero')} x1=${g.pad.l} x2=${w - g.pad.r} y1=${g.y(t)} y2=${g.y(t)} />
        <text class="hq-chart__axis" x=${g.pad.l - 10} y=${g.y(t) + 4} text-anchor="end">${g.labels[i]}</text>
      </g>`)}
      ${g.xt.map((i) => html`<text key=${`x${i}`} class="hq-chart__axis" x=${g.x(i)} y=${height - 8}
        text-anchor=${n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>${xText(xs[i] ?? xOf(i), xFormat)}</text>`)}
      ${annotations.map((a, k) => {
        const i = xs.indexOf(a.x);
        if (i < 0) return null;
        return html`<g key=${`a${k}`} class="hq-chart__note">
          <line x1=${g.x(i)} x2=${g.x(i)} y1=${g.pad.t} y2=${g.pad.t + g.ih} />
          <text x=${g.x(i) + (i > n * 0.7 ? -6 : 6)} y=${g.pad.t + 10} text-anchor=${i > n * 0.7 ? 'end' : 'start'}>${a.label}</text>
        </g>`;
      })}
      ${g.paths.map((p, si) => {
        const s = list[si];
        const fill = fillOf(s.tone, si, multi); const line = lineOf(s.tone, si, multi);
        return html`<g key=${`s${si}`}>
          ${area && p.fill && html`<path class="hq-chart__area" d=${p.fill} style=${{ fill, opacity: multi && !stacked ? 0.14 : 0.24 }} />`}
          ${p.pts.length > 1 ? html`<path class="hq-chart__line" d=${p.line} style=${{ stroke: line }} />`
            : p.pts.map((q, k) => html`<circle key=${k} class="hq-chart__dot" cx=${q[0]} cy=${q[1]} r="5.5" style=${{ stroke: line }} />`)}
        </g>`;
      })}
      ${goal && html`<g>
        <line class="hq-chart__goal" x1=${g.pad.l} x2=${w - g.pad.r} y1=${gy} y2=${gy} />
        ${goal.label && html`<rect class="hq-chart__goal-pill" x=${w - g.pad.r - gw} y=${gy - 26} width=${gw} height="22" rx="11" />
        <text class="hq-chart__goal-label" x=${w - g.pad.r - gw / 2} y=${gy - 11} text-anchor="middle">${goal.label}</text>`}
      </g>`}
      ${hi !== null && html`<g>
        <line class="hq-chart__rule" x1=${tipX} x2=${tipX} y1=${g.pad.t} y2=${g.pad.t + g.ih} />
        ${g.paths.map((p, si) => (p.row[hi] === null || p.row[hi] === undefined ? null
          : html`<circle key=${si} class="hq-chart__dot" cx=${tipX} cy=${g.y(p.row[hi])} r="5.5" style=${{ stroke: lineOf(list[si].tone, si, multi) }} />`))}
      </g>`}
      <rect class="hq-chart__hit" x=${g.pad.l - 6} y=${g.pad.t} width=${g.iw + 12} height=${g.ih} tabindex="0" role="slider"
        aria-label=${`${label}. Use the left and right arrow keys to read each point.`}
        aria-valuemin="1" aria-valuemax=${n} aria-valuenow=${hi === null ? undefined : hi + 1}
        aria-valuetext=${hi === null ? undefined : `${xText(xOf(hi), xFormat)}: ${list.map((s) => `${s.name ? `${s.name} ` : ''}${yFormat(s.points[hi]?.y)}`).join(', ')}`}
        style=${{ cursor: onPoint ? 'pointer' : 'crosshair' }}
        onPointerMove=${(e) => pick(e.clientX)} onPointerDown=${(e) => pick(e.clientX)} onPointerLeave=${() => setHi(null)}
        onClick=${() => { if (onPoint && hi !== null) onPoint({ x: xOf(hi), index: hi, values: list.map((s) => s.points[hi]?.y) }); }}
        onKeyDown=${onKey} onBlur=${() => setHi(null)} />
    </svg>
    ${hi !== null && html`<${Tip} x=${tipX} y=${Number.isFinite(tipY) ? tipY : g.pad.t} w=${w}>
      <span>${xText(xOf(hi), xFormat)}</span>
      ${list.length === 1
        ? html`<strong>${yFormat(list[0].points[hi]?.y)}</strong>
          ${goal && Number.isFinite(Number(list[0].points[hi]?.y)) && html`<em class=${list[0].points[hi].y >= goal.value ? 'is-good' : 'is-under'}>
            ${list[0].points[hi].y >= goal.value ? 'At or above the goal line' : `${yFormat(goal.value - list[0].points[hi].y)} under the goal line`}</em>`}`
        : html`<ul class="hq-chart__tiplist">${list.map((s, si) => html`<li key=${si}><i style=${{ background: fillOf(s.tone, si, multi) }}></i>${s.name}<b>${yFormat(s.points[hi]?.y)}</b></li>`)}</ul>`}
    <//>`}
    ${multi && html`<${Legend} items=${list.map((s, si) => ({ label: s.name, tone: s.tone || `series-${(si % 8) + 1}` }))} />`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ Bar chart

/**
 * Simple: data = [{ label, value, tone }]. Grouped or stacked: categories = [...], series = [{ name, tone, values: [...] }].
 * horizontal draws labelled rows (best for long labels such as ref codes); otherwise columns.
 */
export function BarChart({
  data, series, categories, horizontal = false, stacked = false, yFormat = compact, height = 240, onBar, selected,
  label = 'Bar chart', class: klass, style,
}) {
  const grouped = Array.isArray(categories) && Array.isArray(series);
  const cats = grouped ? categories : (data || []).map((d) => d.label);
  const sers = grouped ? series : [{ name: label, values: (data || []).map((d) => d.value) }];
  const multi = grouped && sers.length > 1;
  if (!cats.length || sers.every((s) => !(s.values || []).some((v) => Number.isFinite(Number(v))))) {
    return html`<${NoData} height=${horizontal ? 80 : height}>No numbers to show yet.<//>`;
  }
  const colorFor = (si, ci) => (grouped ? fillOf(sers[si].tone, si, multi) : fillOf(data[ci].tone || (data[ci].other ? 'other' : undefined)));
  if (horizontal) {
    return html`<${HBars} cats=${cats} sers=${sers} stacked=${stacked} multi=${multi} grouped=${grouped} colorFor=${colorFor}
      yFormat=${yFormat} onBar=${onBar} selected=${selected} label=${label} data=${data} class=${klass} style=${style} />`;
  }
  return html`<${VBars} cats=${cats} sers=${sers} stacked=${stacked} multi=${multi} grouped=${grouped} colorFor=${colorFor}
    yFormat=${yFormat} onBar=${onBar} height=${height} label=${label} data=${data} class=${klass} style=${style} />`;
}

function HBars({ cats, sers, stacked, multi, grouped, colorFor, yFormat, onBar, selected, label, data, class: klass, style }) {
  const totals = cats.map((_, ci) => sers.reduce((a, s) => a + Math.max(0, Number(s.values[ci]) || 0), 0));
  const maxAbs = Math.max(1e-9, ...(stacked ? totals : sers.flatMap((s) => s.values.map((v) => Math.abs(Number(v) || 0)))));
  const hasNeg = sers.some((s) => s.values.some((v) => Number(v) < 0));
  const Row = onBar ? 'button' : 'div';
  return html`<div class=${cx('hq-bars', klass)} style=${style} role="list" aria-label=${label}>
    ${cats.map((c, ci) => {
      const item = grouped ? { label: c, index: ci, values: sers.map((s) => s.values[ci]) } : { ...data[ci], index: ci };
      const value = stacked || !grouped ? (grouped ? totals[ci] : Number(data[ci].value) || 0) : null;
      const text = grouped ? sers.map((s) => `${s.name} ${yFormat(s.values[ci])}`).join(', ') : yFormat(value);
      return html`<${Row} key=${`${c}${ci}`} type=${onBar ? 'button' : undefined} role="listitem"
        class=${cx('hq-bars__row', !grouped && data[ci].other && 'is-other', selected !== undefined && selected === c && 'is-on', onBar && 'is-action')}
        aria-pressed=${onBar && selected !== undefined ? String(selected === c) : undefined}
        aria-label=${`${c}: ${text}`} onClick=${onBar ? () => onBar(item, ci) : undefined}>
        <span class="hq-bars__label">${c}</span>
        <span class=${cx('hq-bars__track', hasNeg && 'has-neg', multi && !stacked && 'is-grouped')}>
          ${(stacked || !grouped)
            ? sers.map((s, si) => {
              const v = Number(s.values[ci]) || 0;
              const wpct = (Math.abs(v) / maxAbs) * (hasNeg ? 50 : 100);
              return html`<span key=${si} class=${cx('hq-bars__bar', v < 0 && 'is-neg')} style=${{ width: `${wpct}%`, background: colorFor(si, ci), marginLeft: hasNeg && si === 0 ? (v < 0 ? `${50 - wpct}%` : '50%') : undefined }}></span>`;
            })
            : sers.map((s, si) => {
              const v = Number(s.values[ci]) || 0;
              return html`<span key=${si} class="hq-bars__lane"><span class="hq-bars__bar" style=${{ width: `${(Math.abs(v) / maxAbs) * 100}%`, background: colorFor(si, ci) }}></span></span>`;
            })}
        </span>
        <span class="hq-bars__value">${value !== null ? yFormat(value) : sers.map((s) => yFormat(s.values[ci])).join(' / ')}</span>
      <//>`;
    })}
    ${multi && html`<${Legend} items=${sers.map((s, si) => ({ label: s.name, tone: s.tone || `series-${(si % 8) + 1}` }))} />`}
  </div>`;
}

function VBars({ cats, sers, stacked, multi, grouped, colorFor, yFormat, onBar, height, label, data, class: klass, style }) {
  const [ref, w] = useWidth();
  const [hi, setHi] = useState(null);
  const n = cats.length;
  const vals = sers.map((s) => cats.map((_, ci) => Number(s.values[ci]) || 0));
  const pos = cats.map((_, ci) => vals.reduce((a, r) => a + Math.max(0, r[ci]), 0));
  const neg = cats.map((_, ci) => vals.reduce((a, r) => a + Math.min(0, r[ci]), 0));
  const lo = stacked ? Math.min(0, ...neg) : Math.min(0, ...vals.flat());
  const hiV = stacked ? Math.max(0, ...pos) : Math.max(0, ...vals.flat());
  const ax = niceTicks(lo, hiV);
  const labels = ax.ticks.map((t) => yFormat(t));
  const pad = { l: Math.min(84, 14 + Math.max(...labels.map((s) => String(s).length)) * 7.2), r: 6, t: 14, b: 30 };
  const iw = Math.max(10, w - pad.l - pad.r); const ih = height - pad.t - pad.b;
  const y = (v) => pad.t + ih - ((v - ax.min) / (ax.max - ax.min || 1)) * ih;
  const band = iw / n;
  const gap = Math.min(18, band * 0.28);
  const inner = band - gap;
  const groups = multi && !stacked ? sers.length : 1;
  const bw = Math.max(2, Math.min(64, (inner - (groups - 1) * 3) / groups));
  const zero = y(Math.max(ax.min, Math.min(ax.max, 0)));
  const every = Math.ceil(n / Math.max(1, Math.floor(iw / 64)));
  const bar = (x, v0, v1, fill, k) => {
    const top = Math.min(y(v0), y(v1)); const h = Math.max(v1 === v0 ? 0 : 1.5, Math.abs(y(v1) - y(v0)));
    const r = Math.min(7, bw / 2, h);
    const up = v1 >= v0;
    // Round only the end away from zero.
    const d = up
      ? `M${x} ${top + h}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + bw - r}Q${x + bw} ${top} ${x + bw} ${top + r}V${top + h}Z`
      : `M${x} ${top}V${top + h - r}Q${x} ${top + h} ${x + r} ${top + h}H${x + bw - r}Q${x + bw} ${top + h} ${x + bw} ${top + h - r}V${top}Z`;
    return html`<path key=${k} class="hq-chart__bar" d=${d} style=${{ fill }} />`;
  };
  const itemAt = (ci) => (grouped ? { label: cats[ci], index: ci, values: sers.map((s) => s.values[ci]) } : { ...data[ci], index: ci });
  const onKey = (e, ci) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) {
      e.preventDefault();
      const nx = Math.max(0, Math.min(n - 1, ci + step));
      const el = ref.current && ref.current.querySelectorAll('.hq-chart__col')[nx];
      if (el) el.focus();
    } else if ((e.key === 'Enter' || e.key === ' ') && onBar) { e.preventDefault(); onBar(itemAt(ci), ci); }
  };
  return html`<div ref=${ref} class=${cx('hq-chart', klass)} style=${style}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="group" aria-label=${label}>
      ${ax.ticks.map((t, i) => html`<g key=${`t${i}`}>
        <line class=${cx('hq-chart__grid', t === 0 && ax.min < 0 && 'is-zero')} x1=${pad.l} x2=${w - pad.r} y1=${y(t)} y2=${y(t)} />
        <text class="hq-chart__axis" x=${pad.l - 10} y=${y(t) + 4} text-anchor="end">${labels[i]}</text>
      </g>`)}
      ${cats.map((c, ci) => {
        const x0 = pad.l + ci * band + gap / 2;
        const off = (inner - (groups * bw + (groups - 1) * 3)) / 2;
        let marks;
        if (stacked) {
          let p = 0; let q = 0;
          marks = sers.map((s, si) => {
            const v = vals[si][ci];
            if (v >= 0) { const m = bar(x0 + off, p, p + v, colorFor(si, ci), si); p += v; return m; }
            const m = bar(x0 + off, q, q + v, colorFor(si, ci), si); q += v; return m;
          });
        } else {
          marks = sers.map((s, si) => bar(x0 + off + si * (bw + 3), 0, vals[si][ci], colorFor(si, ci), si));
        }
        const text = grouped ? sers.map((s, si) => `${s.name} ${yFormat(vals[si][ci])}`).join(', ') : yFormat(vals[0][ci]);
        return html`<g key=${`c${ci}`} class=${cx('hq-chart__col', hi === ci && 'is-on')} tabindex=${ci === (hi ?? 0) ? 0 : -1} role="img"
          aria-label=${`${c}: ${text}`} onFocus=${() => setHi(ci)} onBlur=${() => setHi(null)} onKeyDown=${(e) => onKey(e, ci)}
          onPointerEnter=${() => setHi(ci)} onPointerLeave=${() => setHi(null)} onClick=${onBar ? () => onBar(itemAt(ci), ci) : undefined}
          style=${{ cursor: onBar ? 'pointer' : 'default' }}>
          <rect class="hq-chart__band" x=${pad.l + ci * band} y=${pad.t} width=${band} height=${ih} rx="10" />
          ${marks}
          ${ci % every === 0 && html`<text class="hq-chart__axis" x=${x0 + inner / 2} y=${height - 8} text-anchor="middle">${xText(c)}</text>`}
        </g>`;
      })}
      <line class="hq-chart__base" x1=${pad.l} x2=${w - pad.r} y1=${zero} y2=${zero} />
    </svg>
    ${hi !== null && html`<${Tip} x=${pad.l + hi * band + band / 2} y=${y(stacked ? pos[hi] : Math.max(0, ...vals.map((r) => r[hi])))} w=${w}>
      <span>${xText(cats[hi])}</span>
      ${grouped && (multi || stacked)
        ? html`<ul class="hq-chart__tiplist">${sers.map((s, si) => html`<li key=${si}><i style=${{ background: colorFor(si, hi) }}></i>${s.name}<b>${yFormat(vals[si][hi])}</b></li>`)}</ul>`
        : html`<strong>${yFormat(vals[0][hi])}</strong>`}
    <//>`}
    ${multi && html`<${Legend} items=${sers.map((s, si) => ({ label: s.name, tone: s.tone || `series-${(si % 8) + 1}` }))} />`}
  </div>`;
}

/**
 * Labelled bars you can pick (the rooms look for "where the money came from"). data: [{ label, value, tone, other }].
 * selected is a label; onSelect gets the label, or null when the picked one is pressed again.
 */
export function BarList({ data = [], selected, onSelect, format = compact, label = 'Bars', class: klass, style }) {
  return html`<${BarChart} horizontal data=${data} yFormat=${format} label=${label} class=${klass} style=${style}
    selected=${onSelect ? (selected ?? null) : undefined} onBar=${onSelect ? (d) => onSelect(selected === d.label ? null : d.label) : undefined} />`;
}

// ------------------------------------------------------------------------------------------------ Donut

/** data: [{ label, value, tone }]. centerValue / centerLabel sit in the hole; legend (default true) lists the parts. */
export function Donut({ data = [], centerLabel = 'In all', centerValue, size = 168, stroke, legend = true, format = compact, label = 'Parts of the whole', class: klass, style }) {
  const [on, setOn] = useState(null);
  const parts = (data || []).map((d, i) => ({ ...d, i, v: Math.max(0, Number(d.value) || 0) }));
  const total = parts.reduce((s, d) => s + d.v, 0);
  const sw = stroke || Math.round(size * 0.155);
  const r = (size - sw - 8) / 2; const c = 2 * Math.PI * r;
  const visible = parts.filter((d) => d.v > 0);
  const gap = visible.length > 1 ? Math.min(3, c / visible.length / 6) : 0;
  let acc = 0;
  const segs = parts.map((d) => {
    const len = total ? (d.v / total) * c : 0;
    const s = { ...d, len: Math.max(0, len - gap), off: -acc };
    acc += len;
    return s;
  });
  const cur = on !== null ? parts[on] : null;
  const many = parts.length > 1;
  return html`<div class=${cx('hq-donut', klass)} style=${style}>
    <div class="hq-donut__fig" style=${{ width: `${size}px`, height: `${size}px` }}>
      <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} role="img"
        aria-label=${total ? `${label}: ${parts.map((d) => `${d.label} ${format(d.v)} (${pct(d.v / total)})`).join(', ')}` : `${label}: nothing yet`}>
        <circle class="hq-donut__track" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${sw} />
        <g transform=${`rotate(-90 ${size / 2} ${size / 2})`}>
          ${total > 0 && segs.map((s) => (s.len <= 0 ? null : html`<circle key=${s.i} class=${cx('hq-donut__seg', on === s.i && 'is-on')} cx=${size / 2} cy=${size / 2} r=${r}
            stroke=${fillOf(s.tone, s.i, many)} stroke-width=${on === s.i ? sw + 6 : sw} stroke-dasharray=${`${s.len} ${c - s.len}`} stroke-dashoffset=${s.off}
            onPointerEnter=${() => setOn(s.i)} onPointerLeave=${() => setOn(null)} />`))}
        </g>
      </svg>
      <div class="hq-donut__center" aria-hidden="true">
        <strong>${cur ? pct(total ? cur.v / total : 0) : centerValue ?? (total ? format(total) : '0')}</strong>
        <span>${cur ? cur.label : total ? centerLabel : 'Nothing yet'}</span>
      </div>
    </div>
    ${legend && parts.length > 0 && html`<div class="hq-legend hq-legend--list" role="list">
      ${parts.map((d) => html`<button type="button" role="listitem" key=${d.i} class=${cx('hq-legend__item', on === d.i && 'is-on')}
        onPointerEnter=${() => setOn(d.i)} onPointerLeave=${() => setOn(null)} onFocus=${() => setOn(d.i)} onBlur=${() => setOn(null)}
        onClick=${() => setOn(on === d.i ? null : d.i)} aria-pressed=${on === d.i ? 'true' : 'false'}
        aria-label=${`${d.label}: ${format(d.v)}, ${pct(total ? d.v / total : 0)}`}>
        <span class="hq-legend__sw" style=${{ background: fillOf(d.tone, d.i, many) }}></span>
        <span class="hq-legend__label">${d.label}</span><b>${format(d.v)}</b><i>${pct(total ? d.v / total : 0)}</i>
      </button>`)}
    </div>`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ Sparkline

/** A small line from numbers, with a flat fill under it. One value draws a dot; none draws nothing. */
export function Sparkline({ values = [], tone, width = 120, height = 36, area = true, class: klass, style }) {
  const vs = (values || []).map(Number).filter(Number.isFinite);
  const d = useMemo(() => {
    if (!vs.length) return null;
    const min = Math.min(...vs); const max = Math.max(...vs);
    const span = max - min;
    const yOf = (v) => (span ? height - 3 - ((v - min) / span) * (height - 6) : height / 2);
    const pts = vs.length === 1 ? [[width - 4, height / 2]] : vs.map((v, i) => [(i / (vs.length - 1)) * (width - 4) + 1, yOf(v)]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
    return { line, fill: `${line}L${pts[pts.length - 1][0].toFixed(1)} ${height}L${pts[0][0].toFixed(1)} ${height}Z`, last: pts[pts.length - 1], one: vs.length === 1 };
  }, [vs.join(','), width, height]);
  if (!d) return null;
  return html`<svg class=${cx('hq-spark', klass)} style=${{ '--spark-fill': fillOf(tone), '--spark-line': lineOf(tone), ...style }}
    width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
    ${area && !d.one && html`<path class="hq-spark__fill" d=${d.fill} />`}
    ${!d.one && html`<path class="hq-spark__line" d=${d.line} />`}
    <circle class="hq-spark__end" cx=${d.last[0]} cy=${d.last[1]} r="3" />
  </svg>`;
}

// ------------------------------------------------------------------------------------------------ Heatmap

/** rows and cols are labels; values[row][col] numbers. Darker means more. Cells read out on focus. */
export function Heatmap({ rows = [], cols = [], values = [], tone, format = compact, label = 'Heatmap', class: klass, style }) {
  const [hi, setHi] = useState(null);
  const ref = useRef(null);
  const flat = values.flat().map(Number).filter(Number.isFinite);
  if (!rows.length || !cols.length || !flat.length) return html`<${NoData} height=${120}>No numbers to show yet.<//>`;
  const max = Math.max(...flat.map(Math.abs), 1e-9);
  const fill = fillOf(tone);
  const onKey = (e, r, c) => {
    const mv = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
    if (!mv) return;
    e.preventDefault();
    const nr = Math.max(0, Math.min(rows.length - 1, r + mv[0])); const nc = Math.max(0, Math.min(cols.length - 1, c + mv[1]));
    const el = ref.current && ref.current.querySelector(`[data-cell="${nr}-${nc}"]`);
    if (el) el.focus();
  };
  return html`<div class=${cx('hq-heat', klass)} style=${{ '--heat-cols': cols.length, ...style }} ref=${ref} role="grid" aria-label=${label}>
    <div class="hq-heat__row hq-heat__row--head" role="row">
      <span class="hq-heat__corner" role="columnheader"></span>
      ${cols.map((c, ci) => html`<span key=${ci} class="hq-heat__col" role="columnheader">${c}</span>`)}
    </div>
    ${rows.map((rLabel, ri) => html`<div key=${ri} class="hq-heat__row" role="row">
      <span class="hq-heat__rowlabel" role="rowheader">${rLabel}</span>
      ${cols.map((cLabel, ci) => {
        const v = Number((values[ri] || [])[ci]);
        const ok = Number.isFinite(v);
        const k = ok ? Math.abs(v) / max : 0;
        const on = hi && hi[0] === ri && hi[1] === ci;
        return html`<span key=${ci} role="gridcell" tabindex=${ri === 0 && ci === 0 ? 0 : -1} data-cell=${`${ri}-${ci}`}
          class=${cx('hq-heat__cell', on && 'is-on', !ok && 'is-blank')}
          style=${{ background: ok && k > 0 ? `color-mix(in srgb, ${fill} ${Math.round(12 + k * 88)}%, var(--surface-2))` : undefined }}
          aria-label=${`${rLabel}, ${cLabel}: ${ok ? format(v) : 'no data'}`}
          onPointerEnter=${() => setHi([ri, ci])} onPointerLeave=${() => setHi(null)} onFocus=${() => setHi([ri, ci])} onBlur=${() => setHi(null)}
          onKeyDown=${(e) => onKey(e, ri, ci)}>
          ${on && html`<span class="hq-heat__tip" aria-hidden="true"><span>${rLabel}, ${cLabel}</span><strong>${ok ? format(v) : 'No data'}</strong></span>`}
        </span>`;
      })}
    </div>`)}
    <div class="hq-heat__scale" aria-hidden="true"><span>Less</span><i style=${{ background: `color-mix(in srgb, ${fill} 12%, var(--surface-2))` }}></i><i style=${{ background: `color-mix(in srgb, ${fill} 50%, var(--surface-2))` }}></i><i style=${{ background: fill }}></i><span>More</span></div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ Funnel

/** steps: [{ label, value }] in order. Each step shows its share of the first and how many carried on from the last. */
export function Funnel({ steps = [], tone, format = num, label = 'Funnel', class: klass, style }) {
  const list = (steps || []).map((s) => ({ ...s, v: Math.max(0, Number(s.value) || 0) }));
  if (!list.length) return html`<${NoData} height=${100}>No numbers to show yet.<//>`;
  const first = list[0].v || Math.max(...list.map((s) => s.v)) || 1;
  return html`<ol class=${cx('hq-funnel', klass)} style=${style} aria-label=${label}>
    ${list.map((s, i) => {
      const share = s.v / first;
      const from = i > 0 && list[i - 1].v ? s.v / list[i - 1].v : null;
      return html`<li key=${i} class="hq-funnel__step">
        <div class="hq-funnel__top">
          <span class="hq-funnel__label">${s.label}</span>
          <span class="hq-funnel__value">${format(s.v)}</span>
        </div>
        <div class="hq-funnel__track"><span class="hq-funnel__bar" style=${{ width: `${Math.max(share > 0 ? 1.5 : 0, Math.min(1, share) * 100)}%`, background: fillOf(tone) }}></span></div>
        <p class="hq-funnel__note">${i === 0 ? 'Where everyone starts' : `${pct(share)} of the start${from !== null ? `, ${pct(from)} of the step before` : ''}`}</p>
      </li>`;
    })}
  </ol>`;
}

// ------------------------------------------------------------------------------------------------ State tiles

// The US as a grid of equal tiles: [state, column, row].
const STATE_GRID = [
  ['AK', 0, 0], ['ME', 11, 0],
  ['WI', 6, 1], ['VT', 10, 1], ['NH', 11, 1],
  ['WA', 1, 2], ['ID', 2, 2], ['MT', 3, 2], ['ND', 4, 2], ['MN', 5, 2], ['IL', 6, 2], ['MI', 7, 2], ['NY', 9, 2], ['MA', 10, 2],
  ['OR', 1, 3], ['NV', 2, 3], ['WY', 3, 3], ['SD', 4, 3], ['IA', 5, 3], ['IN', 6, 3], ['OH', 7, 3], ['PA', 8, 3], ['NJ', 9, 3], ['CT', 10, 3], ['RI', 11, 3],
  ['CA', 1, 4], ['UT', 2, 4], ['CO', 3, 4], ['NE', 4, 4], ['MO', 5, 4], ['KY', 6, 4], ['WV', 7, 4], ['VA', 8, 4], ['MD', 9, 4], ['DE', 10, 4],
  ['AZ', 2, 5], ['NM', 3, 5], ['KS', 4, 5], ['AR', 5, 5], ['TN', 6, 5], ['NC', 7, 5], ['SC', 8, 5], ['DC', 9, 5],
  ['OK', 4, 6], ['LA', 5, 6], ['MS', 6, 6], ['AL', 7, 6], ['GA', 8, 6],
  ['HI', 0, 7], ['TX', 4, 7], ['FL', 9, 7],
];
const STATE_NAMES = {
  AK: 'Alaska', AL: 'Alabama', AR: 'Arkansas', AZ: 'Arizona', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DC: 'Washington, DC', DE: 'Delaware',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', IA: 'Iowa', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  MA: 'Massachusetts', MD: 'Maryland', ME: 'Maine', MI: 'Michigan', MN: 'Minnesota', MO: 'Missouri', MS: 'Mississippi', MT: 'Montana', NC: 'North Carolina',
  ND: 'North Dakota', NE: 'Nebraska', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NV: 'Nevada', NY: 'New York', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VA: 'Virginia',
  VT: 'Vermont', WA: 'Washington', WI: 'Wisconsin', WV: 'West Virginia', WY: 'Wyoming',
};
export { STATE_NAMES };

/** values: { CT: 1200, NY: 800 }. Darker tiles mean more. onState(code) when a tile is pressed. */
export function StateTiles({ values = {}, format = compact, tone, onState, selected, label = 'Map of the states', class: klass, style }) {
  const nums = Object.values(values || {}).map(Number).filter((v) => Number.isFinite(v) && v > 0);
  const max = nums.length ? Math.max(...nums) : 0;
  const fill = fillOf(tone);
  const ref = useRef(null);
  const onKey = (e, col, row) => {
    const mv = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    if (!mv) return;
    e.preventDefault();
    // Nearest tile in that direction.
    let best = null; let bd = Infinity;
    for (const [code, c, r] of STATE_GRID) {
      const dx = c - col; const dy = r - row;
      if ((mv[0] && Math.sign(dx) !== mv[0]) || (mv[1] && Math.sign(dy) !== mv[1])) continue;
      const d = mv[0] ? Math.abs(dx) * 10 + Math.abs(dy) * 4 : Math.abs(dy) * 10 + Math.abs(dx) * 4;
      if (d < bd) { bd = d; best = code; }
    }
    const el = best && ref.current && ref.current.querySelector(`[data-state="${best}"]`);
    if (el) el.focus();
  };
  const Tag = onState ? 'button' : 'span';
  return html`<div class=${cx('hq-states', klass)} style=${style}>
    <div class="hq-states__grid" ref=${ref} role="group" aria-label=${`${label}. ${nums.length ? `${nums.length} states with numbers.` : 'No numbers yet.'}`}>
      ${STATE_GRID.map(([code, col, row]) => {
        const v = Number(values[code]);
        const has = Number.isFinite(v) && v > 0;
        const k = has && max ? v / max : 0;
        const strong = k > 0.55;
        return html`<${Tag} key=${code} type=${onState ? 'button' : undefined} data-state=${code}
          class=${cx('hq-states__tile', has && 'has-value', strong && 'is-strong', selected === code && 'is-on')}
          style=${{ gridColumn: col + 1, gridRow: row + 1, background: has ? `color-mix(in srgb, ${fill} ${Math.round(18 + k * 82)}%, var(--surface))` : undefined }}
          tabindex=${onState ? (code === 'NY' ? 0 : -1) : undefined}
          aria-label=${`${STATE_NAMES[code]}: ${has ? format(v) : 'none'}`} title=${`${STATE_NAMES[code]}: ${has ? format(v) : 'none'}`}
          aria-pressed=${onState && selected !== undefined ? String(selected === code) : undefined}
          onClick=${onState ? () => onState(code) : undefined} onKeyDown=${onState ? (e) => onKey(e, col, row) : undefined}>
          <span class="hq-states__code">${code}</span>
        <//>`;
      })}
    </div>
    ${max > 0 && html`<div class="hq-heat__scale" aria-hidden="true"><span>${format(Math.min(...nums))}</span><i style=${{ background: `color-mix(in srgb, ${fill} 18%, var(--surface))` }}></i><i style=${{ background: `color-mix(in srgb, ${fill} 59%, var(--surface))` }}></i><i style=${{ background: fill }}></i><span>${format(max)}</span></div>`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ Legend

/** items: [{ label, tone, value }]. */
export function Legend({ items = [], class: klass, style }) {
  if (!items.length) return null;
  return html`<ul class=${cx('hq-legend hq-legend--row', klass)} style=${style}>
    ${items.map((it, i) => html`<li key=${i} class="hq-legend__chip">
      <span class="hq-legend__sw" style=${{ background: fillOf(it.tone, i, true) }}></span>
      <span>${it.label}</span>${it.value !== undefined && it.value !== null && html`<b>${it.value}</b>`}
    </li>`)}
  </ul>`;
}
