// Lists and data: grouped lists, tables, badges, tags, avatars, progress, goal bars, key-value pairs and timelines.

import { html, useState, useId } from '/js/lib/html.js';
import { Link } from '/js/lib/router.js';
import { initials, money, relTime, pct, dateTime } from '/js/lib/format.js';
import { cx, Icon, Skeleton, toneOf, toneFor, isAppHref, nextIndex } from './base.js';
import { Button, Checkbox } from './controls.js';

// ---------------------------------------------------------------- Lists

/** A grouped list. `inset` gives the iOS inset look: a rounded white group with hairlines between rows. */
export function List({ inset = true, children, class: klass, ...rest }) {
  return html`<ul class=${cx('hq-list', inset && 'hq-list--inset', klass)} role="list" ...${rest}>${children}</ul>`;
}

/**
 * One row. `leading` is a node, or an icon name drawn in a tile of `tone`. `value` is quiet text on the right;
 * `trailing` any node; `chevron` shows the row opens something.
 */
export function ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread, class: klass, ...rest }) {
  const lead = typeof leading === 'string'
    ? html`<span class="hq-row__tile" data-tone=${toneOf(tone)}><${Icon} name=${leading} size=${18} /></span>`
    : leading;
  const showChevron = chevron ?? !!(href || onClick);
  const body = html`
    ${unread && html`<span class="hq-row__unread" aria-label="Unread"></span>`}
    ${lead && html`<span class="hq-row__lead">${lead}</span>`}
    <span class="hq-row__main">
      <span class="hq-row__title">${title}</span>
      ${subtitle && html`<span class="hq-row__sub">${subtitle}</span>`}
    </span>
    ${value !== undefined && value !== null && value !== '' && html`<span class="hq-row__value">${value}</span>`}
    ${trailing && html`<span class="hq-row__trail">${trailing}</span>`}
    ${showChevron && html`<${Icon} name="chevron-right" size=${18} class="hq-row__chev" />`}`;
  const cls = cx('hq-row', selected && 'is-selected', unread && 'is-unread', (href || onClick) && 'is-interactive');
  let inner;
  if (href) {
    const Comp = isAppHref(href) ? Link : 'a';
    inner = html`<${Comp} class=${cls} href=${href} aria-current=${selected ? 'true' : undefined} onClick=${onClick}>${body}<//>`;
  } else if (onClick) {
    inner = html`<button type="button" class=${cls} aria-pressed=${selected === undefined ? undefined : !!selected} onClick=${onClick}>${body}</button>`;
  } else {
    inner = html`<div class=${cls}>${body}</div>`;
  }
  return html`<li class=${cx('hq-list__item', klass)} ...${rest}>${inner}</li>`;
}

// ---------------------------------------------------------------- Table

/**
 * columns: [{ key, label, align, width, num, sortable, render(row) }]. sort: { key, dir }. Rows open with a click or
 * Enter when onRowClick is set. On narrow screens the table scrolls sideways inside its card.
 */
