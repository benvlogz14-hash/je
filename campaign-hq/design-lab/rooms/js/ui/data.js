// Lists, tables and progress.
import { html, cx, useId } from '/js/lib/html.js';
import { Icon, Spinner, Skeleton, Button } from './core.js';

export function List({ inset = true, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-list', inset && 'hq-list--inset', c)} style=${style} role="list" ...${rest}>${children}</div>`;
}

export function ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread, class: c, style, ...rest }) {
  const interactive = !!(onClick || href);
  const inner = html`
    ${unread ? html`<span class="hq-row__unread" aria-label="Unread"></span>` : null}
    ${leading ? html`<span class="hq-row__lead">${leading}</span>` : null}
    <span class="hq-row__main">
      <span class="hq-row__title">${title}</span>
      ${subtitle ? html`<span class="hq-row__sub">${subtitle}</span>` : null}
    </span>
    ${value != null ? html`<span class="hq-row__value">${value}</span>` : null}
    ${trailing ? html`<span class="hq-row__trail">${trailing}</span>` : null}
    ${chevron ? html`<${Icon} name="chevron-right" size=${18} class="hq-row__chev" />` : null}`;
  const cls = cx('hq-row', interactive && 'is-interactive', selected && 'is-selected', unread && 'is-unread', c);
  if (href) return html`<a role="listitem" class=${cls} data-tone=${tone} style=${style} href=${href} onClick=${onClick} aria-current=${selected ? 'true' : undefined} ...${rest}>${inner}</a>`;
  if (onClick) return html`<div role="listitem" class="hq-row-wrap"><button type="button" class=${cls} data-tone=${tone} style=${style} onClick=${onClick} aria-current=${selected ? 'true' : undefined} ...${rest}>${inner}</button></div>`;
  return html`<div role="listitem" class=${cls} data-tone=${tone} style=${style} ...${rest}>${inner}</div>`;
}

