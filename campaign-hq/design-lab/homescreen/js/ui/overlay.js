// Sheets, menus, toasts and alerts. Glass is allowed here (the navigation layer).
import { html, createPortal, useEffect, useRef, useState, useLayoutEffect } from '/js/lib/html.js';
import { Icon, Button, cx } from './base.js';
import { Input } from './forms.js';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/* Keeps something mounted long enough to play its closing animation. */
function usePresence(open, ms = 280) {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState(open ? 'open' : 'closed');
  useEffect(() => {
    if (open) {
      setMounted(true);
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setState('open')));
      return () => cancelAnimationFrame(r);
    }
    setState('closing');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = setTimeout(() => { setMounted(false); setState('closed'); }, reduce ? 0 : ms);
    return () => clearTimeout(t);
  }, [open]);
  return [mounted, state];
}

function useDialog(open, onClose, ref) {
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    const t = setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const first = el.querySelector('[autofocus], input, textarea, select') || el.querySelector(FOCUSABLE);
      (first || el).focus();
    }, 30);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose && onClose(); }
      if (e.key === 'Tab' && ref.current) {
        const list = [...ref.current.querySelectorAll(FOCUSABLE)];
        if (!list.length) return;
        const a = list[0], b = list[list.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
        else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(t);
      root.style.overflow = before;
      document.removeEventListener('keydown', onKey, true);
      if (prev && prev.focus) prev.focus();
    };
  }, [open]);
}

export function Sheet({ open, onClose, title, subtitle, size = 'md', footer, children, class: cls, ...rest }) {
  const [mounted, state] = usePresence(open);
  const ref = useRef();
  useDialog(open, onClose, ref);
  if (!mounted) return null;
  return createPortal(html`<div class=${cx('hq-sheet-layer', `is-${state}`)}>
    <div class="hq-scrim" onClick=${onClose}></div>
    <div ref=${ref} class=${cx('hq-sheet', `hq-sheet--${size}`, cls)} role="dialog" aria-modal="true" aria-label=${title} tabindex="-1" ...${rest}>
      <span class="hq-sheet__grabber" aria-hidden="true"></span>
      <header class="hq-sheet__head">
        <div class="hq-sheet__titles">
          <h2 class="hq-sheet__title">${title}</h2>
          ${subtitle && html`<p class="hq-sheet__subtitle">${subtitle}</p>`}
        </div>
        <button type="button" class="hq-sheet__close" aria-label="Close" onClick=${onClose}><${Icon} name="x" size=${18} stroke=${2.4} /></button>
      </header>
      <div class="hq-sheet__body">${children}</div>
      ${footer && html`<footer class="hq-sheet__foot">${footer}</footer>`}
    </div>
  </div>`, document.body);
}

export function Drawer({ open, onClose, title, side = 'right', width = 420, footer, children, class: cls, ...rest }) {
  const [mounted, state] = usePresence(open);
  const ref = useRef();
  useDialog(open, onClose, ref);
  if (!mounted) return null;
  return createPortal(html`<div class=${cx('hq-sheet-layer hq-drawer-layer', `is-${state}`, `is-${side}`)}>
    <div class="hq-scrim" onClick=${onClose}></div>
    <div ref=${ref} class=${cx('hq-drawer', cls)} style=${{ width: `min(${width}px, 100vw - 24px)` }} role="dialog" aria-modal="true" aria-label=${title} tabindex="-1" ...${rest}>
      <header class="hq-sheet__head">
        <div class="hq-sheet__titles"><h2 class="hq-sheet__title">${title}</h2></div>
        <button type="button" class="hq-sheet__close" aria-label="Close" onClick=${onClose}><${Icon} name="x" size=${18} stroke=${2.4} /></button>
      </header>
      <div class="hq-sheet__body">${children}</div>
      ${footer && html`<footer class="hq-sheet__foot">${footer}</footer>`}
    </div>
  </div>`, document.body);
}

