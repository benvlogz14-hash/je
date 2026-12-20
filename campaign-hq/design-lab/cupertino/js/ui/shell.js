// AppShell (floating glass sidebar, glass top bar, phone tab bar) and Page (large title that collapses).
import { html, useState, useEffect, useRef, useContext, createContext } from '/js/lib/html.js';
import { Icon, IconTile, Avatar, IconButton, cx, go } from './base.js';
import { Segmented, Menu } from './controls.js';
import { Sheet } from './overlays.js';
import { List, ListRow } from './surfaces.js';

const ShellCtx = createContext(null);

export function useMedia(query) {
  const [m, setM] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return m;
}
export const usePhone = () => useMedia('(max-width: 639px)');

/** Ties the top bar's glass and small title to how far the large title has scrolled under it. */
function useCollapse(barRef) {
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const y = window.scrollY;
      const t = Math.max(0, Math.min(1, (y - 6) / 46));
      const el = barRef.current;
      if (!el) return;
      el.style.setProperty('--collapse', t.toFixed(3));
      el.toggleAttribute('data-scrolled', t > 0.02);
      el.toggleAttribute('data-titled', t > 0.6);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('hq-route', update);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('hq-route', update); cancelAnimationFrame(raf); };
  }, []);
}

function NavItem({ area, current, compact }) {
  const on = area.id === current;
  return html`<a href=${'#/' + area.id} class=${cx('hq-nav-item', on && 'is-current')} aria-current=${on ? 'page' : undefined}
    title=${compact ? area.label : undefined}>
    <${IconTile} icon=${area.icon} tone=${area.tone || 'slate'} size=${30} />
    <span class="hq-nav-label">${area.label}</span>
    ${area.count ? html`<span class="hq-nav-count" aria-label=${`${area.count} new`}>${area.count}</span>` : null}
  </a>`;
}

