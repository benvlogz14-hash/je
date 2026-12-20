// Small building blocks: Icon, Button, IconButton, Badge, Tag, Chip, Avatar, AvatarStack, Dot, Spinner,
// Skeleton, Kbd. Every component takes `class` and `style` and passes other props to its root.
import { html } from '/js/lib/html.js';
import { ICONS } from '/js/lib/icons.js';
import { initials } from '/js/lib/format.js';

export const TONES = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];

export const cx = (...a) => a.filter(Boolean).join(' ');

export function go(href) {
  if (!href) return;
  if (href.startsWith('#') || href.startsWith('/')) location.hash = href.replace(/^#?\/?/, '#/');
  else window.open(href, '_blank', 'noopener');
}

export function Icon({ name, size = 20, stroke = 2, class: c, style, ...rest }) {
  const d = ICONS[name] || ICONS['circle'];
  return html`<svg class=${cx('hq-icon', c)} style=${style} width=${size} height=${size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width=${stroke} stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true" focusable="false" ...${rest}><path d=${d} /></svg>`;
}

/** A Settings-style icon tile: the tone's soft fill with its ink glyph. */
export function IconTile({ icon, tone = 'slate', size = 30, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-tile', `hq-tone-${tone}`, c)}
    style=${{ '--tile': size + 'px', ...(style || {}) }} ...${rest}>
    <${Icon} name=${icon} size=${Math.round(size * 0.58)} stroke=${2.1} />
  </span>`;
}

export function Spinner({ size = 18, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-spinner', c)} role="status" aria-label="Loading"
    style=${{ width: size + 'px', height: size + 'px', ...(style || {}) }} ...${rest}></span>`;
}

export function Button({
  variant = 'secondary', tone, size = 'md', icon, iconRight, loading, disabled, full, href, onClick,
  type = 'button', children, class: c, style, ...rest
}) {
  const cls = cx('hq-btn', `hq-btn-${variant}`, `hq-btn-${size}`, full && 'hq-btn-full',
    loading && 'is-loading', tone && `hq-tone-${tone} hq-btn-toned`, c);
  const isz = size === 'lg' ? 20 : size === 'sm' ? 16 : 18;
  const click = (e) => {
    if (disabled || loading) return;
    if (href) { e.preventDefault(); go(href); }
    onClick && onClick(e);
  };
  const inner = html`
    ${loading ? html`<${Spinner} size=${isz - 2} />` : icon && html`<${Icon} name=${icon} size=${isz} />`}
    ${children != null && html`<span class="hq-btn-label">${children}</span>`}
    ${iconRight && !loading && html`<${Icon} name=${iconRight} size=${isz} />`}`;
  if (href && !disabled) {
    return html`<a class=${cls} style=${style} href=${href.startsWith('/') ? '#' + href : href} onClick=${click}
      aria-busy=${loading ? 'true' : undefined} ...${rest}>${inner}</a>`;
  }
  return html`<button class=${cls} style=${style} type=${type} disabled=${disabled} onClick=${click}
    aria-busy=${loading ? 'true' : undefined} ...${rest}>${inner}</button>`;
}

export function IconButton({
  icon, label, variant = 'plain', size = 'md', badge, active, onClick, href, disabled,
  class: c, style, ...rest
}) {
  const cls = cx('hq-iconbtn', `hq-iconbtn-${variant}`, `hq-iconbtn-${size}`, active && 'is-active', c);
  const isz = size === 'lg' ? 22 : size === 'sm' ? 16 : 19;
  const click = (e) => { if (href) { e.preventDefault(); go(href); } onClick && onClick(e); };
  return html`<button class=${cls} style=${style} type="button" aria-label=${label} title=${label}
    aria-pressed=${active === undefined ? undefined : String(!!active)} disabled=${disabled} onClick=${click} ...${rest}>
    <${Icon} name=${icon} size=${isz} />
    ${badge ? html`<span class="hq-iconbtn-badge" aria-hidden="true">${badge === true ? '' : badge}</span>` : null}
  </button>`;
}

export function Badge({ tone = 'slate', dot, children, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-badge', `hq-tone-${tone}`, dot && 'hq-badge-dot', c)} style=${style} ...${rest}>
    ${dot && html`<i aria-hidden="true"></i>`}${children}</span>`;
}

export function Tag({ tone = 'slate', onRemove, children, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-tag', `hq-tone-${tone}`, c)} style=${style} ...${rest}>
    <span>${children}</span>
    ${onRemove && html`<button type="button" class="hq-tag-x" aria-label=${`Remove ${typeof children === 'string' ? children : 'tag'}`}
      onClick=${onRemove}><${Icon} name="x" size=${12} stroke=${2.6} /></button>`}
  </span>`;
}

export function Chip({ selected, onClick, icon, count, tone, onRemove, children, disabled, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-chip-wrap', c)} style=${style}>
    <button type="button" class=${cx('hq-chip', selected && 'is-selected', tone && `hq-tone-${tone} hq-chip-toned`, onRemove && 'has-x')}
      aria-pressed=${String(!!selected)} disabled=${disabled} onClick=${onClick} ...${rest}>
      ${selected && !tone ? html`<${Icon} name="check" size=${15} stroke=${2.6} />` : icon && html`<${Icon} name=${icon} size=${15} />`}
      <span>${children}</span>
      ${count != null && html`<span class="hq-chip-count">${count}</span>`}
    </button>
    ${onRemove && html`<button type="button" class="hq-chip-x" aria-label="Remove" onClick=${onRemove}>
      <${Icon} name="x" size=${13} stroke=${2.6} /></button>`}
  </span>`;
}

function toneFor(name = '') {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

export function Avatar({ name = '', src, tone, size = 36, presence, class: c, style, ...rest }) {
  const t = tone || toneFor(name);
  return html`<span class=${cx('hq-avatar', `hq-tone-${t}`, c)} role="img" aria-label=${name}
    style=${{ '--av': size + 'px', ...(style || {}) }} ...${rest}>
    ${src ? html`<img src=${src} alt="" />` : html`<span aria-hidden="true">${initials(name)}</span>`}
    ${presence && html`<i class=${cx('hq-presence', `is-${presence}`)} aria-hidden="true"></i>`}
  </span>`;
}

export function AvatarStack({ people = [], max = 4, size = 30, class: c, style, ...rest }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  const names = people.map((p) => p.name).join(', ');
  return html`<span class=${cx('hq-avstack', c)} style=${style} title=${names} aria-label=${names} role="group" ...${rest}>
    ${shown.map((p) => html`<${Avatar} key=${p.name} name=${p.name} src=${p.src} tone=${p.tone} presence=${p.presence} size=${size} />`)}
    ${more > 0 && html`<span class="hq-avatar hq-avstack-more" style=${{ '--av': size + 'px' }}>+${more}</span>`}
  </span>`;
}

export function Dot({ tone = 'slate', class: c, style, ...rest }) {
  return html`<i class=${cx('hq-dot', `hq-tone-${tone}`, c)} style=${style} aria-hidden="true" ...${rest}></i>`;
}

export function Skeleton({ h = 14, w = '100%', lines = 1, round, class: c, style, ...rest }) {
  const one = (i) => html`<span key=${i} class=${cx('hq-skel', round && 'is-round')}
    style=${{ height: typeof h === 'number' ? h + 'px' : h, width: lines > 1 && i === lines - 1 ? '62%' : (typeof w === 'number' ? w + 'px' : w) }}></span>`;
  return html`<span class=${cx('hq-skel-wrap', c)} style=${style} aria-hidden="true" ...${rest}>
    ${Array.from({ length: lines }, (_, i) => one(i))}</span>`;
}

export function Kbd({ children, class: c, ...rest }) {
  return html`<kbd class=${cx('hq-kbd', c)} ...${rest}>${children}</kbd>`;
}
