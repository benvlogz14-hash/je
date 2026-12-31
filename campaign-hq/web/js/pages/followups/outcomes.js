// What happened on this call: a name, one of five big buttons, and (only when it is needed) an amount, an email or a
// day. Each tap is saved at once, so nothing is lost if the window closes. Used in the small panel beside ActBlue and on
// the "How many calls" screen. Server: crates/followups.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { phone as phoneText, plural } from '/js/lib/format.js';
import { Button, IconButton, Icon, Field, Input, Textarea, Checkbox, toast } from '/js/ui/index.js';
import { OUTCOMES, outcomeOf, said } from './shared.js';

const AMOUNTS = [25, 50, 100, 250, 500];
const day = (n) => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const monday = () => day(((8 - new Date().getDay()) % 7) || 7);

/** `onLogged(n)`: one more call was written down (or -1: taken back). */
export function Outcomes({ onLogged, onCount }) {
  useCss('/css/pages/followups.css');
  const { data, reload } = useApi('/api/followups/today', { quiet: true });
  const items = (data && data.items) || [];
  const told = useRef(false);
  const [name, setName] = useState('');
  const [who, setWho] = useState(null); // the contact picked from the list
  const [found, setFound] = useState([]);
  const [at, setAt] = useState(-1);
  const [step, setStep] = useState(null); // the outcome being filled in
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const lastToast = useRef(null); // one "Saved" at a time, gone when calling is over
  useEffect(() => () => { if (lastToast.current) lastToast.current(); }, []);

  // Calls written down before the window was closed still count.
  useEffect(() => { if (data && !told.current) { told.current = true; if (onCount) onCount(items.length); } }, [data]);
  useEffect(() => {
    if (who || name.trim().length < 2) { setFound([]); return undefined; }
    let on = true;
    const t = setTimeout(() => api.get('/api/followups/find', { q: name.trim() }, { quiet: true }).then((r) => { if (on) { setFound(r.items); setAt(-1); } }, () => {}), 180);
    return () => { on = false; clearTimeout(t); };
  }, [name, who]);

  const pick = (p) => { setWho(p); setName(p.name); setFound([]); };
  const clear = () => { setWho(null); setName(''); setStep(null); setFound([]); };
  const save = async (outcome, more = {}) => {
    setBusy(true);
    try {
      const r = await api.post('/api/followups/results', { person_id: who ? who.id : undefined, name: name.trim(), outcome, ...more });
      if (onLogged) onLogged(1);
      clear();
      reload();
      if (lastToast.current) lastToast.current();
      lastToast.current = toast(`Saved: ${r.name}`, { tone: 'good', action: { label: 'Undo', onClick: () => undo(r.id) } });
      if (box.current) box.current.focus();
    } catch { /* toast */ }
    setBusy(false);
  };
  const undo = async (id) => { try { await api.del(`/api/followups/results/${id}`); if (onLogged) onLogged(-1); reload(); } catch { /* toast */ } };
  const tap = (id) => {
    if (!name.trim()) { toast('Type who you called first.', { tone: 'warn' }); if (box.current) box.current.focus(); return; }
    // Nothing more is needed when we already know how to write to them.
    if (who && (who.can_email || who.can_text) && (id === 'voicemail' || id === 'talked')) { save(id); return; }
    setFound([]);
    setStep(id);
  };
  const keys = (e) => {
    if (!found.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); }
    if (e.key === 'Enter') { e.preventDefault(); pick(found[Math.max(0, at)]); }
    if (e.key === 'Escape') { e.stopPropagation(); setFound([]); }
  };

  if (step) return html`<${Details} key=${step} id=${step} name=${name.trim()} who=${who} busy=${busy} onBack=${() => setStep(null)} onSave=${(m) => save(step, m)} />`;
  return html`<div class="fu-tap">
    <div class="fu-who">
      <label class="hq-field__label" for="fu-who">Who did you call?</label>
      <div class="fu-who__box">
        <input id="fu-who" ref=${box} class="fu-who__input" type="text" autocomplete="off" placeholder="Type their name" value=${name} maxlength="120"
          role="combobox" aria-expanded=${found.length > 0} aria-controls="fu-found" aria-activedescendant=${at >= 0 ? `fu-f${at}` : undefined}
          onInput=${(e) => { setWho(null); setName(e.currentTarget.value); }} onKeyDown=${keys} />
        ${who && html`<span class="fu-who__ok" title="In your contacts"><${Icon} name="check" size=${18} /></span>`}
      </div>
      ${found.length > 0 && html`<ul class="fu-found" id="fu-found" role="listbox" aria-label="People with that name">${found.map((p, i) => html`<li key=${p.id} id=${`fu-f${i}`} role="option" aria-selected=${i === at}
          class=${i === at ? 'is-at' : undefined} onPointerDown=${(e) => { e.preventDefault(); pick(p); }}>
        <strong>${p.name}</strong><span>${[p.city, p.phone && phoneText(p.phone)].filter(Boolean).join(', ') || p.email || ''}</span></li>`)}
        <li role="option" aria-selected="false" class="fu-found__new" onPointerDown=${(e) => { e.preventDefault(); setFound([]); }}><strong>Someone new</strong><span>Not one of these</span></li></ul>`}
    </div>
    <div class="fu-buttons" role="group" aria-label="What happened">
      ${OUTCOMES.map((o) => html`<button key=${o.id} type="button" class="fu-out" data-tone=${o.tone} disabled=${busy} onClick=${() => tap(o.id)}>
        <${Icon} name=${o.icon} size=${20} /><span>${o.label}</span></button>`)}
    </div>
    ${items.length > 0 && html`<details class="fu-done"><summary>${plural(items.length, 'call')} written down</summary>
      <ul>${items.map((x) => html`<li key=${x.id}><span><strong>${x.name}</strong>${said(x)}</span>
        <${IconButton} icon="x" size="sm" label=${`Take back ${x.name}`} onClick=${() => undo(x.id)} /></li>`)}</ul></details>`}
  </div>`;
}

