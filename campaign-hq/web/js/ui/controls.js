// Controls: buttons, segmented controls, tabs, switches, form fields, inputs, chips, the date range picker, menus,
// file drop and copy. Every control has hover, pressed, focus and disabled looks, works with the keyboard and says what
// it is to screen readers.

import {
  html, createContext, useContext, useState, useEffect, useRef, useLayoutEffect, useId, cloneElement, isValidElement,
} from '/js/lib/html.js';
import { Link, navigate } from '/js/lib/router.js';
import { todayKey, date as fmtDate } from '/js/lib/format.js';
import { cx, Icon, Spinner, Portal, TONES, TONE_LABELS, toneOf, nextIndex, isAppHref, usePhone } from './base.js';

// ---------------------------------------------------------------- Buttons

/** variant: primary | secondary (default) | ghost | danger | glass. size: sm | md | lg. */
export function Button({
  variant = 'secondary', tone, size = 'md', icon, iconRight, loading, disabled, full, href, onClick, type = 'button',
  children, class: klass, ...rest
}) {
  const cls = cx('hq-btn', `hq-btn--${variant}`, `hq-btn--${size}`, full && 'hq-btn--full', loading && 'is-loading', !children && 'hq-btn--icon-only', klass);
  const iconSize = size === 'sm' ? 16 : size === 'lg' ? 20 : 18;
  const inner = html`
    ${loading ? html`<${Spinner} size=${iconSize} label="Working" class="hq-btn__spin" />` : icon && html`<${Icon} name=${icon} size=${iconSize} />`}
    ${children && html`<span class="hq-btn__label">${children}</span>`}
    ${iconRight && !loading && html`<${Icon} name=${iconRight} size=${iconSize} />`}`;
  const toneAttr = toneOf(tone);
  if (href && !disabled) {
    const external = !isAppHref(href);
    const Comp = external ? 'a' : Link;
    return html`<${Comp} class=${cls} href=${href} data-tone=${toneAttr} onClick=${onClick}
      target=${external && /^https?:/.test(href) ? '_blank' : undefined} rel=${external ? 'noopener noreferrer' : undefined} ...${rest}>${inner}<//>`;
  }
  const busy = !!loading;
  return html`<button type=${type} class=${cls} data-tone=${toneAttr} disabled=${disabled} aria-disabled=${busy ? 'true' : undefined}
    aria-busy=${busy ? 'true' : undefined} onClick=${(e) => { if (busy) { e.preventDefault(); return; } if (onClick) onClick(e); }} ...${rest}>${inner}</button>`;
}

/** A round button with only an icon. `label` is required: screen readers say it and it shows as a tooltip. */
export function IconButton({ icon, label, variant = 'ghost', size = 'md', badge, active, onClick, href, disabled, class: klass, ...rest }) {
  if (!label && typeof console !== 'undefined') console.warn('IconButton needs a label.');
  const cls = cx('hq-iconbtn', `hq-iconbtn--${variant}`, `hq-iconbtn--${size}`, active && 'is-active', klass);
  const iconSize = size === 'sm' ? 16 : size === 'lg' ? 22 : 20;
  const badgeNode = badge ? html`<span class=${cx('hq-iconbtn__badge', badge === true && 'is-dot')} aria-hidden="true">${badge === true ? '' : badge > 99 ? '99+' : badge}</span>` : null;
  const inner = html`<${Icon} name=${icon} size=${iconSize} />${badgeNode}`;
  if (href && !disabled) {
    const Comp = isAppHref(href) ? Link : 'a';
    return html`<${Comp} class=${cls} href=${href} aria-label=${label} data-tip=${label} ...${rest}>${inner}<//>`;
  }
  return html`<button type="button" class=${cls} aria-label=${label} data-tip=${label} aria-pressed=${active === undefined ? undefined : !!active}
    disabled=${disabled} onClick=${onClick} ...${rest}>${inner}</button>`;
}

// ---------------------------------------------------------------- Segmented and tabs

