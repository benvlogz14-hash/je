// Controls: Segmented, Tabs, Toggle, Checkbox, Field, Input, Textarea, SearchInput, Menu.
import { html, useState, useRef, useLayoutEffect, useEffect, useId, createPortal, toChildArray, cloneElement } from '/js/lib/html.js';
import { Icon, cx, go } from './base.js';

/* Segmented control: an iOS track with a white thumb that slides to the chosen option. */
export function Segmented({ options = [], value, onChange, size = 'md', full, label, class: c, style, ...rest }) {
  const ref = useRef(null);
  const [thumb, setThumb] = useState(null);
  const measure = () => {
    const el = ref.current && ref.current.querySelector('[aria-checked="true"]');
    if (el) setThumb({ x: el.offsetLeft, w: el.offsetWidth });
  };
  useLayoutEffect(measure, [value, options.length]);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const onKey = (e) => {
    const i = options.findIndex((o) => o.value === value);
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = options[(i + d + options.length) % options.length];
    onChange && onChange(n.value);
    requestAnimationFrame(() => ref.current && ref.current.querySelector('[aria-checked="true"]')?.focus());
  };
  return html`<div ref=${ref} role="radiogroup" aria-label=${label} onKeyDown=${onKey}
    class=${cx('hq-seg', `hq-seg-${size}`, full && 'hq-seg-full', c)} style=${style} ...${rest}>
    ${thumb && html`<span class="hq-seg-thumb" aria-hidden="true" style=${{ transform: `translateX(${thumb.x}px)`, width: thumb.w + 'px' }}></span>`}
    ${options.map((o) => html`<button key=${o.value} type="button" role="radio" aria-checked=${String(o.value === value)}
      tabindex=${o.value === value ? 0 : -1} class="hq-seg-opt" onClick=${() => onChange && onChange(o.value)}>
      ${o.icon && html`<${Icon} name=${o.icon} size=${16} />`}<span>${o.label}</span>
      ${o.count != null && html`<span class="hq-seg-count">${o.count}</span>`}
    </button>`)}
  </div>`;
}

export function Tabs({ tabs = [], value, onChange, class: c, ...rest }) {
  return html`<${Segmented} class=${c} options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count, icon: t.icon }))}
    value=${value} onChange=${onChange} ...${rest} />`;
}

export function Toggle({ checked, onChange, label, hint, disabled, class: c, style, ...rest }) {
  const id = useId();
  const sw = html`<button type="button" role="switch" id=${id} aria-checked=${String(!!checked)} disabled=${disabled}
    aria-label=${label ? undefined : 'Switch'} class="hq-switch" onClick=${() => onChange && onChange(!checked)} ...${rest}>
    <span class="hq-switch-knob"></span></button>`;
  if (!label) return html`<span class=${c} style=${style}>${sw}</span>`;
  return html`<div class=${cx('hq-toggle', disabled && 'is-disabled', c)} style=${style}>
    <label for=${id} class="hq-toggle-text"><span class="hq-toggle-label">${label}</span>
      ${hint && html`<span class="hq-toggle-hint">${hint}</span>`}</label>
    ${sw}
  </div>`;
}

export function Checkbox({ checked, onChange, label, hint, disabled, class: c, style }) {
  return html`<label class=${cx('hq-check', disabled && 'is-disabled', c)} style=${style}>
    <input type="checkbox" checked=${!!checked} disabled=${disabled} onChange=${(e) => onChange && onChange(e.currentTarget.checked)} />
    <span class="hq-check-box" aria-hidden="true"><${Icon} name="check" size=${14} stroke=${3} /></span>
    <span class="hq-toggle-text"><span class="hq-toggle-label">${label}</span>${hint && html`<span class="hq-toggle-hint">${hint}</span>`}</span>
  </label>`;
}

/* Field: label, the control, then a hint or an error. The first child gets the id and descriptions. */
export function Field({ label, hint, error, optional, children, class: c, style, ...rest }) {
  const id = useId();
  const kids = toChildArray(children).map((k, i) => (i === 0 && k && typeof k === 'object'
    ? cloneElement(k, { id, invalid: !!error, describedBy: hint || error ? id + '-d' : undefined }) : k));
  return html`<div class=${cx('hq-field', error && 'is-error', c)} style=${style} ...${rest}>
    ${label && html`<label class="hq-field-label" for=${id}>${label}${optional && html`<span class="hq-field-opt">Optional</span>`}</label>`}
    ${kids}
    ${error ? html`<div class="hq-field-error" id=${id + '-d'}><${Icon} name="circle-alert" size=${15} />${error}</div>`
      : hint && html`<div class="hq-field-hint" id=${id + '-d'}>${hint}</div>`}
  </div>`;
}

