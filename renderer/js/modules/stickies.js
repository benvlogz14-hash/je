// Sticky notes, their own page (Dec 21, Ryan: "sticky notes should be a main thing"): every sticky note as paper on a
// board. Write on them right here, change the paper, put one on the screen (it floats over every page) or take it off,
// throw it away. Ctrl+Shift+N makes one anywhere; "sticky: buy SD cards" to HAL does too.
import { html, useState, useRef, useEffect, useApi, Button, act, confirmDialog, openMenu } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { PAPERS, TEXTURES, stickyMenu, paperLook, PaperPicker } from './notepad.js';

export function Stickies() {
  const { data, reload } = useApi('/api/notes/stickies?all=1', ['notes']);
  const [paper, setPaper] = useState(() => { try { return localStorage.getItem('eu.stickyPaper') || 'yellow'; } catch { return 'yellow'; } });
  const pick = (c) => { setPaper(c); try { localStorage.setItem('eu.stickyPaper', c); } catch { /* fine */ } };
  const [tex, setTex] = useState(() => { try { return localStorage.getItem('eu.stickyTex') || 'lined'; } catch { return 'lined'; } });
  const pickTex = (t) => { setTex(t); try { localStorage.setItem('eu.stickyTex', t); } catch { /* fine */ } };
  const make = (screen) => act(() => api.post('/api/notes', { title: '', body: '', paper, texture: tex, sticky: !!screen }), { sound: 'tap' }).then(reload);
  const list = data || []; const up = list.filter((n) => n.sticky);
  const all = (on) => act(async () => { for (const n of list) if (!!n.sticky !== on) await api.patch(`/api/notes/${n.id}`, { sticky: on }); }, { ok: on ? 'All on the screen' : 'All off the screen' }).then(reload);
  return html`<div class="page stk-page">
    <div class="stk-head">
      <div class="grow"><h1>Sticky notes</h1><p class="muted">Paper notes for quick stuff. Put one on the screen and it floats over every page. Ctrl+Shift+N makes one from anywhere.</p></div>
      <div class="stk-new">
        <div class="stk-papers" role="group" aria-label="Paper colour">${PAPERS.map(([c, l]) => html`<button key=${c} class=${'p-' + c + (paper === c ? ' on' : '')} title=${l} aria-label=${l} onClick=${() => pick(c)} />`)}</div>
        <div class="stk-texs" role="group" aria-label="Texture">${TEXTURES.map(([t, l]) => html`<button key=${t} class=${tex === t ? 'on' : ''} onClick=${() => pickTex(t)}>${l}</button>`)}</div>
        <${Button} kind="primary" icon="plus" onClick=${() => make(false)}>New sticky</${Button}>
        <${Button} kind="ghost" onClick=${() => make(true)} title="Make one and put it on the screen">New on screen</${Button}>
      </div>
    </div>
    ${list.length ? html`<div class="stk-bar muted"><span class="grow">${list.length} sticky note${list.length === 1 ? '' : 's'} · ${up.length} on the screen</span>
      ${up.length < list.length ? html`<button class="linkish" onClick=${() => all(true)}>Put all on the screen</button>` : null}
      ${up.length ? html`<button class="linkish" onClick=${() => all(false)}>Take all off the screen</button>` : null}</div>` : null}
    <div class="stk-grid" onContextMenu=${(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); openMenu(e, [{ label: 'New sticky note', icon: 'plus', onClick: () => make(false) }, { label: 'New on the screen', icon: 'pin', onClick: () => make(true) }]); }}>
      ${list.map((n, i) => html`<${Card} key=${n.id} n=${n} i=${i} reload=${reload} />`)}
      <button class=${'stk-add sticky on-board p-' + paper + ' tex-' + tex} onClick=${() => make(false)}><span>+</span>New sticky</button>
    </div>
  </div>`;
}

function Card({ n: note, i, reload }) {
  const [n, setN] = useState(note); const [colors, setColors] = useState(false); const timer = useRef(null); const pend = useRef({});
  useEffect(() => { if (!Object.keys(pend.current).length) setN(note); }, [note.updatedAt, note.sticky, note.paper]);
  const save = (p, now) => { setN((c) => ({ ...c, ...p })); Object.assign(pend.current, p); clearTimeout(timer.current); timer.current = setTimeout(() => { const x = pend.current; pend.current = {}; api.patch(`/api/notes/${note.id}`, x).then(() => now && reload()); }, now ? 0 : 600); };
  const toss = async () => { if ((n.title || n.body) && !(await confirmDialog({ title: 'Throw this sticky note away?', text: 'It goes to the Trash in Notes for 30 days.', confirm: 'Throw away' }))) return; act(() => api.del(`/api/notes/${note.id}`), { ok: 'In the Trash' }).then(reload); };
  const look = paperLook(n);
  return html`<div class=${'sticky on-board ' + look.cls + (n.sticky ? ' up' : '')} style=${{ ...look.style, '--tilt': `${[-1.2, 0.8, -0.4, 1.1, -0.9, 0.5][i % 6]}deg` }} onContextMenu=${(e) => stickyMenu(e, n, { save, reload })}>
    <div class="sticky-bar">
      <button title=${n.sticky ? 'On the screen. Click to take it off.' : 'Put it on the screen (floats over every page)'} class=${n.sticky ? 'stk-on' : ''} onClick=${() => save({ sticky: !n.sticky }, true)}>${n.sticky ? '📌' : '⇱'}</button>
      <span class="grow sticky-name">${n.sticky ? 'On screen' : ''}</span>
      <button title="Colour and texture" onClick=${() => setColors(!colors)}>●</button>
      <button title="Open in Notes" onClick=${() => { location.hash = `#/notes?note=${note.id}`; }}>↗</button>
      <button title="Throw away" onClick=${toss}>×</button>
    </div>
    ${colors ? html`<${PaperPicker} n=${n} onPick=${(p, now = true) => save(p, now)} />` : null}
    <input class="sticky-title" value=${n.title || ''} placeholder="Title" onInput=${(e) => save({ title: e.target.value })} />
    <textarea class="sticky-body" value=${n.body || ''} placeholder="Write here…" onInput=${(e) => save({ body: e.target.value })} />
  </div>`;
}