export function Table({
  columns = [], rows = [], rowKey = 'id', onRowClick, sort, onSort, empty, loading, dense, sticky, selectable, selected = [], onSelect,
  caption, class: klass, ...rest
}) {
  const keyOf = (r, i) => (typeof rowKey === 'function' ? rowKey(r, i) : r[rowKey] ?? i);
  const sel = new Set(selected);
  const all = rows.length > 0 && rows.every((r, i) => sel.has(keyOf(r, i)));
  const some = !all && rows.some((r, i) => sel.has(keyOf(r, i)));
  const toggleAll = () => onSelect && onSelect(all ? [] : rows.map(keyOf));
  const toggle = (k) => { if (!onSelect) return; const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); onSelect([...n]); };
  const clickSort = (c) => {
    if (!onSort || !c.sortable) return;
    const dir = sort && sort.key === c.key ? (sort.dir === 'asc' ? 'desc' : 'asc') : (c.num ? 'desc' : 'asc');
    onSort({ key: c.key, dir });
  };
  const onRowKey = (e, r) => {
    if (e.key === 'Enter' || e.key === ' ') { if (e.target === e.currentTarget) { e.preventDefault(); onRowClick(r); } return; }
    const rowsEls = [...e.currentTarget.parentNode.children];
    const n = nextIndex(e.key, rowsEls.indexOf(e.currentTarget), rowsEls.length, { horizontal: false });
    if (n >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); rowsEls[n].focus(); }
  };
  const cell = (c, r) => (c.render ? c.render(r) : r[c.key] ?? '');
  const colCount = columns.length + (selectable ? 1 : 0);

  return html`<div class=${cx('hq-table-wrap', klass)} ...${rest}>
    <table class=${cx('hq-table', dense && 'hq-table--dense', sticky && 'hq-table--sticky', onRowClick && 'hq-table--click')} aria-busy=${loading ? 'true' : undefined}>
      ${caption && html`<caption class="hq-sr">${caption}</caption>`}
      <thead><tr>
        ${selectable && html`<th class="hq-table__sel" scope="col"><${Checkbox} checked=${all} indeterminate=${some} onChange=${toggleAll} aria-label="Select all rows" /></th>`}
        ${columns.map((c) => {
          const active = sort && sort.key === c.key;
          const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : c.sortable ? 'none' : undefined;
          const align = c.align || (c.num ? 'right' : 'left');
          return html`<th key=${c.key} scope="col" aria-sort=${ariaSort} style=${{ width: c.width, textAlign: align }}
            class=${cx(c.num && 'is-num', `is-${align}`)}>
            ${c.sortable && onSort
              ? html`<button type="button" class=${cx('hq-table__sort', active && 'is-active')} onClick=${() => clickSort(c)}>
                  <span>${c.label}</span><${Icon} name=${active ? (sort.dir === 'asc' ? 'arrow-up' : 'arrow-down') : 'arrow-up-down'} size=${14} />
                </button>`
              : c.label}
          </th>`;
        })}
      </tr></thead>
      <tbody>
        ${loading && !rows.length
          ? Array.from({ length: 5 }, (_, i) => html`<tr key=${`s${i}`} class="hq-table__skel">
              ${Array.from({ length: colCount }, (__, j) => html`<td key=${j}><${Skeleton} h=${14} w=${j === 0 ? '70%' : '50%'} /></td>`)}
            </tr>`)
          : rows.length === 0
            ? html`<tr class="hq-table__emptyrow"><td colspan=${colCount}>${empty || html`<p class="hq-table__empty">Nothing here yet.</p>`}</td></tr>`
            : rows.map((r, i) => {
              const k = keyOf(r, i);
              return html`<tr key=${k} class=${cx(sel.has(k) && 'is-selected')} tabindex=${onRowClick ? 0 : undefined}
                onClick=${onRowClick ? (e) => { if (!e.target.closest('button, a, input, label')) onRowClick(r); } : undefined}
                onKeyDown=${onRowClick ? (e) => onRowKey(e, r) : undefined}>
                ${selectable && html`<td class="hq-table__sel"><${Checkbox} checked=${sel.has(k)} onChange=${() => toggle(k)} aria-label="Select row" /></td>`}
                ${columns.map((c, ci) => html`<td key=${c.key} class=${cx(c.num && 'is-num', ci === 0 && 'is-first')} style=${{ textAlign: c.align || (c.num ? 'right' : 'left') }}>${cell(c, r)}</td>`)}
              </tr>`;
            })}
      </tbody>
    </table>
  </div>`;
}

export function LoadMore({ onClick, loading, done, doneText = 'That is everything.', class: klass, ...rest }) {
  if (done) return html`<p class=${cx('hq-loadmore hq-loadmore--done', klass)} ...${rest}>${doneText}</p>`;
  return html`<div class=${cx('hq-loadmore', klass)} ...${rest}><${Button} variant="ghost" loading=${loading} onClick=${onClick}>Show more<//></div>`;
}

