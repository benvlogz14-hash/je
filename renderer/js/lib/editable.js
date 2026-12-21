// Click a value to change it in place: it turns into a box, Enter (or clicking away) saves, Esc puts it back.
// Used across Clients, the client page and Finance so numbers and names can be changed where they're shown.
import { html, useState, useEffect, useRef, toast } from './ui.js';
import { money } from './format.js';

const toNum = (v) => { const s = String(v ?? '').replace(/[^\d.-]/g, ''); return s === '' ? null : Number(s); };

/**
 * <Editable value onSave type="text|money|number|date|month|select|textarea" options=[{value,label}] display placeholder />
 * onSave(newValue) may return a promise; the box stays open with the error if it fails.
 */
export function Editable({ value, onSave, type = 'text', options = [], display, placeholder = 'Add', title, class: cls = '', min, max, stop = true }) {
  const [on, setOn] = useState(false);
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  useEffect(() => { if (on && box.current) { box.current.focus(); if (box.current.select && type !== 'select') box.current.select(); } }, [on]);
  const shown = display ?? (value == null || value === '' ? null : type === 'money' ? money(value) : type === 'select' ? (options.find((o) => o.value === value)?.label ?? value) : String(value));
  const open = (e) => { if (stop) e?.stopPropagation(); setV(value == null ? '' : String(value)); setOn(true); };
  const done = async (keep, val = v) => {
    if (!keep) return setOn(false);
    if (busy) return;
    let out = val;
    if (type === 'money' || type === 'number') out = toNum(val);
    if (type === 'text' || type === 'textarea') out = String(val).trim();
    if (String(out ?? '') === String(value ?? '')) return setOn(false);
    if ((type === 'money' || type === 'number') && out != null && Number.isNaN(out)) return toast('Type a number', { kind: 'warn' });
    setBusy(true);
    try { await onSave(out); setOn(false); } catch (e) { toast(e.message || 'Could not save that', { kind: 'warn' }); }
    setBusy(false);
  };
  const keys = (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); done(false); } if (e.key === 'Enter' && (type !== 'textarea' || e.ctrlKey || e.metaKey)) { e.preventDefault(); done(true); } };
  if (on) {
    const common = { ref: box, class: 'input sm editv-box', disabled: busy, value: v, onInput: (e) => setV(e.target.value), onKeyDown: keys, onBlur: () => done(true), onClick: (e) => e.stopPropagation() };
    if (type === 'select') return html`<select ...${common} class="select sm editv-box" onChange=${(e) => { setV(e.target.value); done(true, e.target.value); }}>${options.map((o) => html`<option value=${o.value}>${o.label}</option>`)}</select>`;
    if (type === 'textarea') return html`<textarea ...${common} rows="3" />`;
    return html`<input ...${common} type=${type === 'date' ? 'date' : type === 'month' ? 'month' : 'text'} inputmode=${type === 'money' || type === 'number' ? 'decimal' : undefined} placeholder=${type === 'money' ? '$' : ''} min=${min} max=${max} style=${type === 'money' || type === 'number' ? 'width:110px' : null} />`;
  }
  return html`<button type="button" class=${'editv ' + cls + (shown == null ? ' empty' : '')} title=${title || 'Click to change'} onClick=${open}>${shown ?? placeholder}<span class="editv-pen" aria-hidden="true">✎</span></button>`;
}
