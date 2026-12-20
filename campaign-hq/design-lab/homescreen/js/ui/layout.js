// Page scaffolding, widgets (cards), numbers and notices.
import { html, useEffect, useRef, useState } from '/js/lib/html.js';
import { Icon, Skeleton, cx } from './base.js';
import { Segmented } from './forms.js';

/* ---------- a tiny shared store for the shell (collapsed title, page actions) ---------- */
const shell = { title: '', collapsed: false, subs: new Set() };
export function setShell(patch) {
  let changed = false;
  for (const k in patch) if (shell[k] !== patch[k]) { shell[k] = patch[k]; changed = true; }
  if (changed) shell.subs.forEach((f) => f({ ...shell }));
}
export function useShell() {
  const [s, set] = useState({ ...shell });
  useEffect(() => { shell.subs.add(set); return () => shell.subs.delete(set); }, []);
  return s;
}

/* ---------- Page ---------- */
export function Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, children, class: cls, ...rest }) {
  const head = useRef();
  useEffect(() => {
    setShell({ title, collapsed: false });
    const el = head.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const h1 = el.querySelector('.hq-page__title');
      if (!h1) return;
      const top = h1.getBoundingClientRect().bottom;
      const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 52;
      const range = h1.offsetHeight || 40;
      const p = Math.min(1, Math.max(0, (bar + range - top) / range));
      el.style.setProperty('--collapse', p.toFixed(3));
      setShell({ collapsed: p >= 0.98 });
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure); };
    measure();
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    return () => { removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll); cancelAnimationFrame(raf); };
  }, [title]);

  return html`<div class=${cx('hq-page', wide && 'is-wide', cls)} ...${rest}>
    <header class="hq-page__head" ref=${head}>
      ${back && html`<a class="hq-page__back" href=${back.href}><${Icon} name="chevron-left" size=${20} />${back.label}</a>`}
      <div class="hq-page__titlerow">
        <div class="hq-page__titles">
          <h1 class="hq-page__title">${title}</h1>
          ${subtitle && html`<p class="hq-page__subtitle">${subtitle}</p>`}
        </div>
        ${actions && html`<div class="hq-page__actions">${actions}</div>`}
      </div>
      ${tabs && html`<div class="hq-page__tabs"><${Segmented} options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count }))}
        value=${tab} onChange=${onTab} /></div>`}
      ${toolbar && html`<div class="hq-page__toolbar">${toolbar}</div>`}
    </header>
    <div class="hq-page__body">${children}</div>
  </div>`;
}

export function Section({ title, subtitle, action, children, class: cls, ...rest }) {
  return html`<section class=${cx('hq-section', cls)} ...${rest}>
    ${(title || action) && html`<div class="hq-section__head">
      <div>
        ${title && html`<h2 class="hq-section__title">${title}</h2>`}
        ${subtitle && html`<p class="hq-section__subtitle">${subtitle}</p>`}
      </div>
      ${action}
    </div>`}
    ${children}
  </section>`;
}

export function Grid({ cols, min = 240, gap, widgets, children, class: cls, style, ...rest }) {
  const st = { ...style };
  if (gap != null) st['--gap'] = typeof gap === 'number' ? gap + 'px' : gap;
  if (!widgets) st.gridTemplateColumns = cols ? `repeat(${cols}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))`;
  return html`<div class=${cx('hq-grid', widgets && 'hq-grid--widgets', cls)} style=${st} ...${rest}>${children}</div>`;
}

export function Stack({ gap = 12, row, align, justify, wrap, children, class: cls, style, ...rest }) {
  return html`<div class=${cx('hq-stack', row && 'is-row', wrap && 'is-wrap', cls)}
    style=${{ gap: typeof gap === 'number' ? gap + 'px' : gap, alignItems: align, justifyContent: justify, ...style }} ...${rest}>${children}</div>`;
}
export const Divider = ({ class: cls, ...rest }) => html`<hr class=${cx('hq-divider', cls)} ...${rest} />`;
export const Spacer = () => html`<span class="hq-spacer" aria-hidden="true"></span>`;

/* ---------- Card: the widget ---------- */
function clickable(onClick, href) {
  if (href) return { role: 'link', tabindex: 0, onClick: (e) => { onClick && onClick(e); location.href = href; },
    onKeyDown: (e) => { if (e.key === 'Enter') location.href = href; } };
  if (onClick) return { role: 'button', tabindex: 0, onClick,
    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e); } } };
  return {};
}

export function Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, size, icon, children,
  class: cls, ...rest }) {
  const hit = clickable(onClick, href);
  return html`<div class=${cx('hq-card', size && `hq-w-${size}`, tone && `hq-tone-${tone}`, glass && 'is-glass',
    flush && 'is-flush', (onClick || href) && 'is-clickable', cls)} ...${hit} ...${rest}>
    ${(title || action) && html`<div class="hq-card__head">
      <div class="hq-card__titles">
        ${title && html`<h3 class="hq-card__title">${icon && html`<span class="hq-card__icon"><${Icon} name=${icon} size=${14} stroke=${2.4} /></span>`}${title}</h3>`}
        ${subtitle && html`<p class="hq-card__subtitle">${subtitle}</p>`}
      </div>
      ${action && html`<div class="hq-card__action">${action}</div>`}
    </div>`}
    <div class="hq-card__body">${children}</div>
    ${footer && html`<div class="hq-card__foot">${footer}</div>`}
  </div>`;
}