// ---------------------------------------------------------------- Badges, tags, avatars

export function Badge({ tone, dot, children, class: klass, ...rest }) {
  return html`<span class=${cx('hq-badge', dot && 'hq-badge--dot', klass)} data-tone=${toneOf(tone)} ...${rest}>
    ${dot && html`<span class="hq-badge__dot" aria-hidden="true"></span>`}${children}
  </span>`;
}

export function Tag({ tone, onRemove, children, class: klass, ...rest }) {
  return html`<span class=${cx('hq-tag', klass)} data-tone=${toneOf(tone)} ...${rest}>
    <span class="hq-tag__label">${children}</span>
    ${onRemove && html`<button type="button" class="hq-tag__x" aria-label=${`Remove ${typeof children === 'string' ? children : 'tag'}`} onClick=${onRemove}>
      <${Icon} name="x" size=${12} stroke=${2.6} /></button>`}
  </span>`;
}

const PRESENCE = { online: 'Online', away: 'Away', offline: 'Offline', busy: 'Busy' };

/** presence: 'online' | 'away' | 'busy' | 'offline' (or true for online). */
export function Avatar({ name, src, tone, size = 36, presence, class: klass, style, ...rest }) {
  const t = toneOf(tone) || toneFor(name);
  const [broken, setBroken] = useState(false);
  const p = presence === true ? 'online' : presence || null;
  const label = name ? (p ? `${name}, ${PRESENCE[p].toLowerCase()}` : name) : undefined;
  return html`<span class=${cx('hq-avatar', klass)} data-tone=${t} role="img" aria-label=${label}
    style=${{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)), ...style }} ...${rest}>
    ${src && !broken ? html`<img src=${src} alt="" onError=${() => setBroken(true)} />` : html`<span aria-hidden="true">${initials(name) || '?'}</span>`}
    ${p && html`<span class=${cx('hq-avatar__presence', `is-${p}`)} aria-hidden="true"></span>`}
  </span>`;
}

/** people: [{ name, src, tone, presence }]. */
export function AvatarStack({ people = [], max = 3, size = 30, class: klass, ...rest }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  const names = people.map((p) => p.name).filter(Boolean);
  return html`<span class=${cx('hq-avstack', klass)} role="group" aria-label=${names.length ? `${names.join(', ')}` : 'Nobody'} ...${rest}>
    ${shown.map((p, i) => html`<${Avatar} key=${p.id || p.name || i} name=${p.name} src=${p.src} tone=${p.tone} presence=${p.presence} size=${size} aria-hidden="true" />`)}
    ${more > 0 && html`<span class="hq-avstack__more" style=${{ width: size, height: size }} aria-hidden="true">+${more}</span>`}
  </span>`;
}

// ---------------------------------------------------------------- Progress

export function Progress({ value = 0, max = 1, tone, label, showValue = true, class: klass, ...rest }) {
  const f = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const id = useId();
  return html`<div class=${cx('hq-progress', klass)} data-tone=${toneOf(tone)} ...${rest}>
    ${label && html`<div class="hq-progress__top"><span id=${id} class="hq-progress__label">${label}</span>${showValue && html`<span class="hq-progress__pct">${pct(f)}</span>`}</div>`}
    <div class="hq-progress__track" role="progressbar" aria-labelledby=${label ? id : undefined} aria-label=${label ? undefined : 'Progress'}
      aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value}><span class="hq-progress__bar" style=${{ width: `${f * 100}%` }}></span></div>
  </div>`;
}

