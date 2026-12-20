// Layout and surfaces: Section, Grid, Stack, Divider, Spacer, Card, Stat, Banner, Callout, EmptyState,
// List, ListRow, Table, Progress, ProgressRing, GoalBar, KeyValue.
import { html, useState, useEffect, useId } from '/js/lib/html.js';
import { Icon, IconTile, Skeleton, Spinner, cx, go } from './base.js';
import { Sparkline } from '/js/lib/charts.js';
import { delta as fmtDelta, money } from '/js/lib/format.js';

const px = (v) => (typeof v === 'number' ? v + 'px' : v);
const pressable = (onClick, href) => (onClick || href ? {
  role: href ? 'link' : 'button', tabindex: 0,
  onClick: (e) => { if (href) go(href); onClick && onClick(e); },
  onKeyDown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.currentTarget === e.target) { e.preventDefault(); e.currentTarget.click(); } },
} : {});

export function Section({ title, subtitle, action, children, class: c, style, ...rest }) {
  return html`<section class=${cx('hq-section', c)} style=${style} ...${rest}>
    ${(title || action) && html`<header class="hq-section-head">
      <div><h2 class="hq-section-title">${title}</h2>${subtitle && html`<p class="hq-section-sub">${subtitle}</p>`}</div>
      ${action && html`<div class="hq-section-action">${action}</div>`}
    </header>`}
    ${children}
  </section>`;
}

export function Grid({ cols, min = 240, gap = 16, children, class: c, style, ...rest }) {
  const tpl = cols ? `repeat(${cols}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))`;
  return html`<div class=${cx('hq-grid', cols && 'hq-grid-cols', c)} style=${{ gridTemplateColumns: tpl, gap: px(gap), ...(style || {}) }} ...${rest}>${children}</div>`;
}

export function Stack({ gap = 12, row, align, justify, wrap, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-stack', c)} style=${{
    flexDirection: row ? 'row' : 'column', gap: px(gap), alignItems: align, justifyContent: justify,
    flexWrap: wrap ? 'wrap' : undefined, ...(style || {}),
  }} ...${rest}>${children}</div>`;
}

export const Divider = ({ class: c, ...rest }) => html`<hr class=${cx('hq-divider', c)} ...${rest} />`;
export const Spacer = () => html`<span class="hq-spacer"></span>`;

export function Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-card', tone && `hq-card-toned hq-tone-${tone}`, glass && 'hq-glass hq-card-glass', flush && 'hq-card-flush', (onClick || href) && 'is-pressable', c)}
    style=${style} ...${pressable(onClick, href)} ...${rest}>
    ${(title || action) && html`<header class="hq-card-head">
      <div class="hq-card-titles">${title && html`<h3 class="hq-card-title">${title}</h3>`}${subtitle && html`<p class="hq-card-sub">${subtitle}</p>`}</div>
      ${action && html`<div class="hq-card-action">${action}</div>`}
    </header>`}
    ${children != null && html`<div class="hq-card-body">${children}</div>`}
    ${footer && html`<footer class="hq-card-foot">${footer}</footer>`}
  </div>`;
}

export function Stat({ label, value, delta, deltaLabel, goodWhen = 'up', sub, icon, tone = 'slate', trend, href, onClick, loading, class: c, style, ...rest }) {
  const good = delta == null ? null : (delta >= 0) === (goodWhen === 'up');
  return html`<div class=${cx('hq-stat', (onClick || href) && 'is-pressable', c)} style=${style} ...${pressable(onClick, href)} ...${rest}>
    <div class="hq-stat-top">
      ${icon && html`<${IconTile} icon=${icon} tone=${tone} size=${28} />`}
      <span class="hq-stat-label">${label}</span>
      ${(onClick || href) && html`<${Icon} name="chevron-right" size=${16} class="hq-stat-chev" />`}
    </div>
    ${loading ? html`<div class="hq-stat-load"><${Skeleton} h=${30} w="60%" /><${Skeleton} h=${12} w="40%" /></div>` : html`
      <div class="hq-stat-row">
        <div class="hq-stat-value">${value}</div>
        ${trend && trend.length > 1 && html`<${Sparkline} values=${trend} tone=${tone} width=${96} height=${36} area />`}
      </div>
      ${(delta != null || sub) && html`<div class="hq-stat-meta">
        ${delta != null && html`<span class=${cx('hq-delta', good ? 'is-good' : 'is-bad')}>
          <${Icon} name=${delta >= 0 ? 'arrow-up-right' : 'arrow-down-right'} size=${14} stroke=${2.6} />${fmtDelta(delta).replace(/^[+\u2212]/, '')}</span>`}
        ${deltaLabel && html`<span class="hq-stat-dlabel">${deltaLabel}</span>`}
        ${sub && html`<span class="hq-stat-sub">${sub}</span>`}
      </div>`}`}
  </div>`;
}