/** iOS segmented control. options: [{ value, label, icon, count }]. Arrow keys move the choice. */
export function Segmented({ options = [], value, onChange, size = 'md', full, label, class: klass, ...rest }) {
  const wrap = useRef(null);
  const [thumb, setThumb] = useState(null);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrap.current && wrap.current.children[idx + 1];
      if (el) setThumb({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === 'undefined' || !wrap.current) return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [idx, options.length, options.map((o) => o.label).join('|')]);
  const pick = (i) => { const o = options[i]; if (o && !o.disabled && onChange && o.value !== value) onChange(o.value); };
  const onKey = (e) => {
    const n = nextIndex(e.key, idx, options.length);
    if (n < 0) return;
    e.preventDefault();
    pick(n);
    const el = wrap.current && wrap.current.children[n + 1];
    if (el) el.focus();
  };
  return html`<div class=${cx('hq-seg', `hq-seg--${size}`, full && 'hq-seg--full', klass)} role="radiogroup" aria-label=${label} ref=${wrap} onKeyDown=${onKey} ...${rest}>
    <span class="hq-seg__thumb" aria-hidden="true" style=${thumb ? { transform: `translateX(${thumb.x}px)`, width: `${thumb.w}px` } : { opacity: 0 }}></span>
    ${options.map((o, i) => html`<button key=${String(o.value)} type="button" role="radio" aria-checked=${i === idx}
      tabindex=${i === idx ? 0 : -1} disabled=${o.disabled} class=${cx('hq-seg__opt', i === idx && 'is-on')} onClick=${() => pick(i)}>
      ${o.icon && html`<${Icon} name=${o.icon} size=${16} />`}<span>${o.label}</span>
      ${o.count !== undefined && o.count !== null && html`<span class="hq-seg__count">${o.count}</span>`}
    </button>`)}
  </div>`;
}

/** Tabs with an underline, for switching panels inside a card or sheet. tabs: [{ id, label, count, icon }]. */
export function Tabs({ tabs = [], value, onChange, label, class: klass, ...rest }) {
  const ref = useRef(null);
  const idx = Math.max(0, tabs.findIndex((t) => t.id === value));
  const onKey = (e) => {
    const n = nextIndex(e.key, idx, tabs.length, { vertical: false });
    if (n < 0) return;
    e.preventDefault();
    if (onChange) onChange(tabs[n].id);
    const el = ref.current && ref.current.children[n];
    if (el) el.focus();
  };
  return html`<div class=${cx('hq-tabs', klass)} role="tablist" aria-label=${label} ref=${ref} onKeyDown=${onKey} ...${rest}>
    ${tabs.map((t, i) => html`<button key=${t.id} type="button" role="tab" aria-selected=${i === idx} tabindex=${i === idx ? 0 : -1}
      class=${cx('hq-tabs__tab', i === idx && 'is-on')} onClick=${() => onChange && onChange(t.id)}>
      ${t.icon && html`<${Icon} name=${t.icon} size=${16} />`}<span>${t.label}</span>
      ${t.count !== undefined && t.count !== null && html`<span class="hq-tabs__count">${t.count}</span>`}
    </button>`)}
  </div>`;
}

// ---------------------------------------------------------------- Choices

/** An iOS switch with a label and an optional hint underneath. */
export function Toggle({ checked, onChange, label, hint, disabled, class: klass, ...rest }) {
  const id = useId();
  const sw = html`<button type="button" role="switch" id=${id} aria-checked=${!!checked} disabled=${disabled}
    aria-label=${label ? undefined : rest['aria-label']} aria-describedby=${hint ? `${id}-hint` : undefined}
    class=${cx('hq-switch', checked && 'is-on')} onClick=${() => onChange && onChange(!checked)}><span class="hq-switch__knob"></span></button>`;
  if (!label) return html`<span class=${cx('hq-toggle hq-toggle--bare', klass)} ...${rest}>${sw}</span>`;
  return html`<div class=${cx('hq-toggle', disabled && 'is-disabled', klass)} ...${rest}>
    <label class="hq-toggle__text" for=${id}>
      <span class="hq-toggle__label">${label}</span>
      ${hint && html`<span class="hq-toggle__hint" id=${`${id}-hint`}>${hint}</span>`}
    </label>
    ${sw}
  </div>`;
}

