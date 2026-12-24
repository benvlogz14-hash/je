// Team, Notes: shared notes. Your own and the ones shared with you, pinned first, then the most recently changed.
// Each note can stay private, go to chosen people (each can view or edit) or to the whole team. Pin and Sticky are
// your own: a sticky note also sits on your Stickies board and can pop out onto your computer's screen.

import { html, useState, useEffect, useRef, useMemo } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { relTime, plural, list as joinList } from '/js/lib/format.js';
import {
  Page, Button, IconButton, Chip, SearchInput, Sheet, Field, Input, Segmented, Toggle, TonePicker, Avatar, Badge, Icon,
  EmptyState, Skeleton, toast, confirm, usePhone, cx,
} from '/js/ui/index.js';
import { usePeople } from './shared.js';
import { NoteEditor, NoteBody, checklistCount, patchNote, setPrefs, popOut, NOTE_LIVE } from './notes-shared.js';
import { PopStickies } from './stickies.js';

const SHOW = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'shared', label: 'Shared with me' },
  { value: 'stickies', label: 'Stickies' },
];

export function shareWords(n) {
  if (n.share === 'team') return n.team_can_edit ? 'Whole team can edit' : 'Whole team can read';
  if (n.share === 'people') return n.mine ? `Shared with ${plural(n.shared_count, 'person', 'people')}` : 'Shared with you';
  return 'Only you';
}
const shareIcon = (n) => (n.share === 'team' ? 'users' : n.share === 'people' ? 'share-2' : 'lock');