/** A Fitness-style ring. children sit in the middle. */
export function ProgressRing({ value = 0, max = 1, size = 120, tone, stroke, label, children, class: klass, ...rest }) {
  const f = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const sw = stroke || Math.max(8, Math.round(size * 0.11));
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  return html`<div class=${cx('hq-ring', klass)} data-tone=${toneOf(tone)} style=${{ width: size, height: size }}
    role="progressbar" aria-valuemin="0" aria-valuemax=${max} aria-valuenow=${value} aria-label=${label || `${pct(f)} done`} ...${rest}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" class="hq-ring__track" stroke-width=${sw} />
      <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" class="hq-ring__bar" stroke-width=${sw} stroke-linecap="round"
        stroke-dasharray=${`${c} ${c}`} stroke-dashoffset=${c * (1 - f)} transform=${`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
    <div class="hq-ring__center">${children ?? html`<span class="hq-ring__pct">${pct(f)}</span>`}</div>
  </div>`;
}

/**
 * Raised so far against a goal. `format` turns numbers into text (default money from cents). markers: [{ value, label }]
 * draws ticks such as "where we should be today", labelled under the bar.
 */
export function GoalBar({ value = 0, goal = 0, label, tone, markers = [], format = money, class: klass, ...rest }) {
  const f = goal > 0 ? Math.max(0, Math.min(1, value / goal)) : 0;
  const over = goal > 0 && value > goal;
  return html`<div class=${cx('hq-goalbar', markers.length > 0 && 'has-markers', over && 'is-over', klass)} data-tone=${toneOf(tone)} ...${rest}>
    ${label && html`<div class="hq-goalbar__top"><span class="hq-goalbar__label">${label}</span><span class="hq-goalbar__pct">${pct(goal ? value / goal : 0)}</span></div>`}
    <div class="hq-goalbar__track" role="progressbar" aria-valuemin="0" aria-valuemax=${goal} aria-valuenow=${value}
      aria-valuetext=${`${format(value)} of ${format(goal)}, ${pct(goal ? value / goal : 0)}`} aria-label=${label || 'Goal'}>
      <span class="hq-goalbar__bar" style=${{ width: `${f * 100}%` }}></span>
      ${markers.map((m, i) => {
        const x = goal > 0 ? Math.max(0, Math.min(1, m.value / goal)) : 0;
        const edge = x > 0.82 ? 'is-end' : x < 0.18 ? 'is-start' : '';
        return html`<span key=${i} class=${cx('hq-goalbar__marker', edge)} style=${{ left: `${x * 100}%` }}>
          <span class="hq-goalbar__mlabel">${m.label}</span></span>`;
      })}
    </div>
    <div class="hq-goalbar__foot">
      <span><strong>${format(value)}</strong> raised${over ? `, ${pct(value / goal)} of the goal` : ''}</span>
      <span>of ${format(goal)}</span>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- Key values and timelines

/** items: [{ label, value }]. */
export function KeyValue({ items = [], cols = 2, class: klass, style, ...rest }) {
  return html`<dl class=${cx('hq-kv', klass)} style=${{ '--kv-cols': cols, ...style }} ...${rest}>
    ${items.map((it, i) => html`<div key=${i} class="hq-kv__item"><dt>${it.label}</dt><dd>${it.value ?? '\u2013'}</dd></div>`)}
  </dl>`;
}

/** items: [{ at, icon, tone, title, body }], newest first. */
export function Timeline({ items = [], class: klass, ...rest }) {
  return html`<ol class=${cx('hq-timeline', klass)} ...${rest}>
    ${items.map((it, i) => html`<li key=${it.id || i} class="hq-timeline__item">
      <span class="hq-timeline__dot" data-tone=${toneOf(it.tone)}>${it.icon && html`<${Icon} name=${it.icon} size=${14} />`}</span>
      <div class="hq-timeline__text">
        <p class="hq-timeline__title">${it.title}</p>
        ${it.body && html`<div class="hq-timeline__body">${it.body}</div>`}
        ${it.at && html`<time class="hq-timeline__at" datetime=${it.at} title=${dateTime(it.at)}>${relTime(it.at)}</time>`}
      </div>
    </li>`)}
  </ol>`;
}

