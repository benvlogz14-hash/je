// Overlays: Sheet, toast(), confirm(), prompt(). All render into document.body.
import { html, render, useState, useEffect, useRef, createPortal } from '/js/lib/html.js';
import { Icon, Button, IconButton, cx } from './base.js';
import { Input } from './controls.js';

const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

function trapFocus(e, root) {
  if (e.key !== 'Tab' || !root) return;
  const els = [...root.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (!els.length) return;
  const first = els[0], last = els[els.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/** Keeps an overlay mounted while it animates out. */
function usePresence(open, ms = 280) {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState(open ? 'open' : 'closed');
  useEffect(() => {
    if (open) {
      setMounted(true);
      setState('enter');
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setState('open')));
      return () => cancelAnimationFrame(id);
    }
    if (!mounted) return;
    setState('leave');
    const t = setTimeout(() => { setMounted(false); setState('closed'); }, ms);
    return () => clearTimeout(t);
  }, [open]);
  return [mounted, state];
}

let lockCount = 0;
function lockScroll(on) {
  lockCount += on ? 1 : -1;
  const sbw = window.innerWidth - document.documentElement.clientWidth;
  if (lockCount > 0) {
    document.documentElement.classList.add('hq-locked');
    if (on && sbw > 0) document.documentElement.style.setProperty('--sbw', sbw + 'px');
  } else {
    document.documentElement.classList.remove('hq-locked');
    document.documentElement.style.removeProperty('--sbw');
  }
}

export function Sheet({ open, onClose, title, subtitle, size = 'md', footer, children, class: c, style, ...rest }) {
  const [mounted, state] = usePresence(open, 320);
  const panel = useRef(null);
  const back = useRef(null);
  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement;
    lockScroll(true);
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose && onClose(); }
      trapFocus(e, panel.current);
    };
    document.addEventListener('keydown', key);
    const t = setTimeout(() => {
      const el = panel.current?.querySelector('[autofocus],input,textarea,select') || panel.current?.querySelector(FOCUSABLE);
      (el || panel.current)?.focus({ preventScroll: true });
    }, 60);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', key);
      lockScroll(false);
      back.current && back.current.focus && back.current.focus({ preventScroll: true });
    };
  }, [open]);
  if (!mounted) return null;
  return createPortal(html`<div class=${cx('hq-sheet-layer', `is-${state}`)}>
    <div class="hq-sheet-scrim" onClick=${onClose}></div>
    <div ref=${panel} class=${cx('hq-sheet hq-glass', `hq-sheet-${size}`, c)} style=${style} role="dialog" aria-modal="true"
      aria-label=${title} tabindex="-1" ...${rest}>
      <div class="hq-sheet-grabber" aria-hidden="true"></div>
      <header class="hq-sheet-head">
        <div><h2 class="hq-sheet-title">${title}</h2>${subtitle && html`<p class="hq-sheet-sub">${subtitle}</p>`}</div>
        <${IconButton} icon="x" label="Close" variant="plain" size="sm" onClick=${onClose} />
      </header>
      <div class="hq-sheet-body">${children}</div>
      ${footer && html`<footer class="hq-sheet-foot">${footer}</footer>`}
    </div>
  </div>`, document.body);
}

export const Drawer = (props) => html`<${Sheet} ...${props} size=${props.size || 'md'} />`;

/* ---------- toast ---------- */
let toastHost = null;
let toasts = [];
let toastSeq = 0;
const toneIcon = { good: 'circle-check', warn: 'triangle-alert', bad: 'circle-alert', info: 'info' };

function ToastStack({ items }) {
  return html`<div class="hq-toasts" aria-live="polite" aria-atomic="false">
    ${items.map((t) => html`<div key=${t.id} class=${cx('hq-toast hq-glass', `hq-mean-${t.tone}`, t.leaving && 'is-leaving')} role="status">
      <span class="hq-toast-icon"><${Icon} name=${t.icon || toneIcon[t.tone] || 'info'} size=${18} stroke=${2.2} /></span>
      <span class="hq-toast-msg">${t.message}</span>
      ${t.action && html`<button type="button" class="hq-toast-action" onClick=${() => { t.action.onClick && t.action.onClick(); dismiss(t.id); }}>${t.action.label}</button>`}
    </div>`)}
  </div>`;
}
function paint() {
  if (!toastHost) { toastHost = document.createElement('div'); document.body.appendChild(toastHost); }
  render(html`<${ToastStack} items=${toasts} />`, toastHost);
}
function dismiss(id) {
  toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  paint();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); paint(); }, 240);
}
export function toast(message, { tone = 'good', action, duration = 3600, icon } = {}) {
  const id = ++toastSeq;
  toasts = [...toasts.slice(-2), { id, message, tone, action, icon }];
  paint();
  setTimeout(() => dismiss(id), duration);
  return id;
}

/* ---------- confirm and prompt: iOS alerts ---------- */
function Alert({ title, body, confirmLabel = 'OK', cancelLabel = 'Cancel', danger, field, done }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(field ? field.value || '' : '');
  const box = useRef(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOpen(true));
    const prev = document.activeElement;
    const key = (e) => { if (e.key === 'Escape') finish(false); trapFocus(e, box.current); };
    document.addEventListener('keydown', key);
    setTimeout(() => (box.current?.querySelector('input') || box.current?.querySelector('[data-default]'))?.focus(), 40);
    return () => { cancelAnimationFrame(id); document.removeEventListener('keydown', key); prev && prev.focus && prev.focus({ preventScroll: true }); };
  }, []);
  const finish = (ok) => { setOpen(false); setTimeout(() => done(field ? (ok ? text : null) : ok), 200); };
  return html`<div class=${cx('hq-alert-layer', open && 'is-open')}>
    <div class="hq-sheet-scrim" onClick=${() => finish(false)}></div>
    <div ref=${box} class="hq-alert hq-glass" role="alertdialog" aria-modal="true" aria-label=${title}>
      <div class="hq-alert-text"><h2>${title}</h2>${body && html`<p>${body}</p>`}
        ${field && html`<${Input} value=${text} onInput=${setText} placeholder=${field.placeholder} aria-label=${field.label || title} onEnter=${() => finish(true)} />`}
      </div>
      <div class="hq-alert-actions">
        <${Button} variant="secondary" onClick=${() => finish(false)}>${cancelLabel}</${Button}>
        <${Button} variant=${danger ? 'danger' : 'primary'} data-default onClick=${() => finish(true)}>${confirmLabel}</${Button}>
      </div>
    </div>
  </div>`;
}
function openAlert(props) {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    lockScroll(true);
    const done = (v) => { render(null, host); host.remove(); lockScroll(false); resolve(v); };
    render(html`<${Alert} ...${props} done=${done} />`, host);
  });
}
export const confirm = (opts) => openAlert(opts);
export const prompt = ({ title, label, value, placeholder, confirmLabel = 'Save' }) =>
  openAlert({ title, confirmLabel, field: { label, value, placeholder } });
