// Controls: switches, segmented controls, fields and text inputs.
import { html, useRef, useEffect, useId } from '/js/lib/html.js';
import { Icon, cx } from './base.js';

export function Toggle({ checked, onChange, label, hint, disabled, class: cls, ...rest }) {
  const id = useId();
  const sw = html`<button type="button" role="switch" id=${id} class="hq-switch" aria-checked=${String(!!checked)}
    aria-label=${label ? undefined : 'Toggle'} disabled=${disabled} onClick=${() => onChange && onChange(!checked)}>
    <span class="hq-switch__knob"></span></button>`;
  if (!label) return html`<span class=${cx('hq-toggle', cls)} ...${rest}>${sw}</span>`;
  return html`<div class=${cx('hq-toggle', disabled && 'is-disabled', cls)} ...${rest}>
    <label for=${id} class="hq-toggle__text">
      <span class="hq-toggle__label">${label}</span>
      ${hint && html`<span class="hq-toggle__hint">${hint}</span>`}
    </label>
    ${sw}
  </div>`;
}

export function Checkbox({ checked, onChange, label, hint, class: cls, ...rest }) {
  return html`<label class=${cx('hq-check', cls)} ...${rest}>
    <input type="checkbox" checked=${!!checked} onChange=${(e) => onChange && onChange(e.currentTarget.checked)} />
    <span class="hq-check__box" aria-hidden="true"><${Icon} name="check" size=${14} stroke=${3} /></span>
    <span class="hq-check__text"><span>${label}</span>${hint && html`<span class="hq-toggle__hint">${hint}</span>`}</span>
  </label>`;
}

export function Radio({ options = [], value, onChange, class: cls, ...rest }) {
  const name = useId();
  return html`<div class=${cx('hq-radio', cls)} role="radiogroup" ...${rest}>
    ${options.map((o) => html`<label class="hq-check">
      <input type="radio" name=${name} checked=${o.value === value} onChange=${() => onChange && onChange(o.value)} />
      <span class="hq-check__box is-round" aria-hidden="true"></span>
      <span class="hq-check__text"><span>${o.label}</span></span>
    </label>`)}
  </div>`;
}

export function Segmented({ options = [], value, onChange, size = 'md', full, class: cls, style, ...rest }) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const n = (idx + (e.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length;
    onChange && onChange(options[n].value);
    const btns = e.currentTarget.querySelectorAll('button');
    btns[n] && btns[n].focus();
  };
  return html`<div class=${cx('hq-seg', `hq-seg--${size}`, full && 'is-full', cls)} role="radiogroup" onKeyDown=${onKey}
    style=${{ '--n': options.length, '--i': idx, ...style }} ...${rest}>
    <span class="hq-seg__thumb" aria-hidden="true"></span>
    ${options.map((o, i) => html`<button type="button" role="radio" aria-checked=${String(i === idx)} tabindex=${i === idx ? 0 : -1}
      class=${cx('hq-seg__opt', i === idx && 'is-on')} onClick=${() => onChange && onChange(o.value)}>
      ${o.icon && html`<${Icon} name=${o.icon} size=${16} />`}
      <span>${o.label}</span>
      ${o.count != null && html`<span class="hq-seg__count">${o.count}</span>`}
    </button>`)}
  </div>`;
}

export function Tabs({ tabs = [], value, onChange, class: cls, ...rest }) {
  return html`<div class=${cx('hq-tabs', cls)} role="tablist" ...${rest}>
    ${tabs.map((t) => html`<button type="button" role="tab" aria-selected=${String(t.id === value)}
      class=${cx('hq-tabs__tab', t.id === value && 'is-on')} onClick=${() => onChange && onChange(t.id)}>
      ${t.icon && html`<${Icon} name=${t.icon} size=${16} />`}<span>${t.label}</span>
      ${t.count != null && html`<span class="hq-tabs__count">${t.count}</span>`}
    </button>`)}
  </div>`;
}