// Table: real table on wide screens. Under 560 px of room each row folds into two lines.
export function Table({ columns = [], rows = [], rowKey = 'id', onRowClick, sort, onSort, empty = 'Nothing here yet.', loading, dense, sticky, class: c, style }) {
  const key = (r, i) => (typeof rowKey === 'function' ? rowKey(r) : r[rowKey] ?? i);
  const head = (col) => {
    const active = sort && sort.key === col.key;
    const label = html`<span>${col.label}</span>`;
    if (!col.sortable || !onSort) return label;
    return html`<button type="button" class=${cx('hq-table__sort', active && 'is-active')}
      onClick=${() => onSort({ key: col.key, dir: active && sort.dir === 'asc' ? 'desc' : 'asc' })}>
      ${label}<${Icon} name=${active && sort.dir === 'asc' ? 'chevron-up' : 'chevron-down'} size=${14} />
    </button>`;
  };
  return html`<div class=${cx('hq-table-wrap', dense && 'is-dense', sticky && 'is-sticky', c)} style=${style}>
    <table class="hq-table">
      <thead><tr>${columns.map((col) => html`<th key=${col.key} class=${cx(col.num && 'is-num', col.align && 'is-' + col.align)} style=${col.width ? { width: col.width } : null}
        aria-sort=${sort && sort.key === col.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>${head(col)}</th>`)}</tr></thead>
      <tbody>
        ${loading ? [0, 1, 2].map((i) => html`<tr key=${'s' + i}>${columns.map((col) => html`<td key=${col.key}><${Skeleton} h=${12} w=${col.num ? 60 : '80%'} /></td>`)}</tr>`)
          : rows.length === 0 ? html`<tr><td class="hq-table__empty" colspan=${columns.length}>${empty}</td></tr>`
          : rows.map((r, i) => html`<tr key=${key(r, i)} class=${onRowClick ? 'is-clickable' : null}
              tabindex=${onRowClick ? 0 : undefined}
              onClick=${onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown=${onRowClick ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onRowClick(r)) : undefined}>
              ${columns.map((col, ci) => html`<td key=${col.key} data-label=${col.label}
                class=${cx(col.num && 'is-num', col.align && 'is-' + col.align, ci === 0 && 'is-first')}>
                ${col.render ? col.render(r) : r[col.key]}</td>`)}
            </tr>`)}
      </tbody>
    </table>
  </div>`;
}

export function LoadMore({ onClick, loading, done }) {
  if (done) return html`<p class="hq-loadmore is-done">That is everything.</p>`;
  return html`<div class="hq-loadmore"><${Button} variant="ghost" loading=${loading} onClick=${onClick}>Show more</${Button}></div>`;
}

export function Progress({ value = 0, max = 100, tone, label, class: c, style }) {
  const f = Math.max(0, Math.min(1, value / max));
  return html`<div class=${cx('hq-progress', c)} data-tone=${tone} style=${style}>
    ${label ? html`<div class="hq-progress__label"><span>${label}</span><span class="hq-num">${Math.round(f * 100)}%</span></div>` : null}
    <div class="hq-progress__track" role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label}>
      <span class="hq-progress__bar" style=${{ width: f * 100 + '%' }}></span>
    </div>
  </div>`;
}

export function ProgressRing({ value = 0, max = 100, size = 120, stroke, tone, children, class: c, style }) {
  const sw = stroke || Math.max(8, Math.round(size * 0.1));
  const r = (size - sw) / 2;
  const circ = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, value / max));
  return html`<span class=${cx('hq-ring', c)} data-tone=${tone} style=${{ width: size + 'px', height: size + 'px', ...style }}
    role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
      <circle class="hq-ring__track" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${sw} />
      <circle class="hq-ring__bar" cx=${size / 2} cy=${size / 2} r=${r} stroke-width=${sw}
        stroke-dasharray=${circ} stroke-dashoffset=${circ * (1 - f)} transform=${`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
    <span class="hq-ring__center">${children}</span>
  </span>`;
}

// GoalBar: a thick bar toward a goal, with optional markers (a "where you should be" tick).
export function GoalBar({ value = 0, goal = 1, label, tone, markers = [], format = (n) => n, class: c, style }) {
  const f = Math.max(0, Math.min(1, value / goal));
  return html`<div class=${cx('hq-goalbar', c)} data-tone=${tone} style=${style}>
    ${label ? html`<div class="hq-goalbar__top"><span class="hq-goalbar__label">${label}</span><span class="hq-goalbar__pct hq-num">${Math.round(f * 100)}%</span></div>` : null}
    <div class="hq-goalbar__track" role="progressbar" aria-valuemin="0" aria-valuemax=${goal} aria-valuenow=${value} aria-label=${label}>
      <span class="hq-goalbar__bar" style=${{ width: f * 100 + '%' }}></span>
      ${markers.map((m) => html`<span key=${m.label} class="hq-goalbar__marker" style=${{ left: Math.min(100, (m.value / goal) * 100) + '%' }} title=${m.label}>
        <span class="hq-goalbar__mlabel">${m.label}</span></span>`)}
    </div>
    <div class="hq-goalbar__foot hq-num"><span><strong>${format(value)}</strong> raised</span><span>of ${format(goal)}</span></div>
  </div>`;
}

export function KeyValue({ items = [], cols = 1, class: c, style }) {
  return html`<dl class=${cx('hq-kv', c)} style=${{ '--kv-cols': cols, ...style }}>
    ${items.map((it) => html`<div class="hq-kv__item" key=${it.label}><dt>${it.label}</dt><dd>${it.value}</dd></div>`)}
  </dl>`;
}

export function Timeline({ items = [], class: c }) {
  return html`<ol class=${cx('hq-timeline', c)}>
    ${items.map((it, i) => html`<li key=${i} class="hq-timeline__item" data-tone=${it.tone}>
      <span class="hq-timeline__mark">${it.icon ? html`<${Icon} name=${it.icon} size=${14} />` : null}</span>
      <div class="hq-timeline__body"><div class="hq-timeline__top"><strong>${it.title}</strong><span>${it.at}</span></div>
      ${it.body ? html`<p>${it.body}</p>` : null}</div>
    </li>`)}
  </ol>`;
}
