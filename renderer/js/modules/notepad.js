// Sticky notes on the screen (Dec 21, Ryan: "notepads like the old Windows notepad that move around the screen, that we
// can move and change the colours of, and they look like paper"). Any number of paper notes float over every page:
// drag one by its top strip, resize it from the corner, pick its paper colour, fold it to its strip, or take it off the
// screen (it stays in Notes). Each one is a real note (`sticky: true`, `paper`); where it sits is kept per note in
// eu.stickies. Status bar → Notepad, Ctrl+Shift+N or Home's Notepad makes a new one; Notes → "Stick on screen" puts
// any note up.
import { html, useState, useEffect, useRef, useApi, navigate, openMenu, act, toast } from '../lib/ui.js';
import { api } from '../lib/api.js';

export const PAPERS = [['yellow', 'Yellow'], ['pink', 'Pink'], ['blue', 'Blue'], ['green', 'Green'], ['purple', 'Lavender'], ['orange', 'Peach'], ['white', 'White']];
export const TEXTURES = [['lined', 'Lined paper'], ['wool', 'Wool'], ['photo', 'Photo'], ['plain', 'Plain']];
const HEX = { yellow: '#fff59a', pink: '#ffd3e2', blue: '#cfe8ff', green: '#d4f5c9', purple: '#e6dcff', orange: '#ffe0c2', white: '#fffdf7' };
const lum = (hex) => { const v = parseInt(hex.slice(1), 16); const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
/** The look of a sticky note: its paper class, texture and (for a custom colour) the colours worked out from it. */
// Lists on a sticky note (Dec 22, Ryan: "ability to add bullet points and stuff"): the buttons under the title start or
// stop a list on the lines picked, Enter carries the list on (Enter on an empty item ends it), and double-clicking a
// ☐ / ☑ line ticks it.
const LIST = /^(\s*)(•\s+|☐\s+|☑\s+|[-*]\s+\[[ x]\]\s|[-*]\s+|(\d+)[.)]\s+)(.*)$/i;
function listLines(t, kind, set) {
  const body = t.value; const a = body.lastIndexOf('\n', t.selectionStart - 1) + 1; let b = body.indexOf('\n', t.selectionEnd); if (b < 0) b = body.length;
  const rows = body.slice(a, b).split('\n'); const has = rows.every((r) => { const m = LIST.exec(r); return m && (kind === 'num' ? m[3] : kind === 'check' ? /[☐☑\[]/.test(m[2]) : /^[•*-]\s+$/.test(m[2])); });
  const out = rows.map((r, i) => { const plain = r.replace(LIST, '$1$4'); return has ? plain : (kind === 'num' ? `${i + 1}. ` : kind === 'check' ? '☐ ' : '• ') + plain.trimStart(); }).join('\n');
  t.value = body.slice(0, a) + out + body.slice(b); t.focus(); t.selectionStart = t.selectionEnd = a + out.length; set(t.value);
}
function listKey(e, set) {
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey) return;
  const t = e.currentTarget; const body = t.value; const at = t.selectionStart; const ls = body.lastIndexOf('\n', at - 1) + 1;
  const m = LIST.exec(body.slice(ls, at)); if (!m) return; e.preventDefault();
  if (!m[4].trim()) { t.value = body.slice(0, ls) + body.slice(at); t.selectionStart = t.selectionEnd = ls; return set(t.value); }
  const next = m[1] + (m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace('☑', '☐').replace(/\[x\]/i, '[ ]'));
  t.value = body.slice(0, at) + '\n' + next + body.slice(at); t.selectionStart = t.selectionEnd = at + 1 + next.length; set(t.value);
}
function tickLine(e, set) {
  const t = e.currentTarget; const body = t.value; const ls = body.lastIndexOf('\n', t.selectionStart - 1) + 1; const c = body.slice(ls).match(/^\s*/)[0].length + ls;
  const ch = body[c]; if (ch !== '☐' && ch !== '☑') return; e.preventDefault();
  t.value = body.slice(0, c) + (ch === '☐' ? '☑' : '☐') + body.slice(c + 1); set(t.value);
}