export function Checkbox({ checked, onChange, label, hint, disabled, indeterminate, class: klass, ...rest }) {
  const id = useId();
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate; }, [indeterminate]);
  return html`<div class=${cx('hq-check', disabled && 'is-disabled', klass)}>
    <span class="hq-check__box">
      <input ref=${ref} id=${id} type="checkbox" checked=${!!checked} disabled=${disabled}
        aria-describedby=${hint ? `${id}-hint` : undefined} onChange=${(e) => onChange && onChange(e.currentTarget.checked)} ...${rest} />
      <${Icon} name=${indeterminate ? 'minus' : 'check'} size=${14} stroke=${3} class="hq-check__mark" />
    </span>
    ${(label || hint) && html`<label class="hq-check__text" for=${id}>
      ${label && html`<span class="hq-check__label">${label}</span>`}
      ${hint && html`<span class="hq-check__hint" id=${`${id}-hint`}>${hint}</span>`}
    </label>`}
  </div>`;
}

/** options: [{ value, label, hint, disabled }]. */
export function Radio({ options = [], value, onChange, label, row, class: klass, ...rest }) {
  const name = useId();
  return html`<div class=${cx('hq-radio', row && 'hq-radio--row', klass)} role="radiogroup" aria-label=${label} ...${rest}>
    ${options.map((o) => {
      const id = `${name}-${o.value}`;
      return html`<div key=${String(o.value)} class=${cx('hq-radio__opt', o.disabled && 'is-disabled')}>
        <span class="hq-radio__dot"><input type="radio" id=${id} name=${name} value=${o.value} checked=${o.value === value}
          disabled=${o.disabled} onChange=${() => onChange && onChange(o.value)} /></span>
        <label class="hq-radio__text" for=${id}>
          <span class="hq-radio__label">${o.label}</span>
          ${o.hint && html`<span class="hq-radio__hint">${o.hint}</span>`}
        </label>
      </div>`;
    })}
  </div>`;
}

// ---------------------------------------------------------------- Fields

const FieldCtx = createContext(null);
function useField() { return useContext(FieldCtx) || {}; }
function fieldProps(f) {
  return {
    id: f.id,
    'aria-describedby': [f.hint && `${f.id}-hint`, f.error && `${f.id}-err`].filter(Boolean).join(' ') || undefined,
    'aria-invalid': f.error ? 'true' : undefined,
  };
}

/** A label above a control, with an optional hint and an error. The control inside is linked to the label. */
export function Field({ label, hint, error, optional, children, class: klass, ...rest }) {
  const id = useId();
  return html`<div class=${cx('hq-field', error && 'is-invalid', klass)} ...${rest}>
    ${label && html`<label class="hq-field__label" for=${id}>${label}${optional && html`<span class="hq-field__opt"> (optional)</span>`}</label>`}
    <${FieldCtx.Provider} value=${{ id, hint: !!hint, error: !!error }}>${children}<//>
    ${error ? html`<p class="hq-field__error" id=${`${id}-err`} role="alert"><${Icon} name="circle-alert" size=${15} />${error}</p>` : null}
    ${hint && html`<p class="hq-field__hint" id=${`${id}-hint`}>${hint}</p>`}
  </div>`;
}

/**
 * A text box. `onInput` gets the string. class and style go on the wrapper; other props (name, aria-*, inputMode,
 * maxLength...) go on the <input> itself.
 */
export function Input({
  value, onInput, type = 'text', placeholder, icon, prefix, suffix, clearable, disabled, autofocus, onEnter,
  class: klass, style, inputRef, onKeyDown, ...rest
}) {
  const f = useField();
  const ref = useRef(null);
  useEffect(() => { if (autofocus && ref.current) ref.current.focus(); }, []);
  const setRef = (el) => { ref.current = el; if (typeof inputRef === 'function') inputRef(el); else if (inputRef) inputRef.current = el; };
  const hasValue = value !== undefined && value !== null && value !== '';
  return html`<div class=${cx('hq-input', disabled && 'is-disabled', klass)} style=${style}>
    ${icon && html`<${Icon} name=${icon} size=${18} class="hq-input__icon" />`}
    ${prefix && html`<span class="hq-input__affix">${prefix}</span>`}
    <input ref=${setRef} class="hq-input__el" type=${type} value=${value ?? ''} placeholder=${placeholder} disabled=${disabled}
      ...${fieldProps(f)} data-autofocus=${autofocus ? '' : undefined}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)}
      onKeyDown=${(e) => { if (onKeyDown) onKeyDown(e); if (e.key === 'Enter' && onEnter && !e.isComposing) onEnter(e.currentTarget.value, e); }}
      ...${rest} />
    ${clearable && hasValue && !disabled && html`<button type="button" class="hq-input__clear" aria-label="Clear"
      onClick=${() => { if (onInput) onInput(''); if (ref.current) ref.current.focus(); }}><${Icon} name="x" size=${14} stroke=${2.5} /></button>`}
    ${suffix && html`<span class="hq-input__affix">${suffix}</span>`}
  </div>`;
}