const toneIcon = { good: 'circle-check', warn: 'triangle-alert', bad: 'circle-alert', info: 'info' };

export function Banner({ tone = 'info', icon, title, action, onClose, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-banner', `hq-mean-${tone}`, c)} style=${style} role=${tone === 'bad' ? 'alert' : 'status'} ...${rest}>
    <${Icon} name=${icon || toneIcon[tone] || 'info'} size=${20} class="hq-banner-icon" />
    <div class="hq-banner-text">${title && html`<strong>${title}</strong>`}${children && html`<span>${children}</span>`}</div>
    ${action && html`<div class="hq-banner-action">${action}</div>`}
    ${onClose && html`<button type="button" class="hq-banner-x" aria-label="Dismiss" onClick=${onClose}><${Icon} name="x" size=${16} /></button>`}
  </div>`;
}

export function Callout({ tone = 'sky', icon = 'info', title, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-callout', `hq-tone-${tone}`, c)} style=${style} ...${rest}>
    <${Icon} name=${icon} size=${18} />
    <div>${title && html`<strong>${title}</strong>`}<div>${children}</div></div>
  </div>`;
}

export function EmptyState({ icon = 'inbox', tone = 'slate', title, action, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-empty', c)} style=${style} ...${rest}>
    <${IconTile} icon=${icon} tone=${tone} size=${56} />
    ${title && html`<h3 class="hq-empty-title">${title}</h3>`}
    ${children && html`<p class="hq-empty-body">${children}</p>`}
    ${action && html`<div class="hq-empty-action">${action}</div>`}
  </div>`;
}

export function List({ inset = true, header, footer, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-list-wrap', c)} style=${style}>
    ${header && html`<div class="hq-list-header">${header}</div>`}
    <div class=${cx('hq-list', inset && 'hq-list-inset')} role="list" ...${rest}>${children}</div>
    ${footer && html`<div class="hq-list-footer">${footer}</div>`}
  </div>`;
}

export function ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread, icon, class: c, style, ...rest }) {
  const lead = leading || (icon && html`<${IconTile} icon=${icon} tone=${tone || 'slate'} size=${30} />`);
  return html`<div role="listitem" class=${cx('hq-row', (onClick || href) && 'is-pressable', selected && 'is-selected', unread && 'is-unread', c)} style=${style}
    ...${(onClick || href) ? { ...pressable(onClick, href), role: 'button', 'aria-current': selected ? 'true' : undefined } : {}} ...${rest}>
    ${unread !== undefined && html`<span class="hq-row-unread" aria-label=${unread ? 'Unread' : undefined}></span>`}
    ${lead && html`<div class="hq-row-lead">${lead}</div>`}
    <div class="hq-row-main">
      <div class="hq-row-text">
        <div class="hq-row-title">${title}</div>
        ${subtitle && html`<div class="hq-row-sub">${subtitle}</div>`}
      </div>
      ${value != null && html`<div class="hq-row-value">${value}</div>`}
      ${trailing && html`<div class="hq-row-trail">${trailing}</div>`}
      ${chevron && html`<${Icon} name="chevron-right" size=${17} class="hq-row-chev" />`}
    </div>
  </div>`;
}

