// The shell, the page scaffold and the surfaces content sits on.
import { html, cx, createContext, useContext, useEffect, useRef, useState } from '/js/lib/html.js';
import { Icon, IconButton, Avatar, Sparkline, Skeleton } from './core.js';
import { Segmented } from './forms.js';
import { Menu, OverlayHost } from './overlays.js';
import { delta as fmtDelta } from '/js/lib/format.js';

const MEANING = { good: 'mint', warn: 'butter', bad: 'rose', info: 'sky' };
const toneOf = (t) => MEANING[t] || t;
const ShellCtx = createContext({ chrome: null, area: null });

/*
  AppShell: the rooms. `areas` is [{ id, label, icon, tone, href }]. The current area's tone
  becomes the room: <html data-room> changes and every wall, fill and mark cross-fades.
*/
export function AppShell({ areas = [], extra = [], current, brand = {}, user, userMenu = [], chrome, tabs, onNavigate, children, class: c }) {
  const all = [...areas, ...extra];
  const here = all.find((a) => a.id === current) || areas[0] || {};
  useEffect(() => {
    if (here.tone) document.documentElement.dataset.room = here.tone;
  }, [here.tone]);

  const tabIds = tabs || areas.slice(0, 4).map((a) => a.id);
  const tabAreas = tabIds.map((id) => all.find((a) => a.id === id)).filter(Boolean);
  const moreAreas = all.filter((a) => !tabIds.includes(a.id));
  const moreActive = moreAreas.some((a) => a.id === current);
  const go = (a) => (e) => { if (onNavigate) { e.preventDefault(); onNavigate(a.id); } };

  const navItem = (a) => html`<li key=${a.id}>
    <a class=${cx('hq-nav__item', a.id === current && 'is-current')} href=${a.href || '#/' + a.id} data-tone=${a.tone}
      aria-current=${a.id === current ? 'page' : undefined} onClick=${go(a)} title=${a.label}>
      <span class="hq-nav__tile"><${Icon} name=${a.icon} size=${18} stroke=${2.1} /></span>
      <span class="hq-nav__label">${a.label}</span>
      ${a.count ? html`<span class="hq-nav__count">${a.count}</span>` : null}
    </a></li>`;

  return html`<${ShellCtx.Provider} value=${{ chrome, area: here }}>
    <div class=${cx('hq-shell', c)}>
      <a class="hq-skip" href="#hq-main">Skip to content</a>
      <nav class="hq-nav" aria-label="Main">
        <div class="hq-nav__brand">
          <span class="hq-nav__mark" aria-hidden="true">${brand.mark || 'JD'}</span>
          <span class="hq-nav__brandtext"><strong>${brand.name}</strong>${brand.sub ? html`<span>${brand.sub}</span>` : null}</span>
        </div>
        <ul class="hq-nav__list">${areas.map(navItem)}</ul>
        <div class="hq-nav__bottom">
          ${extra.length ? html`<ul class="hq-nav__list hq-nav__list--extra">${extra.map(navItem)}</ul>` : null}
          ${user ? html`<${Menu} align="start" class="hq-nav__usermenu" items=${userMenu}
            trigger=${html`<button type="button" class="hq-nav__user" aria-label=${'Account: ' + user.name}>
              <${Avatar} name=${user.name} size=${34} presence="online" />
              <span class="hq-nav__usertext"><strong>${user.name}</strong><span>${user.role}</span></span>
              <${Icon} name="ellipsis" size=${18} class="hq-nav__userdots" />
            </button>`} />` : null}
        </div>
      </nav>

      <main id="hq-main" class="hq-main" tabindex="-1">${children}</main>

      <nav class="hq-tabbar" aria-label="Main">
        ${tabAreas.map((a) => html`<a key=${a.id} href=${a.href || '#/' + a.id} data-tone=${a.tone} onClick=${go(a)}
          class=${cx('hq-tabbar__item', a.id === current && 'is-current')} aria-current=${a.id === current ? 'page' : undefined}>
          <span class="hq-tabbar__icon"><${Icon} name=${a.icon} size=${22} stroke=${2} /></span>
          <span class="hq-tabbar__label">${a.short || a.label}</span>
        </a>`)}
        ${moreAreas.length ? html`<${Menu} align="end" class="hq-tabbar__more"
          items=${moreAreas.map((a) => ({ label: a.label, icon: a.icon, checked: a.id === current, onClick: () => (onNavigate ? onNavigate(a.id) : (location.hash = (a.href || '#/' + a.id).replace(/^#/, ''))) }))}
          trigger=${html`<button type="button" class=${cx('hq-tabbar__item', moreActive && 'is-current')} data-tone=${moreActive ? here.tone : undefined}>
            <span class="hq-tabbar__icon"><${Icon} name="ellipsis" size=${22} /></span><span class="hq-tabbar__label">More</span></button>`} />` : null}
      </nav>
      <${OverlayHost} />
    </div>
  </${ShellCtx.Provider}>`;
}

/*
  Page: the large title collapses into the floating glass bar as you scroll. The bar is
  clear at the top and turns to glass once content starts passing beneath it.
*/
export function Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, children, class: c, style, ...rest }) {
  const { chrome } = useContext(ShellCtx);
  const bar = useRef(null);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const y = window.scrollY;
      const el = bar.current;
      if (!el) return;
      el.style.setProperty('--glass-p', Math.min(1, Math.max(0, (y - 4) / 36)).toFixed(3));
      el.style.setProperty('--title-p', Math.min(1, Math.max(0, (y - 34) / 30)).toFixed(3));
      el.classList.toggle('is-scrolled', y > 4);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, []);
  return html`<div class=${cx('hq-page', wide && 'hq-page--wide', c)} style=${style} ...${rest}>
    <header ref=${bar} class="hq-topbar">
      <span class="hq-topbar__glass" aria-hidden="true"></span>
      <div class="hq-topbar__lead">
        ${back ? html`<a class="hq-topbar__back" href=${back.href}><${Icon} name="chevron-left" size=${20} stroke=${2.4} /><span>${back.label}</span></a>` : null}
      </div>
      <div class="hq-topbar__title" aria-hidden="true">${title}</div>
      <div class="hq-topbar__actions">${actions}${chrome}</div>
    </header>
    <div class="hq-page__head">
      <h1 class="hq-page__title">${title}</h1>
      ${subtitle ? html`<p class="hq-page__subtitle">${subtitle}</p>` : null}
    </div>
    ${tabs ? html`<div class="hq-page__tabs"><${Segmented} label=${title + ' sections'} options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count }))} value=${tab} onChange=${onTab} /></div>` : null}
    ${toolbar ? html`<div class="hq-page__toolbar">${toolbar}</div>` : null}
    <div class="hq-page__body">${children}</div>
  </div>`;
}