export function Textarea({ value, onInput, rows = 4, autosize, maxLength, placeholder, disabled, class: klass, style, ...rest }) {
  const f = useField();
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (!autosize || !ref.current) return;
    const el = ref.current;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value, autosize]);
  const len = String(value ?? '').length;
  return html`<div class=${cx('hq-textarea', disabled && 'is-disabled', klass)} style=${style}>
    <textarea ref=${ref} class="hq-textarea__el" rows=${rows} maxlength=${maxLength} placeholder=${placeholder} disabled=${disabled}
      value=${value ?? ''} ...${fieldProps(f)} onInput=${(e) => onInput && onInput(e.currentTarget.value)} ...${rest}></textarea>
    ${maxLength && html`<span class=${cx('hq-textarea__count', len > maxLength * 0.9 && 'is-near')} aria-live="polite">${len} of ${maxLength}</span>`}
  </div>`;
}

/** A native select, styled. options: [{ value, label, disabled }]. */
export function Select({ value, onChange, options = [], placeholder, disabled, class: klass, style, ...rest }) {
  const f = useField();
  return html`<div class=${cx('hq-select', disabled && 'is-disabled', klass)} style=${style}>
    <select class="hq-select__el" disabled=${disabled} ...${fieldProps(f)}
      onChange=${(e) => { const o = options[e.currentTarget.selectedIndex - (placeholder ? 1 : 0)]; if (onChange && o) onChange(o.value); }} ...${rest}>
      ${placeholder && html`<option value="" disabled selected=${value === undefined || value === null || value === ''}>${placeholder}</option>`}
      ${options.map((o) => html`<option key=${String(o.value)} value=${String(o.value)} disabled=${o.disabled} selected=${o.value === value}>${o.label}</option>`)}
    </select>
    <${Icon} name="chevrons-up-down" size=${16} class="hq-select__chev" />
  </div>`;
}

/** Dollars typed, cents out. onChange gets integer cents, or null when empty. */
export function MoneyInput({ cents, onChange, placeholder = '0.00', ...rest }) {
  const show = (c) => (c === null || c === undefined || Number.isNaN(c) ? '' : (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }));
  const [text, setText] = useState(show(cents));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(show(cents)); }, [cents]);
  const parse = (s) => {
    if (/[^0-9.,$\s]/.test(String(s))) return null; // letters are a slip, not a number
    const clean = String(s).replace(/[^0-9.]/g, '');
    if (!clean) return null;
    const [d, c = ''] = clean.split('.');
    const n = Number(d || 0) * 100 + Number((c + '00').slice(0, 2));
    return Number.isFinite(n) ? n : null;
  };
  return html`<${Input} prefix="$" inputMode="decimal" value=${text} placeholder=${placeholder} autocomplete="off"
    onFocus=${() => { focused.current = true; }}
    onBlur=${() => { focused.current = false; setText(show(parse(text))); }}
    onInput=${(s) => { setText(s); if (onChange) onChange(parse(s)); }} ...${rest} />`;
}

/** A date (YYYY-MM-DD). */
export function DateInput({ value, onChange, min, max, ...rest }) {
  return html`<${Input} type="date" value=${value || ''} min=${min} max=${max} onInput=${(v) => onChange && onChange(v || null)} ...${rest} />`;
}

/** A time (HH:MM, 24 hour). */
export function TimeInput({ value, onChange, step = 300, ...rest }) {
  return html`<${Input} type="time" value=${value || ''} step=${step} onInput=${(v) => onChange && onChange(v || null)} ...${rest} />`;
}

export function SearchInput({ value, onInput, placeholder = 'Search', ...rest }) {
  return html`<${Input} type="search" icon="search" clearable value=${value} onInput=${onInput} placeholder=${placeholder}
    aria-label=${rest['aria-label'] || placeholder} enterkeyhint="search" class=${cx('hq-input--search', rest.class)} ...${rest} />`;
}