/* ---------- Menu and Popover ---------- */
function useAnchored(open, anchor, pop, align) {
  const [pos, setPos] = useState(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      const a = anchor.current, p = pop.current;
      if (!a || !p) return;
      const r = a.getBoundingClientRect();
      const w = p.offsetWidth, hgt = p.offsetHeight;
      let left = align === 'end' ? r.right - w : align === 'center' ? r.left + r.width / 2 - w / 2 : r.left;
      left = Math.max(8, Math.min(left, innerWidth - w - 8));
      let top = r.bottom + 8;
      let up = false;
      if (top + hgt > innerHeight - 8 && r.top - hgt - 8 > 8) { top = r.top - hgt - 8; up = true; }
      setPos({ left, top, up, origin: align === 'end' ? 'right' : align === 'center' ? 'center' : 'left' });
    };
    place();
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => { removeEventListener('resize', place); removeEventListener('scroll', place, true); };
  }, [open]);
  return pos;
}

function usePopover(align) {
  const [open, setOpen] = useState(false);
  const anchor = useRef(), pop = useRef();
  const pos = useAnchored(open, anchor, pop, align);
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (pop.current && pop.current.contains(e.target)) return;
      if (anchor.current && anchor.current.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); const b = anchor.current && anchor.current.querySelector(FOCUSABLE); b && b.focus(); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return { open, setOpen, anchor, pop, pos };
}

export function Menu({ trigger, items = [], align = 'start', label, class: cls, ...rest }) {
  const { open, setOpen, anchor, pop, pos } = usePopover(align);
  useEffect(() => {
    if (open && pos && pop.current) { const f = pop.current.querySelector('[role="menuitem"]:not([disabled])'); f && f.focus(); }
  }, [open, !!pos]);
  const onKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const list = [...pop.current.querySelectorAll('[role="menuitem"]:not([disabled])')];
    const i = list.indexOf(document.activeElement);
    const n = (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[n].focus();
  };
  return html`<span class=${cx('hq-menu-anchor', cls)} ref=${anchor} ...${rest}
    onClick=${(e) => { if (e.target.closest('button, a, [role="button"]')) setOpen(!open); }}
    aria-expanded=${String(open)}>
    ${trigger}
    ${open && createPortal(html`<div ref=${pop} class=${cx('hq-menu', pos && 'is-placed', pos && pos.up && 'is-up')} role="menu" aria-label=${label}
      style=${pos ? { left: pos.left + 'px', top: pos.top + 'px', transformOrigin: `${pos.origin} ${pos.up ? 'bottom' : 'top'}` } : { visibility: 'hidden', left: 0, top: 0 }}
      onKeyDown=${onKey}>
      ${items.map((it) => {
        if (it === 'divider') return html`<div class="hq-menu__divider" role="separator"></div>`;
        if (it.heading) return html`<div class="hq-menu__heading">${it.heading}</div>`;
        const run = (e) => { setOpen(false); it.onClick && it.onClick(e); if (it.href) location.href = it.href; };
        return html`<button type="button" role=${it.checked != null ? 'menuitemcheckbox' : 'menuitem'} aria-checked=${it.checked != null ? String(!!it.checked) : undefined}
          class=${cx('hq-menu__item', it.danger && 'is-danger')} disabled=${it.disabled} onClick=${run}>
          <span class="hq-menu__check">${it.checked ? html`<${Icon} name="check" size=${16} stroke=${2.6} />` : null}</span>
          <span class="hq-menu__text"><span>${it.label}</span>${it.hint && html`<span class="hq-menu__hint">${it.hint}</span>`}</span>
          ${it.icon && html`<${Icon} name=${it.icon} size=${18} class="hq-menu__icon" />`}
        </button>`;
      })}
    </div>`, document.body)}
  </span>`;
}

export function Popover({ trigger, align = 'start', children, class: cls, ...rest }) {
  const { open, setOpen, anchor, pop, pos } = usePopover(align);
  return html`<span class=${cx('hq-menu-anchor', cls)} ref=${anchor} ...${rest}
    onClick=${(e) => { if (e.target.closest('button, a, [role="button"]') && !(pop.current && pop.current.contains(e.target))) setOpen(!open); }}>
    ${trigger}
    ${open && createPortal(html`<div ref=${pop} class=${cx('hq-menu hq-popover', pos && 'is-placed')} role="dialog"
      style=${pos ? { left: pos.left + 'px', top: pos.top + 'px' } : { visibility: 'hidden', left: 0, top: 0 }}>${children}</div>`, document.body)}
  </span>`;
}

