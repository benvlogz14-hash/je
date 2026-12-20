// Things that float over the page: sheets, menus, toasts and the confirm dialog.
// All of them sit on glass (the navigation layer), never the content.
import { html, cx, useState, useEffect, useRef, useCallback, createPortal, cloneElement, useId } from '/js/lib/html.js';
import { Icon, Button } from './core.js';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Keeps an overlay mounted while it plays its closing animation.
function usePresence(open, ms = 220) {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState(open ? 'open' : 'closed');
  useEffect(() => {
    if (open) {
      setMounted(true);
      requestAnimationFrame(() => requestAnimationFrame(() => setState('open')));
    } else if (mounted) {
      setState('closing');
      const t = setTimeout(() => { setMounted(false); setState('closed'); }, reduced() ? 1 : ms);
      return () => clearTimeout(t);
    }
  }, [open]);
  return [mounted, state];
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({ open, onClose, title, subtitle, size = 'md', footer, children, class: c, style, ...rest }) {
  const [mounted, state] = usePresence(open, 260);
  const panel = useRef(null);
  const back = useRef(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement;
    const t = setTimeout(() => {
      const first = panel.current && (panel.current.querySelector('[autofocus], input, textarea, select') || panel.current.querySelector(FOCUSABLE));
      first && first.focus();
    }, 40);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose && onClose(); }
      if (e.key === 'Tab' && panel.current) {
        const f = [...panel.current.querySelectorAll(FOCUSABLE)];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.documentElement.classList.add('hq-locked');
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey, true);
      document.documentElement.classList.remove('hq-locked');
      back.current && back.current.focus && back.current.focus();
    };
  }, [open]);
  if (!mounted) return null;
  return createPortal(html`
    <div class=${cx('hq-sheet-wrap', 'is-' + state)}>
      <div class="hq-scrim" onClick=${onClose}></div>
      <div ref=${panel} class=${cx('hq-sheet', 'hq-sheet--' + size, c)} style=${style} role="dialog" aria-modal="true"
        aria-labelledby=${title ? id : undefined} ...${rest}>
        <span class="hq-sheet__grabber" aria-hidden="true"></span>
        <header class="hq-sheet__head">
          <div class="hq-sheet__titles">
            ${title ? html`<h2 id=${id} class="hq-sheet__title">${title}</h2>` : null}
            ${subtitle ? html`<p class="hq-sheet__sub">${subtitle}</p>` : null}
          </div>
          <button type="button" class="hq-sheet__close" aria-label="Close" onClick=${onClose}><${Icon} name="x" size=${18} stroke=${2.4} /></button>
        </header>
        <div class="hq-sheet__body">${children}</div>
        ${footer ? html`<footer class="hq-sheet__foot">${footer}</footer>` : null}
      </div>
    </div>`, document.body);
}

// Menu: a glass list that opens from its trigger.
export function Menu({ trigger, items = [], align = 'start', class: c, style }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const list = useRef(null);
  const close = useCallback((refocus) => {
    setOpen(false);
    if (refocus && wrap.current) { const b = wrap.current.querySelector('button, a'); b && b.focus(); }
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (wrap.current && !wrap.current.contains(e.target)) close(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const f = [...list.current.querySelectorAll('[role="menuitem"]:not([disabled])')];
        const i = f.indexOf(document.activeElement);
        const n = e.key === 'ArrowDown' ? (i + 1) % f.length : (i - 1 + f.length) % f.length;
        f[n] && f[n].focus();
      }
    };
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => { const f = list.current && list.current.querySelector('[role="menuitem"]:not([disabled])'); f && f.focus(); });
    return () => { document.removeEventListener('pointerdown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const trig = trigger && trigger.props
    ? cloneElement(trigger, {
      onClick: (e) => { trigger.props.onClick && trigger.props.onClick(e); setOpen((o) => !o); },
      'aria-haspopup': 'menu', 'aria-expanded': open ? 'true' : 'false',
    })
    : trigger;
  return html`<span ref=${wrap} class=${cx('hq-menu', c)} style=${style}>
    ${trig}
    ${open ? html`<div ref=${list} class=${cx('hq-menu__list', 'hq-menu__list--' + align)} role="menu">
      ${items.map((it, i) => it === 'divider'
        ? html`<div key=${'d' + i} class="hq-menu__div" role="separator"></div>`
        : html`<button key=${it.label} type="button" role="menuitem" class=${cx('hq-menu__item', it.danger && 'is-danger')}
            disabled=${it.disabled}
            onClick=${() => { close(true); if (it.href) location.href = it.href; it.onClick && it.onClick(); }}>
            <span class="hq-menu__icon">${it.icon ? html`<${Icon} name=${it.icon} size=${18} />` : null}</span>
            <span class="hq-menu__label">${it.label}</span>
            ${it.checked ? html`<${Icon} name="check" size=${18} class="hq-menu__check" />` : null}
          </button>`)}
    </div>` : null}
  </span>`;
}

export function Popover({ trigger, align = 'start', children, class: c }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (!wrap.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const trig = cloneElement(trigger, { onClick: () => setOpen((o) => !o), 'aria-expanded': open ? 'true' : 'false' });
  return html`<span ref=${wrap} class=${cx('hq-menu', c)}>${trig}
    ${open ? html`<div class=${cx('hq-menu__list', 'hq-popover', 'hq-menu__list--' + align)}>${children}</div>` : null}</span>`;
}

export function Tooltip({ text, children }) {
  return html`<span class="hq-tip" data-tip=${text}>${children}</span>`;
}

/* ---- Toasts and dialogs: one host, rendered by AppShell ---- */
let listeners = new Set();
let toasts = [];
let dialogs = [];
let seq = 0;
const emit = () => listeners.forEach((f) => f({ toasts: [...toasts], dialogs: [...dialogs] }));

export function toast(message, { tone, action, duration = 3600, icon } = {}) {
  const id = ++seq;
  toasts = [...toasts, { id, message, tone, action, icon }].slice(-3);
  emit();
  setTimeout(() => dismissToast(id), duration);
  return id;
}
export function dismissToast(id) {
  const t = toasts.find((x) => x.id === id);
  if (!t || t.leaving) return;
  toasts = toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x));
  emit();
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== id); emit(); }, reduced() ? 1 : 220);
}