export function Section({ title, subtitle, action, children, class: c, style, ...rest }) {
  return html`<section class=${cx('hq-section', c)} style=${style} ...${rest}>
    ${title || action ? html`<header class="hq-section__head">
      <div><h2 class="hq-section__title">${title}</h2>${subtitle ? html`<p class="hq-section__sub">${subtitle}</p>` : null}</div>
      ${action ? html`<div class="hq-section__action">${action}</div>` : null}
    </header>` : null}
    ${children}
  </section>`;
}

// Grid: `min` is the narrowest a column may get; `cols` caps how many sit side by side.
export function Grid({ cols, min = 240, gap = 4, children, class: c, style, ...rest }) {
  const g = typeof gap === 'number' ? `var(--s-${gap})` : gap;
  const tpl = cols
    ? `repeat(auto-fill, minmax(max(min(${min}px, 100%), calc((100% - ${cols - 1} * ${g}) / ${cols})), 1fr))`
    : `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))`;
  return html`<div class=${cx('hq-grid', c)} style=${{ gridTemplateColumns: tpl, gap: g, ...style }} ...${rest}>${children}</div>`;
}

export function Stack({ gap = 3, row, align, justify, wrap, children, class: c, style, ...rest }) {
  return html`<div class=${cx('hq-stack', c)} style=${{
    display: 'flex', flexDirection: row ? 'row' : 'column', gap: typeof gap === 'number' ? `var(--s-${gap})` : gap,
    alignItems: align, justifyContent: justify, flexWrap: wrap ? 'wrap' : undefined, minWidth: 0, ...style,
  }} ...${rest}>${children}</div>`;
}
export const Divider = ({ class: c }) => html`<hr class=${cx('hq-divider', c)} />`;
export const Spacer = () => html`<span class="hq-spacer" aria-hidden="true"></span>`;

/*
  Card: white on the room's wall. With `tone` it is the room's key card: filled with the
  tone's soft colour, its text in the tone's ink. `icon` + `iconTone` put a small room tile
  in the header, so a card that lives in another room wears that room's colour.
*/
export function Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, icon, iconTone, children, class: c, style, ...rest }) {
  const cls = cx('hq-card', tone && 'hq-card--tone', glass && 'hq-card--glass', flush && 'hq-card--flush', (onClick || href) && 'is-interactive', c);
  const head = title || action ? html`<header class="hq-card__head">
      ${icon ? html`<span class="hq-tile" data-tone=${iconTone || tone}><${Icon} name=${icon} size=${18} /></span>` : null}
      <div class="hq-card__titles">
        ${title ? html`<h3 class="hq-card__title">${title}</h3>` : null}
        ${subtitle ? html`<p class="hq-card__sub">${subtitle}</p>` : null}
      </div>
      ${action ? html`<div class="hq-card__action">${action}</div>` : null}
    </header>` : null;
  const body = html`${head}<div class="hq-card__body">${children}</div>${footer ? html`<footer class="hq-card__foot">${footer}</footer>` : null}`;
  if (href) return html`<a class=${cls} data-tone=${toneOf(tone)} style=${style} href=${href} onClick=${onClick} ...${rest}>${body}</a>`;
  if (onClick) {
    return html`<div class=${cls} data-tone=${toneOf(tone)} style=${style} role="button" tabindex="0" onClick=${onClick}
      onKeyDown=${(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick(e))} ...${rest}>${body}</div>`;
  }
  return html`<div class=${cls} data-tone=${toneOf(tone)} style=${style} ...${rest}>${body}</div>`;
}

