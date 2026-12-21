// Edit a client in one window: name, kind, status, package, what they pay, billing, renewal, the main contact and notes.
// Opened from the Clients list (click a row's pencil or any value), the client page header and Finance.
import { html, useState, useEffect, Button, Modal, Field, Seg, Loading, act, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';

const STATUSES = [['active', 'Active'], ['lead', 'Lead'], ['proposal', 'Proposal'], ['paused', 'Paused'], ['churned', 'Churned'], ['archived', 'Archived']];
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;

export function ClientEdit({ id, onClose }) {
  const [c, setC] = useState(null); const [f, setF] = useState(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get(`/api/clients/${id}`).then((x) => {
      setC(x);
      const p = (x.contacts || []).find((k) => k.id === x.primaryContactId) || (x.contacts || [])[0] || null;
      const r = x.retainer || {};
      setF({ name: x.name || '', type: x.type || 'creator', status: x.status || 'active', package: x.package || '', amount: r.amount ?? '', interval: r.interval || 'monthly', billingDay: r.billingDay || 1, renewalDate: r.renewalDate || '', notes: x.notes || '',
        contactId: p?.id || null, contactName: p?.name || '', phone: (p?.phones || [])[0] || '', email: (p?.emails || [])[0] || '' });
    }).catch(() => onClose(false));
  }, [id]);
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const save = async () => {
    setBusy(true);
    const ok = await act(async () => {
      await api.patch(`/api/clients/${id}`, { name: f.name.trim() || c.name, type: f.type, status: f.status, package: f.package.trim(), notes: f.notes,
        retainer: { amount: num(f.amount), interval: f.interval, billingDay: Math.min(28, Math.max(1, Number(f.billingDay) || 1)), renewalDate: f.renewalDate || null } });
      const name = f.contactName.trim();
      if (f.contactId) await api.patch(`/api/contacts/${f.contactId}`, { name: name || undefined, phones: f.phone.trim() ? [f.phone.trim()] : [], emails: f.email.trim() ? [f.email.trim()] : [] });
      else if (name && (f.phone.trim() || f.email.trim())) await api.post('/api/contacts', { name, phone: f.phone.trim(), email: f.email.trim(), role: 'client', clientId: id });
      return true;
    }, { ok: `${f.name.trim() || c.name} saved` });
    setBusy(false); if (ok) onClose(true);
  };
  if (!f) return html`<${Modal} title="Edit client" onClose=${() => onClose(false)}><${Loading} rows=${3} /></${Modal}>`;
  return html`<${Modal} title=${`Edit ${c.name}`} icon="clients" onClose=${() => onClose(false)} footer=${html`<${Button} kind="ghost" onClick=${() => { onClose(false); navigate(`/clients/${id}`); }}>Open their page</${Button}><span class="grow" /><${Button} kind="ghost" onClick=${() => onClose(false)}>Cancel</${Button}><${Button} kind="primary" busy=${busy} disabled=${!f.name.trim()} onClick=${save}>Save</${Button}>`}>
    <div class="col" style="gap:14px" onKeyDown=${(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); }}>
      <div class="form-grid">
        <${Field} label="Name" id="ce-n"><input id="ce-n" class="input" value=${f.name} onInput=${set('name')} autofocus /></${Field}>
        <${Field} label="Package" id="ce-p"><input id="ce-p" class="input" value=${f.package} onInput=${set('package')} placeholder="Full channel management" /></${Field}>
      </div>
      <div class="row wrap" style="gap:12px"><${Seg} value=${f.type} onChange=${set('type')} options=${[{ value: 'creator', label: 'Creator' }, { value: 'political', label: 'Political' }, { value: 'business', label: 'Business' }]} />
        <${Seg} value=${f.status} onChange=${set('status')} options=${STATUSES.slice(0, 5).map(([value, label]) => ({ value, label }))} /></div>
      <div class="divider" /><div class="eyebrow">Money</div>
      <div class="form-grid">
        <${Field} label="Pays (USD)" id="ce-a"><input id="ce-a" class="input tnum" inputmode="decimal" value=${f.amount} onInput=${set('amount')} placeholder="2500" /></${Field}>
        <${Field} label="Every" id="ce-i"><select id="ce-i" class="select" value=${f.interval} onChange=${set('interval')}><option value="monthly">Month</option><option value="weekly">Week</option><option value="quarterly">Quarter</option><option value="annual">Year</option></select></${Field}>
        <${Field} label="Bill on day" id="ce-d"><input id="ce-d" class="input tnum" type="number" min="1" max="28" value=${f.billingDay} onInput=${set('billingDay')} /></${Field}>
        <${Field} label="Renews on" id="ce-r"><input id="ce-r" class="input" type="date" value=${f.renewalDate} onInput=${set('renewalDate')} /></${Field}>
      </div>
      <div class="faint" style="font-size:var(--fs-xs)">Payments they've made are recorded on Finance (click their name) or their page's Money tab. Plans that grow are on the Money tab.</div>
      <div class="divider" /><div class="eyebrow">Main contact</div>
      <div class="form-grid">
        <${Field} label="Name" id="ce-cn"><input id="ce-cn" class="input" value=${f.contactName} onInput=${set('contactName')} /></${Field}>
        <${Field} label="Mobile" id="ce-ph"><input id="ce-ph" class="input" value=${f.phone} onInput=${set('phone')} /></${Field}>
        <${Field} label="Email" id="ce-em"><input id="ce-em" class="input" value=${f.email} onInput=${set('email')} /></${Field}>
      </div>
      <${Field} label="Notes" id="ce-no"><textarea id="ce-no" class="input" rows="3" value=${f.notes} onInput=${set('notes')} placeholder="Anything to remember about them" /></${Field}>
    </div>
  </${Modal}>`;
}