export function paperLook(n) {
  const tex = n.texture || 'lined';
  if (!n.paperColor) return { cls: `p-${n.paper || 'yellow'} tex-${tex}`, style: {} };
  const hex = n.paperColor; const dark = lum(hex) < 0.28;
  return { cls: `p-custom tex-${tex}${dark ? ' dark' : ''}`, style: { '--paper': hex, '--edge': `color-mix(in srgb, ${hex} 84%, ${dark ? '#fff' : '#000'})`, '--ink-p': dark ? '#fbf8ee' : '#2a2614', '--rule': dark ? 'rgba(255,255,255,.14)' : 'rgba(60,60,90,.16)' } };
}
/** Colour and texture picker for a sticky note (the ● button): the paper colours, any colour you like, and the texture. */
export function PaperPicker({ n, onPick }) {
  return html`<div class="sticky-colors">
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">${PAPERS.map(([c, l]) => html`<button key=${c} class=${'p-' + c + (n.paper === c && !n.paperColor ? ' on' : '')} title=${l} aria-label=${l} onClick=${() => onPick({ paper: c, paperColor: null })} />`)}
      <label class=${'sticky-any' + (n.paperColor ? ' on' : '')} title="Any colour" style=${n.paperColor ? { background: n.paperColor } : null}>+<input type="color" value=${n.paperColor || HEX[n.paper || 'yellow']} onInput=${(e) => onPick({ paperColor: e.target.value }, false)} onChange=${(e) => onPick({ paperColor: e.target.value })} /></label></div>
    <div class="sticky-tex">${TEXTURES.map(([t, l]) => html`<button key=${t} class=${(n.texture || 'lined') === t ? 'on' : ''} onClick=${() => onPick({ texture: t })}><i class=${'sw tex-' + t} style=${{ '--paper': n.paperColor || HEX[n.paper || 'yellow'] }} />${l}</button>`)}</div>
  </div>`;
}
const KEY = 'eu.stickies';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const keep = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* full */ } };
let opener = null;
/** Right-click a sticky note (on the screen or on the board). Writing areas keep the normal copy/paste menu. */
export function stickyMenu(e, n, { save, onNew, fold, folded, reload = () => {} }) {
  if (e.target.closest('textarea,input')) return;
  e.preventDefault();
  openMenu(e, [
    { heading: 'Paper colour' },
    ...PAPERS.map(([c, l]) => ({ label: l, icon: n.paper === c ? 'check' : null, onClick: () => save({ paper: c }, true) })),
    'sep',
    n.sticky ? { label: 'Take it off the screen', icon: 'x', onClick: () => save({ sticky: false }, true) } : { label: 'Put it on the screen', icon: 'pin', onClick: () => save({ sticky: true }, true) },
    fold && { label: folded ? 'Unfold' : 'Fold it up', icon: folded ? 'chevronDown' : 'chevronRight', onClick: fold },
    onNew && { label: 'New sticky note', icon: 'plus', onClick: onNew },
    { label: 'Make a copy', icon: 'layers', onClick: () => act(() => api.post('/api/notes', { title: n.title ? `${n.title} (copy)` : '', body: n.body || '', paper: n.paper || 'yellow', sticky: !!n.sticky }), { ok: 'Copied' }).then(reload) },
    { label: 'Copy the text', icon: 'layers', onClick: async () => { try { await navigator.clipboard.writeText(`${n.title ? n.title + '\n\n' : ''}${n.body || ''}`); toast('Copied'); } catch { toast("Couldn't copy", { kind: 'warn' }); } } },
    { label: 'Open in Notes', icon: 'book', onClick: () => navigate(`/notes?note=${n.id}`) },
    'sep',
    { label: 'Throw it away', icon: 'trash', danger: true, onClick: () => act(() => api.del(`/api/notes/${n.id}`), { ok: 'In the Trash (Notes keeps it 30 days)' }).then(reload) },
  ].filter(Boolean));
}
/** New sticky note from anywhere: openNotepad({ body, title, paper }). */
export function openNotepad(opts = {}) { if (opener) opener(opts); }

export function NotepadDock() {
  const { data, reload } = useApi('/api/notes/stickies', ['notes']);
  const [where, setWhere] = useState(load);
  const [top, setTop] = useState(null);
  const place = (id, patch) => setWhere((w) => { const n = { ...w, [id]: { ...(w[id] || {}), ...patch } }; keep(n); return n; });
  const make = async (o = {}) => {
    const count = (data || []).length;
    let paper = o.paper, texture = o.texture;
    try { paper = paper || localStorage.getItem('eu.stickyPaper') || 'yellow'; texture = texture || localStorage.getItem('eu.stickyTex') || 'lined'; } catch { paper = paper || 'yellow'; }
    const n = await api.post('/api/notes', { title: o.title || '', body: o.body || '', sticky: true, paper, texture });
    place(n.id, { x: Math.max(16, innerWidth - 330 - (count % 6) * 28), y: 190 + (count % 6) * 28, w: 280, h: 300, fold: false });
    fresh.current = n.id; setTop(n.id); reload();
  };
  const fresh = useRef(null);
  // The Sticky notes page opens one: put it on the screen (if it isn't), bring it to the front and back into view.
  useEffect(() => {
    const open = (e) => { const id = e.detail; const w = where[id];
      if (!w || w.x > innerWidth - 80 || w.y > innerHeight - 40) place(id, { x: Math.max(16, innerWidth / 2 - 140), y: 120, w: w?.w || 280, h: w?.h || 300, fold: false });
      else if (w.fold) place(id, { fold: false });
      setTop(id); };
    addEventListener('eu:sticky-open', open); return () => removeEventListener('eu:sticky-open', open);
  }, [where]);
  useEffect(() => {
    opener = make;
    const k = (e) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); make(); } };
    addEventListener('keydown', k);
    return () => { opener = null; removeEventListener('keydown', k); };
  }, [data?.length]);
  return html`${(data || []).map((n, i) => html`<${Sticky} key=${n.id} note=${n} at=${where[n.id] || { x: Math.max(16, innerWidth - 330 - i * 28), y: 90 + i * 28, w: 280, h: 300 }} place=${(p) => place(n.id, p)} front=${top === n.id} focus=${fresh.current === n.id} raise=${() => setTop(n.id)} onNew=${() => make({ paper: n.paper })} reload=${reload} />`)}`;
}

