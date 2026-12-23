// One pathway (/pathways/:id): stages as columns, people and organizations as cards. Drag a card, or use the arrows
// inside it (keyboard and phone). `?card=` opens one.

import { html, useState, useEffect } from '../../lib/html.js';
import { Page, Button, IconButton, Icon, Avatar, Menu, Drawer, Sheet, Select, Field, Input, Segmented, SearchInput, TonePicker, Skeleton, EmptyState, usePhone, confirm, prompt, toast } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { useRoute, setQuery, navigate } from '../../lib/router.js';
import { money, num, relTime } from '../../lib/format.js';
import { LIVE, PickPerson, AddPerson } from './shared.js';
import { PersonCard } from './card.js';

export default function PathwayPage({ params }) {
  useCss('/css/pages/people.css');
  const s = useSession();
  const small = usePhone();
  const route = useRoute();
  const id = (params && params.id) || route.params.id;
  const q = route.query || {};
  const r = useApi(`/api/people/paths/${id}`, { live: ['people.*'] });
  const lists = useApi('/api/people/lists', { live: LIVE });
  const [view, setView] = useState('board');
  const [mine, setMine] = useState(false);
  const [find, setFind] = useState('');
  const [adding, setAdding] = useState(null);
  const [fresh, setFresh] = useState(null);
  const [set, setSet] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [moved, setMoved] = useState(null);
  useEffect(() => { setMoved(null); }, [r.data]);
  const b = r.data;
  if (!b) return html`<${Page} title="Pathway" back="/pathways" class="pp">${r.error ? html`<${EmptyState} icon="kanban" title="This pathway is gone">${r.error.message}<//>` : html`<${Skeleton} lines=${8} />`}<//>`;
  let cards = b.cards;
  // The card jumps at once; the reply that follows settles it.
  if (moved) { const c = cards.find((x) => x.id === moved.id); if (c) { cards = cards.filter((x) => x.id !== c.id); const i = moved.before ? cards.findIndex((x) => x.id === moved.before) : cards.length; cards = [...cards.slice(0, i), { ...c, stage_id: moved.stage_id }, ...cards.slice(i)]; } }
  const word = find.trim().toLowerCase();
  const shown = cards.filter((c) => (!mine || c.assigned_to === s.user.id) && (!word || `${c.name} ${c.main_contact || ''}`.toLowerCase().includes(word)));
  const open = b.cards.find((c) => c.id === q.card);
  const act = async (fn, said) => { try { await fn(); if (said) toast(said); r.reload(); return true; } catch { setMoved(null); return false; } };
  const move = (cid, stage, before) => {
    if (before === cid) return;
    setMoved({ id: cid, stage_id: stage, before });
    act(() => api.patch(`/api/people/cards/${cid}`, { stage_id: stage, before: before || undefined }));
  };
  const team = [{ value: '', label: 'Nobody' }, ...b.team.map((t) => ({ value: t.id, label: t.name }))];
  const addTo = async (person) => { const st = adding; setAdding(null); act(() => api.post('/api/people/cards', { stage_id: st, person_id: person.id }), `${person.name} is added`); };
  const newStage = async () => { const n = await prompt({ title: 'New stage', placeholder: 'Asked to lead', confirmLabel: 'Add stage' }); if (n && n.trim()) act(() => api.post(`/api/people/paths/${id}/stages`, { name: n })); };
  const stageMenu = (st, i) => [
    { label: 'Rename', icon: 'pencil', onClick: async () => { const n = await prompt({ title: 'Rename stage', value: st.name }); if (n && n.trim()) act(() => api.patch(`/api/people/stages/${st.id}`, { name: n })); } },
    { label: st.add_tag ? `Adds the tag "${st.add_tag}"` : 'Add a tag on arrival', icon: 'zap', onClick: async () => { const n = await prompt({ title: 'Tag everyone who arrives here', body: 'Leave it empty to switch this off.', value: st.add_tag || '' }); if (n !== null) act(() => api.patch(`/api/people/stages/${st.id}`, { add_tag: n }), 'Saved'); } },
    { label: 'Move here when they give', icon: 'hand-coins', checked: st.auto_when === 'gift', onClick: () => act(() => api.patch(`/api/people/stages/${st.id}`, { auto_when: st.auto_when === 'gift' ? '' : 'gift' }), 'Saved') },
    { label: 'Move here when they text back', icon: 'message-square', checked: st.auto_when === 'reply', onClick: () => act(() => api.patch(`/api/people/stages/${st.id}`, { auto_when: st.auto_when === 'reply' ? '' : 'reply' }), 'Saved') },
    { label: 'Move left', icon: 'arrow-left', disabled: i === 0, onClick: () => act(() => api.patch(`/api/people/stages/${st.id}`, { sort: i - 1 })) },
    { label: 'Move right', icon: 'arrow-right', disabled: i === b.stages.length - 1, onClick: () => act(() => api.patch(`/api/people/stages/${st.id}`, { sort: i + 1 })) },
    'divider', { label: 'Delete stage', icon: 'trash-2', danger: true, onClick: () => act(() => api.del(`/api/people/stages/${st.id}`)) },
  ];

  const face = (c) => html`<button type="button" class="kc" data-hold=${drag === c.id ? '1' : undefined} key=${c.id} draggable=${!small} onClick=${() => setQuery({ card: c.id })}
      onDragStart=${(e) => { setDrag(c.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.id); }} onDragEnd=${() => { setDrag(null); setOver(null); }}
      onDragOver=${(e) => { e.preventDefault(); e.stopPropagation(); setOver({ stage: c.stage_id, before: c.id }); }} data-over=${over && over.before === c.id && drag !== c.id ? '1' : undefined}>
    <span class="kc-top"><${Icon} name=${c.kind === 'org' ? 'building' : 'user'} size=${14} /><strong>${c.name}</strong>${c.assigned_name && html`<${Avatar} name=${c.assigned_name} size=${22} />`}</span>
    ${c.main_contact && html`<span class="kc-sub">${c.main_contact}</span>`}
    ${c.last_note && html`<span class="kc-note">${c.last_note}</span>`}
    <span class="kc-foot"><span>${relTime(c.moved_at)}</span>${c.total_cents > 0 && html`<b>${money(c.total_cents)}</b>`}</span></button>`;

  const i = open ? b.stages.findIndex((x) => x.id === open.stage_id) : -1;
  return html`<${Page} title=${b.name} back="/pathways" wide class="pp pp--board" actions=${html`<${IconButton} icon="settings-2" label="Pathway settings" onClick=${() => setSet(true)} />`}>
    <div class="pp-bar"><${SearchInput} value=${find} onInput=${setFind} placeholder="Find a card" />
      <${Segmented} size="sm" label="Whose cards" value=${mine ? 'mine' : 'all'} onChange=${(v) => setMine(v === 'mine')} options=${[{ value: 'all', label: 'Everyone' }, { value: 'mine', label: 'Mine' }]} />
      <${Segmented} size="sm" label="Show as" value=${view} onChange=${setView} options=${[{ value: 'board', label: 'Board' }, { value: 'list', label: 'List' }]} /></div>
    <div class=${`kb kb--${view}`}>${b.stages.map((st, n) => { const here = shown.filter((c) => c.stage_id === st.id);
      return html`<section key=${st.id} class="kb-col" data-tone=${st.tone} data-over=${over && over.stage === st.id && drag ? '1' : undefined} aria-label=${st.name}
        onDragOver=${(e) => { if (drag) { e.preventDefault(); setOver({ stage: st.id }); } }} onDrop=${(e) => { e.preventDefault(); if (drag) move(drag, st.id, over && over.before); setDrag(null); setOver(null); }}>
        <header><h2>${st.name}</h2><b>${num(here.length)}</b>${(st.add_tag || st.auto_when) && html`<${Icon} name="zap" size=${14} label=${[st.auto_when === 'gift' && 'Cards come here when they give', st.auto_when === 'reply' && 'Cards come here when they text back', st.add_tag && `Adds the tag ${st.add_tag}`].filter(Boolean).join('. ')} />`}<${Menu} align="end" label=${`Options for ${st.name}`} trigger=${html`<${IconButton} size="sm" icon="ellipsis" label=${`Options for ${st.name}`} />`} items=${stageMenu(st, n)} /></header>
        <div class="kb-cards">${here.map(face)}</div>
        <button type="button" class="kb-add" onClick=${() => setAdding(st.id)}><${Icon} name="plus" size=${15} />Add card</button></section>`; })}
      <button type="button" class="kb-new" onClick=${newStage}><${Icon} name="plus" size=${16} />Stage</button></div>

    <${PickPerson} open=${!!adding} onClose=${() => setAdding(null)} onPick=${addTo} title="Add a card" onNew=${() => { setFresh(adding); setAdding(null); }} />
    <${AddPerson} open=${!!fresh} kind=${b.cards.filter((c) => c.kind === 'org').length > b.cards.length / 2 ? 'org' : 'person'} onClose=${() => setFresh(null)} onDone=${(p) => act(() => api.post('/api/people/cards', { stage_id: fresh, person_id: p }))} />

    <${Drawer} open=${!!open} onClose=${() => setQuery({ card: null })} title=${b.name} width=${460}>${open && html`<${PersonCard} key=${open.id} id=${open.person_id} onGone=${() => { setQuery({ card: null }); r.reload(); }}>
      <div class="kd"><div class="kd-stage"><${IconButton} icon="chevron-left" label="Stage before" disabled=${i <= 0} onClick=${() => move(open.id, b.stages[i - 1].id)} />
          <${Select} aria-label="Stage" value=${open.stage_id} onChange=${(v) => move(open.id, v)} options=${b.stages.map((x) => ({ value: x.id, label: x.name }))} />
          <${IconButton} icon="chevron-right" label="Next stage" disabled=${i >= b.stages.length - 1} onClick=${() => move(open.id, b.stages[i + 1].id)} /></div>
        <div class="kd-who"><${Select} aria-label="Assigned to" value=${open.assigned_to || ''} onChange=${(v) => act(() => api.patch(`/api/people/cards/${open.id}`, { assigned_to: v }))} options=${team} />
          ${open.assigned_to !== s.user.id && html`<${Button} size="sm" variant="ghost" onClick=${() => act(() => api.patch(`/api/people/cards/${open.id}`, { assigned_to: s.user.id }))}>Assign to me<//>`}
          <${Button} size="sm" variant="ghost" icon="x" onClick=${async () => { if (await confirm({ title: 'Take this card off the pathway?', body: 'The contact stays in People.', confirmLabel: 'Take off' })) { if (await act(() => api.del(`/api/people/cards/${open.id}`))) setQuery({ card: null }); } }}>Take off<//></div></div><//>`}<//>

    <${Settings} open=${set} onClose=${() => setSet(false)} board=${b} lists=${(lists.data && lists.data.items) || []} reload=${r.reload} />
  <//>`;
}

