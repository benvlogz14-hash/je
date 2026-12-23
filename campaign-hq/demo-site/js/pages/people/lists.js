// Lists (/lists): groups of people. A hand-picked list holds who you put on it; a smart list is a saved filter that
// keeps itself up to date.

import { html, useState, useEffect } from '../../lib/html.js';
import { Page, Button, IconButton, Icon, AvatarStack, Menu, Sheet, Field, Input, Segmented, TonePicker, EmptyState, Skeleton, SearchInput, confirm, toast } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { Link } from '../../lib/router.js';
import { num, plural } from '../../lib/format.js';
import { LIVE, Filters, tidy } from './shared.js';

export default function ListsPage() {
  useCss('/css/pages/people.css');
  const r = useApi('/api/people/lists', { live: LIVE });
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const items = ((r.data && r.data.items) || []).filter((l) => l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const remove = async (l) => {
    if (!(await confirm({ title: `Delete ${l.name}?`, body: 'The people stay in People.', confirmLabel: 'Delete list', danger: true }))) return;
    try { await api.del(`/api/people/lists/${l.id}`); toast('List deleted'); } catch { /* shown */ }
  };
  return html`<${Page} title="Lists" subtitle="Groups of people to text, email or call" wide class="pp" actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setEdit({})}>New list<//>`}>
    ${r.data && r.data.items.length > 8 && html`<div class="pp-bar"><${SearchInput} value=${q} onInput=${setQ} placeholder="Find a list" /></div>`}
    ${!r.data ? html`<${Skeleton} lines=${6} />` : !r.data.items.length ? html`<${EmptyState} icon="list-checks" title="No lists yet" action=${html`<${Button} variant="primary" onClick=${() => setEdit({})}>Make a list<//>`}>Pick people by hand, or save a filter that keeps itself up to date.<//>`
      : html`<ul class="ls">${items.map((l) => html`<li key=${l.id} class="ls-card" data-tone=${l.tone}>
        <div class="ls-card__top"><span class="ls-card__kind"><${Icon} name=${l.kind === 'smart' ? 'sparkles' : 'hand'} size=${13} />${l.kind === 'smart' ? 'Updates itself' : 'Hand-picked'}</span>
          <${Menu} align="end" label=${`More for ${l.name}`} trigger=${html`<${IconButton} size="sm" icon="ellipsis" label=${`More for ${l.name}`} />`} items=${[{ label: 'Change', icon: 'pencil', onClick: () => setEdit(l) }, 'divider', { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => remove(l) }]} /></div>
        <h2><${Link} href=${`/people?list=${l.id}`}>${l.name}<//></h2>
        <div class="ls-card__n"><strong>${num(l.count)}</strong><${AvatarStack} people=${l.faces.map((n) => ({ name: n }))} size=${26} max=${4} /></div>
        <div class="ls-meter" title=${`${num(l.can_text)} can get texts`}><i style=${{ width: `${l.count ? (100 * l.can_text) / l.count : 0}%` }}></i></div>
        <p>${num(l.can_text)} by text, ${num(l.can_email)} by email</p>
        <div class="ls-card__go"><${Button} size="sm" icon="message-square" href=${`/outreach?new=sms&list=${l.id}`} disabled=${!l.can_text}>Text<//><${Button} size="sm" icon="mail" href=${`/outreach?new=email&list=${l.id}`} disabled=${!l.can_email}>Email<//></div></li>`)}</ul>`}
    <${EditList} list=${edit} onClose=${() => setEdit(null)} />
  <//>`;
}

function EditList({ list, onClose }) {
  const facets = useApi('/api/people/facets', { skip: !list });
  const [f, setF] = useState({ name: '', kind: 'smart', tone: 'sky', filter: {} });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (list) setF({ name: list.name || '', kind: list.kind || 'smart', tone: list.tone || 'sky', filter: list.filter || {} }); }, [list]);
  const isNew = list && !list.id;
  const fine = tidy(f.filter);
  const count = useApi(list && f.kind === 'smart' && Object.keys(fine).length ? '/api/people' : null, { params: { ...fine, limit: 1 }, skip: !list || f.kind !== 'smart' || !Object.keys(fine).length });
  const save = async () => {
    setBusy(true);
    const body = { name: f.name, tone: f.tone, kind: f.kind, ...(f.kind === 'smart' ? { filter: fine } : {}) };
    try { if (isNew) await api.post('/api/people/lists', body); else await api.patch(`/api/people/lists/${list.id}`, body); toast('List saved'); onClose(); } catch { /* shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${!!list} onClose=${onClose} title=${isNew ? 'New list' : 'Change list'} footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!f.name.trim() || (f.kind === 'smart' && !Object.keys(fine).length)} onClick=${save}>Save list<//>`}>
    <div class="pp-form">
      <${Field} label="Name"><${Input} value=${f.name} onInput=${(v) => setF((o) => ({ ...o, name: v }))} placeholder="Saturday team" /><//>
      ${isNew && html`<${Segmented} full label="Kind of list" value=${f.kind} onChange=${(v) => setF((o) => ({ ...o, kind: v }))} options=${[{ value: 'smart', label: 'Updates itself' }, { value: 'picked', label: 'Hand-picked' }]} />`}
      ${f.kind === 'smart' ? html`<div class="pp-bar pp-bar--in"><${Filters} value=${f.filter} set=${(x) => setF((o) => ({ ...o, filter: tidy({ ...o.filter, ...x }) }))} facets=${facets.data} />
          </div><p>${count.data && Object.keys(fine).length ? `${plural(count.data.total, 'person', 'people')} right now` : 'Pick at least one filter.'}</p>`
        : html`<p class="pp-empty">Add people from the People page: tick them, then Add to list.</p>`}
      <${TonePicker} value=${f.tone} onChange=${(v) => setF((o) => ({ ...o, tone: v }))} />
    </div><//>`;
}
