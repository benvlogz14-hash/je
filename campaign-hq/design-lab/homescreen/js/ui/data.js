// Lists, tables and progress.
import { html } from '/js/lib/html.js';
import { Icon, Skeleton, Spinner, Button, cx } from './base.js';

export function List({ inset = true, children, class: cls, ...rest }) {
  return html`<ul class=${cx('hq-list', inset && 'is-inset', cls)} role="list" ...${rest}>${children}</ul>`;
}

export function ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread,
  icon, class: cls, ...rest }) {
  const lead = leading || (icon && html`<span class=${cx('hq-row__icon', `hq-tone-${tone || 'slate'}`)}><${Icon} name=${icon} size=${18} /></span>`);
  const inner = html`
    ${unread && html`<span class="hq-row__unread" aria-label="Unread"></span>`}
    ${lead && html`<span class="hq-row__lead">${lead}</span>`}
    <span class="hq-row__text">
      <span class="hq-row__title">${title}</span>
      ${subtitle && html`<span class="hq-row__subtitle">${subtitle}</span>`}
    </span>
    ${value != null && html`<span class="hq-row__value">${value}</span>`}
    ${trailing && html`<span class="hq-row__trail">${trailing}</span>`}
    ${chevron && html`<${Icon} name="chevron-right" size=${18} class="hq-row__chev" />`}`;
  const classes = cx('hq-row', selected && 'is-selected', unread && 'is-unread', (onClick || href) && 'is-action', cls);
  let body;
  if (href) body = html`<a class=${classes} href=${href} onClick=${onClick} aria-current=${selected ? 'true' : undefined}>${inner}</a>`;
  else if (onClick) body = html`<button type="button" class=${classes} onClick=${onClick} aria-current=${selected ? 'true' : undefined}>${inner}</button>`;
  else body = html`<div class=${classes}>${inner}</div>`;
  return html`<li class="hq-list__item" ...${rest}>${body}</li>`;
}

