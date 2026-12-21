// Sticky notes on the screen (Dec 21, Ryan: "notepads like the old Windows notepad that move around the screen, that we
// can move and change the colours of, and they look like paper"). Any number of paper notes float over every page:
// drag one by its top strip, resize it from the corner, pick its paper colour, fold it to its strip, or take it off the
// screen (it stays in Notes). Each one is a real note (`sticky: true`, `paper`); where it sits is kept per note in
// eu.stickies. Status bar → Notepad, Ctrl+Shift+N or Home's Notepad makes a new one; Notes → "Stick on screen" puts
// any note up.
import { html, useState, useEffect, useRef, useApi, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';

export const PAPERS = [['yellow', 'Yellow'], ['pink', 'Pink'], ['blue', 'Blue'], ['green', 'Green'], ['purple', 'Lavender'], ['orange', 'Peach'], ['white', 'White']];
const KEY = 'eu.stickies';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const keep = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* full */ } };
let opener = null;
/** New sticky note from anywhere: openNotepad({ body, title, paper }). */
export function openNotepad(opts = {}) { if (opener) opener(opts); }

export function NotepadDock() {
  const { data, reload } = useApi('/api/notes/stickies', ['notes']);
  const [where, setWhere] = useState(load);
  const [top, setTop] = useState(null);
  const place = (id, patch) => setWhere((w) => { const n = { ...w, [id]: { ...(w[id] || {}), ...patch } }; keep(n); return n; });
  const make = async (o = {}) => {
    const count = (data || []).length;
    const n = await api.post('/api/notes', { title: o.title || '', body: o.body || '', sticky: true, paper: o.paper || PAPERS[count % 5][0] });
    place(n.id, { x: Math.max(16, innerWidth - 330 - (count % 6) * 28), y: 90 + (count % 6) * 28, w: 280, h: 300 });
    setTop(n.id); reload();
  };
  useEffect(() => {
    opener = make;
    const k = (e) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); make(); } };
    addEventListener('keydown', k);
    return () => { opener = null; removeEventListener('keydown', k); };
  }, [data?.length]);
  return html`${(data || []).map((n, i) => html`<${Sticky} key=${n.id} note=${n} at=${where[n.id] || { x: Math.max(16, innerWidth - 330 - i * 28), y: 90 + i * 28, w: 280, h: 300 }} place=${(p) => place(n.id, p)} front=${top === n.id} raise=${() => setTop(n.id)} onNew=${() => make({ paper: n.paper })} reload=${reload} />`)}`;
}

function Sticky({ note, at, place, front, raise, onNew, reload }) {
  const [n, setN] = useState(note); const [colors, setColors] = useState(false); const [saved, setSaved] = useState('');
  const timer = useRef(null); const box = useRef(null); const pending = useRef({});
  useEffect(() => { if (!Object.keys(pending.current).length) setN(note); }, [note.updatedAt]);
  const save = (patch, now = false) => {
    setN((c) => ({ ...c, ...patch })); Object.assign(pending.current, patch); setSaved('…');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { const p = pending.current; pending.current = {}; api.patch(`/api/notes/${note.id}`, p).then(() => setSaved('')).catch(() => setSaved('not saved')); }, now ? 0 : 600);
  };
  const drag = (e) => {
    if (e.button !== 0 || e.target.closest('button,input,textarea')) return; raise();
    const sx = e.clientX - at.x, sy = e.clientY - at.y;
    const mv = (ev) => place({ x: Math.min(innerWidth - 80, Math.max(0, ev.clientX - sx)), y: Math.min(innerHeight - 36, Math.max(0, ev.clientY - sy)) });
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  const resized = () => { const r = box.current?.getBoundingClientRect(); if (r && !at.fold && (Math.abs((at.w || 280) - r.width) > 2 || Math.abs((at.h || 300) - r.height) > 2)) place({ w: Math.round(r.width), h: Math.round(r.height) }); };
  const off = () => { clearTimeout(timer.current); const p = { ...pending.current, sticky: false }; pending.current = {}; api.patch(`/api/notes/${note.id}`, p).then(reload); };
  return html`<div ref=${box} class=${'sticky p-' + (n.paper || 'yellow') + (at.fold ? ' fold' : '') + (front ? ' front' : '')} style=${{ left: at.x + 'px', top: at.y + 'px', width: (at.w || 280) + 'px', height: at.fold ? 'auto' : (at.h || 300) + 'px' }} onPointerDown=${raise} onPointerUp=${resized}>
    <div class="sticky-bar" onPointerDown=${drag} onDblClick=${() => place({ fold: !at.fold })}>
      <button title="New sticky note" onClick=${onNew}>+</button>
      <span class="grow sticky-name">${at.fold ? n.title || (n.body || '').split('\n')[0] || 'Note' : ''}</span>
      <span class="sticky-saved">${saved}</span>
      <button title="Paper colour" onClick=${() => setColors(!colors)}>●</button>
      <button title="Open in Notes" onClick=${() => navigate(`/notes?note=${note.id}`)}>↗</button>
      <button title=${at.fold ? 'Unfold' : 'Fold'} onClick=${() => place({ fold: !at.fold })}>${at.fold ? '▾' : '–'}</button>
      <button title="Take it off the screen (it stays in Notes)" onClick=${off}>×</button>
    </div>
    ${colors ? html`<div class="sticky-colors">${PAPERS.map(([c, label]) => html`<button key=${c} class=${'p-' + c + (n.paper === c ? ' on' : '')} title=${label} aria-label=${label} onClick=${() => { save({ paper: c }, true); setColors(false); }} />`)}</div>` : null}
    ${at.fold ? null : html`<input class="sticky-title" value=${n.title || ''} placeholder="Title" onInput=${(e) => save({ title: e.target.value })} />
      <textarea class="sticky-body" value=${n.body || ''} placeholder="Write here…" onInput=${(e) => save({ body: e.target.value })} />`}
  </div>`;
}