export function Slider({ value = 0, min = 0, max = 100, step = 1, onChange, label, format, disabled, class: klass, style, ...rest }) {
  const f = useField();
  const p = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return html`<div class=${cx('hq-slider', disabled && 'is-disabled', klass)} style=${style}>
    <input type="range" class="hq-slider__el" min=${min} max=${max} step=${step} value=${value} disabled=${disabled}
      aria-label=${label} aria-valuetext=${format ? format(value) : undefined} ...${fieldProps(f)}
      style=${{ '--p': `${p}%` }} onInput=${(e) => onChange && onChange(Number(e.currentTarget.value))} ...${rest} />
    ${format && html`<output class="hq-slider__out">${format(value)}</output>`}
  </div>`;
}

/** Pick one of the nine pastel tones. */
export function TonePicker({ value, onChange, label = 'Colour', class: klass, ...rest }) {
  const idx = Math.max(0, TONES.indexOf(value));
  const ref = useRef(null);
  const onKey = (e) => {
    const n = nextIndex(e.key, idx, TONES.length);
    if (n < 0) return;
    e.preventDefault();
    if (onChange) onChange(TONES[n]);
    const el = ref.current && ref.current.children[n];
    if (el) el.focus();
  };
  return html`<div class=${cx('hq-tones', klass)} role="radiogroup" aria-label=${label} ref=${ref} onKeyDown=${onKey} ...${rest}>
    ${TONES.map((t, i) => html`<button key=${t} type="button" role="radio" aria-checked=${t === value} aria-label=${TONE_LABELS[t]}
      data-tip=${TONE_LABELS[t]} tabindex=${i === idx ? 0 : -1} class=${cx('hq-tones__swatch', t === value && 'is-on')} data-tone=${t}
      onClick=${() => onChange && onChange(t)}>${t === value && html`<${Icon} name="check" size=${16} stroke=${3} />`}</button>`)}
  </div>`;
}

/** A filter or choice chip. With onClick it is a toggle button (aria-pressed = selected); onRemove adds an x. */
export function Chip({ selected, onClick, icon, count, tone, onRemove, children, disabled, class: klass, ...rest }) {
  const cls = cx('hq-chip', selected && 'is-selected', onRemove && 'hq-chip--removable', klass);
  const body = html`${icon && html`<${Icon} name=${icon} size=${16} />`}<span class="hq-chip__label">${children}</span>
    ${count !== undefined && count !== null && html`<span class="hq-chip__count">${count}</span>`}`;
  const remove = onRemove && html`<button type="button" class="hq-chip__x" aria-label=${`Remove ${typeof children === 'string' ? children : ''}`.trim()}
    onClick=${(e) => { e.stopPropagation(); onRemove(); }}><${Icon} name="x" size=${14} stroke=${2.5} /></button>`;
  if (onClick) {
    return html`<span class=${cls} data-tone=${toneOf(tone)} ...${rest}>
      <button type="button" class="hq-chip__btn" aria-pressed=${!!selected} disabled=${disabled} onClick=${onClick}>${body}</button>${remove}
    </span>`;
  }
  return html`<span class=${cls} data-tone=${toneOf(tone)} ...${rest}><span class="hq-chip__btn">${body}</span>${remove}</span>`;
}

// ---------------------------------------------------------------- Date range

const PRESET_LABELS = {
  today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', mtd: 'This month', qtd: 'This quarter', ytd: 'This year',
  cycle: 'This election cycle', all: 'All time', custom: 'Pick dates',
};
const pad = (n) => String(n).padStart(2, '0');
function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * The from and to dates for a preset, in the campaign's time zone. `cycle` starts on January 1 of the last odd-numbered
 * year (the usual two-year cycle) unless `cycleStart` is given. `all` gives from = null.
 */
export function rangeFor(preset, { today = todayKey(), cycleStart } = {}) {
  const [y, m] = today.split('-').map(Number);
  switch (preset) {
    case 'today': return { from: today, to: today };
    case '7d': return { from: addDays(today, -6), to: today };
    case '30d': return { from: addDays(today, -29), to: today };
    case 'mtd': return { from: `${y}-${pad(m)}-01`, to: today };
    case 'qtd': return { from: `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`, to: today };
    case 'ytd': return { from: `${y}-01-01`, to: today };
    case 'cycle': return { from: cycleStart || `${y % 2 ? y : y - 1}-01-01`, to: today };
    case 'all': return { from: null, to: today };
    default: return null;
  }
}

