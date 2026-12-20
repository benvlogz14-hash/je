// Controls: segmented control, switch, fields and inputs.
import { html, cx, useRef, useLayoutEffect, useState, useId, toChildArray, cloneElement } from '/js/lib/html.js';
import { Icon } from './core.js';

// iOS segmented control. The white thumb glides to the chosen option.
export function Segmented({ options = [], value, onChange, size = 'md', full, label, class: c, style, ...rest }) {
  const wrap = useRef(null);
  const [thumb, setThumb] = useState(null);
  const measure = () => {
    if (!wrap.current) return;
    const el = wrap.current.querySelector('[aria-checked="true"]');
    if (el) setThumb({ x: el.offsetLeft, w: el.offsetWidth });
  };
  useLayoutEffect(measure, [value, options.length]);
  useLayoutEffect(() => {
    if (!wrap.current || !window.ResizeObserver) return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const onKey = (e) => {
    const i = options.findIndex((o) => o.value === value);
    let n = i;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = Math.min(options.length - 1, i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = Math.max(0, i - 1);
    else return;
    e.preventDefault();
    onChange && onChange(options[n].value);
    requestAnimationFrame(() => { const b = wrap.current.querySelectorAll('button')[n]; b && b.focus(); });
  };
  return html`<div ref=${wrap} class=${cx('hq-seg', 'hq-seg--' + size, full && 'hq-seg--full', c)} style=${style}
    role="radiogroup" aria-label=${label} onKeyDown=${onKey} ...${rest}>
    ${thumb ? html`<span class="hq-seg__thumb" style=${{ transform: `translateX(${thumb.x}px)`, width: thumb.w + 'px' }} aria-hidden="true"></span>` : null}
    ${options.map((o) => {
      const on = o.value === value;
      return html`<button key=${o.value} type="button" role="radio" aria-checked=${on ? 'true' : 'false'} tabindex=${on ? 0 : -1}
        class=${cx('hq-seg__opt', on && 'is-on')} onClick=${() => onChange && onChange(o.value)}>
        ${o.icon ? html`<${Icon} name=${o.icon} size=${16} />` : null}
        <span>${o.label}</span>
        ${o.count != null ? html`<span class="hq-seg__count">${o.count}</span>` : null}
      </button>`;
    })}
  </div>`;
}

export function Tabs({ tabs = [], value, onChange, class: c }) {
  return html`<${Segmented} class=${c} value=${value} onChange=${onChange}
    options=${tabs.map((t) => ({ value: t.id, label: t.label, count: t.count, icon: t.icon }))} />`;
}

export function Toggle({ checked, onChange, label, hint, disabled, class: c, style, ...rest }) {
  const id = useId();
  const sw = html`<button type="button" role="switch" id=${id} aria-checked=${checked ? 'true' : 'false'} disabled=${disabled}
    aria-label=${label ? undefined : rest['aria-label']} aria-describedby=${hint ? id + 'h' : undefined}
    class=${cx('hq-switch', checked && 'is-on')} onClick=${() => onChange && onChange(!checked)}>
    <span class="hq-switch__knob"></span></button>`;
  if (!label) return html`<span class=${cx('hq-toggle', 'hq-toggle--bare', c)} style=${style}>${sw}</span>`;
  return html`<div class=${cx('hq-toggle', disabled && 'is-disabled', c)} style=${style}>
    <label class="hq-toggle__text" for=${id}>
      <span class="hq-toggle__label">${label}</span>
      ${hint ? html`<span class="hq-toggle__hint" id=${id + 'h'}>${hint}</span>` : null}
    </label>
    ${sw}
  </div>`;
}

export function Checkbox({ checked, onChange, label, hint, disabled, class: c }) {
  return html`<label class=${cx('hq-check', disabled && 'is-disabled', c)}>
    <input type="checkbox" class="hq-check__el" checked=${checked} disabled=${disabled} onChange=${(e) => onChange && onChange(e.currentTarget.checked)} />
    <span class="hq-check__box" aria-hidden="true"><${Icon} name="check" size=${14} stroke=${3} /></span>
    <span class="hq-check__text"><span>${label}</span>${hint ? html`<span class="hq-check__hint">${hint}</span>` : null}</span>
  </label>`;
}

export function Radio({ options = [], value, onChange, name, class: c }) {
  const auto = useId();
  const n = name || auto;
  return html`<div class=${cx('hq-radio', c)} role="radiogroup">
    ${options.map((o) => html`<label key=${o.value} class="hq-check hq-check--radio">
      <input type="radio" class="hq-check__el" name=${n} checked=${o.value === value} onChange=${() => onChange && onChange(o.value)} />
      <span class="hq-check__box" aria-hidden="true"></span>
      <span class="hq-check__text"><span>${o.label}</span>${o.hint ? html`<span class="hq-check__hint">${o.hint}</span>` : null}</span>
    </label>`)}
  </div>`;
}

// Field: a label over one input. The first input inside gets the label's id.
export function Field({ label, hint, error, optional, children, class: c, style }) {
  const id = useId();
  const kids = toChildArray(children).map((k, i) => (i === 0 && k && k.props ? cloneElement(k, { id, 'aria-invalid': error ? 'true' : undefined, 'aria-describedby': hint || error ? id + 'd' : undefined }) : k));
  return html`<div class=${cx('hq-field', error && 'has-error', c)} style=${style}>
    <label class="hq-field__label" for=${id}>${label}${optional ? html`<span class="hq-field__opt"> (optional)</span>` : null}</label>
    ${kids}
    ${error ? html`<span class="hq-field__error" id=${id + 'd'}><${Icon} name="circle-alert" size=${14} /> ${error}</span>`
      : hint ? html`<span class="hq-field__hint" id=${id + 'd'}>${hint}</span>` : null}
  </div>`;
}

export function Input({ value = '', onInput, type = 'text', placeholder, icon, prefix, suffix, clearable, disabled, autofocus, onEnter, id, class: c, style, ...rest }) {
  const ref = useRef(null);
  return html`<span class=${cx('hq-input', disabled && 'is-disabled', c)} style=${style} onClick=${() => ref.current && ref.current.focus()}>
    ${icon ? html`<${Icon} name=${icon} size=${18} class="hq-input__icon" />` : null}
    ${prefix ? html`<span class="hq-input__affix">${prefix}</span>` : null}
    <input ref=${ref} id=${id} class="hq-input__el" type=${type} value=${value} placeholder=${placeholder} disabled=${disabled} autofocus=${autofocus}
      onInput=${(e) => onInput && onInput(e.currentTarget.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && onEnter) onEnter(e.currentTarget.value); }} ...${rest} />
    ${suffix ? html`<span class="hq-input__affix">${suffix}</span>` : null}
    ${clearable && value ? html`<button type="button" class="hq-input__clear" aria-label="Clear" onClick=${(e) => { e.stopPropagation(); onInput && onInput(''); ref.current && ref.current.focus(); }}>
      <${Icon} name="x" size=${14} stroke=${2.6} /></button>` : null}
  </span>`;
}

export function Textarea({ value = '', onInput, rows = 3, autosize, maxLength, id, placeholder, class: c, style, ...rest }) {
  const onIn = (e) => {
    if (autosize) { e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = e.currentTarget.scrollHeight + 'px'; }
    onInput && onInput(e.currentTarget.value);
  };
  return html`<span class=${cx('hq-input', 'hq-input--area', c)} style=${style}>
    <textarea id=${id} class="hq-input__el" rows=${rows} maxLength=${maxLength} placeholder=${placeholder} value=${value} onInput=${onIn} ...${rest}></textarea>
    ${maxLength ? html`<span class="hq-input__count">${value.length} of ${maxLength}</span>` : null}
  </span>`;
}

export function SearchInput({ value = '', onInput, placeholder = 'Search', class: c, ...rest }) {
  return html`<${Input} class=${cx('hq-input--search', c)} type="search" icon="search" clearable value=${value} onInput=${onInput}
    placeholder=${placeholder} aria-label=${placeholder} ...${rest} />`;
}

export function Select({ value, onChange, options = [], placeholder, id, class: c, style }) {
  return html`<span class=${cx('hq-input', 'hq-input--select', c)} style=${style}>
    <select id=${id} class="hq-input__el" value=${value} onChange=${(e) => onChange && onChange(e.currentTarget.value)}>
      ${placeholder ? html`<option value="" disabled>${placeholder}</option>` : null}
      ${options.map((o) => html`<option value=${o.value}>${o.label}</option>`)}
    </select>
    <${Icon} name="chevron-down" size=${16} class="hq-input__chev" />
  </span>`;
}
