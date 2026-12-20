// New client in one short form: name, what they pay (and optionally what it grows to), the main contact. Everything
// else (posting times, look, accounts) can be set later on their page.
import { html, useState, Button, Modal, Field, Seg, act } from '../lib/ui.js';
import { api } from '../lib/api.js';

export function QuickClient({ onClose }) {
  const [f, setF] = useState({ name: '', type: 'creator', amount: '', grow: false, to: '', months: '3', note: '', contactName: '', phone: '', email: '', billingDay: '1', perDay: '0' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target ? e.target.value : e });
  const num = (v) => Number(String(v).replace(/[^\d.]/g, '')) || 0;
  const create = async () => {
    const perDay = Number(f.perDay) || 0;
    const slots = { 0: [], 1: ['12:00'], 2: ['11:00', '18:00'], 3: ['10:00', '14:00', '19:00'], 4: ['09:00', '12:30', '16:00', '19:30'], 5: ['08:30', '11:30', '14:30', '17:30', '20:30'], 6: ['08:00', '10:30', '13:15', '15:45', '18:30', '21:00'] }[perDay] || [];
    const c = await act(() => api.post('/api/clients', { name: f.name.trim(), type: f.type, status: 'active', retainer: { amount: num(f.amount), interval: 'monthly', billingDay: Math.min(28, Math.max(1, Number(f.billingDay) || 1)) }, schedule: { shortsPerDay: perDay, slots, autopilot: false } }), { ok: `${f.name.trim()} added` });
    if (!c?.id) return;
    if (f.contactName && (f.phone || f.email)) await api.post('/api/contacts', { name: f.contactName, phone: f.phone, email: f.email, role: 'client', clientId: c.id }).catch(() => {});
    if (f.grow && num(f.to)) await api.post(`/api/clients/${c.id}/plan/expand`, { to: num(f.to), months: Number(f.months) || 3, note: f.note }).catch(() => {});
    onClose(c);
  };
  return html`<${Modal} title="New client" icon="clients" onClose=${() => onClose(null)} footer=${html`<${Button} kind="ghost" onClick=${() => onClose(null)}>Cancel</${Button}><${Button} kind="primary" disabled=${!f.name.trim()} onClick=${create}>Add client</${Button}>`}>
    <div class="col" style="gap:14px">
      <div class="form-grid">
        <${Field} label="Name" id="qc-n"><input id="qc-n" class="input" value=${f.name} onInput=${set('name')} placeholder="Oliver" autofocus /></${Field}>
        <${Field} label="Pays a month (USD)" id="qc-a"><input id="qc-a" class="input tnum" inputmode="decimal" value=${f.amount} onInput=${set('amount')} placeholder="2500" /></${Field}>
      </div>
      <div class="row wrap" style="gap:12px;align-items:center"><${Seg} value=${f.type} onChange=${set('type')} options=${[{ value: 'creator', label: 'Creator' }, { value: 'political', label: 'Political' }, { value: 'business', label: 'Business' }]} />
        <label class="row" style="gap:6px;font-size:var(--fs-sm)"><input type="checkbox" checked=${f.grow} onChange=${(e) => setF({ ...f, grow: e.target.checked })} /> Their plan grows over time</label></div>
      ${f.grow ? html`<div class="form-grid">
        <${Field} label="Grows to (a month)" id="qc-to"><input id="qc-to" class="input tnum" inputmode="decimal" value=${f.to} onInput=${set('to')} placeholder="4500" /></${Field}>
        <${Field} label="Over how many months" id="qc-m"><input id="qc-m" class="input tnum" type="number" min="1" max="24" value=${f.months} onInput=${set('months')} /></${Field}>
        <${Field} label="Note (optional)" id="qc-no"><input id="qc-no" class="input" value=${f.note} onInput=${set('note')} placeholder="Moving to full channel management" /></${Field}>
      </div><div class="faint" style="font-size:var(--fs-xs)">Even steps starting next month (rounded to $50, the last one exactly what you typed). You can change each step on their Money tab.</div>` : null}
      <div class="divider" /><div class="eyebrow">Main contact (optional)</div>
      <div class="form-grid">
        <${Field} label="Name" id="qc-cn"><input id="qc-cn" class="input" value=${f.contactName} onInput=${set('contactName')} /></${Field}>
        <${Field} label="Mobile" id="qc-ph"><input id="qc-ph" class="input" value=${f.phone} onInput=${set('phone')} /></${Field}>
        <${Field} label="Email" id="qc-em"><input id="qc-em" class="input" value=${f.email} onInput=${set('email')} /></${Field}>
        <${Field} label="Bill on day" id="qc-bd"><input id="qc-bd" class="input tnum" type="number" min="1" max="28" value=${f.billingDay} onInput=${set('billingDay')} /></${Field}>
      </div>
    </div>
  </${Modal}>`;
}
