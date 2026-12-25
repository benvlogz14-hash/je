// One contact, wherever it opens (People, a pathway, its own page): who they are, a note box, everything that happened,
// and their tags, lists and stages.

import { html, useState, useEffect } from '/js/lib/html.js';
import { Avatar, Button, IconButton, Badge, Tag, Textarea, Input, Field, Icon, Skeleton, Menu, Toggle, Segmented, confirm, prompt, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { Link, navigate } from '/js/lib/router.js';
import { money, moneyExact, relTime, dateTime, date as fmtDate, phone as fmtPhone, plural } from '/js/lib/format.js';
import { LIVE, LINE, PickPerson, AddPerson, mergePeople, unmerge } from './shared.js';

const KIND = {
  gift: ['hand-coins', 'mint'], call: ['phone', 'butter'], sms: ['message-square', 'peach'], email: ['mail', 'sky'], move: ['kanban', 'lavender'], door: ['door-open', 'sand'], note: ['notebook-pen', 'butter'],
};
const CALL = { pledged: 'Pledged', gave: 'Gave', refused: 'Said no', no_answer: 'No answer', left_message: 'Left a message', callback: 'Call back' };

function line(t) {
  if (t.kind === 'gift') return [`Gave ${moneyExact(t.cents)}`, t.text && `Link tag ${t.text}`];
  if (t.kind === 'call') return [`Call: ${CALL[t.text] || String(t.text || 'done').replace(/_/g, ' ')}${t.cents ? `, ${money(t.cents)}` : ''}`, t.body];
  if (t.kind === 'sms') return [t.direction === 'in' ? 'Texted us' : t.text === 'failed' ? 'Text not delivered' : t.text === 'blocked' ? 'Text not sent' : 'We texted', t.body];
  if (t.kind === 'door') return [`Door knock: ${t.text || 'visited'}`, [t.body, t.by_name && `By ${t.by_name}`].filter(Boolean).join('. ')];
  if (t.kind === 'email') return [t.text === 'opened' || t.text === 'clicked' ? 'Opened our email' : t.text === 'failed' ? 'Email not delivered' : 'We emailed', t.body];
  if (t.kind === 'note') return [`Note by ${t.by_name || 'the team'}`, t.body];
  return [t.text, t.body && `Moved by ${t.body}`];
}

const howLong = (iso) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  return days < 1 ? 'today' : days < 60 ? plural(days, 'day') : days < 730 ? plural(Math.floor(days / 30), 'month') : plural(Math.floor(days / 365), 'year');
};

