// Overlays: Sheet (centred on wide screens, a bottom sheet you can drag down on phones), Drawer, Tooltip, toasts, and
// the confirm and prompt dialogs. They all render into document.body so their glass blurs the page.

import { html, render, useState, useEffect, useRef, useId } from '/js/lib/html.js';
import { createStore, useStore } from '/js/lib/store.js';
import { cx, Icon, Portal, usePresence, useFocusTrap, useScrollLock, usePhone, toneOf } from './base.js';
import { Button, IconButton, Field, Input } from './controls.js';

// ---------------------------------------------------------------- Sheet

/** size: sm | md (default) | lg | full. footer holds the buttons. Escape, the scrim and dragging down close it. */
export function Sheet({ open, onClose, title, subtitle, size = 'md', footer, children, class: klass, dismissible = true, ...rest }) {
  const [mounted, shown] = usePresence(open, 420);
  const panel = useRef(null);
  const phone = usePhone();
  const id = useId();
  const [drag, setDrag] = useState(0);
  const start = useRef(null);
  const close = () => { if (dismissible && onClose) onClose(); };
  useFocusTrap(panel, open && mounted, close);
  useScrollLock(open && mounted);
  // A double click on the button that opened the sheet must not land in it: the second click would close it, or press
  // whatever button now sits under the pointer.
  // Stamped while drawing, not in an effect: a fast second click arrives before effects run.
  const openedAt = useRef(0);
  if (!open) openedAt.current = 0; else if (!openedAt.current) openedAt.current = Date.now();
  const secondClick = (e) => { if (e.detail > 1 && Date.now() - openedAt.current < 600) { e.preventDefault(); e.stopPropagation(); } };
  if (!mounted) return null;

  const down = (e) => {
    if (!phone || !dismissible) return;
    start.current = { y: e.clientY, t: Date.now() };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e) => { if (start.current) setDrag(Math.max(0, e.clientY - start.current.y)); };
  const up = (e) => {
    if (!start.current) return;
    const dy = e.clientY - start.current.y;
    const v = dy / Math.max(1, Date.now() - start.current.t);
    start.current = null;
    if (dy > 120 || v > 0.6) close();
    setDrag(0);
  };

  return html`<${Portal}>
    <div class=${cx('hq-sheet-wrap', shown && open && 'is-open', phone && 'is-phone')} onClickCapture=${secondClick}>
      <div class="hq-scrim" onClick=${close} aria-hidden="true"></div>
      <div class=${cx('hq-sheet', `hq-sheet--${size}`, drag > 0 && 'is-dragging', klass)} role="dialog" aria-modal="true"
        aria-labelledby=${title ? `${id}-t` : undefined} tabindex="-1" ref=${panel}
        style=${drag ? { transform: `translateY(${drag}px)` } : undefined} ...${rest}>
        <div class="hq-sheet__head" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
          ${phone && html`<span class="hq-sheet__grabber" aria-hidden="true"></span>`}
          <div class="hq-sheet__titles">
            ${title && html`<h2 class="hq-sheet__title" id=${`${id}-t`}>${title}</h2>`}
            ${subtitle && html`<p class="hq-sheet__sub">${subtitle}</p>`}
          </div>
          ${dismissible && html`<${IconButton} icon="x" label="Close" variant="secondary" size="sm" onClick=${close} class="hq-sheet__close" />`}
        </div>
        <div class="hq-sheet__body">${children}</div>
        ${footer && html`<div class="hq-sheet__foot">${footer}</div>`}
      </div>
    </div>
  <//>`;
}

/** A panel from the side (right by default) for details next to a list. */
export function Drawer({ open, onClose, title, side = 'right', width = 440, footer, children, class: klass, ...rest }) {
  const [mounted, shown] = usePresence(open, 420);
  const panel = useRef(null);
  const id = useId();
  useFocusTrap(panel, open && mounted, onClose);
  useScrollLock(open && mounted);
  if (!mounted) return null;
  return html`<${Portal}>
    <div class=${cx('hq-drawer-wrap', `is-${side}`, shown && open && 'is-open')}>
      <div class="hq-scrim" onClick=${onClose} aria-hidden="true"></div>
      <aside class=${cx('hq-drawer', klass)} role="dialog" aria-modal="true" aria-labelledby=${title ? `${id}-t` : undefined}
        tabindex="-1" ref=${panel} style=${{ width: `min(${typeof width === 'number' ? `${width}px` : width}, calc(100vw - 24px))` }} ...${rest}>
        <div class="hq-drawer__head">
          ${title && html`<h2 class="hq-drawer__title" id=${`${id}-t`}>${title}</h2>`}
          <${IconButton} icon="x" label="Close" variant="secondary" size="sm" onClick=${onClose} />
        </div>
        <div class="hq-drawer__body">${children}</div>
        ${footer && html`<div class="hq-drawer__foot">${footer}</div>`}
      </aside>
    </div>
  <//>`;
}

/** A short label shown on hover and keyboard focus. */
export function Tooltip({ text, children, side = 'top', class: klass, ...rest }) {
  const id = useId();
  return html`<span class=${cx('hq-tooltip', `is-${side}`, klass)} aria-describedby=${id} ...${rest}>
    ${children}<span class="hq-tooltip__tip" role="tooltip" id=${id}>${text}</span>
  </span>`;
}

// ---------------------------------------------------------------- Toasts and dialogs (one host)

const toasts = createStore([]);
const dialogs = createStore([]);
let seq = 0;
let hosts = 0;
let autoHost = null;

