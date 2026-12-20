// Page scaffolding: Page (the iOS large title that slides under the glass top bar, the area's tabs, actions, toolbar),
// Section, Grid, Stack, Divider and Spacer.

import { html, useContext, useEffect, useRef, createPortal } from '/js/lib/html.js';
import { Link } from '/js/lib/router.js';
import { cx, space, ShellCtx, Icon, nextIndex } from './base.js';
import { Segmented } from './controls.js';

/**
 * The page scaffold. Inside the AppShell the actions and the back link go to the glass top bar, and the area's own
 * tabs (from the registry) show under the title. `tabs` adds the page's own tabs below those.
 */
export function Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, children, class: klass, style, ...rest }) {
  const shell = useContext(ShellCtx);
  const inShell = !!(shell && shell.inShell);
  const report = useRef('');
  const key = `${title || ''}|${back ? back.href + back.label : ''}`;
  useEffect(() => {
    if (!inShell || !shell.setPageInfo) return undefined;
    if (report.current !== key) { report.current = key; shell.setPageInfo({ title, back }); }
    return undefined;
  });
  useEffect(() => () => { if (inShell && shell.setPageInfo) shell.setPageInfo(null); }, []);

  const areaTabs = inShell && shell.area && shell.area.tabs && shell.area.tabs.length > 1 && !(shell.route && shell.route.full)
    ? shell.area.tabs : null;
  const actionsNode = actions ? html`<div class="hq-page__actions">${actions}</div>` : null;
  const portalTo = inShell && shell.actionsEl;

  return html`<div class=${cx('hq-page', wide && 'hq-page--wide', klass)} style=${style} ...${rest}>
    ${portalTo && actionsNode ? createPortal(actionsNode, portalTo) : null}
    <header class="hq-page__head">
      ${back && !inShell && html`<${Link} class="hq-page__back" href=${back.href}><${Icon} name="chevron-left" size=${20} />${back.label || 'Back'}<//>`}
      <div class="hq-page__titlerow">
        <div class="hq-page__titles">
          ${title && html`<h1 class="hq-page__title" data-page-title>${title}</h1>`}
          ${subtitle && html`<p class="hq-page__subtitle">${subtitle}</p>`}
        </div>
        ${!portalTo && actionsNode}
      </div>
      ${areaTabs && html`<${AreaTabs} area=${shell.area} current=${shell.tab && shell.tab.id} />`}
      ${tabs && tabs.length > 0 && html`<div class="hq-page__tabs"><${Segmented} options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count, icon: t.icon }))} value=${tab} onChange=${onTab} /></div>`}
      ${toolbar && html`<div class="hq-page__toolbar">${toolbar}</div>`}
    </header>
    <div class="hq-page__body">${children}</div>
  </div>`;
}

/** The area's pages as a scrollable segmented track of links (navigation, so links rather than a tab list). */
function AreaTabs({ area, current }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current && ref.current.querySelector('[aria-current="page"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  const onKey = (e) => {
    const links = [...ref.current.querySelectorAll('a')];
    const i = links.indexOf(document.activeElement);
    const n = nextIndex(e.key, i, links.length, { vertical: false });
    if (i >= 0 && n >= 0) { e.preventDefault(); links[n].focus(); }
  };
  return html`<nav class="hq-areatabs" aria-label=${`${area.label} pages`} ref=${ref} onKeyDown=${onKey}>
    ${area.tabs.map((t) => html`<${Link} key=${t.id} href=${t.path} class=${cx('hq-areatabs__item', t.id === current && 'is-current')}
      aria-current=${t.id === current ? 'page' : undefined}>${t.label}<//>`)}
  </nav>`;
}

export function Section({ title, subtitle, action, children, class: klass, ...rest }) {
  return html`<section class=${cx('hq-section', klass)} ...${rest}>
    ${(title || action) && html`<div class="hq-section__head">
      <div class="hq-section__titles">
        ${title && html`<h2 class="hq-section__title">${title}</h2>`}
        ${subtitle && html`<p class="hq-section__sub">${subtitle}</p>`}
      </div>
      ${action && html`<div class="hq-section__action">${action}</div>`}
    </div>`}
    ${children}
  </section>`;
}

/** A responsive grid. `cols` fixes the column count on wide screens; `min` is the narrowest column before it wraps. */
export function Grid({ cols, min = 240, gap = 4, children, class: klass, style, ...rest }) {
  const s = {
    gap: space(gap),
    gridTemplateColumns: cols
      ? `repeat(auto-fit, minmax(min(100%, max(${min}px, calc((100% - ${cols - 1} * ${space(gap)}) / ${cols}))), 1fr))`
      : `repeat(auto-fill, minmax(min(100%, ${min}px), 1fr))`,
    ...style,
  };
  return html`<div class=${cx('hq-grid', klass)} style=${s} ...${rest}>${children}</div>`;
}

export function Stack({ gap = 3, row, align, justify, wrap, children, class: klass, style, ...rest }) {
  const s = { gap: space(gap), flexDirection: row ? 'row' : 'column', alignItems: align, justifyContent: justify, flexWrap: wrap ? 'wrap' : undefined, ...style };
  return html`<div class=${cx('hq-stack', klass)} style=${s} ...${rest}>${children}</div>`;
}

export function Divider({ class: klass, ...rest }) {
  return html`<hr class=${cx('hq-divider', klass)} ...${rest} />`;
}

export function Spacer({ class: klass, ...rest }) {
  return html`<div class=${cx('hq-spacer', klass)} aria-hidden="true" ...${rest}></div>`;
}

