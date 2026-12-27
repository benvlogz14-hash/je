// Notes: notebooks and notes, like Evernote. Three columns: notebooks (nested one level, Tags, Pinned, Trash), the note
// list for what's chosen, and the editor (title, Markdown body that saves itself, preview, tags, pin, notebook, client
// and lead links). NotesPanel is the compact version used on a client's or a lead's page.
import { html, useState, useEffect, useRef, useApi, useEvent, useStore, useRoute, Button, Modal, Field, act, toast, confirmDialog, promptDialog, navigate, openMenu } from '../lib/ui.js';
import { PAPERS, paperLook, PaperPicker } from './notepad.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago } from '../lib/format.js';

const COLORS = ['grey', 'teal', 'gold', 'rose', 'moss', 'sky', 'lav', 'slate'];
const VIEWS = { all: 'All notes', pinned: 'Pinned', recent: 'Recently opened', todos: 'To-dos', trash: 'Trash' };
const today = () => new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
// Ready-made notes (Evernote's templates): pick one from the New menu.
const TEMPLATES = [
  ['Meeting notes', () => ({ title: `Meeting · ${today()}`, body: `**Who:** \n**Where:** \n\n## What we talked about\n- \n\n## Decided\n- \n\n## Next steps\n- [ ] \n- [ ] ` })],
  ['Client call', () => ({ title: `Call · ${today()}`, body: `**Client:** \n**Talked to:** \n\n## What they said\n- \n\n## What they want\n- \n\n## Money or contract\n- \n\n## Follow up\n- [ ] ` })],
  ['To-do list', () => ({ title: `To do · ${today()}`, body: `- [ ] \n- [ ] \n- [ ] ` })],
  ['Video idea', () => ({ title: 'Video idea: ', body: `## The hook\n\n## The story\n- \n\n## Shots we need\n- [ ] \n\n## Who it's for\n` })],
  ['Client brief', () => ({ title: 'Brief: ', body: `## Who they are\n\n## What they want\n\n## Their audience\n\n## Look and tone\n\n## Deliverables and dates\n- [ ] \n\n## Budget\n` })],
  ['Weekly plan', () => ({ title: `Week of ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`, body: `## Big three\n- [ ] \n- [ ] \n- [ ] \n\n## Monday\n- [ ] \n## Tuesday\n- [ ] \n## Wednesday\n- [ ] \n## Thursday\n- [ ] \n## Friday\n- [ ] ` })],
  ['Journal', () => ({ title: today(), body: `## How it went\n\n## Wins\n- \n\n## On my mind\n` })],
];
const RECENT = 'eu.notesRecent';
const recentIds = () => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]'); } catch { return []; } };
const markRecent = (id) => { try { localStorage.setItem(RECENT, JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 15))); } catch { /* full */ } };