export default function NotesPage() {
  useCss('/css/pages/notes.css');
  const route = useRoute();
  const phone = usePhone();
  const session = useSession();
  const viewer = session.user && session.user.role === 'viewer';
  const [q, setQ] = useState('');
  const [show, setShow] = useState('all');
  const [tag, setTag] = useState('');
  const params = { q: q || undefined, show, tag: tag || undefined };
  const { data, reload, set } = useApi('/api/team/notes', { params, live: NOTE_LIVE });
  const selected = route.query && route.query.note;
  const [fresh, setFresh] = useState(null);
  const [making, setMaking] = useState(false);
  // The simple view: the notes, a search once there are enough to need one, and the writing. Nothing else.
  const simple = !!session.simple;

  const items = data ? data.items : null;
  const note = items && selected ? items.find((n) => n.id === selected) : null;
  // A note opened by its link that the current filter hides (or that is still loading in): read it on its own.
  const single = useApi(selected && items && !note ? `/api/team/notes/${selected}` : null, { live: NOTE_LIVE, quiet: true });
  const linked = note || (single.data && single.data.id === selected && !single.data.deleted_at ? single.data : null);
  // On a wide screen with nothing picked, the first note (pinned ones come first) is open beside the list.
  const open = linked || (!selected && !phone && items && items[0]) || null;

  // On a phone an open note is a step of its own, so Back (the phone's or the "Notes" button) returns to the list.
  const pushed = useRef(false);
  useEffect(() => { if (!selected) pushed.current = false; }, [selected]);
  const select = (id) => {
    if (!id && pushed.current) { pushed.current = false; history.back(); return; }
    const push = phone && !!id && !selected;
    if (push) pushed.current = true;
    setQuery({ note: id || undefined }, { replace: !push });
  };
  const replaceItem = (n) => set && set((d) => (d ? { ...d, items: d.items.map((x) => (x.id === n.id ? { ...x, ...n } : x)) } : d));

  const create = async () => {
    if (making) return;
    setMaking(true);
    try {
      const n = await api.post('/api/team/notes', { title: '', body: '' });
      setFresh(n.id);
      if (show === 'shared' || show === 'stickies') setShow('all');
      await reload();
      select(n.id);
    } catch (e) { /* toast */ }
    setMaking(false);
  };

  const listNode = html`<div class="notes-list">
    ${(!simple || q || (items && items.length > 6)) && html`<div class="notes-list__bar">
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search notes" />
      ${!simple && html`<div class="notes-filters" role="group" aria-label="Which notes">
        ${SHOW.map((s) => html`<${Chip} key=${s.value} selected=${show === s.value} onClick=${() => setShow(s.value)}>${s.label}<//>`)}
      </div>`}
      ${!simple && data && data.tags.length > 0 && html`<div class="notes-filters notes-filters--tags" role="group" aria-label="Tags">
        ${data.tags.map((t) => html`<${Chip} key=${t} icon="tag" selected=${tag === t} onClick=${() => setTag(tag === t ? '' : t)}>${t}<//>`)}
      </div>`}
    </div>`}
    ${!items ? html`<div class="notes-cards">${[1, 2, 3, 4].map((i) => html`<${Skeleton} key=${i} h=${120} round />`)}</div>`
      : items.length === 0 ? html`<${EmptyState} icon="notebook-pen" title=${q || tag || show !== 'all' ? 'No notes match' : 'No notes yet'}
          action=${!viewer && !q && html`<${Button} variant="primary" icon="plus" onClick=${create}>New note<//>`}>
          ${viewer ? 'Notes your team shares with you show here.' : simple ? 'Write down anything you want to remember. Only you can see it.' : 'Write down plans, lists and ideas, then share them with the team.'}
        <//>`
      : html`<ul class="notes-cards" role="list">
          ${items.map((n) => html`<${NoteCard} key=${n.id} n=${n} active=${open && open.id === n.id} onOpen=${() => select(n.id)} />`)}
        </ul>`}
  </div>`;

  return html`<${Page} title="Notes" subtitle=${simple ? undefined : 'Plans, lists and ideas. Keep them to yourself or share them with the team.'}
      actions=${!viewer && html`<${Button} variant="primary" icon="plus" loading=${making} onClick=${create}>New note<//>`}
      class=${cx('notes-page', phone && open && 'is-reading')}>
    <div class=${cx('notes-layout', simple && !open && items && !items.length && 'is-solo')}>
      ${(!phone || !open) && listNode}
      ${open ? html`<${NotePanel} key=${open.id} note=${open} autoEdit=${fresh === open.id} phone=${phone} simple=${simple}
          onClose=${() => select(null)} onSaved=${replaceItem} reload=${reload} />`
        : !phone && !(simple && items && !items.length) && html`<div class="notes-panel notes-panel--empty">
          <${EmptyState} icon="notebook-pen" title="Pick a note">Open one on the left${viewer ? '' : ', or make a new one'}.<//>
        </div>`}
    </div>
  <//>`;
}

function NoteCard({ n, active, onOpen }) {
  const c = checklistCount(n.body);
  return html`<li class=${cx('note-card', active && 'is-active')} data-tone=${n.color}>
    <button type="button" class="note-card__btn" onClick=${onOpen} aria-current=${active ? 'true' : undefined}>
      <span class="note-card__top">
        <strong class="note-card__title">${n.title || 'Untitled note'}</strong>
        ${n.pinned ? html`<${Icon} name="pin" size=${15} label="Pinned" />` : ''}
        ${n.sticky ? html`<${Icon} name="sticky-note" size=${15} label="On your stickies" />` : ''}
      </span>
      <${NoteBody} text=${n.body} clamp=${4} class="note-card__body" />
      <span class="note-card__meta">
        <span><${Icon} name=${shareIcon(n)} size=${13} />${n.mine ? shareWords(n) : `From ${(n.owner_name || '').split(' ')[0]}`}</span>
        ${c.all > 0 && html`<span><${Icon} name="square-check" size=${13} />${c.done} of ${c.all}</span>`}
        <span>${relTime(n.updated_at)}</span>
      </span>
    </button>
  </li>`;
}

