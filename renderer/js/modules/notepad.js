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
// Writing on a sticky note (Dec 22, Ryan: "bullet points and stuff", "change text size and add bold and everything"):
// the note's words are kept as plain Markdown (the same as Notes: **bold**, *italic*, "## " for a big line, •/1./☐ lists),
// shown in an editable box with real bold and big lines. The formatting button in the top bar opens a row of
// B / I / big line / • / 1. / ☐ / A− A+. Enter carries a list on (Enter on an empty item ends it); double-clicking a
// ☐ / ☑ line ticks it; Ctrl+B / Ctrl+I work as everywhere.
const LIST = /^(\s*)(•\s+|☐\s+|☑\s+|[-*]\s+\[[ x]\]\s|[-*]\s+|(\d+)[.)]\s+)(.*)$/i;
const SIZES = { s: [13, 22], m: [14.5, 26], l: [18, 30], xl: [22, 36] };
const SIZE_ORDER = ['s', 'm', 'l', 'xl'];
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inlineHtml = (t) => esc(t).replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<i>$2</i>');
const lineHtml = (md) => (/^##?#?\s/.test(md) ? `<div class="sh">${inlineHtml(md.replace(/^#+\s/, '')) || '<br>'}</div>` : `<div>${inlineHtml(md) || '<br>'}</div>`);
const toHtml = (body) => String(body || '').split('\n').map(lineHtml).join('');
/** One element's words back to Markdown (bold / italic kept). */
function inlineMd(node) {
  let out = '';
  for (const c of node.childNodes) {
    if (c.nodeType === 3) { out += c.nodeValue.replace(/\u00a0/g, ' '); continue; }
    if (c.nodeType !== 1 || c.tagName === 'BR') continue;
    const inner = inlineMd(c); if (!inner) continue;
    const st = c.style || {}; const bold = /^(B|STRONG)$/.test(c.tagName) || /bold|[6-9]00/.test(st.fontWeight || ''); const ital = /^(I|EM)$/.test(c.tagName) || st.fontStyle === 'italic';
    const lead = inner.match(/^\s*/)[0], trail = inner.match(/\s*$/)[0], core = inner.trim();
    out += !core ? inner : lead + (bold ? '**' : '') + (ital ? '*' : '') + core + (ital ? '*' : '') + (bold ? '**' : '') + trail;
  }
  return out;
}
const lineMd = (div) => (div.classList?.contains('sh') ? '## ' : '') + inlineMd(div);
/** The whole box back to Markdown: one line per block, stray text and <br> at the top level make lines too. */
function toMd(root) {
  const lines = []; let cur = null;
  const flush = () => { if (cur) { lines.push(lineMd(cur)); cur = null; } };
  for (const c of root.childNodes) {
    if (c.nodeType === 1 && /^(DIV|P|H\d|LI)$/.test(c.tagName)) {
      flush();
      if ([...c.children].some((k) => /^(DIV|P)$/.test(k.tagName))) lines.push(...toMd(c).split('\n')); else lines.push(lineMd(c));
    } else if (c.nodeType === 1 && c.tagName === 'BR') { if (cur) flush(); else lines.push(''); }
    else { if (!cur) cur = document.createElement('div'); cur.appendChild(c.cloneNode(true)); }
  }
  flush();
  return lines.join('\n').replace(/\n+$/, '');
}
/** The line (a block right under the box) that holds a node. */
function lineOf(root, node) { while (node && node.parentNode !== root) node = node.parentNode; return node && node.nodeType === 1 ? node : null; }
function ensureLines(root) { if ([...root.childNodes].some((c) => c.nodeType !== 1 || !/^(DIV|P)$/.test(c.tagName))) root.innerHTML = toHtml(toMd(root)); }
function caretEnd(el) { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
/** The lines the selection covers. */
function pickedLines(root) {
  ensureLines(root); const s = getSelection(); if (!s.rangeCount || !root.contains(s.anchorNode)) return [root.lastElementChild].filter(Boolean);
  const a = lineOf(root, s.anchorNode) || root.firstElementChild, b = lineOf(root, s.focusNode) || a; const all = [...root.children];
  const i = all.indexOf(a), j = all.indexOf(b); return all.slice(Math.min(i, j), Math.max(i, j) + 1);
}
function listLines(root, kind) {
  const rows = pickedLines(root); if (!rows.length) { root.innerHTML = '<div><br></div>'; return listLines(root, kind); }
  const md = rows.map((d) => inlineMd(d)); // a list item is never a big line
  const has = md.every((r) => { const m = LIST.exec(r); return m && (kind === 'num' ? m[3] : kind === 'check' ? /[☐☑[]/.test(m[2]) : /^[•*-]\s+$/.test(m[2])); });
  rows.forEach((div, i) => { const plain = md[i].replace(LIST, '$1$4'); const next = has ? plain : (kind === 'num' ? `${i + 1}. ` : kind === 'check' ? '☐ ' : '• ') + plain.trimStart(); const n = document.createElement('div'); n.innerHTML = lineHtml(next); div.replaceWith(n.firstChild); });
  root.focus(); const last = [...root.children][[...root.children].length - 1]; const s = getSelection(); const end = s.rangeCount ? lineOf(root, s.anchorNode) : null; caretEnd(end || last);
}
function bigLine(root) {
  const rows = pickedLines(root); const on = !rows.every((d) => d.classList.contains('sh'));
  rows.forEach((d) => d.classList.toggle('sh', on)); root.focus(); caretEnd(rows[rows.length - 1]);
}
function listKey(e, root) {
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  ensureLines(root); const s = getSelection(); if (!s.rangeCount) return false; const div = lineOf(root, s.anchorNode); if (!div) return false;
  const r = document.createRange(); r.selectNodeContents(div); r.setStart(s.anchorNode, s.anchorOffset); if (r.toString().length) return false; // only at the end of a line
  if (div.classList.contains('sh')) { e.preventDefault(); const n = document.createElement('div'); n.innerHTML = '<br>'; div.after(n); caretEnd(n); return true; } // a big line is followed by normal text
  const m = LIST.exec(lineMd(div)); if (!m) return false; e.preventDefault();
  if (!m[4].trim()) { div.innerHTML = '<br>'; caretEnd(div); return true; }
  const next = m[1] + (m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace('☑', '☐').replace(/\[x\]/i, '[ ]'));
  const n = document.createElement('div'); n.textContent = next; div.after(n); caretEnd(n); return true;
}
function tickLine(e, root) {
  const div = lineOf(root, e.target); if (!div) return false;
  const w = document.createTreeWalker(div, NodeFilter.SHOW_TEXT); let t;
  while ((t = w.nextNode())) { const i = t.nodeValue.search(/\S/); if (i < 0) continue; const ch = t.nodeValue[i]; if (ch !== '☐' && ch !== '☑') return false; e.preventDefault(); getSelection().removeAllRanges(); t.nodeValue = t.nodeValue.slice(0, i) + (ch === '☐' ? '☑' : '☐') + t.nodeValue.slice(i + 1); return true; }
  return false;
}
/** The writing area of a sticky note. Its words are set once when it opens, so typing never jumps. */
function StickyText({ note, size, onChange, onReady }) {
  const ref = useRef(null);
  const sync = () => { const r = ref.current; const md = toMd(r); r.classList.toggle('empty', !md.trim()); onChange(md); };
  useEffect(() => { const r = ref.current; r.innerHTML = toHtml(note.body || ''); r.classList.toggle('empty', !(note.body || '').trim()); onReady?.(r); }, [note.id]);
  // Changed somewhere else (in Notes, or another window) while you're not writing on this one: show the new words.
  useEffect(() => { const r = ref.current; if (!r || document.activeElement === r || toMd(r) === (note.body || '')) return; r.innerHTML = toHtml(note.body || ''); r.classList.toggle('empty', !(note.body || '').trim()); }, [note.body]);
  const [fs, lh] = SIZES[size] || SIZES.m;
  return html`<div ref=${ref} class="sticky-body" contenteditable="true" spellcheck="true" data-ph="Take a note…" style=${{ '--fs': fs + 'px', '--lh': lh + 'px' }}
    onInput=${sync}
    onKeyDown=${(e) => { const mod = e.ctrlKey || e.metaKey; if (mod && e.key.toLowerCase() === 'u') e.preventDefault(); else if (listKey(e, ref.current)) sync(); }}
    onDblClick=${(e) => { if (tickLine(e, ref.current)) sync(); }}
    onPaste=${(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />`;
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
    ...PAPERS.map(([c, l]) => ({ label: l, icon: n.paper === c && !n.paperColor ? 'check' : null, onClick: () => save({ paper: c, paperColor: null }, true) })),
    'sep',
    n.sticky ? { label: 'Take it off the screen', icon: 'x', onClick: () => save({ sticky: false }, true) } : { label: 'Put it on the screen', icon: 'pin', onClick: () => save({ sticky: true }, true) },
    fold && { label: folded ? 'Unfold' : 'Fold it up', icon: folded ? 'chevronDown' : 'chevronRight', onClick: fold },
    onNew && { label: 'New sticky note', icon: 'plus', onClick: onNew },
    { label: 'Make a copy', icon: 'layers', onClick: () => act(() => api.post('/api/notes', { title: n.title ? `${n.title} (copy)` : '', body: n.body || '', paper: n.paper || 'yellow', paperColor: n.paperColor || null, texture: n.texture || null, textSize: n.textSize || null, sticky: !!n.sticky }), { ok: 'Copied' }).then(reload) },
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
  const [, setVw] = useState(0); // re-draw when the window changes size, so no note is left off the screen
  useEffect(() => { const r = () => setVw(innerWidth * 10000 + innerHeight); addEventListener('resize', r); return () => removeEventListener('resize', r); }, []);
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
  const [n, setN] = useState(note); const bodyEl = useRef(null); const [colors, setColors] = useState(false); const [fmt, setFmt] = useState(() => { try { return localStorage.getItem('eu.stickyFmt') === '1'; } catch { return false; } }); const [saved, setSaved] = useState('');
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
    const sx = e.clientX - x, sy = e.clientY - y; // from where it's drawn
    const mv = (ev) => place({ x: Math.min(innerWidth - 80, Math.max(0, ev.clientX - sx)), y: Math.min(innerHeight - 36, Math.max(0, ev.clientY - sy)) });
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  const resized = () => { const r = box.current?.getBoundingClientRect(); if (r && !at.fold && (Math.abs((at.w || 280) - r.width) > 2 || Math.abs((at.h || 300) - r.height) > 2)) place({ w: Math.round(r.width), h: Math.round(r.height) }); };
  const off = () => { clearTimeout(timer.current); const p = { ...pending.current, sticky: false }; pending.current = {};
    const cur = { ...n, ...p };
    if (!(cur.title || '').trim() && !(cur.body || '').trim()) return api.del(`/api/notes/${note.id}?forever=1`).then(reload);
    api.patch(`/api/notes/${note.id}`, p).then(() => { reload(); toast('Sent to Notes. Click to open it.', { route: `/notes?note=${note.id}` }); }); };
  const look = paperLook(n); const size = SIZES[n.textSize] ? n.textSize : 'm';
  // Kept where you put it, but never drawn off the screen (a smaller window, a note placed on a bigger monitor).
  const x = Math.max(0, Math.min(at.x, innerWidth - 80)), y = Math.max(0, Math.min(at.y, innerHeight - 36));
  return html`<div ref=${box} class=${'sticky ' + look.cls + (at.fold ? ' fold' : '') + (front ? ' front' : '')} style=${{ ...look.style, left: x + 'px', top: y + 'px', width: (at.w || 280) + 'px', height: at.fold ? 'auto' : (at.h || 300) + 'px' }} onPointerDown=${raise} onPointerUp=${resized} onContextMenu=${(e) => stickyMenu(e, n, { save: (p, now) => (p.sticky === false ? off() : save(p, now)), onNew, fold: () => place({ fold: !at.fold }), folded: at.fold, reload })}>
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
      ${fmt ? html`<div class="sticky-fmt" onPointerDown=${(e) => e.preventDefault()}>
        <button title="Bold (Ctrl+B)" onClick=${() => { document.execCommand('bold'); bodyEl.current && save({ body: toMd(bodyEl.current) }); }}><b>B</b></button>
        <button title="Italic (Ctrl+I)" onClick=${() => { document.execCommand('italic'); bodyEl.current && save({ body: toMd(bodyEl.current) }); }}><i>I</i></button>
        <button title="Big line (a heading)" onClick=${() => { bigLine(bodyEl.current); save({ body: toMd(bodyEl.current) }); }}>H</button>
        <span class="sticky-fmt-sep"></span>
        ${[['bullet', '•', 'Bullet points'], ['num', '1.', 'Numbered list'], ['check', '☐', 'Checklist (double-click a line to tick it)']].map(([k, label, tip]) => html`<button title=${tip} onClick=${() => { listLines(bodyEl.current, k); save({ body: toMd(bodyEl.current) }); }}>${label}</button>`)}
        <span class="sticky-fmt-sep"></span>
        <button title="Smaller text" disabled=${size === 's'} onClick=${() => save({ textSize: SIZE_ORDER[Math.max(0, SIZE_ORDER.indexOf(size) - 1)] }, true)}><span style="font-size:11px">A</span>−</button>
        <button title="Bigger text" disabled=${size === 'xl'} onClick=${() => save({ textSize: SIZE_ORDER[Math.min(3, SIZE_ORDER.indexOf(size) + 1)] }, true)}><span style="font-size:15px">A</span>+</button>
      </div>` : null}
      <${StickyText} note=${note} size=${size} onChange=${(v) => save({ body: v })} onReady=${(el) => { bodyEl.current = el; }} />`}
  </div>`;
}