export function Notes() {
  const [sel, setSel] = useState(() => { try { return JSON.parse(localStorage.getItem('eu.notesSel') || 'null') || { kind: 'all' }; } catch { return { kind: 'all' }; } });
  const [noteId, setNoteId] = useState(() => { try { return localStorage.getItem('eu.notesOpen') || null; } catch { return null; } });
  const [q, setQ] = useState('');
  const [pane, setPane] = useState('list'); // phone: 'folders' | 'list' | 'editor'
  const [undo, setUndo] = useState(null); // the note just moved to the trash, for 8 s
  // The note you asked to open stays open even when it isn't in the list being shown (a new note while Pinned or a search
  // is showing, "Open in Notes" from a sticky note while another notebook is picked). Picking another list lets it go.
  const [asked, setAsked] = useState(() => { try { return localStorage.getItem('eu.notesOpen') || null; } catch { return null; } });
  const { data: folders, reload: reloadFolders } = useApi('/api/notes/folders', ['notes']);
  const { data: tags } = useApi('/api/notes/tags', ['notes']);
  const route = useRoute();
  useEffect(() => { const id = route?.query?.note; if (id) { setNoteId(id); setAsked(id); markRecent(id); setPane('editor'); if (sel.kind === 'todos' || sel.kind === 'trash') setSel({ kind: 'all' }); } }, [route?.query?.note]);
  const listPath = q.trim() ? `/api/notes/search?q=${encodeURIComponent(q.trim())}` : sel.kind === 'todos' ? '/api/notes/todos' : sel.kind === 'folder' ? `/api/notes?folderId=${encodeURIComponent(sel.id)}` : sel.kind === 'tag' ? `/api/notes?tag=${encodeURIComponent(sel.tag)}` : sel.kind === 'pinned' ? '/api/notes?pinned=1' : sel.kind === 'trash' ? '/api/notes?trash=1' : '/api/notes';
  const { data: notes, reload: reloadNotes } = useApi(listPath, ['notes']);
  const pick = (s) => { setSel(s); setQ(''); setPane('list'); setAsked(null); try { localStorage.setItem('eu.notesSel', JSON.stringify(s)); } catch { /* fine */ } };
  const open = (id) => { setNoteId(id); setAsked(id || null); if (id) { setPane('editor'); markRecent(id); } try { localStorage.setItem('eu.notesOpen', id || ''); } catch { /* fine */ } };
  const searchBox = useRef(null);
  const newNote = async (tpl) => {
    const folderId = sel.kind === 'folder' ? sel.id : null;
    const t = tpl ? tpl() : { title: '', body: '' };
    const n = await act(() => api.post('/api/notes', { ...t, folderId, tags: sel.kind === 'tag' ? [sel.tag] : [] }));
    if (n) { if (sel.kind === 'todos' || sel.kind === 'trash' || sel.kind === 'recent') pick({ kind: 'all' }); open(n.id); reloadNotes(); }
  };
  const newMenu = (e) => openMenu(e, [{ label: 'Blank note', icon: 'plus', onClick: () => newNote() }, { heading: 'From a template' }, ...TEMPLATES.map(([label, fn]) => ({ label, onClick: () => newNote(fn) })), 'sep',
    { label: 'Clip a web page…', icon: 'globe', onClick: () => clipPage(sel.kind === 'folder' ? sel.id : null, (n) => { pick({ kind: 'all' }); open(n.id); }) },
    { label: 'Sticky note on the screen', icon: 'pin', onClick: () => import('./notepad.js').then((m) => m.openNotepad()) }]);
  useEffect(() => {
    const onKey = (e) => {
      if (!document.querySelector('.nt-page')?.closest('.screen.on')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newNote(); } // Ctrl+Shift+N is a sticky note
      if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); searchBox.current?.focus(); searchBox.current?.select(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [sel]);
  const shown = sel.kind === 'recent' && !q.trim() ? recentIds().map((id) => (notes || []).find((n) => n.id === id)).filter(Boolean) : sel.kind === 'todos' && !q.trim() ? [] : notes || [];
  const current = noteId && (sel.kind === 'todos' || asked === noteId || (notes || []).some((n) => n.id === noteId)) ? noteId : null;
  const title = q.trim() ? `Search: ${q.trim()}` : sel.kind === 'folder' ? (folders || []).find((f) => f.id === sel.id)?.name || 'Notebook' : sel.kind === 'tag' ? `#${sel.tag}` : VIEWS[sel.kind] || 'All notes';
  return html`<div class=${'page nt-page pane-' + pane}>
    <aside class="nt-side">
      <div class="nt-side-head"><b class="grow">Notes</b><${Button} size="sm" kind="primary" icon="plus" onClick=${() => newNote()} title="New note (Ctrl+N)">New</${Button}><button class="nt-mini" title="New from a template, clip a web page, sticky note" aria-label="More ways to make a note" onClick=${newMenu}><${Icon} name="chevronDown" size=${14} /></button></div>
      <div class="nt-tree">
        <button class=${'nt-item' + (sel.kind === 'all' && !q ? ' on' : '')} onClick=${() => pick({ kind: 'all' })}><${Icon} name="book" size=${15} /><span class="grow">All notes</span></button>
        <button class=${'nt-item' + (sel.kind === 'pinned' ? ' on' : '')} onClick=${() => pick({ kind: 'pinned' })}><${Icon} name="pin" size=${15} /><span class="grow">Pinned</span></button>
        <button class=${'nt-item' + (sel.kind === 'recent' ? ' on' : '')} onClick=${() => pick({ kind: 'recent' })}><${Icon} name="clock" size=${15} /><span class="grow">Recently opened</span></button>
        <button class=${'nt-item' + (sel.kind === 'todos' ? ' on' : '')} onClick=${() => pick({ kind: 'todos' })}><${Icon} name="check" size=${15} /><span class="grow">To-dos</span></button>
        <button class="nt-item" onClick=${() => clipPage(sel.kind === 'folder' ? sel.id : null, (n) => { pick({ kind: 'all' }); open(n.id); })}><${Icon} name="globe" size=${15} /><span class="grow">Clip a web page</span></button>
        <div class="nt-group"><span class="grow">Notebooks</span><button class="nt-mini" title="New notebook" onClick=${() => newFolder(null, reloadFolders)}><${Icon} name="plus" size=${13} /></button></div>
        ${(folders || []).filter((f) => !f.parentId).map((f) => html`<${FolderRow} key=${f.id} f=${f} kids=${(folders || []).filter((k) => k.parentId === f.id)} sel=${sel} pick=${pick} folders=${folders} reload=${reloadFolders} />`)}
        ${(tags || []).length ? html`<div class="nt-group"><span class="grow">Tags</span></div>
          <div class="nt-tags">${tags.map((t) => html`<button class=${'nt-tag' + (sel.kind === 'tag' && sel.tag === t.tag ? ' on' : '')} onClick=${() => pick({ kind: 'tag', tag: t.tag })}>#${t.tag} <span class="faint">${t.count}</span></button>`)}</div>` : null}
      </div>
      <button class=${'nt-item nt-trash' + (sel.kind === 'trash' ? ' on' : '')} onClick=${() => pick({ kind: 'trash' })}><${Icon} name="trash" size=${15} /><span class="grow">Trash</span></button>
    </aside>
    <section class="nt-list">
      <div class="nt-list-head">
        <button class="nt-back" onClick=${() => setPane('folders')} aria-label="Notebooks"><${Icon} name="chevronLeft" size=${16} /></button>
        <b class="grow ellipsis">${title}</b><span class="faint" style="font-size:var(--fs-xs)">${sel.kind === 'todos' && !q.trim() ? (notes || []).length : shown.length}</span>
      </div>
      <div class="nt-search"><${Icon} name="search" size=${14} /><input ref=${searchBox} class="nt-search-in" placeholder="Search every note (Ctrl+F)" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Escape') setQ(''); }} /><button class=${'nt-clear' + (q ? '' : ' hide')} onClick=${() => setQ('')} aria-label="Clear">×</button></div>
      ${undo ? html`<div class="nt-undo"><span class="grow">Moved to the trash.</span><button class="linkish" onClick=${() => act(() => api.post(`/api/notes/${undo}/restore`), { ok: 'Restored' }).then(() => { open(undo); setUndo(null); reloadNotes(); })}>Undo</button></div>` : null}
      <div class="nt-rows">
        ${sel.kind === 'todos' && !q.trim() ? html`<${Todos} list=${notes} open=${open} reload=${reloadNotes} />` : null}
        ${shown.map((n) => html`<button key=${n.id} class=${'nt-row' + (n.id === current ? ' on' : '') + (n.color ? ' c-' + n.color : '') + (n.paper ? ' paper-' + n.paper : '')} onClick=${() => open(n.id)} onContextMenu=${(e) => noteMenu(e, n, { folders: folders || [], open, reload: reloadNotes, trashView: sel.kind === 'trash' })}>
          <span class="nt-row-t"><span class="grow ellipsis">${n.title || 'Untitled'}</span>${n.pinned ? html`<${Icon} name="pin" size=${12} />` : null}</span>
          <span class="nt-row-p">${n.snippet ? hilite(n.snippet, n.matched) : n.preview || html`<i class="faint">Empty</i>`}</span>
          <span class="nt-row-m">${(n.tags || []).slice(0, 3).map((t) => html`<span class="nt-chip">#${t}</span>`)}<span class="grow" /><span>${ago(n.deletedAt || n.updatedAt)}</span></span>
        </button>`)}
        ${notes && !shown.length && sel.kind !== 'todos' ? html`<div class="nt-empty">${sel.kind === 'trash' ? 'The trash is empty.' : q ? 'Nothing matches.' : sel.kind === 'recent' ? 'Notes you open show up here.' : html`No notes here yet. <button class="linkish" onClick=${() => newNote()}>Write one</button>.`}</div>` : null}
        ${sel.kind === 'trash' && (notes || []).length ? html`<div class="nt-empty"><${Button} size="sm" kind="ghost" icon="trash" onClick=${async () => { if (await confirmDialog({ title: 'Empty the trash?', text: 'These notes are removed for good.', confirm: 'Empty' })) act(() => api.post('/api/notes/trash/empty'), { ok: 'Trash emptied' }).then(reloadNotes); }}>Empty trash</${Button}></div>` : null}
      </div>
    </section>
    <section class="nt-main">
      ${current ? html`<${Editor} key=${current} id=${current} folders=${folders || []} inTrash=${sel.kind === 'trash'} onBack=${() => setPane('list')} onGone=${(nextId, o) => { open(nextId || null); if (!nextId) setPane('list'); reloadNotes(); if (o?.undo) { setUndo(o.undo); clearTimeout(open.u); open.u = setTimeout(() => setUndo(null), 8000); } }} />`
        : html`<div class="nt-blank"><div class="nt-mark"><${Icon} name="book" size=${26} /></div><h2>Your notes</h2><p>Meeting notes, ideas, client details, to-do lists. Notebooks on the left, a note per thing. Everything is searchable.</p><div class="row" style="gap:8px;justify-content:center;flex-wrap:wrap"><${Button} kind="primary" icon="plus" onClick=${() => newNote()}>New note</${Button}><${Button} kind="ghost" onClick=${newMenu}>Use a template</${Button}></div><p class="faint" style="font-size:var(--fs-xs)">Ctrl+N new note · Ctrl+F search · Ctrl+Enter preview</p></div>`}
    </section>
  </div>`;
}

/** Right-click a note (in the list): everything you can do to it. */
export function noteMenu(e, n, { folders = [], open, reload = () => {}, trashView = false } = {}) {
  e.preventDefault();
  const patch = (p, ok) => act(() => api.patch(`/api/notes/${n.id}`, p), { ok, sound: 'tap' }).then(reload);
  if (trashView) return openMenu(e, [{ label: 'Restore', icon: 'check', onClick: () => act(() => api.post(`/api/notes/${n.id}/restore`), { ok: 'Restored' }).then(reload) }, { label: 'Delete for good', icon: 'trash', danger: true, onClick: () => act(() => api.del(`/api/notes/${n.id}?forever=1`), { ok: 'Deleted' }).then(reload) }]);
  openMenu(e, [
    open && { label: 'Open', icon: 'book', onClick: () => open(n.id) },
    { label: n.pinned ? 'Unpin' : 'Pin to the top', icon: 'pin', onClick: () => patch({ pinned: !n.pinned }, n.pinned ? 'Unpinned' : 'Pinned') },
    n.sticky ? { label: 'Take it off the screen', icon: 'x', onClick: () => patch({ sticky: false }, 'Off the screen (still a sticky note)') } : { label: 'Stick on the screen', icon: 'pin', onClick: () => patch({ sticky: true, paper: n.paper || 'yellow' }, 'On the screen') },
    { heading: 'Paper colour' },
    ...PAPERS.map(([c, l]) => ({ label: l, icon: n.paper === c && !n.paperColor ? 'check' : null, onClick: () => patch({ paper: c, paperColor: null }) })),
    (n.paper || n.paperColor) && { label: 'No paper (plain note)', onClick: () => patch({ paper: null, paperColor: null, sticky: false }) },
    'sep',
    { heading: 'Move to' },
    ...folders.map((f) => ({ label: `${f.parentId ? '   ' : ''}${f.name}`, icon: n.folderId === f.id ? 'check' : null, onClick: () => patch({ folderId: f.id }, `Moved to ${f.name}`) })),
    'sep',
    { label: 'Make a copy', icon: 'plus', onClick: () => act(async () => { const full = await api.get(`/api/notes/${n.id}`); return api.post('/api/notes', { title: `${full.title || 'Untitled'} (copy)`, body: full.body, tags: full.tags, folderId: full.folderId, paper: full.paper || null, clientId: full.clientId || null }); }, { ok: 'Copied' }).then((c) => { reload(); if (c && open) open(c.id); }) },
    { label: 'Copy the text', icon: 'layers', onClick: async () => { const full = await api.get(`/api/notes/${n.id}`); try { await navigator.clipboard.writeText(`${full.title ? full.title + '\n\n' : ''}${full.body || ''}`); toast('Copied'); } catch { toast("Couldn't copy", { kind: 'warn' }); } } },
    { label: 'Remind me about it…', icon: 'bell', onClick: async () => { const v = await promptDialog({ title: 'Remind me about this note', label: 'When', placeholder: 'tomorrow 9am · Friday 3pm', confirm: 'Set reminder' }); if (v?.trim()) act(() => api.post('/api/reminders', { text: `${v.trim()} to look at the note "${n.title || 'Untitled'}"` }), { ok: 'Reminder set' }); } },
    { label: 'Rename…', icon: 'edit', onClick: async () => { const v = await promptDialog({ title: 'Rename note', value: n.title || '', confirm: 'Save' }); if (v != null) patch({ title: v.trim() }, 'Renamed'); } },
    'sep',
    { label: 'Move to the trash', icon: 'trash', danger: true, onClick: () => act(() => api.del(`/api/notes/${n.id}`), { ok: 'Moved to the trash' }).then(reload) },
  ].filter(Boolean));
}

/** Every unticked to-do from every note, in one list (tick it here; click the words to open its note). */
function Todos({ list, open, reload }) {
  if (!list) return null;
  if (!list.length) return html`<div class="nt-empty">No open to-dos. Add "- [ ]" lines (the Checklist button) in any note and they show up here.</div>`;
  const tick = (t) => act(() => api.post(`/api/notes/${t.noteId}/check`, { line: t.line, done: true }), { ok: 'Done', sound: 'success' }).then(reload);
  return html`<div class="nt-todos">${list.map((t) => html`<div key=${t.noteId + ':' + t.line} class="nt-todo"><input type="checkbox" aria-label=${`Done: ${t.text}`} onChange=${() => tick(t)} /><button class="grow" onClick=${() => open(t.noteId)}><span>${t.text}</span><small class="faint">${t.title}</small></button></div>`)}</div>`;
}
async function clipPage(folderId, then) {
  const url = await promptDialog({ title: 'Clip a web page', label: 'Paste the link', placeholder: 'https://…', confirm: 'Clip it' });
  if (!url?.trim()) return;
  const n = await act(() => api.post('/api/notes/clip', { url: url.trim(), folderId }), { ok: 'Clipped into a note' });
  if (n) then(n);
}

function FolderRow({ f, kids, sel, pick, folders, reload }) {
  const [open, setOpen] = useState(true);
  const on = sel.kind === 'folder' && sel.id === f.id;
  const menu = (e, folder) => openMenu(e, [
    { label: 'Rename', icon: 'edit', onClick: async () => { const v = await promptDialog({ title: 'Rename notebook', value: folder.name, confirm: 'Save' }); if (v?.trim()) act(() => api.patch(`/api/notes/folders/${folder.id}`, { name: v.trim() }), { ok: 'Renamed' }).then(reload); } },
    { heading: 'Colour' },
    ...COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: folder.color === c ? 'check' : null, onClick: () => act(() => api.patch(`/api/notes/folders/${folder.id}`, { color: c }), { sound: 'tap' }).then(reload) })),
    'sep',
    !folder.parentId && { label: 'New notebook inside', icon: 'plus', onClick: () => newFolder(folder.id, reload) },
    folder.parentId && { label: 'Move to the top', icon: 'chevronLeft', onClick: () => act(() => api.patch(`/api/notes/folders/${folder.id}`, { parentId: null }), { ok: 'Moved' }).then(reload) },
    { label: 'Delete notebook', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog({ title: `Delete "${folder.name}"?`, text: 'Its notes move to the Inbox. Nothing is lost.', confirm: 'Delete' })) act(() => api.del(`/api/notes/folders/${folder.id}`), { ok: (r) => (r?.moved ? `Deleted. ${r.moved} note${r.moved === 1 ? '' : 's'} moved to the Inbox.` : 'Deleted') }).then(() => { reload(); if (on || kids.some((k) => sel.kind === 'folder' && sel.id === k.id)) pick({ kind: 'all' }); }); } },
  ]);
  return html`<div>
    <div class=${'nt-item nt-folder c-' + (f.color || 'grey') + (on ? ' on' : '')} onClick=${() => pick({ kind: 'folder', id: f.id })} onContextMenu=${(e) => menu(e, f)}>
      ${kids.length ? html`<button class="nt-mini" onClick=${(e) => { e.stopPropagation(); setOpen(!open); }} aria-label=${open ? 'Fold' : 'Unfold'}><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /></button>` : html`<span class="nt-dot" />`}
      <span class="grow ellipsis">${f.name}</span><span class="nt-count">${f.count || ''}</span>
      <button class="nt-mini nt-more" onClick=${(e) => { e.stopPropagation(); menu(e, f); }} aria-label="Notebook menu"><${Icon} name="more" size=${13} /></button>
    </div>
    ${open ? kids.map((k) => html`<div key=${k.id} class=${'nt-item nt-folder nt-kid c-' + (k.color || 'grey') + (sel.kind === 'folder' && sel.id === k.id ? ' on' : '')} onClick=${() => pick({ kind: 'folder', id: k.id })} onContextMenu=${(e) => menu(e, k)}><span class="nt-dot" /><span class="grow ellipsis">${k.name}</span><span class="nt-count">${k.count || ''}</span><button class="nt-mini nt-more" onClick=${(e) => { e.stopPropagation(); menu(e, k); }} aria-label="Notebook menu"><${Icon} name="more" size=${13} /></button></div>`) : null}
  </div>`;
}
async function newFolder(parentId, reload) {
  const v = await promptDialog({ title: parentId ? 'New notebook inside' : 'New notebook', label: 'Name', placeholder: 'Stringer Media', confirm: 'Create' });
  if (v?.trim()) act(() => api.post('/api/notes/folders', { name: v.trim(), parentId, color: 'grey' }), { ok: 'Notebook made' }).then(reload);
}