export function confirm({ title, body, confirmLabel = 'OK', cancelLabel = 'Cancel', danger } = {}) {
  return new Promise((resolve) => {
    dialogs = [...dialogs, { id: ++seq, kind: 'confirm', title, body, confirmLabel, cancelLabel, danger, resolve }];
    emit();
  });
}
export function prompt({ title, label, value = '', placeholder, confirmLabel = 'Save' } = {}) {
  return new Promise((resolve) => {
    dialogs = [...dialogs, { id: ++seq, kind: 'prompt', title, label, value, placeholder, confirmLabel, cancelLabel: 'Cancel', resolve }];
    emit();
  });
}

function Dialog({ d }) {
  const [open, setOpen] = useState(true);
  const [val, setVal] = useState(d.value || '');
  const done = (v) => {
    setOpen(false);
    d.resolve(v);
    setTimeout(() => { dialogs = dialogs.filter((x) => x.id !== d.id); emit(); }, 280);
  };
  const cancel = () => done(d.kind === 'prompt' ? null : false);
  return html`<${Sheet} open=${open} onClose=${cancel} size="sm" title=${d.title} class="hq-dialog"
    footer=${html`<${Button} variant="secondary" onClick=${cancel}>${d.cancelLabel}</${Button}>
      <${Button} variant=${d.danger ? 'danger' : 'primary'} onClick=${() => done(d.kind === 'prompt' ? val : true)}>${d.confirmLabel}</${Button}>`}>
    ${d.body ? html`<p class="hq-dialog__body">${d.body}</p>` : null}
    ${d.kind === 'prompt' ? html`<label class="hq-field"><span class="hq-field__label">${d.label}</span>
      <span class="hq-input"><input class="hq-input__el" value=${val} placeholder=${d.placeholder}
        onInput=${(e) => setVal(e.currentTarget.value)} onKeyDown=${(e) => e.key === 'Enter' && done(val)} /></span></label>` : null}
  </${Sheet}>`;
}

export function OverlayHost() {
  const [s, set] = useState({ toasts, dialogs });
  useEffect(() => { listeners.add(set); return () => listeners.delete(set); }, []);
  return html`
    <div class="hq-toasts" role="status" aria-live="polite">
      ${s.toasts.map((t) => html`<div key=${t.id} class=${cx('hq-toast', t.leaving && 'is-leaving')} data-tone=${t.tone}>
        <span class="hq-toast__icon"><${Icon} name=${t.icon || (t.tone === 'bad' ? 'circle-alert' : 'circle-check')} size=${18} /></span>
        <span class="hq-toast__msg">${t.message}</span>
        ${t.action ? html`<button type="button" class="hq-toast__action" onClick=${() => { t.action.onClick && t.action.onClick(); dismissToast(t.id); }}>${t.action.label}</button>` : null}
      </div>`)}
    </div>
    ${s.dialogs.map((d) => html`<${Dialog} key=${d.id} d=${d} />`)}`;
}
