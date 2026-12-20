// The notepad that floats over every page (status bar → Notepad, Ctrl+Shift+N, Home's Quick note): a scratchpad that
// is always there plus any note from Notes, typed straight in and saved as you type. Drag it by its top bar, resize it
// from the corner, fold it to its bar; where it sits is remembered (eu.notepad).
import { html, useState, useEffect, useRef, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';

const KEY = 'eu.notepad';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const keep = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} };
let opener = null;
/** Open the notepad from anywhere (optionally on a new note with some text). */
export function openNotepad(opts = {}) { if (opener) opener(opts); }

export function NotepadDock() {
  const st = load();
  const [open, setOpen] = useState(!!st.open);
  const [pos, setPos] = useState({ x: st.x ?? Math.max(20, innerWidth - 460), y: st.y ?? 90, w: st.w ?? 380, h: st.h ?? 420 });
  const [fold, setFold] = useState(!!st.fold);
  const [notes, setNotes] = useState([]);
  const [cur, setCur] = useState(null); // { id, title, body }
  const [state, setState] = useState('');
  const timer = useRef(null); const box = useRef(null);

  const refresh = async (pick) => {
    const list = (await api.get('/api/notes').catch(() => [])) || [];
    const arr = Array.isArray(list) ? list : list.notes || [];
    let pad = arr.find((n) => n.title === 'Scratchpad');
    if (!pad) pad = await api.post('/api/notes', { title: 'Scratchpad', body: '', pinned: true }).catch(() => null);
    const all = pad ? [pad, ...arr.filter((n) => n.id !== pad.id)] : arr;
    setNotes(all.slice(0, 40));
    const want = pick || st.note;
    const n = all.find((x) => x.id === want) || pad || all[0];
    if (n) setCur(await api.get(`/api/notes/${n.id}`).catch(() => n));
  };
  useEffect(() => {
    opener = async (o) => {
      setOpen(true); setFold(false);
      if (o.new) { const n = await api.post('/api/notes', { title: o.title || 'New note', body: o.body || '' }); await refresh(n.id); }
      else if (!cur) await refresh();
    };
    const k = (e) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setOpen((o) => !o); } };
    addEventListener('keydown', k);
    return () => { opener = null; removeEventListener('keydown', k); };
  }, [cur]);
  useEffect(() => { if (open && !cur) refresh(); }, [open]);
  useEffect(() => { keep({ ...pos, open, fold, note: cur?.id }); }, [pos, open, fold, cur?.id]);

  const type = (field, v) => {
    const next = { ...cur, [field]: v }; setCur(next); setState('Saving…');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => api.patch(`/api/notes/${next.id}`, { title: next.title, body: next.body }).then(() => setState('Saved')).catch(() => setState('Not saved')), 600);
  };
  const drag = (e) => {
    if (e.target.closest('button,select,input')) return;
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const mv = (ev) => setPos((p) => ({ ...p, x: Math.min(innerWidth - 120, Math.max(0, ev.clientX - sx)), y: Math.min(innerHeight - 40, Math.max(0, ev.clientY - sy)) }));
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  const resized = () => { const r = box.current?.getBoundingClientRect(); if (r && !fold) setPos((p) => (Math.abs(p.w - r.width) > 2 || Math.abs(p.h - r.height) > 2 ? { ...p, w: Math.round(r.width), h: Math.round(r.height) } : p)); };
  const newNote = async () => { const n = await api.post('/api/notes', { title: 'New note', body: '' }); await refresh(n.id); };

  if (!open) return null;
  return html`<div class=${'npad' + (fold ? ' fold' : '')} ref=${box} style=${{ left: pos.x + 'px', top: pos.y + 'px', width: pos.w + 'px', height: fold ? 'auto' : pos.h + 'px' }} onPointerUp=${resized}>
    <div class="npad-bar" onPointerDown=${drag}>
      <${Icon} name="book" size=${14} />
      <select class="npad-pick" value=${cur?.id || ''} onChange=${(e) => refresh(e.target.value)} aria-label="Which note">${notes.map((n) => html`<option value=${n.id}>${n.title || 'Untitled'}</option>`)}</select>
      <span class="faint npad-st">${state}</span>
      <button title="New note" onClick=${newNote}><${Icon} name="plus" size=${14} /></button>
      <button title="Open in Notes" onClick=${() => navigate(`/notes${cur ? `?note=${cur.id}` : ''}`)}><${Icon} name="external" size=${13} /></button>
      <button title=${fold ? 'Open' : 'Fold'} onClick=${() => setFold(!fold)}>${fold ? '▢' : '–'}</button>
      <button title="Close (Ctrl+Shift+N)" onClick=${() => setOpen(false)}>×</button>
    </div>
    ${fold ? null : cur ? html`<input class="npad-title" value=${cur.title || ''} placeholder="Title" onInput=${(e) => type('title', e.target.value)} />
      <textarea class="npad-body" value=${cur.body || ''} placeholder="Type anything. It saves as you go, and it's in Notes too." onInput=${(e) => type('body', e.target.value)} />` : html`<div class="pad faint">Opening…</div>`}
  </div>`;
}