export function Field({ label, hint, error, optional, children, class: cls, ...rest }) {
  return html`<label class=${cx('hq-field', error && 'has-error', cls)} ...${rest}>
    <span class="hq-field__label">${label}${optional && html`<span class="hq-field__opt"> (optional)</span>`}</span>
    ${children}
    ${error ? html`<span class="hq-field__error"><${Icon} name="circle-alert" size=${14} />${error}</span>`
      : hint && html`<span class="hq-field__hint">${hint}</span>`}
  </label>`;
}

export function Input({ value, onInput, type = 'text', placeholder, icon, prefix, suffix, clearable, disabled,
  autofocus, onEnter, class: cls, style, ...rest }) {
  const ref = useRef();
  useEffect(() => { if (autofocus && ref.current) ref.current.focus(); }, []);
  return html`<span class=${cx('hq-input', disabled && 'is-disabled', cls)} style=${style}>
    ${icon && html`<${Icon} name=${icon} size=${18} class="hq-input__icon" />`}
    ${prefix && html`<span class="hq-input__affix">${prefix}</span>`}
    <input ref=${ref} type=${type} value=${value ?? ''} placeholder=${placeholder} disabled=${disabled}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(e.currentTarget.value); } }} ...${rest} />
    ${suffix && html`<span class="hq-input__affix">${suffix}</span>`}
    ${clearable && value && html`<button type="button" class="hq-input__clear" aria-label="Clear" onClick=${() => onInput && onInput('')}>
      <${Icon} name="x" size=${14} stroke=${2.5} /></button>`}
  </span>`;
}

export function SearchInput({ value, onInput, placeholder = 'Search', class: cls, ...rest }) {
  return html`<${Input} class=${cx('hq-input--search', cls)} type="search" icon="search" value=${value} onInput=${onInput}
    placeholder=${placeholder} clearable aria-label=${placeholder} ...${rest} />`;
}

export function Textarea({ value, onInput, rows = 3, autosize, maxLength, class: cls, ...rest }) {
  const ref = useRef();
  useEffect(() => {
    if (autosize && ref.current) { ref.current.style.height = 'auto'; ref.current.style.height = ref.current.scrollHeight + 'px'; }
  }, [value, autosize]);
  return html`<span class=${cx('hq-input hq-input--area', cls)}>
    <textarea ref=${ref} rows=${rows} maxLength=${maxLength} value=${value ?? ''}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)} ...${rest}></textarea>
  </span>`;
}

export function Select({ value, onChange, options = [], placeholder, class: cls, ...rest }) {
  return html`<span class=${cx('hq-input hq-input--select', cls)}>
    <select value=${value ?? ''} onChange=${(e) => onChange && onChange(e.currentTarget.value)} ...${rest}>
      ${placeholder && html`<option value="" disabled>${placeholder}</option>`}
      ${options.map((o) => html`<option value=${o.value}>${o.label}</option>`)}
    </select>
    <${Icon} name="chevron-down" size=${16} class="hq-input__chev" />
  </span>`;
}

export function MoneyInput({ cents, onChange, ...rest }) {
  const v = cents == null || cents === '' ? '' : String(Math.round(cents) / 100);
  return html`<${Input} prefix="$" inputmode="decimal" value=${v} ...${rest}
    onInput=${(s) => { const n = parseFloat(s.replace(/[^0-9.]/g, '')); onChange && onChange(isNaN(n) ? null : Math.round(n * 100)); }} />`;
}

export function DateInput({ value, onChange, ...rest }) {
  return html`<${Input} type="date" value=${value} onInput=${onChange} ...${rest} />`;
}

export function TimeInput({ value, onChange, ...rest }) {
  return html`<${Input} type="time" value=${value} onInput=${onChange} ...${rest} />`;
}

export function Slider({ value, min = 0, max = 100, step = 1, onChange, class: cls, ...rest }) {
  const p = ((value - min) / (max - min)) * 100;
  return html`<input type="range" class=${cx('hq-slider', cls)} min=${min} max=${max} step=${step} value=${value}
    style=${{ '--p': p + '%' }} onInput=${(e) => onChange && onChange(Number(e.currentTarget.value))} ...${rest} />`;
}