/** value: { preset, from, to }. onChange gets the same shape with from and to filled in. */
export function DateRange({ value, onChange, presets = ['7d', '30d', 'mtd', 'qtd', 'ytd', 'cycle', 'all', 'custom'], cycleStart, class: klass, ...rest }) {
  const v = value || { preset: '30d' };
  const [from, setFrom] = useState(v.from || '');
  const [to, setTo] = useState(v.to || '');
  useEffect(() => { setFrom(v.from || ''); setTo(v.to || ''); }, [v.from, v.to]);
  const label = v.preset === 'custom' && v.from && v.to ? `${fmtDate(v.from)} to ${fmtDate(v.to)}` : PRESET_LABELS[v.preset] || 'Pick dates';
  const choose = (p, close) => {
    if (p === 'custom') return;
    const r = rangeFor(p, { cycleStart });
    if (onChange) onChange({ preset: p, ...r });
    close();
  };
  const bad = from && to && from > to;
  const trigger = html`<${Button} icon="calendar-days" iconRight="chevron-down" class="hq-daterange__btn">${label}<//>`;
  return html`<${Popover} trigger=${trigger} align="start" class=${cx('hq-daterange', klass)} label="Date range" ...${rest}>
    ${(close) => html`<div class="hq-daterange__panel">
      <div class="hq-daterange__list" role="listbox" aria-label="Date range">
        ${presets.filter((p) => p !== 'custom').map((p) => html`<button key=${p} type="button" role="option" aria-selected=${v.preset === p}
          class=${cx('hq-menu__item', v.preset === p && 'is-checked')} onClick=${() => choose(p, close)}>
          <span class="hq-menu__label">${PRESET_LABELS[p]}</span>${v.preset === p && html`<${Icon} name="check" size=${16} class="hq-menu__check" />`}
        </button>`)}
      </div>
      ${presets.includes('custom') && html`<div class="hq-daterange__custom">
        <p class="hq-daterange__title">Pick dates</p>
        <div class="hq-daterange__fields">
          <${Field} label="From"><${DateInput} value=${from} max=${to || undefined} onChange=${(x) => setFrom(x || '')} /><//>
          <${Field} label="To" error=${bad ? 'The end is before the start.' : null}><${DateInput} value=${to} min=${from || undefined} onChange=${(x) => setTo(x || '')} /><//>
        </div>
        <${Button} variant="primary" full disabled=${!from || !to || bad}
          onClick=${() => { if (onChange) onChange({ preset: 'custom', from, to }); close(); }}>Show these dates<//>
      </div>`}
    </div>`}
  <//>`;
}

// ---------------------------------------------------------------- Floating layer (menus and popovers)

/** Place a floating panel next to its trigger, flipping above when there is no room below. */
function useFloating(open, triggerRef, panelRef, align = 'start') {
  const [pos, setPos] = useState(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return undefined; }
    const place = () => {
      const t = triggerRef.current; const p = panelRef.current;
      if (!t || !p) return;
      const r = t.getBoundingClientRect();
      const pw = p.offsetWidth; const ph = p.offsetHeight;
      const vw = window.innerWidth; const vh = window.innerHeight;
      let left = align === 'end' ? r.right - pw : align === 'center' ? r.left + r.width / 2 - pw / 2 : r.left;
      left = Math.max(8, Math.min(left, vw - pw - 8));
      let top = r.bottom + 8;
      if (top + ph > vh - 8 && r.top - ph - 8 > 8) top = r.top - ph - 8;
      top = Math.max(8, Math.min(top, vh - ph - 8));
      setPos({ left, top, origin: top < r.top ? 'bottom' : 'top' });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);
  return pos;
}

/** Wrap the trigger so it opens the panel (a vnode gets the handlers cloned in; anything else is wrapped in a span). */
function Trigger({ trigger, open, onToggle, refEl, popup, controls }) {
  const handlers = {
    onClick: (e) => { if (trigger && trigger.props && trigger.props.onClick) trigger.props.onClick(e); onToggle(); },
    'aria-haspopup': popup, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': open ? controls : undefined,
  };
  return html`<span class="hq-trigger" ref=${refEl}>${isValidElement(trigger) ? cloneElement(trigger, handlers) : html`<button type="button" class="hq-btn hq-btn--secondary hq-btn--md" ...${handlers}>${trigger}</button>`}</span>`;
}

