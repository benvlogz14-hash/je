// Small building blocks: icons, buttons, badges, chips, avatars, loading states.
import { html } from '/js/lib/html.js';
import { ICONS } from '/js/lib/icons.js';

export const TONES = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];

export function cx(...parts) {
  return parts.flat().filter(Boolean).join(' ');
}

export function Icon({ name, size = 20, stroke = 2, class: cls, style, ...rest }) {
  const paths = ICONS[name] || ICONS['circle'];
  return html`<svg class=${cx('hq-icon', cls)} style=${style} width=${size} height=${size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width=${stroke} stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true" focusable="false" ...${rest}>${paths.map((d) => html`<path d=${d} />`)}</svg>`;
}

export function Spinner({ size = 18, class: cls, ...rest }) {
  return html`<span class=${cx('hq-spinner', cls)} style=${{ width: size + 'px', height: size + 'px' }}
    role="status" aria-label="Loading" ...${rest}></span>`;
}

export function Skeleton({ h = 14, w = '100%', lines = 1, round, class: cls, style, ...rest }) {
  const one = (i) => html`<span class=${cx('hq-skeleton', round && 'is-round')}
    style=${{ height: typeof h === 'number' ? h + 'px' : h, width: i === lines - 1 && lines > 1 ? '62%' : (typeof w === 'number' ? w + 'px' : w) }}></span>`;
  return html`<span class=${cx('hq-skeleton-group', cls)} style=${style} aria-hidden="true" ...${rest}>
    ${Array.from({ length: lines }, (_, i) => one(i))}</span>`;
}

export function Button({ variant = 'secondary', tone, size = 'md', icon, iconRight, loading, disabled, full, href,
  onClick, type = 'button', children, class: cls, ...rest }) {
  const classes = cx('hq-btn', `hq-btn--${variant}`, `hq-btn--${size}`, tone && `hq-tone-${tone}`, full && 'is-full',
    loading && 'is-loading', !children && 'is-icon-only', cls);
  const iconSize = size === 'lg' ? 20 : size === 'sm' ? 16 : 18;
  const inner = html`
    ${loading ? html`<${Spinner} size=${iconSize - 2} />` : icon && html`<${Icon} name=${icon} size=${iconSize} />`}
    ${children && html`<span class="hq-btn__label">${children}</span>`}
    ${iconRight && !loading && html`<${Icon} name=${iconRight} size=${iconSize} />`}`;
  if (href && !disabled) {
    return html`<a class=${classes} href=${href} onClick=${onClick} ...${rest}>${inner}</a>`;
  }
  return html`<button class=${classes} type=${type} disabled=${disabled || loading} aria-busy=${loading ? 'true' : undefined}
    onClick=${onClick} ...${rest}>${inner}</button>`;
}

export function IconButton({ icon, label, variant = 'ghost', size = 'md', badge, active, onClick, href, class: cls, ...rest }) {
  const classes = cx('hq-iconbtn', `hq-iconbtn--${variant}`, `hq-iconbtn--${size}`, active && 'is-active', cls);
  const s = size === 'lg' ? 22 : size === 'sm' ? 16 : 20;
  const inner = html`<${Icon} name=${icon} size=${s} />
    ${badge ? html`<span class="hq-iconbtn__badge" aria-hidden="true">${badge > 99 ? '99+' : badge}</span>` : null}`;
  const aria = badge ? `${label}, ${badge} new` : label;
  if (href) return html`<a class=${classes} href=${href} aria-label=${aria} title=${label} onClick=${onClick} ...${rest}>${inner}</a>`;
  return html`<button type="button" class=${classes} aria-label=${aria} title=${label} aria-pressed=${active === undefined ? undefined : String(!!active)}
    onClick=${onClick} ...${rest}>${inner}</button>`;
}

export function Badge({ tone, dot, children, class: cls, ...rest }) {
  if (dot) return html`<span class=${cx('hq-badge-dot', tone && `hq-tone-${tone}`, cls)} ...${rest}></span>`;
  return html`<span class=${cx('hq-badge', tone ? `hq-tone-${tone}` : 'hq-badge--alert', cls)} ...${rest}>${children}</span>`;
}

export function Tag({ tone = 'slate', onRemove, children, class: cls, ...rest }) {
  return html`<span class=${cx('hq-tag', `hq-tone-${tone}`, cls)} ...${rest}>
    <span>${children}</span>
    ${onRemove && html`<button type="button" class="hq-tag__x" aria-label=${`Remove ${children}`} onClick=${onRemove}>
      <${Icon} name="x" size=${12} stroke=${2.5} /></button>`}
  </span>`;
}

export function Chip({ selected, onClick, icon, count, tone, onRemove, children, class: cls, ...rest }) {
  return html`<span class=${cx('hq-chip', selected && 'is-selected', tone && `hq-tone-${tone}`, cls)} ...${rest}>
    <button type="button" class="hq-chip__main" aria-pressed=${String(!!selected)} onClick=${onClick}>
      ${icon && html`<${Icon} name=${icon} size=${16} />`}
      <span>${children}</span>
      ${count != null && html`<span class="hq-chip__count">${count}</span>`}
    </button>
    ${onRemove && html`<button type="button" class="hq-chip__x" aria-label=${`Remove ${children}`} onClick=${onRemove}>
      <${Icon} name="x" size=${14} /></button>`}
  </span>`;
}

export function Dot({ tone = 'slate', class: cls, ...rest }) {
  return html`<span class=${cx('hq-dot', `hq-tone-${tone}`, cls)} aria-hidden="true" ...${rest}></span>`;
}

export function Kbd({ children, class: cls, ...rest }) {
  return html`<kbd class=${cx('hq-kbd', cls)} ...${rest}>${children}</kbd>`;
}

export function initials(name = '') {
  const parts = name.replace(/[^\p{L}\s'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function toneFor(name = '') {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[n % TONES.length];
}

export function Avatar({ name = '', src, tone, size = 36, presence, class: cls, style, ...rest }) {
  const t = tone || toneFor(name);
  return html`<span class=${cx('hq-avatar', `hq-tone-${t}`, cls)}
    style=${{ width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.38) + 'px', ...style }}
    role="img" aria-label=${name + (presence ? `, ${presence}` : '')} ...${rest}>
    ${src ? html`<img src=${src} alt="" />` : html`<span aria-hidden="true">${initials(name)}</span>`}
    ${presence && html`<span class=${cx('hq-avatar__presence', `is-${presence}`)} aria-hidden="true"></span>`}
  </span>`;
}

export function AvatarStack({ people = [], max = 4, size = 28, class: cls, ...rest }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  const label = people.map((p) => p.name).join(', ');
  return html`<span class=${cx('hq-avatarstack', cls)} role="group" aria-label=${label} title=${label} ...${rest}>
    ${shown.map((p) => html`<${Avatar} name=${p.name} tone=${p.tone} src=${p.src} presence=${p.presence} size=${size} aria-hidden="true" />`)}
    ${more > 0 && html`<span class="hq-avatar hq-avatarstack__more" style=${{ width: size + 'px', height: size + 'px' }}>+${more}</span>`}
  </span>`;
}
