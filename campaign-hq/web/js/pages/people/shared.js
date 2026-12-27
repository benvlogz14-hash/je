// Shared by People, Lists, Pathways and the message pages: the live events, small labels and the filter chips.

import { html, useState, useEffect } from '/js/lib/html.js';
import { Icon, Badge, Select, Chip, Sheet, Button, Field, Input, SearchInput, List, ListRow, Avatar, Segmented, Textarea, Checkbox, confirm, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { phone as fmtPhone, num } from '/js/lib/format.js';

export const LIVE = ['people.*', 'outreach.*'];

export const LINE = { mobile: ['smartphone', 'Mobile'], landline: ['phone-off', 'Landline, can\'t get texts'], voip: ['globe', 'Internet phone'], tollfree: ['phone', 'Toll-free'], unknown: ['circle-help', 'Phone type unknown'] };

/** Two small marks: can this person be texted, can they be emailed. */
export function Reach({ p }) {
  const landline = p.line_type === 'landline';
  const text = p.can_text ? 'Can get texts' : landline ? 'Landline, can\'t get texts' : p.no_sms_at ? 'Asked for no texts' : p.phone ? 'Has not agreed to texts' : 'No phone number';
  const mail = p.can_email ? 'Can get emails' : p.no_email_at ? 'Asked for no emails' : 'No email address';
  return html`<span class="pp-reach">
    <span class=${p.can_text ? 'is-on' : ''} title=${text}><${Icon} name=${landline ? 'phone-off' : 'message-square'} size=${15} label=${text} /></span>
    <span class=${p.can_email ? 'is-on' : ''} title=${mail}><${Icon} name="mail" size=${15} label=${mail} /></span>
  </span>`;
}

export const contactLine = (p) => [p.phone && fmtPhone(p.phone), p.email].filter(Boolean).join('  ');

/** A tile that is also a filter. */
export function Tile({ tone, icon, label, value, on, onClick, sub }) {
  return html`<button type="button" class=${`pp-tile${on ? ' is-on' : ''}`} data-tone=${tone} aria-pressed=${!!on} onClick=${onClick}>
    <span class="pp-tile__top"><${Icon} name=${icon} size=${15} />${label}</span>
    <strong>${value === undefined || value === null ? '…' : num(value)}</strong>${sub && html`<span class="pp-tile__sub">${sub}</span>`}
  </button>`;
}

const GAVE = [{ value: '', label: 'Giving' }, { value: 'any', label: 'Gave' }, { value: 'none', label: 'Never gave' }, { value: 'recurring', label: 'Gives monthly' }, { value: 'lapsed', label: 'Gave before, not lately' }, { value: 'new', label: 'New donors' }];
const MIN = [{ value: '', label: 'Amount' }, { value: '5000', label: '$50 or more' }, { value: '25000', label: '$250 or more' }, { value: '100000', label: '$1,000 or more' }];

/** The filter row. `value` is a plain filter object; `set(patch)` changes it (null clears a key). */
export function Filters({ value: f, set, facets, lists }) {
  const tags = (facets && facets.tags) || [];
  const cities = (facets && facets.cities) || [];
  return html`<${Select} aria-label="List" value=${f.list || ''} onChange=${(v) => set({ list: v || null })}
      options=${[{ value: '', label: 'List' }, ...((lists && lists.items) || []).map((l) => ({ value: l.id, label: l.name }))]} />
    <${Select} aria-label="Tag" value=${f.tag || ''} onChange=${(v) => set({ tag: v || null })} options=${[{ value: '', label: 'Tag' }, ...tags.map((t) => ({ value: t.tag, label: `${t.tag} (${t.n})` }))]} />
    <${Select} aria-label="Giving" value=${f.gave || ''} onChange=${(v) => set({ gave: v || null })} options=${GAVE} />
    <${Select} aria-label="Amount given" value=${f.min_cents ? String(f.min_cents) : ''} onChange=${(v) => set({ min_cents: v ? Number(v) : null })} options=${MIN} />
    <${Select} aria-label="City" value=${f.city || ''} onChange=${(v) => set({ city: v || null })} options=${[{ value: '', label: 'City' }, ...cities.map((c) => ({ value: c.city, label: c.city }))]} />
    <${Chip} selected=${f.noted === 'yes'} icon="notebook-pen" onClick=${() => set({ noted: f.noted === 'yes' ? null : 'yes' })}>Has notes<//>`;
}

/** For searching on the page: no capitals or accents, so "pena" finds "Peña". */
export const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u2019/g, "'").toLowerCase();