export function Input({
  value = '', onInput, type = 'text', placeholder, icon, prefix, suffix, clearable, disabled, autofocus, onEnter,
  id, invalid, describedBy, class: c, style, ...rest
}) {
  const ref = useRef(null);
  useEffect(() => { if (autofocus && ref.current) ref.current.focus(); }, []);
  return html`<div class=${cx('hq-input', disabled && 'is-disabled', invalid && 'is-invalid', c)} style=${style}
    onMouseDown=${(e) => { if (e.target === e.currentTarget) { e.preventDefault(); ref.current && ref.current.focus(); } }}>
    ${icon && html`<${Icon} name=${icon} size=${18} class="hq-input-icon" />`}
    ${prefix && html`<span class="hq-input-affix">${prefix}</span>`}
    <input ref=${ref} id=${id} type=${type} value=${value} placeholder=${placeholder} disabled=${disabled}
      aria-invalid=${invalid ? 'true' : undefined} aria-describedby=${describedBy}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && onEnter) onEnter(e.currentTarget.value); }} ...${rest} />
    ${suffix && html`<span class="hq-input-affix">${suffix}</span>`}
    ${clearable && value && !disabled && html`<button type="button" class="hq-input-clear" aria-label="Clear"
      onClick=${() => { onInput && onInput(''); ref.current && ref.current.focus(); }}><${Icon} name="x" size=${12} stroke=${3} /></button>`}
  </div>`;
}

export function Textarea({ value = '', onInput, rows = 3, autosize, maxLength, id, invalid, describedBy, placeholder, class: c, style, ...rest }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (!autosize || !ref.current) return;
    ref.current.style.height = 'auto';
    ref.current.style.height = Math.min(ref.current.scrollHeight, 200) + 'px';
  }, [value, autosize]);
  return html`<div class=${cx('hq-input hq-textarea', invalid && 'is-invalid', c)} style=${style}>
    <textarea ref=${ref} id=${id} rows=${rows} value=${value} maxLength=${maxLength} placeholder=${placeholder}
      aria-invalid=${invalid ? 'true' : undefined} aria-describedby=${describedBy}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)} ...${rest}></textarea>
  </div>`;
}

export function SearchInput({ value = '', onInput, placeholder = 'Search', class: c, ...rest }) {
  return html`<${Input} class=${cx('hq-search', c)} type="search" icon="search" value=${value} onInput=${onInput}
    placeholder=${placeholder} clearable aria-label=${placeholder} ...${rest} />`;
}

/* Menu: a glass popover rendered into the page body so its blur sees the page. */
export function Menu({ trigger, items = [], align = 'end', label = 'Menu', width, header, class: c, style }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const pop = useRef(null);
  const place = () => {
    const el = btn.current && (btn.current.firstElementChild || btn.current);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = Math.min(width || 260, window.innerWidth - 16);
    let left = align === 'start' ? r.left : r.right - w;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    const below = r.bottom + 8;
    const up = below + 320 > window.innerHeight && r.top > 340;
    setPos({ left, width: w, top: up ? undefined : below, bottom: up ? window.innerHeight - r.top + 8 : undefined, origin: up ? 'bottom' : 'top' });
  };
  const toggle = () => { if (!open) place(); setOpen(!open); };
  useEffect(() => {
    if (!open) return;
    const away = (e) => {
      if (pop.current?.contains(e.target) || btn.current?.contains(e.target)) return;
      setOpen(false);
    };
    const key = (e) => {
      if (e.key === 'Escape') { setOpen(false); btn.current?.querySelector('button,a,[tabindex]')?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = [...(pop.current?.querySelectorAll('[role="menuitem"]:not([disabled]),[role="menuitemcheckbox"]:not([disabled])') || [])];
        const i = list.indexOf(document.activeElement);
        const n = list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
        n && n.focus();
      }
    };
    const re = () => setOpen(false);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', re);
    window.addEventListener('scroll', re, { passive: true });
    requestAnimationFrame(() => pop.current?.querySelector('[role^="menuitem"]:not([disabled])')?.focus({ preventScroll: true }));
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', re);
      window.removeEventListener('scroll', re);
    };
  }, [open]);
  const pick = (it) => {
    if (it.disabled) return;
    setOpen(false);
    if (it.href) go(it.href);
    it.onClick && it.onClick();
  };
  const trig = typeof trigger === 'function' ? trigger({ open, toggle }) : trigger;
  return html`<span class=${cx('hq-menu-anchor', c)} style=${style} ref=${btn}
    onClick=${typeof trigger === 'function' ? undefined : toggle} aria-haspopup="menu" aria-expanded=${String(open)}>${trig}</span>
    ${open && pos && createPortal(html`<div ref=${pop} class="hq-menu hq-glass" role="menu" aria-label=${label}
      style=${{ left: pos.left + 'px', top: pos.top != null ? pos.top + 'px' : 'auto', bottom: pos.bottom != null ? pos.bottom + 'px' : 'auto', width: pos.width + 'px', transformOrigin: `${align === 'start' ? 'left' : 'right'} ${pos.origin}` }}>
      ${header && html`<div class="hq-menu-head">${header}</div>`}
      ${items.map((it, i) => it === 'divider' ? html`<div key=${i} class="hq-menu-div" role="separator"></div>`
        : html`<button key=${i} type="button" role=${it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
          aria-checked=${it.checked !== undefined ? String(!!it.checked) : undefined} disabled=${it.disabled}
          class=${cx('hq-menu-item', it.danger && 'is-danger')} onClick=${() => pick(it)}>
          <span class="hq-menu-check">${it.checked && html`<${Icon} name="check" size=${16} stroke=${2.6} />`}</span>
          <span class="hq-menu-text"><span>${it.label}</span>${it.hint && html`<small>${it.hint}</small>`}</span>
          ${it.icon && html`<${Icon} name=${it.icon} size=${18} class="hq-menu-icon" />`}
        </button>`)}
    </div>`, document.body)}`;
}
