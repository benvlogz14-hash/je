// Sticky notes, the list (Dec 21, Ryan: "it should work like the old Windows one"). Like Windows Sticky Notes: a new note
// goes straight onto the screen to write on; this page is just the list of every sticky note. Click one to open it on
// the screen (or bring it to the front), close it with its × and it stays here. An empty note that's closed is thrown
// away. Ctrl+Shift+N makes one anywhere; "sticky: buy SD cards" to HAL does too.
import { html, useState, useApi, Button, act, confirmDialog, openMenu, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { PAPERS, TEXTURES, stickyMenu, paperLook, openNotepad } from './notepad.js';

const get = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* fine */ } };
const when = (t) => { const d = new Date(t); const s = (Date.now() - d) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };

export function Stickies() {
  const { data, reload } = useApi('/api/notes/stickies?all=1', ['notes']);
  const [paper, setPaper] = useState(() => get('eu.stickyPaper', 'yellow'));
  const [tex, setTex] = useState(() => get('eu.stickyTex', 'lined'));
  const [q, setQ] = useState('');
  const fresh = () => openNotepad({ paper, texture: tex });
  const open = (n) => act(async () => { if (!n.sticky) await api.patch(`/api/notes/${n.id}`, { sticky: true }); }).then(() => { reload(); setTimeout(() => dispatchEvent(new CustomEvent('eu:sticky-open', { detail: n.id })), 150); });
  const all = data || [];
  const words = q.trim().toLowerCase();
  const list = words ? all.filter((n) => `${n.title || ''} ${n.body || ''}`.toLowerCase().includes(words)) : all;
  const up = all.filter((n) => n.sticky).length;
  const closeAll = () => act(async () => { for (const n of all) if (n.sticky) await api.patch(`/api/notes/${n.id}`, { sticky: false }); }, { ok: 'All closed' }).then(reload);
  return html`<div class="page stk-page">
    <div class="stk-head">
      <div class="grow"><h1>Sticky notes</h1><p class="muted">A new note goes straight onto your screen. Close it and it stays here: click it to open it again. Ctrl+Shift+N makes one from any page.</p></div>
      <${Button} kind="primary" icon="plus" onClick=${fresh}>New note</${Button}>
    </div>
    <div class="stk-tools">
      <input class="stk-search" type="search" placeholder="Search your notes" value=${q} onInput=${(e) => setQ(e.target.value)} />
      <div class="stk-papers" role="group" aria-label="Colour for new notes">${PAPERS.map(([c, l]) => html`<button key=${c} class=${'p-' + c + (paper === c ? ' on' : '')} title=${'New notes: ' + l} aria-label=${l} onClick=${() => { setPaper(c); set('eu.stickyPaper', c); }} />`)}</div>
      <div class="stk-texs" role="group" aria-label="Paper for new notes">${TEXTURES.map(([t, l]) => html`<button key=${t} class=${tex === t ? 'on' : ''} onClick=${() => { setTex(t); set('eu.stickyTex', t); }}>${l}</button>`)}</div>
    </div>
    ${all.length ? html`<div class="stk-bar muted"><span class="grow">${all.length} note${all.length === 1 ? '' : 's'}${up ? ` · ${up} open on the screen` : ''}</span>
      ${up ? html`<button class="linkish" onClick=${closeAll}>Close all</button>` : null}</div>` : null}
    ${!all.length ? html`<div class="stk-empty"><p>No sticky notes yet.</p><${Button} kind="primary" icon="plus" onClick=${fresh}>New note</${Button}></div>`
      : !list.length ? html`<p class="muted">No notes with "${q}".</p>`
      : html`<div class="stk-list" onContextMenu=${(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); openMenu(e, [{ label: 'New note', icon: 'plus', onClick: fresh }]); }}>
        ${list.map((n) => html`<${Item} key=${n.id} n=${n} open=${() => open(n)} reload=${reload} />`)}</div>`}
  </div>`;
}

function Item({ n, open, reload }) {
  const look = paperLook(n);
  const text = (n.body || '').replace(/^- \[[ x]\] /gm, '• ').trim();
  const toss = async (e) => { e.stopPropagation();
    if ((n.title || n.body) && !(await confirmDialog({ title: 'Delete this note?', text: 'It goes to the Trash in Notes for 30 days.', confirm: 'Delete' }))) return;
    act(() => api.del(`/api/notes/${n.id}`), { ok: 'In the Trash' }).then(reload); };
  const save = (p) => act(() => api.patch(`/api/notes/${n.id}`, p)).then(reload);
  return html`<div class=${'sticky stk-item ' + look.cls + (n.sticky ? ' is-open' : '')} style=${look.style} role="button" tabindex="0" title="Open it on the screen"
      onClick=${open} onKeyDown=${(e) => { if (e.key === 'Enter') open(); }}
      onContextMenu=${(e) => stickyMenu(e, n, { save, reload })}>
    <div class="stk-item-top"><span class="grow">${n.sticky ? 'Open' : when(n.updatedAt || n.createdAt)}</span>
      <button title="Open in Notes" onClick=${(e) => { e.stopPropagation(); navigate(`/notes?note=${n.id}`); }}>↗</button>
      <button title="Delete" onClick=${toss}>🗑</button></div>
    ${n.title ? html`<b>${n.title}</b>` : null}
    <p>${text || (n.title ? '' : 'Empty note')}</p>
  </div>`;
}