function ensureHost() {
  if (hosts > 0 || autoHost || typeof document === 'undefined') return;
  queueMicrotask(() => {
    if (hosts > 0 || autoHost) return;
    autoHost = document.createElement('div');
    autoHost.className = 'hq-autohost';
    document.body.appendChild(autoHost);
    render(html`<${Toaster} auto />`, autoHost);
  });
}

const TOAST_ICON = { good: 'circle-check', bad: 'circle-alert', warn: 'triangle-alert', info: 'info' };

/**
 * Show a short message. options: { tone: 'good' | 'bad' | 'warn' | 'info', action: { label, onClick }, duration (ms),
 * icon }. Returns a function that dismisses it.
 */
export function toast(message, { tone, action, duration, icon } = {}) {
  const id = ++seq;
  const ms = duration ?? (action ? 7000 : tone === 'bad' ? 6500 : 4000);
  toasts.set((list) => [...list.slice(-3), { id, message: String(message ?? ''), tone: toneOf(tone), action, icon, ms }]);
  ensureHost();
  return () => toasts.set((list) => list.filter((t) => t.id !== id));
}

/** Ask a yes or no question. Resolves true or false. */
export function confirm({ title = 'Are you sure?', body, confirmLabel = 'Continue', cancelLabel = 'Cancel', danger } = {}) {
  ensureHost();
  return new Promise((resolve) => {
    dialogs.set((list) => [...list, { id: ++seq, kind: 'confirm', title, body, confirmLabel, cancelLabel, danger, resolve }]);
  });
}

/** Ask for a line of text. Resolves the text, or null when cancelled. */
export function prompt({ title = 'Type a value', label, value = '', placeholder, confirmLabel = 'Save', cancelLabel = 'Cancel', body } = {}) {
  ensureHost();
  return new Promise((resolve) => {
    dialogs.set((list) => [...list, { id: ++seq, kind: 'prompt', title, label, value, placeholder, confirmLabel, cancelLabel, body, resolve }]);
  });
}

function ToastItem({ t }) {
  const [leaving, setLeaving] = useState(false);
  const timer = useRef(null);
  const dismiss = () => { setLeaving(true); setTimeout(() => toasts.set((l) => l.filter((x) => x.id !== t.id)), 220); };
  const arm = () => { clearTimeout(timer.current); timer.current = setTimeout(dismiss, t.ms); };
  useEffect(() => { arm(); return () => clearTimeout(timer.current); }, []);
  const icon = t.icon || TOAST_ICON[t.tone];
  return html`<div class=${cx('hq-toast', leaving && 'is-leaving')} data-tone=${t.tone} role=${t.tone === 'bad' ? 'alert' : 'status'}
    onMouseEnter=${() => clearTimeout(timer.current)} onMouseLeave=${arm} onFocusIn=${() => clearTimeout(timer.current)} onFocusOut=${arm}>
    ${icon && html`<${Icon} name=${icon} size=${20} class="hq-toast__icon" />`}
    <p class="hq-toast__msg">${t.message}</p>
    ${t.action && html`<button type="button" class="hq-toast__action" onClick=${() => { t.action.onClick && t.action.onClick(); dismiss(); }}>${t.action.label}</button>`}
    <button type="button" class="hq-toast__x" aria-label="Dismiss" onClick=${dismiss}><${Icon} name="x" size=${14} stroke=${2.5} /></button>
  </div>`;
}

function Dialog({ d }) {
  const [open, setOpen] = useState(true);
  const [text, setText] = useState(d.value || '');
  const done = (val) => {
    setOpen(false);
    d.resolve(val);
    setTimeout(() => dialogs.set((l) => l.filter((x) => x.id !== d.id)), 300);
  };
  const ok = () => done(d.kind === 'prompt' ? text : true);
  const no = () => done(d.kind === 'prompt' ? null : false);
  return html`<${Sheet} open=${open} onClose=${no} title=${d.title} size="sm" class="hq-dialog"
    role="alertdialog"
    footer=${html`<${Button} onClick=${no}>${d.cancelLabel}<//>
      <${Button} variant=${d.danger ? 'danger' : 'primary'} onClick=${ok} data-autofocus=${d.kind === 'confirm' ? '' : undefined}
        disabled=${d.kind === 'prompt' && !text.trim()}>${d.confirmLabel}<//>`}>
    ${d.body && html`<p class="hq-dialog__body">${d.body}</p>`}
    ${d.kind === 'prompt' && html`<${Field} label=${d.label}><${Input} value=${text} onInput=${setText} placeholder=${d.placeholder} autofocus
      onEnter=${() => { if (text.trim()) ok(); }} /><//>`}
  <//>`;
}

/** Hosts toasts and the confirm and prompt dialogs. main.js mounts one; if none is mounted the first toast mounts one. */
export function Toaster({ auto } = {}) {
  const list = useStore(toasts);
  const ds = useStore(dialogs);
  useEffect(() => {
    hosts++;
    if (!auto && autoHost) { const el = autoHost; autoHost = null; setTimeout(() => { render(null, el); el.remove(); }, 0); }
    return () => { hosts--; };
  }, []);
  return html`<${Portal}>
    <div class="hq-toasts" aria-live="polite" aria-relevant="additions">
      ${list.map((t) => html`<${ToastItem} key=${t.id} t=${t} />`)}
    </div>
  <//>
  ${ds.map((d) => html`<${Dialog} key=${d.id} d=${d} />`)}`;
}