/*
  Stat: one number. `delta` is a fraction; `goodWhen` says which way is good.
  `tone` colours its tile and sparkline. Extras: `filled` makes it the room's key card,
  `size="lg"` makes the number the hero of the page.
*/
export function Stat({ label, value, delta, deltaLabel, goodWhen = 'up', sub, icon, tone, trend, href, onClick, loading, filled, size, class: c, style, ...rest }) {
  const good = delta == null ? null : delta === 0 ? null : (delta > 0) === (goodWhen === 'up');
  const cls = cx('hq-stat', filled && 'hq-stat--filled', size === 'lg' && 'hq-stat--lg', (href || onClick) && 'is-interactive', c);
  const inner = html`
    <div class="hq-stat__top">
      ${icon ? html`<span class="hq-tile" data-tone=${tone}><${Icon} name=${icon} size=${18} /></span>` : null}
      <span class="hq-stat__label">${label}</span>
      ${href || onClick ? html`<${Icon} name="chevron-right" size=${18} class="hq-stat__chev" />` : null}
    </div>
    ${loading ? html`<${Skeleton} h=${size === 'lg' ? 52 : 34} w="60%" style=${{ margin: '6px 0' }} />` : html`<div class="hq-stat__value hq-num">${value}</div>`}
    <div class="hq-stat__foot">
      <div class="hq-stat__meta">
        ${delta != null && !loading ? html`<span class=${cx('hq-delta', good === true && 'is-good', good === false && 'is-bad')}>
          <${Icon} name=${delta >= 0 ? 'trending-up' : 'trending-down'} size=${15} stroke=${2.4} />${fmtDelta(delta)}</span>` : null}
        ${deltaLabel ? html`<span class="hq-stat__dlabel">${deltaLabel}</span>` : null}
        ${sub ? html`<span class="hq-stat__sub">${sub}</span>` : null}
      </div>
      ${trend && !loading ? html`<${Sparkline} values=${trend} tone=${tone} width=${size === 'lg' ? 168 : 84} height=${size === 'lg' ? 52 : 30} class="hq-stat__spark" />` : null}
    </div>`;
  const dt = filled ? tone : undefined;
  if (href) return html`<a class=${cls} data-tone=${dt} style=${style} href=${href} onClick=${onClick} ...${rest}>${inner}</a>`;
  if (onClick) return html`<button type="button" class=${cls} data-tone=${dt} style=${style} onClick=${onClick} ...${rest}>${inner}</button>`;
  return html`<div class=${cls} data-tone=${dt} style=${style} ...${rest}>${inner}</div>`;
}

export function Banner({ tone = 'info', icon, title, action, onClose, children, class: c, style }) {
  const t = toneOf(tone);
  const ic = icon || { good: 'circle-check', warn: 'triangle-alert', bad: 'circle-alert', info: 'info' }[tone] || 'info';
  return html`<div class=${cx('hq-banner', c)} data-tone=${t} style=${style} role=${tone === 'bad' ? 'alert' : 'status'}>
    <span class="hq-banner__icon"><${Icon} name=${ic} size=${20} /></span>
    <div class="hq-banner__text">${title ? html`<strong>${title}</strong>` : null}${children ? html`<span>${children}</span>` : null}</div>
    ${action ? html`<div class="hq-banner__action">${action}</div>` : null}
    ${onClose ? html`<${IconButton} icon="x" label="Dismiss" size="sm" onClick=${onClose} />` : null}
  </div>`;
}

export function Callout({ tone = 'info', icon = 'info', title, children, class: c }) {
  return html`<div class=${cx('hq-callout', c)} data-tone=${toneOf(tone)}>
    <${Icon} name=${icon} size=${18} />
    <div>${title ? html`<strong>${title}</strong>` : null}${children}</div>
  </div>`;
}

export function EmptyState({ icon = 'inbox', title, action, children, class: c }) {
  return html`<div class=${cx('hq-empty', c)}>
    <span class="hq-empty__icon"><${Icon} name=${icon} size=${28} /></span>
    <h3 class="hq-empty__title">${title}</h3>
    ${children ? html`<p class="hq-empty__text">${children}</p>` : null}
    ${action ? html`<div class="hq-empty__action">${action}</div>` : null}
  </div>`;
}