export function PersonCard({ id, onGone, children }) {
  const s = useSession();
  const r = useApi(`/api/people/${id}`, { live: LIVE });
  const lists = useApi('/api/people/lists', { live: LIVE });
  const paths = useApi('/api/people/paths', { live: LIVE });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);
  const [pick, setPick] = useState(false);
  const [adding, setAdding] = useState(false);
  const [twin, setTwin] = useState(false);
  const [show, setShow] = useState('all');
  useEffect(() => { setNote(''); setEdit(false); setShow('all'); }, [id]);
  const p = r.data;
  if (r.error && !p) return html`<p class="pp-empty">${r.error.message}</p>`;
  if (!p || p.id !== id) return html`<${Skeleton} lines=${8} />`;
  const org = p.kind === 'org';
  const act = async (fn, said) => { try { await fn(); if (said) toast(said); r.reload(); return true; } catch { return false; } };
  const saveNote = async () => {
    setBusy(true);
    if (await act(() => api.post(`/api/people/${id}/notes`, { body: note }), 'Note saved')) setNote('');
    setBusy(false);
  };
  const addTag = async () => { const t = await prompt({ title: 'Add a tag', placeholder: 'Volunteer', confirmLabel: 'Add' }); if (t && t.trim()) act(() => api.patch(`/api/people/${id}`, { tags: [...p.tags, t.trim()] })); };
  const picked = ((lists.data && lists.data.items) || []).filter((l) => l.kind === 'picked' && !p.lists.some((x) => x.id === l.id));
  const stages = ((paths.data && paths.data.items) || []).flatMap((a) => a.stages.map((st) => ({ ...st, path: a.name })));
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${p.name}?`, body: 'Their notes, tags and cards go too. Gifts and messages stay in the records.', confirmLabel: 'Delete', danger: true }))) return;
    if (await act(() => api.del(`/api/people/${id}`), 'Deleted')) onGone && onGone();
  };
  const fold = async (other) => { if (await mergePeople(p, other)) r.reload(); };
  const all = [...p.timeline, ...p.note_list.map((n) => ({ kind: 'note', ...n }))].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const events = show === 'notes' ? all.filter((t) => t.kind === 'note') : all;
  const ln = LINE[p.line_type];

  return html`<div class="pc">
    <header class="pc-head">
      <${Avatar} name=${p.name} size=${52} />
      <div class="pc-head__who"><h2>${p.name}</h2>
        <p>${org ? 'Organization' : p.orgs.length ? p.orgs.map((o) => o.name).join(', ') : p.donor_id ? 'Donor' : p.contact_id ? 'Social media' : 'Contact'}${p.city ? `, ${p.city}` : ''}</p></div>
      <${Menu} align="end" label="More" trigger=${html`<${IconButton} icon="ellipsis" label="More" />`} items=${[
        { label: 'Edit details', icon: 'pencil', onClick: () => setEdit(true) },
        ...(s.can('edit_fundraising') ? [{ label: 'Merge with a duplicate', icon: 'users-round', onClick: () => setTwin(true) }] : []),
        ...(p.donor_id ? [{ label: 'Donor page', icon: 'hand-coins', href: `/fundraising/donors/${p.donor_id}` }] : []),
        ...(p.contact_id ? [{ label: 'Instagram and Facebook chat', icon: 'messages-square', href: `/inbox/${p.contact_id}` }] : []),
        'divider', { label: 'Delete', icon: 'trash-2', danger: true, onClick: remove }]} />
    </header>
    ${children}
    ${p.gifts > 0 && html`<p class="pc-given"><strong>${money(p.total_cents)}</strong> in ${plural(p.gifts, 'gift')}${p.monthly ? ', monthly' : ''}, last ${relTime(p.last_gift_at)}</p>`}

    <p class="pp-empty pc-since">${p.since && html`A contact since <time title=${dateTime(p.since)}>${fmtDate(p.since)}</time> (${howLong(p.since)}). `}${p.last_talked ? `Last spoke ${relTime(p.last_talked)}.` : 'Nobody has spoken with them yet.'}</p>
    ${s.can('edit_fundraising') && p.dupes.length > 0 && html`<div class="pc-dupes" role="note">${p.dupes.map((x) => html`<p key=${x.id}>Maybe the same ${org ? 'organization' : 'person'}: <strong>${x.name}</strong> <small>${[x.phone && fmtPhone(x.phone), x.email, x.city].filter(Boolean).join(', ')}</small> <${Button} size="sm" icon="users-round" onClick=${() => fold(x)}>Merge<//></p>`)}</div>`}
    ${p.merges.map((m) => html`<p class="pp-empty" key=${m.id}>Merged with ${m.gone_name} ${relTime(m.at)}. <button type="button" class="pc-add" onClick=${async () => { if (await unmerge(m.id)) r.reload(); }}>Undo</button></p>`)}
    <${PickPerson} open=${twin} kind=${p.kind} title=${`Who is the same as ${p.name}?`} onClose=${() => setTwin(false)} onPick=${(x) => { setTwin(false); if (x.id !== p.id) fold(x); }} />

    ${edit ? html`<${Edit} p=${p} onDone=${() => { setEdit(false); r.reload(); }} />` : html`<div class="pc-facts">
      ${p.phone ? html`<div><${Icon} name=${ln ? ln[0] : 'phone'} size=${16} /><a href=${`tel:${p.phone}`}>${fmtPhone(p.phone)}</a>${ln && html`<small>${ln[1]}</small>`}
        ${!org && s.can('view_inbox') && html`<${Button} size="sm" icon="message-square" href=${`/inbox/texts?person=${p.id}`}>Text<//>`}</div>` : html`<div><${Icon} name="phone" size=${16} /><button type="button" class="pc-add" onClick=${() => setEdit(true)}>Add phone</button></div>`}
      ${p.email ? html`<div><${Icon} name="mail" size=${16} /><a href=${`mailto:${p.email}`}>${p.email}</a></div>` : html`<div><${Icon} name="mail" size=${16} /><button type="button" class="pc-add" onClick=${() => setEdit(true)}>Add email</button></div>`}
      ${p.website && /^https?:/.test(p.website) && html`<div><${Icon} name="globe" size=${16} /><a href=${p.website} target="_blank" rel="noopener noreferrer">${p.website.replace(/^https?:\/\//, '')}</a></div>`}
      ${(p.no_sms_at || p.no_email_at || p.do_not_contact) && html`<div class="pc-stop"><${Icon} name="ban" size=${16} /><span>${p.do_not_contact ? 'Do not contact' : [p.no_sms_at && `No texts (${p.no_sms_why})`, p.no_email_at && `No emails (${p.no_email_why})`].filter(Boolean).join('. ')}</span></div>`}
    </div>`}

    ${org && html`<section class="pc-sec"><h3>People<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => setPick(true)}>Add<//></h3>
      ${p.people.length ? html`<ul class="pc-people">${p.people.map((x) => html`<li key=${x.id}><${Avatar} name=${x.name} size=${28} /><span><${Link} href=${`/people/${x.id}`}>${x.name}<//><small>${[x.phone && fmtPhone(x.phone), x.email].filter(Boolean).join('  ')}</small></span>
        <${IconButton} size="sm" icon="x" label=${`Remove ${x.name}`} onClick=${() => act(() => api.post(`/api/people/${id}/people`, { remove: [x.id] }))} /></li>`)}</ul>` : html`<p class="pp-empty">Nobody added yet.</p>`}
      <${PickPerson} open=${pick} kind="person" title=${`Who works at ${p.name}?`} onClose=${() => setPick(false)} onPick=${(x) => { setPick(false); act(() => api.post(`/api/people/${id}/people`, { add: [x.id] })); }} />
      <${Button} size="sm" variant="ghost" icon="user-plus" onClick=${() => setAdding(true)}>Someone new<//>
      <${AddPerson} open=${adding} onClose=${() => setAdding(false)} onDone=${(x) => act(() => api.post(`/api/people/${id}/people`, { add: [x] }))} /></section>`}

    <div class="pc-chips">
      ${p.tags.map((t) => html`<${Tag} key=${t} onRemove=${() => act(() => api.patch(`/api/people/${id}`, { tags: p.tags.filter((x) => x !== t) }))}>${t}<//>`)}
      <button type="button" class="pc-add" onClick=${addTag}>+ Tag</button>
      ${p.lists.map((l) => html`<${Tag} key=${l.id} tone=${l.tone} onRemove=${() => act(() => api.post(`/api/people/lists/${l.id}/people`, { remove: [id] }))}>${l.name}<//>`)}
      ${picked.length > 0 && html`<${Menu} label="Add to a list" trigger=${html`<button type="button" class="pc-add">+ List</button>`} items=${picked.map((l) => ({ label: l.name, onClick: () => act(() => api.post(`/api/people/lists/${l.id}/people`, { add: [id] }), `Added to ${l.name}`) }))} />`}
      ${p.cards.map((c) => html`<${Link} key=${c.id} href=${`/pathways/${c.path_id}?card=${c.id}`}><${Badge} tone=${c.tone}>${c.path}: ${c.stage}<//><//>`)}
      ${stages.length > 0 && html`<${Menu} label="Add to a pathway" trigger=${html`<button type="button" class="pc-add">+ Pathway</button>`} items=${stages.map((st) => ({ label: `${st.path}: ${st.name}`, onClick: () => act(() => api.post('/api/people/cards', { stage_id: st.id, person_id: id }), `Added to ${st.name}`) }))} />`}
    </div>

    <section class="pc-note"><${Textarea} rows=${2} autosize value=${note} onInput=${setNote} placeholder="Add a note for your team" aria-label="Note" />
      ${note.trim() && html`<${Button} size="sm" variant="primary" loading=${busy} onClick=${saveNote}>Save note<//>`}</section>

    <section class="pc-sec"><h3>Activity${p.note_list.length > 0 && html`<${Segmented} size="sm" label="Show" value=${show} onChange=${setShow} options=${[{ value: 'all', label: 'All' }, { value: 'notes', label: `Notes (${p.note_list.length})` }]} />`}</h3>
      ${events.length ? html`<ol class="pc-line">${events.map((t, i) => { const [a, b] = line(t); const k = KIND[t.kind] || ['circle', 'slate'];
        return html`<li key=${t.id || i} class=${t.kind === 'note' ? 'is-note' : ''}><span class="pc-line__dot" data-tone=${k[1]}><${Icon} name=${k[0]} size=${13} /></span>
          <div><p><strong>${a}</strong><time title=${dateTime(t.at)}>${relTime(t.at)}</time></p>${b && html`<p class="pc-line__body">${b}</p>`}</div>
          ${t.kind === 'note' && (t.by_id === s.user.id || s.can('manage_settings')) && html`<${IconButton} size="sm" icon="trash-2" label="Delete note" onClick=${async () => { if (await confirm({ title: 'Delete this note?', confirmLabel: 'Delete', danger: true })) act(() => api.del(`/api/people/notes/${t.id}`)); }} />`}</li>`; })}</ol>` : html`<p class="pp-empty">Nothing yet. Gifts, calls, texts and notes show up here.</p>`}
    </section>
  </div>`;
}

function Edit({ p, onDone }) {
  const [f, setF] = useState({ name: p.name, phone: p.phone || '', email: p.email || '', website: p.website || '', city: p.city || '', state: p.state || '', sms_ok: p.sms_ok, no_sms: !!p.no_sms_at, no_email: !!p.no_email_at });
  const [busy, setBusy] = useState(false);
  const up = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const was = { name: p.name, phone: p.phone || '', email: p.email || '', website: p.website || '', city: p.city || '', state: p.state || '', sms_ok: p.sms_ok, no_sms: !!p.no_sms_at, no_email: !!p.no_email_at };
  const save = async () => {
    const patch = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== was[k]));
    setBusy(true);
    try { if (Object.keys(patch).length) await api.patch(`/api/people/${p.id}`, patch); onDone(); } catch { /* shown */ } finally { setBusy(false); }
  };
  return html`<div class="pp-form pc-edit">
    <${Field} label="Name"><${Input} value=${f.name} onInput=${up('name')} /><//>
    <div class="pp-two"><${Field} label="Phone"><${Input} type="tel" value=${f.phone} onInput=${up('phone')} /><//><${Field} label="Email"><${Input} type="email" value=${f.email} onInput=${up('email')} /><//></div>
    <div class="pp-two"><${Field} label="City"><${Input} value=${f.city} onInput=${up('city')} /><//><${Field} label="State"><${Input} value=${f.state} onInput=${up('state')} /><//></div>
    <${Field} label="Website" optional><${Input} value=${f.website} onInput=${up('website')} /><//>
    ${p.kind !== 'org' && html`<${Toggle} checked=${f.sms_ok} onChange=${up('sms_ok')} label="Agreed to campaign texts" hint=${p.sms_ok_how || 'Only when they really said yes.'} />`}
    <${Toggle} checked=${f.no_sms} onChange=${up('no_sms')} label="Never text them" /><${Toggle} checked=${f.no_email} onChange=${up('no_email')} label="Never email them" />
    <div class="pp-row"><${Button} onClick=${onDone}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>
  </div>`;
}