function Sticky({ note, at, place, front, focus, raise, onNew, reload }) {
  const [n, setN] = useState(note); const [colors, setColors] = useState(false); const [fmt, setFmt] = useState(() => { try { return localStorage.getItem('eu.stickyFmt') === '1'; } catch { return false; } }); const [saved, setSaved] = useState('');
  const timer = useRef(null); const box = useRef(null); const pending = useRef({});
  useEffect(() => { if (!Object.keys(pending.current).length) setN(note); }, [note.updatedAt]);
  useEffect(() => { if (focus) box.current?.querySelector('.sticky-body')?.focus(); }, []);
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
  const off = () => { clearTimeout(timer.current); const p = { ...pending.current, sticky: false }; pending.current = {};
    const cur = { ...n, ...p };
    if (!(cur.title || '').trim() && !(cur.body || '').trim()) return api.del(`/api/notes/${note.id}?forever=1`).then(reload);
    api.patch(`/api/notes/${note.id}`, p).then(() => { reload(); toast('Sent to Notes. Click to open it.', { route: `/notes?note=${note.id}` }); }); };
  const look = paperLook(n);
  return html`<div ref=${box} class=${'sticky ' + look.cls + (at.fold ? ' fold' : '') + (front ? ' front' : '')} style=${{ ...look.style, left: at.x + 'px', top: at.y + 'px', width: (at.w || 280) + 'px', height: at.fold ? 'auto' : (at.h || 300) + 'px' }} onPointerDown=${raise} onPointerUp=${resized} onContextMenu=${(e) => stickyMenu(e, n, { save: (p, now) => (p.sticky === false ? off() : save(p, now)), onNew, fold: () => place({ fold: !at.fold }), folded: at.fold, reload })}>
    <div class="sticky-bar" onPointerDown=${drag} onDblClick=${() => place({ fold: !at.fold })}>
      <button title="New sticky note" onClick=${onNew}>+</button>
      <span class="grow sticky-name">${at.fold ? n.title || (n.body || '').split('\n')[0] || 'Note' : ''}</span>
      <span class="sticky-saved">${saved}</span>
      <button class=${'sticky-fmt-btn' + (fmt ? ' on' : '')} title="Formatting: bullet points, numbered lists, to-dos" onClick=${() => { const v = !fmt; setFmt(v); try { localStorage.setItem('eu.stickyFmt', v ? '1' : '0'); } catch { /* private */ } }}><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="1.5" y="1.5" width="13" height="13" rx="2.5"/><path d="M5 5h6M8 5v6.5"/><path d="M10.5 13.5 13.8 3" opacity=".9"/></svg></button>
      <button title="Colour and texture" onClick=${() => setColors(!colors)}>●</button>
      <button title="Open in Notes" onClick=${() => navigate(`/notes?note=${note.id}`)}>↗</button>
      <button title=${at.fold ? 'Unfold' : 'Fold'} onClick=${() => place({ fold: !at.fold })}>${at.fold ? '▾' : '–'}</button>
      <button class="sticky-send" title="Send to Notes (takes it off the screen; it's kept in Notes)" onClick=${off}>To Notes</button>
      <button title="Close (it's kept in Notes)" onClick=${off}>×</button>
    </div>
    ${colors ? html`<${PaperPicker} n=${n} onPick=${(p, now = true) => save(p, now)} />` : null}
    ${at.fold ? null : html`<input class="sticky-title" value=${n.title || ''} placeholder="Title (optional)" onInput=${(e) => save({ title: e.target.value })} />
      ${fmt ? html`<div class="sticky-fmt">${[['bullet', '•', 'Bullet points'], ['num', '1.', 'Numbered list'], ['check', '☐', 'Checklist (double-click a line to tick it)']].map(([k, label, tip]) => html`<button title=${tip} onPointerDown=${(e) => e.preventDefault()} onClick=${(e) => { const t = e.currentTarget.parentNode.nextElementSibling; listLines(t, k, (v) => save({ body: v })); }}>${label}</button>`)}</div>` : null}
      <textarea class="sticky-body" value=${n.body || ''} placeholder="Take a note…" onInput=${(e) => save({ body: e.target.value })} onKeyDown=${(e) => listKey(e, (v) => save({ body: v }))} onDblClick=${(e) => tickLine(e, (v) => save({ body: v }))} />`}
  </div>`;
}
