// Edit a client in one window: name, kind, status, package, what they pay, billing, renewal, the main contact and notes.
// Opened from the Clients list (click a row's pencil or any value), the client page header and Finance.
import { html, useState, useEffect, Button, Modal, Field, Seg, Loading, act, navigate, toast } from '../lib/ui.js';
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
    }).catch((e) => { toast(e.status === 404 ? 'That client is no longer in Euclidean.' : (e.message || 'Could not open that client'), { kind: 'warn' }); onClose(false); });
  }, [id]);
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const save = async () => {
    if (busy) return;
    if (!f.name.trim()) return;
    setBusy(true);
    try {
      await act(async () => {
        // Only what changed is sent, so the client's log says exactly what was changed (and nothing when nothing was).
        const r = c.retainer || {}; const body = {};
        if (f.name.trim() !== c.name) body.name = f.name.trim();
        if (f.type !== (c.type || 'creator')) body.type = f.type;
        if (f.status !== c.status) body.status = f.status;
        if (f.package.trim() !== (c.package || '')) body.package = f.package.trim();
        if (f.notes !== (c.notes || '')) body.notes = f.notes;
        const ret = { amount: num(f.amount), interval: f.interval, billingDay: Math.min(28, Math.max(1, Number(f.billingDay) || 1)), renewalDate: f.renewalDate || null };
        if (ret.amount !== Number(r.amount || 0) || ret.interval !== (r.interval || 'monthly') || ret.billingDay !== (r.billingDay || 1) || (ret.renewalDate || null) !== (r.renewalDate || null)) body.retainer = ret;
        if (Object.keys(body).length) await api.patch(`/api/clients/${id}`, body);
        const name = f.contactName.trim(); const phone = f.phone.trim(); const email = f.email.trim();
        const p = (c.contacts || []).find((k) => k.id === f.contactId);
        if (p && (name !== p.name || phone !== ((p.phones || [])[0] || '') || email !== ((p.emails || [])[0] || ''))) await api.patch(`/api/contacts/${f.contactId}`, { name: name || undefined, phones: phone ? [phone, ...(p.phones || []).slice(1)] : (p.phones || []).slice(1), emails: email ? [email, ...(p.emails || []).slice(1)] : (p.emails || []).slice(1) });
        else if (!p && (phone || email)) await api.post('/api/contacts', { name: name || f.name.trim(), phone, email, role: 'client', clientId: id });
        return true;
      }, { ok: `${f.name.trim() || c.name} saved` });
      onClose(true);
    } catch { setBusy(false); }
  };
  if (!f) return html`<${Modal} title="Edit client" onClose=${() => onClose(false)}><${Loading} rows=${3} /></${Modal}>`;
  return html`<${Modal} title=${`Edit ${c.name}`} icon="clients" onClose=${() => onClose(false)} footer=${html`<${Button} kind="ghost" onClick=${() => { onClose(false); navigate(`/clients/${id}`); }}>Open their page</${Button}><span class="grow" /><${Button} kind="ghost" onClick=${() => onClose(false)}>Cancel</${Button}><${Button} kind="primary" busy=${busy} disabled=${!f.name.trim()} onClick=${save}>Save</${Button}>`}>
    <div class="col" style="gap:14px" onKeyDown=${(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); }}>
      <div class="form-grid">
        <${Field} label="Name" id="ce-n"><input id="ce-n" class="input" value=${f.name} onInput=${set('name')} autofocus /></${Field}>
        <${Field} label="Package" id="ce-p"><input id="ce-p" class="input" value=${f.package} onInput=${set('package')} placeholder="Full channel management" /></${Field}>
      </div>
      <div class="row wrap" style="gap:12px"><${Seg} value=${f.type} onChange=${set('type')} options=${[{ value: 'creator', label: 'Creator' }, { value: 'political', label: 'Political' }, { value: 'business', label: 'Business' }]} />
        <${Seg} value=${f.status} onChange=${set('status')} options=${STATUSES.map(([value, label]) => ({ value, label }))} /></div>
      <div class="divider" /><div class="eyebrow">Money</div>
      <div class="form-grid">
        <${Field} label="Pays (USD)" id="ce-a"><input id="ce-a" class="input tnum" inputmode="decimal" value=${f.amount} onInput=${set('amount')} placeholder="2500" /></${Field}>
        <${Field} label="Every" id="ce-i"><select id="ce-i" class="select" value=${f.interval} onChange=${set('interval')}><option value="monthly">Month</option><option value="weekly">Week</option><option value="quarterly">Quarter</option><option value="annual">Year</option></select></${Field}>
        <${Field} label="Bill on day" id="ce-d"><input id="ce-d" class="input tnum" type="number" min="1" max="28" value=${f.billingDay} onInput=${set('billingDay')} /></${Field}>
        <${Field} label="Renews on" id="ce-r"><input id="ce-r" class="input" type="date" value=${f.renewalDate} onInput=${set('renewalDate')} /></${Field}>
      </div>
      <div class="faint" style="font-size:var(--fs-xs)">Payments they've made are recorded on Finance (click their name) or their page's Money tab. Plans that grow are on the Money tab.</div>
      <div class="divider" /><div class="eyebrow">Main contact${!f.contactId ? html` <span class="faint" style="text-transform:none;letter-spacing:0">(none yet: add a mobile or email to make one)</span>` : null}</div>
      <div class="form-grid">
        <${Field} label="Name" id="ce-cn"><input id="ce-cn" class="input" value=${f.contactName} onInput=${set('contactName')} /></${Field}>
        <${Field} label="Mobile" id="ce-ph"><input id="ce-ph" class="input" value=${f.phone} onInput=${set('phone')} /></${Field}>
        <${Field} label="Email" id="ce-em"><input id="ce-em" class="input" value=${f.email} onInput=${set('email')} /></${Field}>
      </div>
      <${Field} label="Notes" id="ce-no"><textarea id="ce-no" class="input" rows="3" value=${f.notes} onInput=${set('notes')} placeholder="Anything to remember about them" /></${Field}>
    </div>
  </${Modal}>`;
}