function NotePanel({ note, autoEdit, phone, simple, onClose, onSaved, reload }) {
  const [sharing, setSharing] = useState(false);
  const [tagText, setTagText] = useState((note.tags || []).join(', '));
  useEffect(() => { setTagText((note.tags || []).join(', ')); }, [note.id, (note.tags || []).join(',')]);
  const can = note.can_edit;

  const quick = async (patch, okText) => {
    try {
      const n = await patchNote(note, patch);
      onSaved(n);
      if (okText) toast(okText, { tone: 'good' });
    } catch (e) {
      toast(e && e.status === 409 ? 'Someone else just changed this note. Try again in a moment.' : (e && e.message) || 'That did not save.', { tone: 'bad' });
      reload();
    }
  };
  const pref = async (p) => {
    try { const n = await setPrefs(note, p); onSaved(n); } catch (e) { /* toast */ }
  };
  const saveTags = () => {
    const tags = tagText.split(',').map((t) => t.trim()).filter(Boolean);
    if (JSON.stringify(tags) !== JSON.stringify(note.tags || [])) quick({ tags });
  };
  const remove = async () => {
    const ok = await confirm({
      title: 'Delete this note?',
      body: note.share === 'private' ? 'You can undo this for a few seconds.' : 'Everyone it is shared with loses it too. You can undo this for a few seconds.',
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/team/notes/${note.id}`);
      onClose();
      reload();
      toast('Note deleted', {
        icon: 'trash',
        action: { label: 'Undo', onClick: async () => { try { await api.post(`/api/team/notes/${note.id}/restore`); reload(); setQuery({ note: note.id }); } catch (e) { /* toast */ } } },
      });
    } catch (e) { /* toast */ }
  };

  return html`<section class="notes-panel" data-tone=${note.color} aria-label=${note.title || 'Note'}>
    <header class="notes-panel__head">
      ${phone && html`<${Button} variant="ghost" icon="chevron-left" onClick=${onClose}>Notes<//>`}
      <span class="notes-panel__who">
        <${Avatar} name=${note.owner_name} tone=${note.owner_tone} size=${26} />
        <span class="notes-panel__whotext"><span>${note.mine ? 'Your note' : `${note.owner_name}'s note`}</span><span class="notes-panel__share"><${Icon} name=${shareIcon(note)} size=${13} />${shareWords(note)}</span></span>
      </span>
      <span class="notes-panel__acts">
        ${!simple && html`<${IconButton} icon="pin" label=${note.pinned ? 'Unpin' : 'Pin to the top'} active=${!!note.pinned} onClick=${() => pref({ pinned: !note.pinned })} />
        <${IconButton} icon="sticky-note" label=${note.sticky ? 'Take off your stickies' : 'Make it a sticky note'} active=${!!note.sticky}
          onClick=${() => { pref({ sticky: !note.sticky }); toast(note.sticky ? 'Taken off your stickies' : 'Added to your stickies', { tone: 'good', icon: 'sticky-note' }); }} />
        <${IconButton} icon="square-arrow-out-up-right" label="Pop out onto your screen" onClick=${() => popOut(PopStickies, [note.id])} />`}
        ${note.can_share && html`<${Button} size="sm" icon="share-2" onClick=${() => setSharing(true)}>Share<//>`}
        ${note.mine && note.can_share && (simple ? html`<${Button} size="sm" variant="ghost" icon="trash" onClick=${remove}>Delete<//>`
          : html`<${IconButton} icon="trash" label="Delete note" onClick=${remove} />`)}
      </span>
    </header>
    <${NoteEditor} note=${note} onSaved=${onSaved} autoEdit=${autoEdit} simple=${simple} />
    ${(!simple || (note.shared_with && note.shared_with.length > 0) || !note.mine) && html`<footer class="notes-panel__foot">
      ${!simple && can && html`<${TonePicker} value=${note.color} onChange=${(c) => quick({ color: c })} label="Note colour" />`}
      ${!simple && html`<label class="notes-tags">
        <${Icon} name="tag" size=${15} />
        ${can ? html`<input class="notes-tags__input" value=${tagText} placeholder="Tags, with commas" aria-label="Tags"
            onInput=${(e) => setTagText(e.currentTarget.value)} onBlur=${saveTags}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />`
          : html`<span>${(note.tags || []).join(', ') || 'No tags'}</span>`}
      </label>`}
      ${note.mine && note.shared_with && note.shared_with.length > 0 && html`<p class="notes-sharedwith">
        Shared with ${joinList(note.shared_with.map((p) => `${p.name} (${p.can_edit ? 'can edit' : 'can view'})`))}.
      </p>`}
      ${note.updated_by_name && html`<p class="notes-sharedwith">Last changed by ${note.updated_by_name} ${relTime(note.updated_at)}.</p>`}
    </footer>`}
    <${ShareSheet} open=${sharing} note=${note} onClose=${() => setSharing(false)} onSaved=${(n) => { onSaved(n); setSharing(false); }} />
  </section>`;
}

function ShareSheet({ open, note, onClose, onSaved }) {
  const people = usePeople();
  const session = useSession();
  const me = session.user && session.user.id;
  const [mode, setMode] = useState(note.share);
  const [teamEdit, setTeamEdit] = useState(!!note.team_can_edit);
  const [picked, setPicked] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setMode(note.share);
    setTeamEdit(!!note.team_can_edit);
    const p = {};
    for (const s of note.shared_with || []) p[s.id] = s.can_edit ? 'edit' : 'view';
    setPicked(p);
  }, [open]);
  const list = ((people.data && people.data.items) || []).filter((p) => p.id !== me);
  const save = async () => {
    setSaving(true);
    try {
      const n = await api.put(`/api/team/notes/${note.id}/share`, {
        share: mode, team_can_edit: teamEdit,
        people: Object.entries(picked).map(([id, how]) => ({ id, can_edit: how === 'edit' })),
      });
      toast(mode === 'private' ? 'Only you can see it now' : 'Sharing saved', { tone: 'good', icon: 'share-2' });
      onSaved(n);
    } catch (e) { /* toast */ }
    setSaving(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Who can see this note" size="md"
      subtitle="Sharing stays inside Campaign HQ. People who read only can still pin it and keep it as a sticky."
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${saving} onClick=${save}>Save<//>`}>
    <div class="notes-share">
      <${Segmented} full value=${mode} onChange=${setMode} label="Who can see it"
        options=${[{ value: 'private', label: 'Only me', icon: 'lock' }, { value: 'people', label: 'Chosen people', icon: 'share-2' }, { value: 'team', label: 'Whole team', icon: 'users' }]} />
      ${mode === 'team' && html`<${Toggle} checked=${teamEdit} onChange=${setTeamEdit} label="Everyone can edit"
        hint="Viewers can always only read." />`}
      ${mode === 'people' && html`<ul class="notes-share__people" role="list">
        ${!people.data ? html`<${Skeleton} lines=${4} h=${30} />` : list.map((p) => {
          const how = picked[p.id];
          const viewerRole = p.role === 'viewer';
          return html`<li key=${p.id} class="notes-share__row">
            <${Avatar} name=${p.name} tone=${p.tone} size=${30} />
            <span class="notes-share__name">${p.name}${viewerRole ? html`<span class="notes-share__role"> · Viewer</span>` : ''}</span>
            <${Segmented} size="sm" value=${how || 'none'} label=${`Access for ${p.name}`}
              onChange=${(v) => setPicked((x) => { const n = { ...x }; if (v === 'none') delete n[p.id]; else n[p.id] = v; return n; })}
              options=${viewerRole ? [{ value: 'none', label: 'No' }, { value: 'view', label: 'View' }]
                : [{ value: 'none', label: 'No' }, { value: 'view', label: 'View' }, { value: 'edit', label: 'Edit' }]} />
          </li>`;
        })}
      </ul>`}
      ${mode === 'private' && html`<p class="notes-muted">Only you can see it. Nobody else is told.</p>`}
    </div>
  <//>`;
}