/* ---------- Sparkline (used by Stat) ---------- */
export function Sparkline({ values = [], tone = 'sky', width = 120, height = 36, area = true, class: cls, ...rest }) {
  if (values.length < 2) return null;
  const min = Math.min(...values), max = Math.max(...values);
  const pad = 2;
  const x = (i) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (height - pad * 2);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const fill = `${line} L${x(values.length - 1).toFixed(1)} ${height} L${x(0).toFixed(1)} ${height} Z`;
  return html`<svg class=${cx('hq-spark', `hq-tone-${tone}`, cls)} viewBox=${`0 0 ${width} ${height}`} preserveAspectRatio="none"
    width="100%" height=${height} aria-hidden="true" ...${rest}>
    ${area && html`<path d=${fill} class="hq-spark__area" />`}
    <path d=${line} class="hq-spark__line" vector-effect="non-scaling-stroke" />
    <circle cx=${x(values.length - 1)} cy=${y(values[values.length - 1])} r="3" class="hq-spark__dot" />
  </svg>`;
}

/* ---------- Stat ---------- */
export function Stat({ label, value, delta, deltaLabel, goodWhen = 'up', sub, icon, tone = 'sky', trend, href, onClick,
  loading, size, class: cls, ...rest }) {
  const hit = clickable(onClick, href);
  let deltaEl = null;
  if (delta != null && !loading) {
    const up = delta >= 0;
    const good = goodWhen === 'down' ? !up : up;
    const txt = (up ? '+' : '\u2212') + Math.round(Math.abs(delta) * 100) + '%';
    deltaEl = html`<span class="hq-stat__delta">
      <span class=${cx('hq-delta', good ? 'is-good' : 'is-bad')}>
        <${Icon} name=${up ? 'trending-up' : 'trending-down'} size=${14} stroke=${2.4} />${txt}</span>
      ${deltaLabel && html`<span class="hq-stat__deltalabel">${deltaLabel}</span>`}
    </span>`;
  }
  return html`<div class=${cx('hq-card hq-stat', size && `hq-w-${size}`, `hq-tone-${tone}`, (onClick || href) && 'is-clickable', trend && 'has-trend', cls)}
    ...${hit} ...${rest}>
    <div class="hq-stat__label">
      ${icon && html`<span class="hq-card__icon"><${Icon} name=${icon} size=${14} stroke=${2.4} /></span>`}
      <span>${label}</span>
    </div>
    ${loading ? html`<${Skeleton} h=${30} w="70%" />` : html`<div class="hq-stat__value">${value}</div>`}
    ${deltaEl}
    ${sub && !loading && html`<div class="hq-stat__sub">${sub}</div>`}
    ${trend && !loading && html`<div class="hq-stat__trend"><${Sparkline} values=${trend} tone=${tone} height=${40} /></div>`}
  </div>`;
}

/* ---------- Notices ---------- */
export function Banner({ tone = 'info', icon = 'info', title, action, onClose, children, class: cls, ...rest }) {
  return html`<div class=${cx('hq-banner', `hq-tone-${tone}`, cls)} role="status" ...${rest}>
    <span class="hq-banner__icon"><${Icon} name=${icon} size=${20} /></span>
    <div class="hq-banner__text">
      ${title && html`<strong class="hq-banner__title">${title}</strong>`}
      ${children && html`<div class="hq-banner__body">${children}</div>`}
    </div>
    ${action && html`<div class="hq-banner__action">${action}</div>`}
    ${onClose && html`<button type="button" class="hq-banner__close" aria-label="Dismiss" onClick=${onClose}><${Icon} name="x" size=${16} /></button>`}
  </div>`;
}

export function Callout({ tone = 'info', icon = 'info', title, children, class: cls, ...rest }) {
  return html`<div class=${cx('hq-callout', `hq-tone-${tone}`, cls)} ...${rest}>
    <${Icon} name=${icon} size=${18} />
    <div>${title && html`<strong>${title}</strong>`}<div>${children}</div></div>
  </div>`;
}

export function EmptyState({ icon = 'inbox', title, action, children, tone = 'slate', class: cls, ...rest }) {
  return html`<div class=${cx('hq-empty', cls)} ...${rest}>
    <span class=${cx('hq-empty__tile', `hq-tone-${tone}`)}><${Icon} name=${icon} size=${28} /></span>
    <h3 class="hq-empty__title">${title}</h3>
    ${children && html`<p class="hq-empty__text">${children}</p>`}
    ${action && html`<div class="hq-empty__action">${action}</div>`}
  </div>`;
}
