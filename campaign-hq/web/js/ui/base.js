// Small shared pieces of the kit: class joining, tones, the shell context, Icon, Kbd, Dot, Spinner, Skeleton,
// a body portal, media-query hooks and a few keyboard helpers. Everything else in /js/ui builds on these.

import { html, createContext, createPortal, useState, useEffect, useRef, useLayoutEffect, options } from '/js/lib/html.js';

// Preact 11 no longer adds "px" to numbers in style objects ({ width: 36 } did nothing). The kit puts Preact 10's rule
// back for every element in the app, so style={{ width: 36, marginTop: 12 }} means pixels again. Numbers for unitless
// properties (opacity, z-index, flex, line-height, font-weight, grid lines, ...) and custom properties stay as they are.
const UNITLESS = /acit|ex(?:s|g|n|p|$)|rph|grid|ows|mnc|ntw|ine[ch]|zoo|^ord|itera|^fontWeight$|^scale$/i;
if (!options.__hqPx) {
  options.__hqPx = true;
  const prev = options.vnode;
  options.vnode = (v) => {
    const st = v.props && v.props.style;
    if (st && typeof st === 'object' && typeof v.type === 'string') {
      let copy = null;
      for (const k in st) {
        const val = st[k];
        if (typeof val === 'number' && val !== 0 && k[0] !== '-' && !UNITLESS.test(k)) { (copy || (copy = { ...st }))[k] = `${val}px`; }
      }
      if (copy) v.props.style = copy;
    }
    if (prev) prev(v);
  };
}
import { iconData } from '/js/lib/icons.js';

export const TONES = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];
export const TONE_LABELS = {
  mint: 'Mint', sky: 'Sky', peach: 'Peach', lavender: 'Lavender', butter: 'Butter', rose: 'Rose', sage: 'Sage', sand: 'Sand', slate: 'Slate',
};
const MEANINGS = ['good', 'warn', 'bad', 'info', 'accent'];

/** Join class names, skipping empty ones. */
export function cx(...parts) {
  const out = [];
  for (const p of parts) {
    if (!p) continue;
    if (typeof p === 'string') out.push(p);
    else if (typeof p === 'object') for (const k in p) if (p[k]) out.push(k);
  }
  return out.join(' ');
}

/** A tone name the kit knows (one of TONES or good / warn / bad / info / accent), or undefined. */
export function toneOf(t) {
  return TONES.includes(t) || MEANINGS.includes(t) ? t : undefined;
}

/** A stable tone for a name (used for avatars without one). */
export function toneFor(name) {
  let h = 0;
  for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

/** The CSS colour of a tone's solid mark ('series-3' and plain CSS colours pass through). */
export function toneColor(t, fallback = 'var(--accent)') {
  if (!t) return fallback;
  if (TONES.includes(t)) return `var(--${t}-solid)`;
  if (t === 'good' || t === 'warn' || t === 'bad' || t === 'info' || t === 'accent') return `var(--${t})`;
  if (/^series-\d$/.test(t)) return `var(--${t})`;
  if (t === 'other') return 'var(--series-other)';
  return t;
}

/** Space: 1-10 map to --s-1..--s-10, other numbers are pixels, strings pass through. */
export function space(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'number') return v >= 1 && v <= 10 && Number.isInteger(v) ? `var(--s-${v})` : `${v}px`;
  return v;
}

/** The shell shares the current area, tab and slots with pages through this context. Outside the shell it is null. */
export const ShellCtx = createContext(null);

/** A line icon from Lucide. Decorative unless `label` is given. */
export function Icon({ name, size = 20, stroke = 2, label, class: klass, style, ...rest }) {
  const data = iconData(name);
  if (!data) {
    if (typeof console !== 'undefined') console.warn(`There is no icon called "${name}".`);
    return html`<span class=${cx('hq-icon', klass)} style=${{ width: size, height: size, ...style }} aria-hidden="true" ...${rest}></span>`;
  }
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true', focusable: 'false' };
  return html`<svg class=${cx('hq-icon', klass)} style=${style} width=${size} height=${size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width=${stroke} stroke-linecap="round" stroke-linejoin="round" ...${a11y} ...${rest}>
    ${data.map(([tag, attrs], i) => html`<${tag} key=${i} ...${attrs} />`)}
  </svg>`;
}

/** A keyboard key, as in "Press <Kbd>/</Kbd> to search". */
export function Kbd({ children, class: klass, ...rest }) {
  return html`<kbd class=${cx('hq-kbd', klass)} ...${rest}>${children}</kbd>`;
}

/** A small round dot in a tone. */
export function Dot({ tone = 'accent', label, class: klass, style, ...rest }) {
  return html`<span class=${cx('hq-dot', klass)} style=${{ background: toneColor(tone), ...style }}
    role=${label ? 'img' : undefined} aria-label=${label} aria-hidden=${label ? undefined : 'true'} ...${rest}></span>`;
}

