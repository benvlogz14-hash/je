// Small building blocks: icons, buttons, badges, avatars, sparklines.
import { html, cx, useMemo } from '/js/lib/html.js';
import { iconPath } from '/js/lib/icons.js';
import { initials } from '/js/lib/format.js';

export const TONES = ['sky', 'mint', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];

export function Icon({ name, size = 20, stroke = 2, class: c, style, ...rest }) {
  const d = iconPath(name);
  return html`<svg class=${cx('hq-icon', c)} style=${style} width=${size} height=${size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width=${stroke} stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true" focusable="false" ...${rest}>${d ? html`<path d=${d} />` : null}</svg>`;
}

export function Spinner({ size = 18, class: c, style }) {
  return html`<span class=${cx('hq-spinner', c)} style=${{ width: size + 'px', height: size + 'px', ...style }} role="status" aria-label="Loading"></span>`;
}

export function Skeleton({ h = 14, w = '100%', lines, round, class: c, style }) {
  if (lines) {
    return html`<div class=${cx('hq-skel-lines', c)} style=${style} aria-hidden="true">
      ${Array.from({ length: lines }, (_, i) => html`<span class="hq-skel" style=${{ height: h + 'px', width: i === lines - 1 ? '62%' : '100%' }}></span>`)}
    </div>`;
  }
  return html`<span class=${cx('hq-skel', round && 'hq-skel--round', c)} aria-hidden="true"
    style=${{ height: typeof h === 'number' ? h + 'px' : h, width: typeof w === 'number' ? w + 'px' : w, ...style }}></span>`;
}

export function Dot({ tone, class: c, style }) {
  return html`<span class=${cx('hq-dot', c)} data-tone=${tone} style=${style}></span>`;
}

export function Kbd({ children, class: c }) {
  return html`<kbd class=${cx('hq-kbd', c)}>${children}</kbd>`;
}