function Details({ id, name, who, busy, onBack, onSave }) {
  const o = outcomeOf(id);
  const [amount, setAmount] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [textOk, setTextOk] = useState(false);
  const [note, setNote] = useState('');
  const [when, setWhen] = useState('');
  const [alone, setAlone] = useState(false);
  const [wrong, setWrong] = useState('');
  const box = useRef(null);
  useEffect(() => { const el = box.current && box.current.querySelector('input, button.fu-amt'); if (el) el.focus(); }, []);
  const noWay = !(who && (who.can_email || who.can_text));
  const needMail = noWay && !(who && who.email) && id !== 'declined';
  const canAskText = id !== 'declined' && !(who && (who.can_text || who.no_texts));
  const cents = Math.round(Number(String(amount).replace(/[$,\s]/g, '')) * 100);
  const save = (e) => {
    e.preventDefault();
    if (id === 'promised' && !(cents >= 100)) { setWrong('How much did they promise?'); return; }
    onSave({
      amount_cents: id === 'promised' ? cents : undefined, email: email.trim() || undefined, phone: phone.trim() || undefined,
      text_ok: textOk, note: note.trim() || undefined, callback_date: when || undefined, leave_alone: alone,
    });
  };
  // Escape goes back one step, and never puts the whole call screen away.
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onBack(); } };
  return html`<form class="fu-more" data-tone=${o.tone} ref=${box} onSubmit=${save} onKeyDown=${esc} novalidate>
    <div class="fu-more__top"><${IconButton} icon="arrow-left" label="Go back" onClick=${onBack} /><div><strong>${name}</strong><span>${o.label}</span></div></div>
    ${id === 'promised' && html`<${Field} label="How much?" error=${wrong}>
      <${Input} value=${amount} onInput=${(v) => { setAmount(v); setWrong(''); }} prefix="$" inputmode="decimal" placeholder="0" />
      <div class="fu-amts">${AMOUNTS.map((a) => html`<button key=${a} type="button" class=${`fu-amt${cents === a * 100 ? ' is-on' : ''}`} aria-pressed=${cents === a * 100} onClick=${() => { setAmount(String(a)); setWrong(''); }}>$${a}</button>`)}</div><//>`}
    ${id === 'callback' && html`<${Field} label="When?" optional>
      <div class="fu-amts">${[['Tomorrow', day(1)], ['In 2 days', day(2)], ['Monday', monday()], ['Next week', day(7)]].map(([l, d]) => html`<button key=${l} type="button" class=${`fu-amt${when === d ? ' is-on' : ''}`} aria-pressed=${when === d} onClick=${() => setWhen(when === d ? '' : d)}>${l}</button>`)}</div><//>`}
    ${needMail && html`<${Field} label="Their email" optional hint="So we can write to them."><${Input} type="email" value=${email} onInput=${setEmail} placeholder="name@example.com" /><//>`}
    ${canAskText && html`<${Checkbox} checked=${textOk} onChange=${setTextOk} label="They said OK to a text" />`}
    ${textOk && !(who && who.phone) && html`<${Field} label="Their cell number"><${Input} type="tel" value=${phone} onInput=${setPhone} placeholder="(303) 555-0100" /><//>`}
    ${id === 'declined'
      ? html`<${Checkbox} checked=${alone} onChange=${setAlone} label="They asked us not to contact them again" />`
      : html`<${Field} label="Something to remember" optional><${Textarea} value=${note} onInput=${setNote} rows=${2} maxLength=${600} placeholder="She asked about the library" /><//>`}
    <${Button} type="submit" size="lg" variant="primary" icon="check" loading=${busy}>Save<//>
  </form>`;
}