export function AppShell({
  areas = [], extra = [], current, brand = {}, user, userMenu = [], phoneTabs, topRight, children, class: c, style, ...rest
}) {
  const bar = useRef(null);
  const [top, setTop] = useState({ title: '', actions: null });
  const [more, setMore] = useState(false);
  const phone = usePhone();
  useCollapse(bar);
  useEffect(() => { setMore(false); }, [current]);

  const tabs = phoneTabs || areas.slice(0, 4).map((a) => ({ id: a.id, label: a.label, icon: a.icon }));
  const tabIds = new Set(tabs.map((t) => t.id));
  const moreAreas = [...areas, ...extra].filter((a) => !tabIds.has(a.id));
  const moreOn = !tabIds.has(current);

  return html`<${ShellCtx.Provider} value=${{ setTop }}>
    <div class=${cx('hq-shell', c)} style=${style} ...${rest}>
      <a class="hq-skip" href="#hq-main" onClick=${(e) => { e.preventDefault(); document.getElementById('hq-main')?.focus(); }}>Skip to content</a>
      <nav class="hq-nav hq-glass" aria-label="Main">
        <div class="hq-nav-brand">
          <span class="hq-nav-logo" aria-hidden="true"><${Icon} name=${brand.icon || 'landmark'} size=${18} stroke=${2.2} /></span>
          <span class="hq-nav-brand-text"><strong>${brand.name}</strong>${brand.sub && html`<span>${brand.sub}</span>`}</span>
        </div>
        <div class="hq-nav-list">${areas.map((a) => html`<${NavItem} key=${a.id} area=${a} current=${current} />`)}</div>
        ${extra.length > 0 && html`<div class="hq-nav-list hq-nav-extra">${extra.map((a) => html`<${NavItem} key=${a.id} area=${a} current=${current} />`)}</div>`}
        <div class="hq-nav-spacer"></div>
        ${user && html`<${Menu} align="start" label="Your account" width=${260} items=${userMenu}
          trigger=${html`<button type="button" class="hq-nav-user" aria-label=${`${user.name}, account menu`}>
            <${Avatar} name=${user.name} size=${34} presence="online" />
            <span class="hq-nav-user-text"><strong>${user.name}</strong><span>${user.role}</span></span>
            <${Icon} name="chevrons-up-down" size=${16} class="hq-nav-user-chev" />
          </button>`} />`}
      </nav>

      <div class="hq-main">
        <div class="hq-topbar" ref=${bar}>
          <div class="hq-topbar-glass hq-glass" aria-hidden="true"></div>
          <div class="hq-topbar-row">
            <div class="hq-topbar-left">
              ${phone && html`<span class="hq-topbar-logo" aria-hidden="true"><${Icon} name=${brand.icon || 'landmark'} size=${16} stroke=${2.2} /></span>`}
            </div>
            <div class="hq-topbar-title" aria-hidden="true">${top.title}</div>
            <div class="hq-topbar-right">${top.actions}${topRight}</div>
          </div>
        </div>
        <main id="hq-main" class="hq-content" tabindex="-1">${children}</main>
      </div>

      <nav class="hq-tabbar hq-glass" aria-label="Main">
        ${tabs.map((t) => html`<a key=${t.id} href=${'#/' + t.id} class=${cx('hq-tab', t.id === current && 'is-current')} aria-current=${t.id === current ? 'page' : undefined}>
          <${Icon} name=${t.icon} size=${23} stroke=${t.id === current ? 2.3 : 1.9} /><span>${t.label}</span></a>`)}
        <button type="button" class=${cx('hq-tab', moreOn && 'is-current')} onClick=${() => setMore(true)} aria-haspopup="dialog">
          <${Icon} name="ellipsis" size=${23} /><span>More</span></button>
      </nav>

      <${Sheet} open=${more} onClose=${() => setMore(false)} title="More" size="sm">
        <${List}>
          ${moreAreas.map((a) => html`<${ListRow} key=${a.id} icon=${a.icon} tone=${a.tone} title=${a.label} chevron selected=${a.id === current}
            onClick=${() => { setMore(false); go('#/' + a.id); }} />`)}
        </${List}>
        ${userMenu.length > 0 && html`<${List}>
          ${userMenu.filter((i) => i !== 'divider').map((i) => html`<${ListRow} key=${i.label} icon=${i.icon || 'settings'} tone=${i.danger ? 'rose' : 'slate'}
            title=${i.label} subtitle=${i.hint} trailing=${i.checked !== undefined ? html`<span class="hq-row-check">${i.checked ? 'On' : 'Off'}</span>` : null}
            onClick=${() => { i.onClick && i.onClick(); if (i.checked === undefined) setMore(false); }} />`)}
        </${List}>`}
      </${Sheet}>
    </div>
  </${ShellCtx.Provider}>`;
}

export function Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, fill, children, class: c, style, ...rest }) {
  const shell = useContext(ShellCtx);
  useEffect(() => {
    if (shell) shell.setTop({ title, actions });
  });
  useEffect(() => () => shell && shell.setTop({ title: '', actions: null }), []);
  return html`<div class=${cx('hq-page', wide && 'is-wide', fill && 'is-fill', c)} style=${style} ...${rest}>
    <header class="hq-page-head">
      ${back && html`<a class="hq-page-back" href=${back.href.startsWith('#') ? back.href : '#' + back.href}><${Icon} name="chevron-left" size=${20} stroke=${2.4} />${back.label}</a>`}
      <div class="hq-page-titlerow">
        <div class="hq-page-titles">
          <h1 class="hq-page-title">${title}</h1>
          ${subtitle && html`<p class="hq-page-sub">${subtitle}</p>`}
        </div>
        ${!shell && actions && html`<div class="hq-page-actions">${actions}</div>`}
      </div>
      ${tabs && html`<${Segmented} class="hq-page-tabs" options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count }))} value=${tab} onChange=${onTab} />`}
      ${toolbar && html`<div class="hq-page-toolbar">${toolbar}</div>`}
    </header>
    <div class="hq-page-body">${children}</div>
  </div>`;
}

export { IconButton };