export function Badge({ tone, dot, children, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-badge', dot && 'hq-badge--dot', c)} data-tone=${tone} style=${style} ...${rest}>
    ${dot ? html`<span class="hq-badge__dot"></span>` : null}${children}</span>`;
}

export function Tag({ tone, onRemove, children, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-tag', c)} data-tone=${tone} style=${style} ...${rest}>
    <span>${children}</span>
    ${onRemove ? html`<button type="button" class="hq-tag__x" aria-label=${'Remove ' + (typeof children === 'string' ? children : 'tag')} onClick=${onRemove}><${Icon} name="x" size=${12} stroke=${2.5} /></button>` : null}
  </span>`;
}

export function Chip({ selected, onClick, icon, count, tone, onRemove, disabled, children, class: c, style, ...rest }) {
  return html`<span class=${cx('hq-chip', selected && 'is-selected', disabled && 'is-disabled', c)} data-tone=${tone} style=${style}>
    <button type="button" class="hq-chip__btn" aria-pressed=${onClick ? !!selected : undefined} disabled=${disabled} onClick=${onClick} ...${rest}>
      ${icon ? html`<${Icon} name=${icon} size=${16} />` : null}
      <span>${children}</span>
      ${count != null ? html`<span class="hq-chip__count">${count}</span>` : null}
    </button>
    ${onRemove ? html`<button type="button" class="hq-chip__x" aria-label="Remove" onClick=${onRemove}><${Icon} name="x" size=${14} stroke=${2.4} /></button>` : null}
  </span>`;
}

function toneFor(name = '') {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

export function Avatar({ name = '', src, tone, size = 36, presence, class: c, style, ...rest }) {
  const t = tone || toneFor(name);
  return html`<span class=${cx('hq-avatar', c)} data-tone=${t} role="img" aria-label=${name}
    style=${{ width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.38) + 'px', ...style }} ...${rest}>
    ${src ? html`<img src=${src} alt="" />` : html`<span aria-hidden="true">${initials(name)}</span>`}
    ${presence ? html`<span class=${'hq-avatar__presence is-' + presence} title=${presence === 'online' ? 'Online' : 'Away'}></span>` : null}
  </span>`;
}

export function AvatarStack({ people = [], max = 4, size = 30, class: c, style }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  const label = people.map((p) => p.name).join(', ');
  return html`<span class=${cx('hq-avstack', c)} style=${style} role="group" aria-label=${label}>
    ${shown.map((p) => html`<${Avatar} key=${p.name} name=${p.name} src=${p.src} tone=${p.tone} presence=${p.presence} size=${size} />`)}
    ${more > 0 ? html`<span class="hq-avatar hq-avatar--more" style=${{ width: size + 'px', height: size + 'px' }}>+${more}</span>` : null}
  </span>`;
}

export function Button({ variant = 'secondary', tone, size = 'md', icon, iconRight, loading, disabled, full, href, onClick, type = 'button', children, class: c, style, ...rest }) {
  const cls = cx('hq-btn', 'hq-btn--' + variant, 'hq-btn--' + size, full && 'hq-btn--full', loading && 'is-loading', !children && 'hq-btn--icon-only', c);
  const isz = size === 'lg' ? 20 : size === 'sm' ? 16 : 18;
  const inner = html`
    ${loading ? html`<${Spinner} size=${isz - 2} />` : icon ? html`<${Icon} name=${icon} size=${isz} />` : null}
    ${children ? html`<span class="hq-btn__label">${children}</span>` : null}
    ${iconRight && !loading ? html`<${Icon} name=${iconRight} size=${isz} />` : null}`;
  if (href && !disabled) {
    return html`<a class=${cls} data-tone=${tone} style=${style} href=${href} onClick=${onClick} ...${rest}>${inner}</a>`;
  }
  return html`<button class=${cls} data-tone=${tone} style=${style} type=${type} disabled=${disabled || loading}
    aria-busy=${loading ? 'true' : undefined} onClick=${onClick} ...${rest}>${inner}</button>`;
}

export function IconButton({ icon, label, variant = 'ghost', size = 'md', badge, active, onClick, href, tone, class: c, style, ...rest }) {
  const cls = cx('hq-iconbtn', 'hq-iconbtn--' + variant, 'hq-iconbtn--' + size, active && 'is-active', c);
  const isz = size === 'lg' ? 22 : size === 'sm' ? 16 : 20;
  const inner = html`<${Icon} name=${icon} size=${isz} />
    ${badge ? html`<span class="hq-iconbtn__badge">${badge === true ? '' : badge}</span>` : null}`;
  if (href) return html`<a class=${cls} data-tone=${tone} style=${style} href=${href} aria-label=${label} title=${label} onClick=${onClick} ...${rest}>${inner}</a>`;
  return html`<button type="button" class=${cls} data-tone=${tone} style=${style} aria-label=${label} title=${label}
    aria-pressed=${active != null ? !!active : undefined} onClick=${onClick} ...${rest}>${inner}</button>`;
}

// A small line drawn from numbers. Flat fill under it, never a gradient.
export function Sparkline({ values = [], tone, width = 120, height = 36, area = true, class: c, style }) {
  const d = useMemo(() => {
    if (values.length < 2) return null;
    const min = Math.min(...values), max = Math.max(...values);
    const span = max - min || 1;
    const pts = values.map((v, i) => [(i / (values.length - 1)) * width, height - 3 - ((v - min) / span) * (height - 6)]);
    const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    return { line, fill: line + `L${width} ${height}L0 ${height}Z`, last: pts[pts.length - 1] };
  }, [values.join(','), width, height]);
  if (!d) return null;
  return html`<svg class=${cx('hq-spark', c)} data-tone=${tone} style=${style} width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} aria-hidden="true">
    ${area ? html`<path class="hq-spark__fill" d=${d.fill} />` : null}
    <path class="hq-spark__line" d=${d.line} />
    <circle class="hq-spark__end" cx=${d.last[0]} cy=${d.last[1]} r="3" />
  </svg>`;
}