// ------------------------------------------------------------------ the editor
function Editor({ id, folders, inTrash, onBack, onGone }) {
  const [n, setN] = useState(null);
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState('');
  const [tagIn, setTagIn] = useState(''); const [hist, setHist] = useState(false); const [paperOpen, setPaperOpen] = useState(false);
  const { data: backs } = useApi(`/api/notes/${id}/backlinks`, ['notes']);
  const { data: clients } = useApi('/api/clients', []);
  const { data: prospects } = useApi('/api/prospects', []);
  const timer = useRef(null); const dirty = useRef({}); const bodyRef = useRef(null);
  // A note with words in it opens as the finished page (pictures, ticks, links); click it to write. A new one opens to write.
  useEffect(() => { api.get(`/api/notes/${id}`).then((x) => { setN(x); setPreview(!!String(x.body || '').trim() && !inTrash); }).catch((e) => { if (e.status === 404) onGone(null); }); }, [id]);
  useEvent('notes', (e) => { if (e?.id === id && !Object.keys(dirty.current).length) api.get(`/api/notes/${id}`).then((x) => setN((cur) => (!cur || Object.keys(dirty.current).length || cur.updatedAt === x.updatedAt ? cur : x))).catch(() => {}); }, [id]);
  const flush = async () => {
    clearTimeout(timer.current); timer.current = null;
    const patch = dirty.current; if (!Object.keys(patch).length) return; dirty.current = {};
    try { const u = await api.patch(`/api/notes/${id}`, patch); setN((cur) => ({ ...u, title: cur?.title ?? u.title, body: cur?.body ?? u.body })); setSaved('Saved'); setTimeout(() => setSaved(''), 1500); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const change = (patch, { now = false } = {}) => {
    setN((cur) => ({ ...cur, ...patch })); Object.assign(dirty.current, patch); setSaved('Saving…');
    clearTimeout(timer.current); timer.current = setTimeout(flush, now ? 0 : 600);
  };
  const nRef = useRef(null); nRef.current = n;
  useEffect(() => () => {
    clearTimeout(timer.current);
    const cur = nRef.current;
    // A note left completely empty (no title, no words, not a sticky) goes away by itself, so New doesn't leave a pile of "Untitled".
    if (cur && !String(cur.title || '').trim() && !String(cur.body || '').trim() && !cur.paper && !cur.sticky && !(cur.tags || []).length && !cur.deletedAt) { dirty.current = {}; api.del(`/api/notes/${id}?forever=1`).catch(() => {}); return; }
    if (Object.keys(dirty.current).length) { const p = dirty.current; dirty.current = {}; api.patch(`/api/notes/${id}`, p).catch(() => {}); }
  }, [id]);
  useEffect(() => { const t = bodyRef.current; if (t && !preview) { t.style.height = 'auto'; t.style.height = Math.max(260, t.scrollHeight) + 'px'; } }, [n?.body, preview]);
  useEffect(() => { const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.querySelector('.nt-editor')?.closest('.screen.on')) { e.preventDefault(); setPreview((v) => !v); } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
  if (!n) return html`<div class="nt-editor"><div class="faint" style="padding:20px">Opening…</div></div>`;
  const addTag = () => { const t = tagIn.split(',').map((x) => x.trim().replace(/^#/, '').toLowerCase()).filter(Boolean); if (t.length) change({ tags: [...new Set([...(n.tags || []), ...t])] }, { now: true }); setTagIn(''); };
  // Formatting (Evernote-style toolbar): wraps the selected words, or turns the selected lines into a list.
  const wrap = (a, b = a, ph = 'text') => { const t = bodyRef.current; const body = n.body || ''; const s0 = t ? t.selectionStart : body.length, s1 = t ? t.selectionEnd : body.length; const mid = body.slice(s0, s1) || ph; change({ body: body.slice(0, s0) + a + mid + b + body.slice(s1) }); setTimeout(() => { if (t) { t.focus(); t.selectionStart = s0 + a.length; t.selectionEnd = s0 + a.length + mid.length; } }, 0); };
  const lines = (prefix) => { const t = bodyRef.current; const body = n.body || ''; let s0 = t ? t.selectionStart : body.length; const s1 = t ? t.selectionEnd : s0; s0 = body.lastIndexOf('\n', s0 - 1) + 1; let k = 0; const seg = body.slice(s0, s1).split('\n').map((l) => { k++; const p = typeof prefix === 'function' ? prefix(k) : prefix; return l.startsWith(p) ? l.slice(p.length) : p + l.replace(/^(\s*([-*•]|\d+[.)])\s+(\[[ x]\]\s*)?|#+\s+|>\s?)/i, ''); }).join('\n'); change({ body: body.slice(0, s0) + seg + body.slice(s1) }); setTimeout(() => { if (t) { t.focus(); t.selectionStart = t.selectionEnd = s0 + seg.length; } }, 0); };
  const onKeyBody = (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap('**'); }
    else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap('*'); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); wrap('[[', ']]', 'Note title'); }
    else if (e.key === 'Enter' && !e.shiftKey && !mod) {
      // Lists carry on by themselves; Enter on an empty item ends the list.
      const t = e.currentTarget; const body = t.value; const at = t.selectionStart; const ls = body.lastIndexOf('\n', at - 1) + 1; const line = body.slice(ls, at);
      const m = /^(\s*)([-*•]\s+\[[ x]\]\s|[-*•]\s+|(\d+)[.)]\s+)(.*)$/i.exec(line); if (!m) return;
      e.preventDefault();
      // Changed straight on the box (caret placed at once), so fast typing right after Enter never lands in the wrong spot.
      if (!m[4].trim()) { t.value = body.slice(0, ls) + body.slice(at); t.selectionStart = t.selectionEnd = ls; change({ body: t.value }); return; }
      const next = m[1] + (m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace(/\[x\]/i, '[ ]'));
      t.value = body.slice(0, at) + '\n' + next + body.slice(at); t.selectionStart = t.selectionEnd = at + 1 + next.length; change({ body: t.value });
    }
  };
  // Files and pictures: the paperclip, or paste/drop them into the note.
  const fileIn = useRef(null);
  const attachFiles = async (files) => {
    for (const f of [...files]) {
      try { const r = await fetch(api.url(`/api/notes/${id}/files`), { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'pasted.png') }, body: f }).then((x) => x.json()); if (r.error) throw new Error(r.error); insert(`\n${r.markdown}\n`); }
      catch (e) { toast(e.message, { kind: 'error' }); }
    }
  };
  const remind = async () => { const v = await promptDialog({ title: 'Remind me about this note', label: 'When', placeholder: 'tomorrow 9am · Friday 3pm · in 2 hours', confirm: 'Set reminder' }); if (v?.trim()) act(() => api.post('/api/reminders', { text: `${v.trim()} to look at the note "${n.title || 'Untitled'}"` }), { ok: 'Reminder set. It rings in the app.' }); };
  const stick = (paper) => change({ sticky: true, paper: paper || n.paper || 'yellow' }, { now: true });
  const insert = (text) => { const t = bodyRef.current; const s = t ? t.selectionStart : (n.body || '').length; const body = (n.body || '').slice(0, s) + text + (n.body || '').slice(s); change({ body }); setTimeout(() => { if (t) { t.focus(); t.selectionStart = t.selectionEnd = s + text.length; } }, 0); };
  const checklist = () => { const t = bodyRef.current; const s = t ? t.selectionStart : (n.body || '').length; const atLineStart = s === 0 || (n.body || '')[s - 1] === '\n'; insert((atLineStart ? '' : '\n') + '- [ ] '); };
  const toggleCheck = (lineIndex) => { const lines = (n.body || '').split('\n'); lines[lineIndex] = lines[lineIndex].replace(/^(\s*[-*]\s*)\[( |x)\]/i, (m, a, b) => `${a}[${b === ' ' ? 'x' : ' '}]`); change({ body: lines.join('\n') }, { now: true }); };
  const del = () => act(() => api.del(`/api/notes/${id}`), { ok: 'Moved to the trash' }).then(() => onGone(null, { undo: id }));
  const client = (clients || []).find((c) => c.id === n.clientId); const lead = (prospects || []).find((p) => p.id === n.prospectId);
  return html`<div class="nt-editor">
    <header class="nt-ed-head">
      <button class="nt-back" onClick=${onBack} aria-label="Back to the list"><${Icon} name="chevronLeft" size=${16} /></button>
      <select class="select sm nt-folder-pick" value=${n.folderId || ''} aria-label="Notebook" title="Move to a notebook" onChange=${(e) => change({ folderId: e.target.value }, { now: true })}>${folders.filter((f) => !f.parentId).map((f) => html`<option value=${f.id}>${f.name}</option>${folders.filter((k) => k.parentId === f.id).map((k) => html`<option value=${k.id}>${'\u00a0\u00a0\u00a0'}${k.name}</option>`)}`)}</select>
      <span class="grow" />
      <span class="faint nt-saved">${saved || (n.updatedAt ? `Edited ${ago(n.updatedAt)}` : '')}</span>
      <${Button} size="sm" kind=${n.pinned ? 'soft' : 'ghost'} icon="pin" title=${n.pinned ? 'Unpin' : 'Pin'} onClick=${() => change({ pinned: !n.pinned }, { now: true })} />
      <${Button} size="sm" kind="ghost" icon="bell" title="Remind me about this note" onClick=${remind} />
      <${Button} size="sm" kind="ghost" icon="clock" title="Earlier versions" onClick=${() => setHist(true)} />
      <${Button} size="sm" kind=${n.sticky ? 'soft' : 'ghost'} title=${n.sticky ? 'On the screen as a sticky note. Click to take it off.' : 'Stick it on the screen as a paper note'} onClick=${(e) => (n.sticky ? change({ sticky: false }, { now: true }) : openMenu(e, [{ heading: 'Stick on the screen' }, ...PAPERS.map(([c, l]) => ({ label: l, onClick: () => stick(c) }))]))}>${n.sticky ? 'On screen' : 'Stick on screen'}</${Button}>
      <${Button} size="sm" kind=${paperOpen ? 'soft' : 'ghost'} title="Paper colour and texture" onClick=${() => setPaperOpen(!paperOpen)}>● Paper</${Button}>
      <${Button} size="sm" kind=${preview ? 'soft' : 'ghost'} icon="eye" title="Preview (Ctrl+Enter)" onClick=${() => setPreview(!preview)}>${preview ? 'Edit' : 'Preview'}</${Button}>
      ${inTrash ? html`<${Button} size="sm" kind="primary" onClick=${() => act(() => api.post(`/api/notes/${id}/restore`), { ok: 'Restored' }).then(() => onGone(null))}>Restore</${Button}><${Button} size="sm" kind="ghost" icon="trash" title="Delete for good" onClick=${async () => { if (await confirmDialog({ title: 'Delete this note for good?', confirm: 'Delete' })) act(() => api.del(`/api/notes/${id}?forever=1`), { ok: 'Deleted' }).then(() => onGone(null)); }} />`
        : html`<${Button} size="sm" kind="ghost" icon="trash" title="Move to the trash" onClick=${del} />`}
    </header>
    ${(() => { const look = paperLook(n); return html`<div class=${'nt-ed-body nt-paper ' + look.cls} style=${look.style}>
      ${paperOpen && !inTrash ? html`<${PaperPicker} n=${n} onPick=${(p, now = true) => change(p, { now })} />` : null}
      <input class="nt-title" placeholder="Title" value=${n.title || ''} onInput=${(e) => change({ title: e.target.value })} onBlur=${flush} disabled=${inTrash} />
      <div class="nt-meta">
        <div class="nt-tagrow">
          ${(n.tags || []).map((t) => html`<button class="nt-chip rm" title="Remove tag" onClick=${() => change({ tags: n.tags.filter((x) => x !== t) }, { now: true })}>#${t} ×</button>`)}
          <input class="nt-tag-in" placeholder=${(n.tags || []).length ? 'Add tag' : 'Tags (Enter or comma)'} value=${tagIn} onInput=${(e) => setTagIn(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } if (e.key === 'Backspace' && !tagIn && (n.tags || []).length) change({ tags: n.tags.slice(0, -1) }, { now: true }); }} onBlur=${() => tagIn.trim() && addTag()} disabled=${inTrash} />
        </div>
        <div class="nt-links">
          <select class="select sm" value=${n.clientId || ''} aria-label="Client" onChange=${(e) => change({ clientId: e.target.value || null }, { now: true })}><option value="">No client</option>${(clients || []).map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select>
          ${client ? html`<button class="linkish" onClick=${() => navigate(`/clients/${client.id}`)}>Open ${client.name}</button>` : null}
          <select class="select sm" value=${n.prospectId || ''} aria-label="Lead" onChange=${(e) => change({ prospectId: e.target.value || null }, { now: true })}><option value="">No lead</option>${(prospects || []).filter((p) => p.type === 'political' || p.id === n.prospectId).map((p) => html`<option value=${p.id}>${p.name}</option>`)}</select>
          ${lead ? html`<button class="linkish" onClick=${() => navigate(`/politics`)}>Open ${lead.name}</button>` : null}
        </div>
      </div>
      ${preview ? html`<div class="nt-preview nt-read" title="Click to write" onClick=${(e) => { if (inTrash || e.target.closest('a,input,label,img')) return; setPreview(false); setTimeout(() => bodyRef.current?.focus(), 0); }}>${md(n.body || '', toggleCheck)}</div>`
        : html`<div class="nt-tools">
            <button class="nt-tool" title="Bold (Ctrl+B)" onClick=${() => wrap('**')}><b>B</b></button>
            <button class="nt-tool" title="Italic (Ctrl+I)" onClick=${() => wrap('*')}><i>I</i></button>
            <button class="nt-tool" title="Big heading" onClick=${() => lines('## ')}>H1</button>
            <button class="nt-tool" title="Small heading" onClick=${() => lines('### ')}>H2</button>
            <span class="nt-sep" />
            <button class="nt-tool" title="Checklist" onClick=${() => lines('- [ ] ')}><${Icon} name="check" size=${13} /> Checklist</button>
            <button class="nt-tool" title="Bullets" onClick=${() => lines('- ')}>• List</button>
            <button class="nt-tool" title="Numbered list" onClick=${() => lines((k) => `${k}. `)}>1. List</button>
            <button class="nt-tool" title="Quote" onClick=${() => lines('> ')}>❝</button>
            <button class="nt-tool" title="Divider line" onClick=${() => insert('\n\n---\n\n')}>―</button>
            <span class="nt-sep" />
            <button class="nt-tool" title="Link to another note (Ctrl+K)" onClick=${() => wrap('[[', ']]', 'Note title')}><${Icon} name="link" size=${13} /> Note</button>
            <button class="nt-tool" title="Attach a file or picture (or paste / drop it in)" onClick=${() => fileIn.current?.click()}><${Icon} name="paperclip" size=${13} /> Attach</button>
            <input ref=${fileIn} type="file" multiple hidden onChange=${(e) => { attachFiles(e.target.files); e.target.value = ''; }} />
            <span class="grow" /><span class="faint nt-words">${n.words || wordsOf(n.body)} words</span></div>
          <textarea ref=${bodyRef} class="nt-body" placeholder="Write anything. Ctrl+B bold, lists carry on when you press Enter, paste a picture straight in, [[Note title]] links to another note." value=${n.body || ''} onInput=${(e) => change({ body: e.target.value })} onKeyDown=${onKeyBody} onPaste=${(e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); attachFiles(fs); } }} onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); attachFiles(e.dataTransfer.files); } }} onBlur=${flush} disabled=${inTrash} />`}
      ${(backs || []).length ? html`<div class="nt-backs"><span class="faint">Linked from</span>${backs.map((b) => html`<button class="nt-chip" onClick=${() => navigate(`/notes?note=${b.id}`)}>${b.title}</button>`)}</div>` : null}
      ${hist ? html`<${History} id=${id} onClose=${() => setHist(false)} onRestored=${(u) => { setN(u); setHist(false); }} />` : null}
    </div>`; })()}
  </div>`;
}
function History({ id, onClose, onRestored }) {
  const { data } = useApi(`/api/notes/${id}/history`, []);
  return html`<${Modal} title="Earlier versions" onClose=${onClose}>
    ${!data ? html`<div class="faint">Loading…</div>` : !data.length ? html`<p class="faint">No earlier versions yet. A copy is kept every few minutes while you write.</p>`
      : html`<div class="list">${data.map((h) => html`<div class="list-row"><div class="grow" style="min-width:0"><b>${new Date(h.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b> <span class="faint">· ${h.words} words</span><div class="faint ellipsis" style="font-size:var(--fs-xs)">${h.title ? `${h.title}: ` : ''}${h.preview}</div></div><${Button} size="sm" kind="ghost" onClick=${() => act(() => api.post(`/api/notes/${id}/history/${h.i}/restore`), { ok: 'Put back. The version you had is kept too.' }).then((u) => u && onRestored(u))}>Put back</${Button}></div>`)}</div>`}
  </${Modal}>`;
}
const wordsOf = (b) => { const t = String(b || '').trim(); return t ? t.split(/\s+/).length : 0; };

/** NotesPanel: a compact list for a client's or a lead's page, with a one-line quick add. */
export function NotesPanel({ clientId, prospectId, limit = 8 }) {
  const path = clientId ? `/api/notes?clientId=${encodeURIComponent(clientId)}` : `/api/notes?prospectId=${encodeURIComponent(prospectId)}`;
  const { data: notes, reload } = useApi(path, ['notes']);
  const [text, setText] = useState(''); const [open, setOpen] = useState(null);
  const add = () => { const t = text.trim(); if (!t) return; const [title, ...rest] = t.split('\n'); act(() => api.post('/api/notes', { title: title.slice(0, 120), body: rest.join('\n') || (title.length > 120 ? title : ''), clientId: clientId || null, prospectId: prospectId || null }), { ok: 'Note added' }).then(() => { setText(''); reload(); }); };
  return html`<div class="nt-panel">
    <div class="nt-panel-add"><textarea class="textarea" rows="2" placeholder="Quick note… (Ctrl+Enter saves)" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') add(); }} /><${Button} size="sm" kind="primary" disabled=${!text.trim()} onClick=${add}>Add</${Button}></div>
    <div class="list">
      ${(notes || []).slice(0, limit).map((n) => html`<div key=${n.id} class="list-row click" onClick=${() => setOpen(open === n.id ? null : n.id)}><div class="grow" style="min-width:0"><b class="ellipsis" style="display:block">${n.title || 'Untitled'}</b>${open === n.id ? html`<div class="nt-preview small">${md(n.body || '')}</div>` : html`<div class="faint ellipsis" style="font-size:var(--fs-xs)">${n.preview}</div>`}</div><span class="faint" style="font-size:var(--fs-xs);white-space:nowrap">${ago(n.updatedAt)}</span></div>`)}
      ${notes && !notes.length ? html`<div class="list-row faint">No notes yet.</div>` : null}
      ${(notes || []).length ? html`<div class="list-row"><button class="linkish" onClick=${() => navigate('/notes')}>All notes</button></div>` : null}
    </div>
  </div>`;
}

// ------------------------------------------------------------------ a small, safe Markdown reader (never HTML from the text)
function hilite(s, terms = []) {
  if (!terms.length) return s;
  const rx = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
  return s.split(rx).map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part));
}
function md(src, onToggle) {
  const parts = String(src || '').split(/```[\w-]*\n?/);
  let line = 0;
  return parts.map((p, i) => { const out = i % 2 ? html`<pre class="nt-code">${p.replace(/\n$/, '')}</pre>` : blocks(p, line, onToggle); line += p.split('\n').length; return out; });
}
function blocks(text, base, onToggle) {
  const out = []; let list = null; let para = [];
  const flushPara = () => { if (para.length) { out.push(html`<p>${inline(para.join('\n'))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(list.ordered ? html`<ol>${list.items}</ol>` : html`<ul class=${list.check ? 'nt-checks' : ''}>${list.items}</ul>`); list = null; } };
  text.split('\n').forEach((raw, k) => {
    const img = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(raw);
    if (img) { flushPara(); flushList(); const src = img[2].startsWith('/api/') ? api.url(img[2]) : img[2]; out.push(html`<figure class="nt-img"><img src=${src} alt=${img[1]} loading="lazy" /></figure>`); return; }
    const h = /^(#{1,4})\s+(.*)/.exec(raw); const chk = /^\s*[-*]\s+\[( |x)\]\s*(.*)/i.exec(raw); const li = /^\s*[-*•]\s+(.*)/.exec(raw); const ol = /^\s*\d+[.)]\s+(.*)/.exec(raw); const quote = /^>\s?(.*)/.exec(raw);
    if (h) { flushPara(); flushList(); const T = ['h2', 'h3', 'h4', 'h4'][h[1].length - 1]; out.push(T === 'h2' ? html`<h2>${inline(h[2])}</h2>` : T === 'h3' ? html`<h3>${inline(h[2])}</h3>` : html`<h4>${inline(h[2])}</h4>`); }
    else if (chk) { flushPara(); const done = chk[1].toLowerCase() === 'x'; const idx = base + k; if (!list || !list.check) { flushList(); list = { ordered: false, check: true, items: [] }; } list.items.push(html`<li class=${done ? 'done' : ''}><label><input type="checkbox" checked=${done} disabled=${!onToggle} onChange=${() => onToggle && onToggle(idx)} /> <span>${inline(chk[2])}</span></label></li>`); }
    else if (li || ol) { flushPara(); const ordered = !!ol; if (!list || list.ordered !== ordered || list.check) { flushList(); list = { ordered, check: false, items: [] }; } list.items.push(html`<li>${inline((li || ol)[1])}</li>`); }
    else if (quote) { flushPara(); flushList(); out.push(html`<blockquote>${inline(quote[1])}</blockquote>`); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(raw)) { flushPara(); flushList(); out.push(html`<hr />`); }
    else if (!raw.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(raw); }
  });
  flushPara(); flushList();
  return out;
}
function inline(s) {
  const out = []; const rx = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[\[[^\]\n]+\]\])|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s)<>\]]+)/g; let last = 0; let m;
  while ((m = rx.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1]) out.push(html`<code>${m[1].slice(1, -1)}</code>`);
    else if (m[2]) out.push(html`<b>${inline(m[2].slice(2, -2))}</b>`);
    else if (m[3]) out.push(html`<i>${m[3].slice(1, -1)}</i>`);
    else if (m[4]) { const t = m[4].slice(2, -2).trim(); out.push(html`<a class="nt-wiki" href="#" onClick=${(e) => { e.preventDefault(); openByTitle(t); }}>${t}</a>`); }
    else if (m[5]) { const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(m[5]); const u = mm[2].startsWith('/api/') ? api.url(mm[2]) : mm[2]; out.push(html`<a href=${u} target="_blank" rel="noreferrer">${/^\/api\/notes\//.test(mm[2]) ? '📎 ' : ''}${mm[1]}</a>`); }
    else if (m[6]) { const u = m[6].replace(/[.,]+$/, ''); out.push(html`<a href=${u} target="_blank" rel="noreferrer">${u}</a>`); if (u.length < m[6].length) out.push(m[6].slice(u.length)); }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/** [[Note title]]: open that note, or offer to make it. */
async function openByTitle(title) {
  try { const n = await api.get(`/api/notes/by-title?title=${encodeURIComponent(title)}`); navigate(`/notes?note=${n.id}`); }
  catch { if (await confirmDialog({ title: `No note called "${title}" yet`, text: 'Make it now?', confirm: 'Make it' })) { const n = await act(() => api.post('/api/notes', { title, body: '' })); if (n) navigate(`/notes?note=${n.id}`); } }
}