/** A small spinner for buttons and inline waits (pages use Skeleton instead). */
export function Spinner({ size = 20, label = 'Loading', class: klass, style, ...rest }) {
  return html`<span class=${cx('hq-spinner', klass)} role="status" aria-label=${label}
    style=${{ width: size, height: size, ...style }} ...${rest}></span>`;
}

/** A placeholder shape while something loads. `lines` draws a paragraph; `round` a circle of size h. */
export function Skeleton({ h = 16, w = '100%', lines, round, class: klass, style, ...rest }) {
  if (lines) {
    return html`<div class=${cx('hq-skel-lines', klass)} style=${style} aria-hidden="true" ...${rest}>
      ${Array.from({ length: lines }, (_, i) => html`<span key=${i} class="hq-skel" style=${{ height: h, width: i === lines - 1 && lines > 1 ? '62%' : '100%' }}></span>`)}
    </div>`;
  }
  return html`<span class=${cx('hq-skel', round && 'hq-skel--round', klass)} aria-hidden="true"
    style=${{ height: h, width: round ? h : w, ...style }} ...${rest}></span>`;
}

/** Text only screen readers hear. */
export function VisuallyHidden({ children, ...rest }) {
  return html`<span class="hq-sr" ...${rest}>${children}</span>`;
}

/** Render children into document.body (sheets, menus, toasts), so their glass blurs the page and not a bar. */
export function Portal({ children }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}

/** true while the media query matches. */
export function useMedia(query) {
  const get = () => typeof matchMedia === 'function' && matchMedia(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener ? m.addEventListener('change', f) : m.addListener(f);
    return () => (m.removeEventListener ? m.removeEventListener('change', f) : m.removeListener(f));
  }, [query]);
  return on;
}

/** Phone widths (under 640 px). */
export function usePhone() { return useMedia('(max-width: 639px)'); }

/** Keep an element mounted for `ms` after `open` turns false, so it can animate out. Gives [mounted, shown]. */
export function usePresence(open, ms = 320) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    let t; let raf;
    if (open) {
      setMounted(true);
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => setShown(true)); });
    } else {
      setShown(false);
      const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      t = setTimeout(() => setMounted(false), reduce ? 0 : ms);
    }
    return () => { clearTimeout(t); cancelAnimationFrame(raf); };
  }, [open]);
  return [mounted, shown];
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** Focusable elements inside `root`, in order. */
export function focusables(root) {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => !el.hasAttribute('inert') && el.offsetParent !== null || el === document.activeElement);
}

/**
 * While `active`: keep Tab inside `ref`, close on Escape, move focus in (to [data-autofocus] or the first control) and
 * give it back to where it was when done.
 */
export function useFocusTrap(ref, active, onEscape) {
  const esc = useRef(onEscape);
  esc.current = onEscape;
  useEffect(() => {
    if (!active || !ref.current) return undefined;
    const root = ref.current;
    const before = document.activeElement;
    const t = setTimeout(() => {
      const first = root.querySelector('[data-autofocus]') || focusables(root)[0] || root;
      if (first && first.focus) first.focus({ preventScroll: true });
    }, 30);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.stopPropagation();
        if (esc.current) esc.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables(root);
      if (!list.length) { e.preventDefault(); return; }
      const first = list[0]; const last = list[list.length - 1];
      if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    root.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      root.removeEventListener('keydown', onKey);
      if (before && before.focus && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [active]);
}

let locks = 0;
/** Stop the page scrolling behind a sheet while `on`. */
export function useScrollLock(on) {
  useEffect(() => {
    if (!on) return undefined;
    locks++;
    document.documentElement.classList.add('hq-locked');
    return () => { locks--; if (!locks) document.documentElement.classList.remove('hq-locked'); };
  }, [on]);
}

/** Arrow-key movement through a list of items (roving focus). Returns the next index. */
export function nextIndex(key, i, n, { horizontal = true, vertical = true } = {}) {
  if (!n) return -1;
  if ((horizontal && key === 'ArrowRight') || (vertical && key === 'ArrowDown')) return (i + 1) % n;
  if ((horizontal && key === 'ArrowLeft') || (vertical && key === 'ArrowUp')) return (i - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}

/** Does `href` point inside the app (so the router should take it)? */
export function isAppHref(href) {
  if (!href || typeof location === 'undefined') return false;
  try {
    const u = new URL(href, location.href);
    return u.origin === location.origin && !/^\/(api|hooks|oauth|l|files|dev|auth|legal)(\/|$)/.test(u.pathname);
  } catch { return false; }
}