/** Add a contact in one small window: name, mobile, email, what they do. */
export function AddContact({ c, onClose }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', title: '' }); const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ready = f.name.trim() && (f.phone.trim() || f.email.trim());
  const save = async () => {
    if (!ready || busy) return; setBusy(true);
    try { const x = await act(() => api.post('/api/contacts', { name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), title: f.title.trim(), role: 'client', clientId: c.id }), { ok: `${f.name.trim()} added` }); onClose(x); } catch { setBusy(false); }
  };
  return html`<${Modal} title=${`New contact for ${c.name}`} icon="clients" onClose=${() => onClose(null)} footer=${html`<${Button} kind="ghost" onClick=${() => onClose(null)}>Cancel</${Button}><${Button} kind="primary" busy=${busy} disabled=${!ready} onClick=${save}>Add contact</${Button}>`}>
    <div class="col" style="gap:12px" onKeyDown=${(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } }}>
      <div class="form-grid">
        <${Field} label="Name" id="ac-n"><input id="ac-n" class="input" value=${f.name} onInput=${set('name')} placeholder="Jordan Reyes" autofocus /></${Field}>
        <${Field} label="What they do (optional)" id="ac-t"><input id="ac-t" class="input" value=${f.title} onInput=${set('title')} placeholder="Manager, editor, the creator" /></${Field}>
        <${Field} label="Mobile" id="ac-p"><input id="ac-p" class="input" type="tel" value=${f.phone} onInput=${set('phone')} placeholder="(203) 555-0100" /></${Field}>
        <${Field} label="Email" id="ac-e"><input id="ac-e" class="input" type="email" value=${f.email} onInput=${set('email')} placeholder="name@example.com" /></${Field}>
      </div>
      <div class="faint" style="font-size:var(--fs-xs)">${f.name.trim() && !(f.phone.trim() || f.email.trim()) ? 'Add a mobile number or an email so you can reach them.' : 'The first contact becomes their main contact: review links, reports and client messages go to them.'}</div>
    </div></${Modal}>`;
}