/** items: [{ label, icon, onClick, href, danger, checked, disabled, hint } | 'divider']. Arrow keys, Home, End, Escape. */
export function Menu({ trigger, items = [], align = 'start', label, width, class: klass, ...rest }) {
  const [open, setOpen] = useState(false);
  const tRef = useRef(null); const pRef = useRef(null);
  const id = useId();
  const pos = useFloating(open, tRef, pRef, align);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) { const b = tRef.current && tRef.current.querySelector('button, a'); if (b) b.focus(); }
  };
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => { const first = pRef.current && pRef.current.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'); if (first) first.focus(); }, 20);
    const onDown = (e) => { if (pRef.current && !pRef.current.contains(e.target) && !tRef.current.contains(e.target)) close(false); };
    const onEsc = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onEsc);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onEsc); };
  }, [open]);
  const onKey = (e) => {
    const list = [...pRef.current.querySelectorAll('[role^="menuitem"]:not([aria-disabled="true"])')];
    const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') { close(false); return; }
    const n = nextIndex(e.key, i, list.length, { horizontal: false });
    if (n >= 0) { e.preventDefault(); list[n].focus(); return; }
    if (e.key.length === 1 && /\S/.test(e.key)) {
      const k = e.key.toLowerCase();
      const hit = list.find((el, j) => j > i && el.textContent.trim().toLowerCase().startsWith(k)) || list.find((el) => el.textContent.trim().toLowerCase().startsWith(k));
      if (hit) hit.focus();
    }
  };
  const run = (it) => {
    if (it.disabled) return;
    close(!it.href);
    if (it.onClick) it.onClick();
    if (it.href) { if (isAppHref(it.href)) navigate(it.href); else window.open(it.href, '_blank', 'noopener'); }
  };
  return html`<span class=${cx('hq-menu', klass)} ...${rest}>
    <${Trigger} trigger=${trigger} open=${open} onToggle=${() => setOpen((o) => !o)} refEl=${tRef} popup="menu" controls=${id} />
    ${open && html`<${Portal}><div class="hq-float hq-menu__list" role="menu" id=${id} aria-label=${label} ref=${pRef} onKeyDown=${onKey}
      style=${{ left: pos ? pos.left : -9999, top: pos ? pos.top : 0, width, transformOrigin: pos && pos.origin === 'bottom' ? 'bottom' : 'top' }}
      data-ready=${pos ? '' : undefined}>
      ${items.map((it, i) => (it === 'divider'
        ? html`<div key=${i} class="hq-menu__div" role="separator"></div>`
        : html`<button key=${i} type="button" role=${it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked=${it.checked !== undefined ? !!it.checked : undefined} aria-disabled=${it.disabled ? 'true' : undefined} tabindex="-1"
            class=${cx('hq-menu__item', it.danger && 'is-danger', it.disabled && 'is-disabled')} onClick=${() => run(it)}>
            ${it.icon ? html`<${Icon} name=${it.icon} size=${18} class="hq-menu__icon" />` : null}
            <span class="hq-menu__text"><span class="hq-menu__label">${it.label}</span>${it.hint && html`<span class="hq-menu__hint">${it.hint}</span>`}</span>
            ${it.checked ? html`<${Icon} name="check" size=${16} class="hq-menu__check" />` : null}
          </button>`))}
    </div><//>`}
  </span>`;
}

/** A small floating panel next to its trigger. `children` may be a function of close. */
export function Popover({ trigger, align = 'start', label, children, class: klass, open: openProp, onOpenChange, ...rest }) {
  const [openState, setOpenState] = useState(false);
  const open = openProp !== undefined ? openProp : openState;
  const setOpen = (v) => { const next = typeof v === 'function' ? v(open) : v; if (openProp === undefined) setOpenState(next); if (onOpenChange) onOpenChange(next); };
  const tRef = useRef(null); const pRef = useRef(null);
  const id = useId();
  const pos = useFloating(open, tRef, pRef, align);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) { const b = tRef.current && tRef.current.querySelector('button, a'); if (b) b.focus(); }
  };
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => {
      const p = pRef.current;
      const first = p && (p.querySelector('[data-autofocus]') || p.querySelector('[aria-selected="true"], button, a[href], input, select, textarea'));
      if (first) first.focus();
    }, 20);
    const onDown = (e) => { if (pRef.current && !pRef.current.contains(e.target) && !tRef.current.contains(e.target)) close(false); };
    const onEsc = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onEsc);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onEsc); };
  }, [open]);
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  return html`<span class=${cx('hq-popover', klass)} ...${rest}>
    <${Trigger} trigger=${trigger} open=${open} onToggle=${() => setOpen((o) => !o)} refEl=${tRef} popup="dialog" controls=${id} />
    ${open && html`<${Portal}><div class="hq-float hq-popover__panel" role="dialog" aria-label=${label} id=${id} ref=${pRef} onKeyDown=${onKey}
      style=${{ left: pos ? pos.left : -9999, top: pos ? pos.top : 0, transformOrigin: pos && pos.origin === 'bottom' ? 'bottom' : 'top' }}
      data-ready=${pos ? '' : undefined}>
      ${typeof children === 'function' ? children(close) : children}
    </div><//>`}
  </span>`;
}

// ---------------------------------------------------------------- Files and copying

export function FileDrop({ accept, multiple, onFiles, title = 'Drop a file here', hint, busy, disabled, class: klass, ...rest }) {
  const [over, setOver] = useState(false);
  const id = useId();
  const take = (list) => { const files = [...(list || [])]; if (files.length && onFiles && !busy) onFiles(multiple ? files : [files[0]]); };
  return html`<div class=${cx('hq-drop', over && 'is-over', busy && 'is-busy', disabled && 'is-disabled', klass)}
    onDragOver=${(e) => { e.preventDefault(); if (!busy && !disabled) setOver(true); }} onDragLeave=${() => setOver(false)}
    onDrop=${(e) => { e.preventDefault(); setOver(false); if (!disabled) take(e.dataTransfer.files); }} ...${rest}>
    <input id=${id} type="file" class="hq-sr hq-drop__input" accept=${accept} multiple=${multiple} disabled=${busy || disabled}
      onChange=${(e) => { take(e.currentTarget.files); e.currentTarget.value = ''; }} />
    <label for=${id} class="hq-drop__body">
      <span class="hq-drop__icon">${busy ? html`<${Spinner} size=${22} />` : html`<${Icon} name="upload" size=${22} />`}</span>
      <span class="hq-drop__title">${busy ? 'Working on it' : title}</span>
      <span class="hq-drop__hint">${hint || (multiple ? 'Or click to choose files' : 'Or click to choose a file')}</span>
    </label>
  </div>`;
}

export function CopyButton({ text, label = 'Copy', size = 'sm', variant = 'secondary', class: klass, ...rest }) {
  const [done, setDone] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(String(text ?? '')); ok = true; } catch {
      const ta = document.createElement('textarea');
      ta.value = String(text ?? ''); ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) { setDone(true); clearTimeout(timer.current); timer.current = setTimeout(() => setDone(false), 1600); }
  };
  return html`<${Button} size=${size} variant=${variant} icon=${done ? 'check' : 'copy'} onClick=${copy} class=${cx('hq-copy', done && 'is-done', klass)} ...${rest}>
    <span aria-live="polite">${done ? 'Copied' : label}</span>
  <//>`;
}

