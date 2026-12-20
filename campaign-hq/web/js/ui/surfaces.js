// Surfaces: Card, Stat, Banner, Callout and EmptyState. Content sits on solid white cards on the room's wall; a card
// with a `tone` is the room's key card (filled with the tone's soft colour, its text in the tone's ink).

import { html } from '/js/lib/html.js';
import { Link } from '/js/lib/router.js';
import { delta as fmtDelta } from '/js/lib/format.js';
import { Sparkline } from '/js/lib/charts.js';
import { cx, Icon, Skeleton, toneOf, isAppHref } from './base.js';
import { IconButton } from './controls.js';

/** A clickable surface draws a stretched link or button behind its content, so inner buttons still work on their own. */
function Hit({ href, onClick, label }) {
  if (href) {
    const Comp = isAppHref(href) ? Link : 'a';
    return html`<${Comp} class="hq-hit" href=${href} aria-label=${label} onClick=${onClick}></${Comp}>`;
  }
  return html`<button type="button" class="hq-hit" aria-label=${label} onClick=${onClick}></button>`;
}

const textOf = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);

/** The small rounded square of colour behind an icon (the room's tile). */
export function Tile({ icon, tone, size = 34, class: klass, style, ...rest }) {
  const is = Math.round(size * 0.53);
  return html`<span class=${cx('hq-tile', klass)} data-tone=${toneOf(tone)} style=${{ width: size, height: size, borderRadius: Math.round(size * 0.32), ...style }} aria-hidden="true" ...${rest}>
    <${Icon} name=${icon} size=${is} />
  </span>`;
}

/**
 * A card. `tone` makes it the room's key card. Extras beyond the contract: `icon` (+ `iconTone`) puts a tile in the
 * header, so a card about another area wears that area's colour.
 */
export function Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, icon, iconTone, children, class: klass, ...rest }) {
  const clickable = !!(href || onClick);
  const t = toneOf(tone);
  return html`<section class=${cx('hq-card', t && 'hq-card--tone', glass && 'hq-card--glass', flush && 'hq-card--flush', clickable && 'is-interactive', klass)}
    data-tone=${t} ...${rest}>
    ${clickable && html`<${Hit} href=${href} onClick=${onClick} label=${textOf(title) || rest['aria-label'] || 'Open'} />`}
    ${(title || action || icon) && html`<header class="hq-card__head">
      ${icon && html`<${Tile} icon=${icon} tone=${iconTone || t} />`}
      <div class="hq-card__titles">
        ${title && html`<h3 class="hq-card__title">${title}</h3>`}
        ${subtitle && html`<p class="hq-card__sub">${subtitle}</p>`}
      </div>
      ${action ? html`<div class="hq-card__action">${action}</div>` : clickable && html`<${Icon} name="chevron-right" size=${18} class="hq-card__chev" />`}
    </header>`}
    ${children !== undefined && children !== null && children !== false && html`<div class="hq-card__body">${children}</div>`}
    ${footer && html`<footer class="hq-card__foot">${footer}</footer>`}
  </section>`;
}

/**
 * One number with its label. `delta` is a fraction (0.18 shows +18%); `goodWhen` 'up' (default) or 'down' decides the
 * colour; `trend` is a list of numbers drawn as a sparkline. Extras: `filled` makes it the room's key card (the tone's
 * soft fill) and `size="lg"` makes the number the hero of the page.
 */