export function Tooltip({ text, children, class: cls, ...rest }) {
  return html`<span class=${cx('hq-tooltip', cls)} data-tip=${text} ...${rest}>${children}</span>`;
}

/* ---------- toast, confirm, prompt ---------- */
const bus = { toasts: [], alert: null, subs: new Set() };
const emit = () => bus.subs.forEach((f) => f({ toasts: [...bus.toasts], alert: bus.alert }));
let nextId = 1;

export function toast(message, { tone = 'good', action, duration = 3600, icon } = {}) {
  const id = nextId++;
  bus.toasts = [...bus.toasts, { id, message, tone, action, icon }].slice(-3);
  emit();
  setTimeout(() => { bus.toasts = bus.toasts.filter((t) => t.id !== id); emit(); }, duration);
  return id;
}

export function confirm({ title, body, confirmLabel = 'OK', cancelLabel = 'Cancel', danger } = {}) {
  return new Promise((resolve) => { bus.alert = { kind: 'confirm', title, body, confirmLabel, cancelLabel, danger, resolve }; emit(); });
}

export function prompt({ title, label, value = '', placeholder, confirmLabel = 'Save' } = {}) {
  return new Promise((resolve) => { bus.alert = { kind: 'prompt', title, label, value, placeholder, confirmLabel, cancelLabel: 'Cancel', resolve }; emit(); });
}

const TOAST_ICON = { good: 'circle-check', bad: 'circle-alert', warn: 'triangle-alert', info: 'info' };

function Alert({ a }) {
  const ref = useRef();
  const [text, setText] = useState(a.value || '');
  const done = (v) => { bus.alert = null; emit(); a.resolve(v); };
  useDialog(true, () => done(a.kind === 'prompt' ? null : false), ref);
  return html`<div class="hq-sheet-layer is-open hq-alert-layer">
    <div class="hq-scrim" onClick=${() => done(a.kind === 'prompt' ? null : false)}></div>
    <div ref=${ref} class="hq-alert" role="alertdialog" aria-modal="true" aria-label=${a.title} tabindex="-1">
      <div class="hq-alert__text">
        <h2 class="hq-alert__title">${a.title}</h2>
        ${a.body && html`<p class="hq-alert__body">${a.body}</p>`}
        ${a.kind === 'prompt' && html`<${Input} value=${text} onInput=${setText} placeholder=${a.placeholder} aria-label=${a.label || a.title}
          onEnter=${() => done(text)} autofocus />`}
      </div>
      <div class="hq-alert__buttons">
        <button type="button" class="hq-alert__btn" onClick=${() => done(a.kind === 'prompt' ? null : false)}>${a.cancelLabel}</button>
        <button type="button" class=${cx('hq-alert__btn is-strong', a.danger && 'is-danger')}
          onClick=${() => done(a.kind === 'prompt' ? text : true)}>${a.confirmLabel}</button>
      </div>
    </div>
  </div>`;
}

export function OverlayHost() {
  const [s, set] = useState({ toasts: bus.toasts, alert: bus.alert });
  useEffect(() => { bus.subs.add(set); return () => bus.subs.delete(set); }, []);
  return html`
    <div class="hq-toasts" role="status" aria-live="polite">
      ${s.toasts.map((t) => html`<div key=${t.id} class=${cx('hq-toast', `is-${t.tone}`)}>
        <span class="hq-toast__icon"><${Icon} name=${t.icon || TOAST_ICON[t.tone] || 'info'} size=${18} stroke=${2.2} /></span>
        <span class="hq-toast__msg">${t.message}</span>
        ${t.action && html`<button type="button" class="hq-toast__action" onClick=${() => { bus.toasts = bus.toasts.filter((x) => x.id !== t.id); emit(); t.action.onClick(); }}>${t.action.label}</button>`}
      </div>`)}
    </div>
    ${s.alert && createPortal(html`<${Alert} a=${s.alert} key=${s.alert.title} />`, document.body)}`;
}

export { Button };