/** Drops empty keys. */
export const tidy = (f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/** Puts `gone` into `keep` after asking, with an Undo. Both are contact objects. */
export async function mergePeople(keep, gone) {
  const ok = await confirm({ title: `Merge these two?`, body: `"${gone.name}" is folded into "${keep.name}": notes, tags, lists, cards and messages move over, and empty boxes are filled. You can undo this.`, confirmLabel: 'Merge' });
  if (!ok) return false;
  try {
    const r = await api.post(`/api/people/${keep.id}/merge`, { other: gone.id });
    toast('Merged', { action: { label: 'Undo', onClick: () => unmerge(r.merge_id) } });
    return true;
  } catch { return false; }
}
export async function unmerge(id) {
  try { await api.post(`/api/people/merges/${id}/undo`, {}); toast('Taken apart again'); return true; } catch { return false; }
}

/** Find someone by name; `onPick(person)`. */
export function PickPerson({ open, onClose, onPick, title = 'Find someone', kind, onNew }) {
  const [q, setQ] = useState('');
  const [slow, setSlow] = useState('');
  useEffect(() => { const t = setTimeout(() => setSlow(q), 200); return () => clearTimeout(t); }, [q]);
  useEffect(() => { if (open) setQ(''); }, [open]);
  const r = useApi(open ? '/api/people' : null, { params: { q: slow || undefined, kind, limit: 25 }, skip: !open });
  const items = (r.data && r.data.items) || [];
  return html`<${Sheet} open=${open} onClose=${onClose} title=${title}>
    <div class="pp-row"><${SearchInput} value=${q} onInput=${setQ} placeholder="Name, phone or email" />${onNew && html`<${Button} icon="user-plus" onClick=${onNew}>Someone new<//>`}</div>
    <${List} inset=${false}>${items.map((p) => html`<${ListRow} key=${p.id} leading=${html`<${Avatar} name=${p.name} size=${32} />`} title=${p.name} subtitle=${p.main_contact || p.org || contactLine(p)} onClick=${() => onPick(p)} />`)}<//>
    ${r.data && !items.length && html`<p class="pp-empty">Nobody by that name yet.</p>`}
  <//>`;
}

/** Add a person or an organization by hand. */
export function AddPerson({ open, onClose, onDone, listId, kind: first = 'person' }) {
  const blank = { kind: first, name: '', phone: '', email: '', city: '', note: '', sms_ok: false };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setF(blank); }, [open]);
  const up = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/people', { ...f, list_id: listId || undefined });
      toast(`${f.name} is added`); onDone && onDone(r.id); onClose();
    } catch { /* the message is shown */ } finally { setBusy(false); }
  };
  const org = f.kind === 'org';
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add a contact" footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!f.name.trim()} onClick=${save}>Add<//>`}>
    <div class="pp-form" onKeyDown=${(e) => {
      // Enter in any box saves, like a paper form handed over.
      if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
      e.preventDefault();
      if (f.name.trim() && !busy) save();
    }}>
      <${Segmented} full label="Kind of contact" value=${f.kind} onChange=${up('kind')} options=${[{ value: 'person', label: 'Person' }, { value: 'org', label: 'Organization' }]} />
      <${Field} label="Name"><${Input} value=${f.name} onInput=${up('name')} autofocus /><//>
      <div class="pp-two"><${Field} label="Phone" optional><${Input} type="tel" value=${f.phone} onInput=${up('phone')} /><//><${Field} label="Email" optional><${Input} type="email" value=${f.email} onInput=${up('email')} /><//></div>
      <${Field} label="City" optional><${Input} value=${f.city} onInput=${up('city')} /><//>
      ${!org && f.phone && html`<${Checkbox} checked=${f.sms_ok} onChange=${up('sms_ok')} label="They agreed to get campaign texts" hint="Only tick this when they really said yes, on a form, a sign-up sheet or in person." />`}
      <${Field} label="First note" optional><${Textarea} rows=${2} value=${f.note} onInput=${up('note')} /><//>
    </div>
  <//>`;
}

export const Pill = ({ tone, children }) => html`<${Badge} tone=${tone}>${children}<//>`;