// ---------------------------------------------------------------- Steps

/** Numbered steps for a real sequence (setup, a wizard). steps: [{ label }] or strings. onStep lets people go back. */
export function Stepper({ steps = [], current = 0, onStep, class: klass, ...rest }) {
  const phone = usePhone();
  return html`<ol class=${cx('hq-stepper', phone && 'hq-stepper--compact', klass)} ...${rest}>
    ${steps.map((s, i) => {
      const label = typeof s === 'string' ? s : s.label;
      const state = i < current ? 'done' : i === current ? 'current' : 'todo';
      const canGo = onStep && i < current;
      const inner = html`<span class="hq-stepper__num" aria-hidden="true">${state === 'done' ? html`<${Icon} name="check" size=${14} stroke=${3} />` : i + 1}</span>
        <span class="hq-stepper__label">${label}</span>`;
      return html`<li key=${i} class=${cx('hq-stepper__step', `is-${state}`)} aria-current=${state === 'current' ? 'step' : undefined}>
        ${canGo ? html`<button type="button" class="hq-stepper__btn" onClick=${() => onStep(i)}>${inner}<span class="hq-sr"> (go back to this step)</span></button>` : html`<span class="hq-stepper__btn">${inner}</span>`}
      </li>`;
    })}
  </ol>`;
}