export function Stat({ label, value, delta, deltaLabel, goodWhen = 'up', sub, icon, tone, trend, href, onClick, loading, filled, size, class: klass, ...rest }) {
  const t = toneOf(tone);
  const clickable = !!(href || onClick);
  const lg = size === 'lg';
  let deltaNode = null;
  if (delta !== undefined && delta !== null && Number.isFinite(delta) && !loading) {
    const flat = Math.abs(delta) < 0.0005;
    const up = delta > 0;
    const good = flat ? null : (goodWhen === 'down' ? !up : up);
    const word = flat ? 'No change' : `${up ? 'Up' : 'Down'} ${fmtDelta(Math.abs(delta)).replace('+', '')}${good === true ? ', good' : good === false ? ', not good' : ''}`;
    deltaNode = html`<span class=${cx('hq-delta', good === true && 'is-good', good === false && 'is-bad')} role="img" aria-label=${word}>
      ${!flat && html`<${Icon} name=${up ? 'trending-up' : 'trending-down'} size=${15} stroke=${2.4} />`}${flat ? 'Same' : fmtDelta(delta)}
    </span>`;
  }
  return html`<section class=${cx('hq-stat', filled && 'hq-stat--filled', lg && 'hq-stat--lg', clickable && 'is-interactive', klass)}
    data-tone=${filled ? t : undefined} aria-busy=${loading ? 'true' : undefined} ...${rest}>
    ${clickable && html`<${Hit} href=${href} onClick=${onClick} label=${textOf(label) ? `${label}${textOf(value) ? `: ${value}` : ''}` : 'Open'} />`}
    <header class="hq-stat__top">
      ${icon && html`<${Tile} icon=${icon} tone=${t} />`}
      <h3 class="hq-stat__label">${label}</h3>
      ${clickable && html`<${Icon} name="chevron-right" size=${18} class="hq-stat__chev" />`}
    </header>
    ${loading
      ? html`<${Skeleton} h=${lg ? 56 : 34} w="60%" style=${{ margin: '6px 0' }} />`
      : html`<p class="hq-stat__value">${value ?? '\u2013'}</p>`}
    <div class="hq-stat__foot">
      <div class="hq-stat__meta">
        ${loading ? html`<${Skeleton} h=${14} w=${90} />` : deltaNode}
        ${deltaLabel && !loading && html`<span class="hq-stat__dlabel">${deltaLabel}</span>`}
        ${sub && !loading && html`<span class="hq-stat__sub">${sub}</span>`}
      </div>
      ${trend && trend.length > 1 && !loading && html`<${Sparkline} values=${trend} tone=${filled ? undefined : t}
        width=${lg ? 168 : 84} height=${lg ? 52 : 30} area class="hq-stat__spark" />`}
    </div>
  </section>`;
}

const BANNER_ICON = { info: 'info', good: 'circle-check', warn: 'triangle-alert', bad: 'circle-alert' };

/** A strip across the top of a page or card: something to know now. */
export function Banner({ tone = 'info', icon, title, action, onClose, children, class: klass, ...rest }) {
  const t = toneOf(tone) || 'info';
  return html`<div class=${cx('hq-banner', klass)} data-tone=${t} role=${t === 'bad' ? 'alert' : 'status'} ...${rest}>
    <span class="hq-banner__icon"><${Icon} name=${icon || BANNER_ICON[t] || 'info'} size=${20} /></span>
    <div class="hq-banner__text">
      ${title && html`<p class="hq-banner__title">${title}</p>`}
      ${children && html`<div class="hq-banner__body">${children}</div>`}
    </div>
    ${action && html`<div class="hq-banner__action">${action}</div>`}
    ${onClose && html`<${IconButton} icon="x" label="Dismiss" size="sm" onClick=${onClose} class="hq-banner__close" />`}
  </div>`;
}

/** A soft box inside content: a tip, a rule to remember, a warning about one thing. */
export function Callout({ tone = 'info', icon, title, children, class: klass, ...rest }) {
  const t = toneOf(tone) || 'info';
  return html`<aside class=${cx('hq-callout', klass)} data-tone=${t} ...${rest}>
    <${Icon} name=${icon || BANNER_ICON[t] || 'info'} size=${18} class="hq-callout__icon" />
    <div class="hq-callout__text">
      ${title && html`<p class="hq-callout__title">${title}</p>`}
      ${children && html`<div class="hq-callout__body">${children}</div>`}
    </div>
  </aside>`;
}

/** What an empty list says: what this is and what to do next. It wears the room's tone unless given one. */
export function EmptyState({ icon = 'inbox', title, action, tone, children, class: klass, ...rest }) {
  const t = toneOf(tone);
  return html`<div class=${cx('hq-empty', klass)} data-tone=${t} ...${rest}>
    <span class="hq-empty__icon" aria-hidden="true"><${Icon} name=${icon} size=${28} /></span>
    ${title && html`<p class="hq-empty__title">${title}</p>`}
    ${children && html`<div class="hq-empty__text">${children}</div>`}
    ${action && html`<div class="hq-empty__action">${action}</div>`}
  </div>`;
}