function Settings({ open, onClose, board, lists, reload }) {
  const [f, setF] = useState({ name: '', tone: 'sky', feed: '' });
  useEffect(() => { if (open) setF({ name: board.name, tone: board.tone, feed: board.feed_list_id || '' }); }, [open]);
  const save = async () => { try { await api.patch(`/api/people/paths/${board.id}`, { name: f.name, tone: f.tone, ...(f.feed !== (board.feed_list_id || '') ? { feed_list_id: f.feed } : {}) }); toast('Saved'); reload(); onClose(); } catch { /* shown */ } };
  const remove = async () => { if (!(await confirm({ title: `Delete ${board.name}?`, body: 'The board and its cards go. The people stay.', confirmLabel: 'Delete', danger: true }))) return; try { await api.del(`/api/people/paths/${board.id}`); navigate('/pathways'); } catch { /* shown */ } };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Pathway settings" footer=${html`<${Button} variant="danger" onClick=${remove}>Delete<//><${Button} variant="primary" disabled=${!f.name.trim()} onClick=${save}>Save<//>`}>
    <div class="pp-form"><${Field} label="Name"><${Input} value=${f.name} onInput=${(v) => setF((o) => ({ ...o, name: v }))} /><//>
      <${Field} label="Fill it by itself" hint="Everyone on this list gets a card in the first stage, once."><${Select} value=${f.feed} onChange=${(v) => setF((o) => ({ ...o, feed: v }))} options=${[{ value: '', label: 'Off' }, ...lists.map((l) => ({ value: l.id, label: l.name }))]} /><//>
      <${TonePicker} value=${f.tone} onChange=${(v) => setF((o) => ({ ...o, tone: v }))} /></div><//>`;
}