export function Table({ columns = [], rows = [], rowKey = 'id', onRowClick, sort, onSort, empty, loading, dense, sticky, class: c, style, ...rest }) {
  const key = (r, i) => (typeof rowKey === 'function' ? rowKey(r) : r[rowKey] ?? i);
  const head = (col) => {
    const active = sort && sort.key === col.key;
    const label = html`${col.label}${col.sortable && html`<${Icon} name=${active && sort.dir === 'asc' ? 'chevron-up' : 'chevron-down'} size=${14}
      class=${cx('hq-th-sort', active && 'is-on')} />`}`;
    return html`<th key=${col.key} scope="col" class=${cx((col.num || col.align === 'right') && 'is-num', col.align === 'center' && 'is-center')}
      style=${col.width ? { width: px(col.width) } : null} aria-sort=${active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      ${col.sortable ? html`<button type="button" class="hq-th-btn" onClick=${() => onSort && onSort({ key: col.key, dir: active && sort.dir === 'desc' ? 'asc' : 'desc' })}>${label}</button>` : label}
    </th>`;
  };
  return html`<div class=${cx('hq-table-wrap', c)} style=${style} ...${rest}>
    <table class=${cx('hq-table', dense && 'is-dense', sticky && 'is-sticky')}>
      <thead><tr>${columns.map(head)}</tr></thead>
      <tbody>
        ${loading ? [0, 1, 2].map((i) => html`<tr key=${i}>${columns.map((col) => html`<td key=${col.key}><${Skeleton} h=${12} w="70%" /></td>`)}</tr>`)
        : rows.length === 0 ? html`<tr><td colspan=${columns.length} class="hq-table-empty">${empty || 'Nothing here yet.'}</td></tr>`
        : rows.map((r, i) => html`<tr key=${key(r, i)} class=${onRowClick && 'is-pressable'} tabindex=${onRowClick ? 0 : undefined}
            onClick=${onRowClick && (() => onRowClick(r))} onKeyDown=${onRowClick && ((e) => e.key === 'Enter' && onRowClick(r))}>
            ${columns.map((col) => html`<td key=${col.key} class=${cx((col.num || col.align === 'right') && 'is-num', col.align === 'center' && 'is-center')}>
              ${col.render ? col.render(r) : r[col.key]}</td>`)}
          </tr>`)}
      </tbody>
    </table>
  </div>`;
}

export function Progress({ value = 0, max = 100, tone = 'sky', label, class: c, style, ...rest }) {
  const f = Math.max(0, Math.min(1, value / max));
  return html`<div class=${cx('hq-progress-wrap', c)} style=${style} ...${rest}>
    ${label && html`<div class="hq-progress-label"><span>${label}</span><span class="hq-num">${Math.round(f * 100)}%</span></div>`}
    <div class=${cx('hq-progress', `hq-tone-${tone}`)} role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label || 'Progress'}>
      <span style=${{ width: f * 100 + '%' }}></span>
    </div>
  </div>`;
}

export function ProgressRing({ value = 0, max = 100, size = 120, stroke, tone = 'sky', label, children, class: c, style, ...rest }) {
  const sw = stroke || Math.max(8, Math.round(size * 0.11));
  const r = (size - sw) / 2;
  const C = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, value / max));
  const [shown, setShown] = useState(0);
  useEffect(() => { const id = requestAnimationFrame(() => setShown(f)); return () => cancelAnimationFrame(id); }, [f]);
  return html`<div class=${cx('hq-ring', `hq-tone-${tone}`, c)} style=${{ width: size + 'px', height: size + 'px', ...(style || {}) }}
    role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label || 'Progress'} ...${rest}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
      <circle class="hq-ring-track" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${sw} fill="none" />
      <circle class="hq-ring-fill" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${sw} fill="none" stroke-linecap="round"
        stroke-dasharray=${C} stroke-dashoffset=${C * (1 - shown)} transform=${`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
    <div class="hq-ring-center">${children}</div>
  </div>`;
}

export function GoalBar({ value = 0, goal = 1, label, tone = 'mint', markers = [], format = money, class: c, style, ...rest }) {
  const f = Math.max(0, Math.min(1, value / goal));
  return html`<div class=${cx('hq-goalbar', c)} style=${style} ...${rest}>
    <div class="hq-goalbar-top">
      <span class="hq-goalbar-label">${label}</span>
      <span class="hq-goalbar-nums"><strong>${format(value)}</strong> of ${format(goal)}</span>
    </div>
    <div class=${cx('hq-goalbar-track', `hq-tone-${tone}`)} role="progressbar" aria-valuemin="0" aria-valuemax=${goal} aria-valuenow=${value} aria-label=${label}>
      <span class="hq-goalbar-fill" style=${{ width: f * 100 + '%' }}></span>
      ${markers.map((m) => html`<span key=${m.label} class="hq-goalbar-marker" style=${{ left: Math.min(100, (m.value / goal) * 100) + '%' }} title=${m.label}></span>`)}
    </div>
    ${markers.length > 0 && html`<div class="hq-goalbar-legend">${markers.map((m) => html`<span key=${m.label}><i></i>${m.label}</span>`)}</div>`}
  </div>`;
}

export function KeyValue({ items = [], cols = 1, class: c, style, ...rest }) {
  return html`<dl class=${cx('hq-kv', c)} style=${{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, ...(style || {}) }} ...${rest}>
    ${items.map((it) => html`<div key=${it.label} class="hq-kv-item"><dt>${it.label}</dt><dd>${it.value}</dd></div>`)}
  </dl>`;
}

export { Spinner };