export function Table({ columns = [], rows = [], rowKey = 'id', onRowClick, sort, onSort, empty = 'Nothing here yet.',
  loading, dense, sticky, class: cls, ...rest }) {
  const key = (r, i) => (typeof rowKey === 'function' ? rowKey(r) : r[rowKey] ?? i);
  return html`<div class=${cx('hq-table-wrap', cls)} ...${rest}>
    <table class=${cx('hq-table', dense && 'is-dense', sticky && 'is-sticky')}>
      <thead><tr>
        ${columns.map((c) => {
          const on = sort && sort.key === c.key;
          const label = c.sortable && onSort
            ? html`<button type="button" class="hq-table__sort" onClick=${() => onSort({ key: c.key, dir: on && sort.dir === 'asc' ? 'desc' : 'asc' })}>
                ${c.label}<${Icon} name=${on && sort.dir === 'asc' ? 'chevron-up' : 'chevron-down'} size=${14} class=${on ? '' : 'is-faint'} /></button>`
            : c.label;
          return html`<th scope="col" class=${cx((c.num || c.align === 'right') && 'is-num')} style=${c.width ? { width: c.width } : null}
            aria-sort=${on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>${label}</th>`;
        })}
      </tr></thead>
      <tbody>
        ${loading ? [0, 1, 2].map(() => html`<tr>${columns.map(() => html`<td><${Skeleton} h=${12} /></td>`)}</tr>`)
          : rows.length === 0 ? html`<tr><td colspan=${columns.length} class="hq-table__empty">${empty}</td></tr>`
          : rows.map((r, i) => html`<tr key=${key(r, i)} class=${onRowClick ? 'is-action' : ''} tabindex=${onRowClick ? 0 : undefined}
              onClick=${onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown=${onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined}>
              ${columns.map((c) => html`<td class=${cx((c.num || c.align === 'right') && 'is-num')}>${c.render ? c.render(r) : r[c.key]}</td>`)}
            </tr>`)}
      </tbody>
    </table>
  </div>`;
}

export function LoadMore({ onClick, loading, done }) {
  if (done) return html`<p class="hq-loadmore is-done">That is everything.</p>`;
  return html`<div class="hq-loadmore"><${Button} variant="ghost" loading=${loading} onClick=${onClick}>Show more</${Button}></div>`;
}

export function Progress({ value = 0, max = 100, tone = 'sky', label, class: cls, ...rest }) {
  const p = Math.max(0, Math.min(1, value / (max || 1)));
  return html`<div class=${cx('hq-progress', `hq-tone-${tone}`, cls)} ...${rest}>
    ${label && html`<div class="hq-progress__label"><span>${label}</span><span>${Math.round(p * 100)}%</span></div>`}
    <div class="hq-progress__track" role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label || 'Progress'}>
      <span class="hq-progress__fill" style=${{ width: p * 100 + '%' }}></span>
    </div>
  </div>`;
}

export function ProgressRing({ value = 0, max = 100, size = 96, stroke, tone = 'sky', children, class: cls, ...rest }) {
  const sw = stroke || Math.max(6, Math.round(size / 9));
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, value / (max || 1)));
  return html`<div class=${cx('hq-ring', `hq-tone-${tone}`, cls)} style=${{ width: size + 'px', height: size + 'px' }}
    role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} ...${rest}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx=${size / 2} cy=${size / 2} r=${r} class="hq-ring__track" stroke-width=${sw} fill="none" />
      <circle cx=${size / 2} cy=${size / 2} r=${r} class="hq-ring__fill" stroke-width=${sw} fill="none"
        stroke-dasharray=${c} stroke-dashoffset=${c * (1 - p)} stroke-linecap="round"
        transform=${`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
    <div class="hq-ring__center">${children}</div>
  </div>`;
}

export function GoalBar({ value = 0, goal = 1, label, tone = 'mint', markers = [], format = (n) => n.toLocaleString(), class: cls, ...rest }) {
  const p = Math.max(0, Math.min(1, value / (goal || 1)));
  return html`<div class=${cx('hq-goalbar', `hq-tone-${tone}`, cls)} ...${rest}>
    ${label && html`<div class="hq-goalbar__label">${label}</div>`}
    <div class="hq-goalbar__nums">
      <span class="hq-goalbar__value">${format(value)}</span>
      <span class="hq-goalbar__goal">of ${format(goal)}</span>
    </div>
    <div class="hq-goalbar__track" role="progressbar" aria-valuemin="0" aria-valuemax=${goal} aria-valuenow=${value}
      aria-label=${`${label || 'Goal'}: ${format(value)} of ${format(goal)}`}>
      <span class="hq-goalbar__fill" style=${{ width: p * 100 + '%' }}></span>
      ${markers.map((m) => html`<span class="hq-goalbar__marker" style=${{ left: Math.min(100, (m.value / goal) * 100) + '%' }} title=${m.label}></span>`)}
    </div>
    ${markers.length > 0 && html`<div class="hq-goalbar__markers">${markers.map((m) => html`<span>${m.label}</span>`)}</div>`}
  </div>`;
}

export function KeyValue({ items = [], cols = 1, class: cls, ...rest }) {
  return html`<dl class=${cx('hq-kv', cls)} style=${{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} ...${rest}>
    ${items.map((it) => html`<div class="hq-kv__item"><dt>${it.label}</dt><dd>${it.value}</dd></div>`)}
  </dl>`;
}

export function Timeline({ items = [], class: cls, ...rest }) {
  return html`<ol class=${cx('hq-timeline', cls)} ...${rest}>
    ${items.map((it) => html`<li class="hq-timeline__item">
      <span class=${cx('hq-timeline__mark', `hq-tone-${it.tone || 'slate'}`)}><${Icon} name=${it.icon || 'circle'} size=${14} /></span>
      <div><div class="hq-timeline__title">${it.title}</div>${it.body && html`<div class="hq-timeline__body">${it.body}</div>`}
      ${it.at && html`<div class="hq-timeline__at">${it.at}</div>`}</div>
    </li>`)}
  </ol>`;
}

export { Spinner };
