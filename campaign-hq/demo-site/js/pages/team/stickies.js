// Team, Stickies: your sticky notes as coloured squares on a board. Drag one by its top strip to move it; where each
// sits is saved for you alone. Pop out puts stickies in a small window on your computer's screen (on top of other
// windows in Chrome and Edge); they are the same notes, so a change in either place shows in the other.

import { html, useState, useEffect, useRef, useLayoutEffect } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { navigate } from '../../lib/router.js';
import { Page, Button, IconButton, Icon, EmptyState, Skeleton, toast, usePhone, cx } from '../../ui/index.js';
import { NoteEditor, setPrefs, popOut, NOTE_LIVE } from './notes-shared.js';

const LIVE = [...NOTE_LIVE, 'team.note.arranged'];
const W = 236;      // a sticky's width on the board, px
const H = 236;      // its height
const GAP = 14;

export default function StickiesPage() {
  useCss('/css/pages/notes.css');
  const phone = usePhone();
  const session = useSession();
  const viewer = session.user && session.user.role === 'viewer';
  const { data, reload, set } = useApi('/api/team/notes', { params: { show: 'stickies' }, live: LIVE });
  const [making, setMaking] = useState(false);
  const items = data ? data.items : null;

  const add = async () => {
    setMaking(true);
    try {
      await api.post('/api/team/notes', { title: '', body: '', sticky: true });
      await reload();
    } catch (e) { /* toast */ }
    setMaking(false);
  };
  const openAll = async () => {
    const kind = await popOut(PopStickies, null);
    if (kind === 'window') toast('Your stickies opened in a small window. This browser cannot keep it on top of other windows; Chrome and Edge can.', { icon: 'sticky-note', duration: 7000 });
  };
  const replace = (n) => set && set((d) => (d ? { ...d, items: d.items.map((x) => (x.id === n.id ? { ...x, ...n } : x)) } : d));

  return html`<${Page} title="Stickies" subtitle="Sticky notes for your screen. Drag them where you like; only you see this board."
      actions=${html`
        ${items && items.length > 0 && html`<${Button} icon="square-arrow-out-up-right" onClick=${openAll}>Open my stickies<//>`}
        ${!viewer && html`<${Button} variant="primary" icon="plus" loading=${making} onClick=${add}>Add a sticky<//>`}`}
      class="stickies-page">
    ${!items ? html`<div class="stickies-grid">${[1, 2, 3].map((i) => html`<${Skeleton} key=${i} h=${H} round />`)}</div>`
      : items.length === 0 ? html`<${EmptyState} icon="sticky-note" title="No stickies yet"
          action=${html`<${Button} variant="primary" icon="plus" onClick=${viewer ? () => navigate('/team/notes') : add}>${viewer ? 'Go to Notes' : 'Add a sticky'}<//>`}>
          ${viewer ? 'Open a note shared with you and press the sticky note button to keep it here.' : 'Add one here, or turn any note into a sticky from Notes.'}
        <//>`
      : phone ? html`<div class="stickies-grid">${items.map((n) => html`<${Sticky} key=${n.id} n=${n} onSaved=${replace} reload=${reload} />`)}</div>`
      : html`<${Board} items=${items} onSaved=${replace} reload=${reload} />`}
  <//>`;
}

/** The free board: each sticky at its saved spot (x as a share of the width, y in px). */
function Board({ items, onSaved, reload }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState(null); // { id, x, y } in px while dragging
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const room = Math.max(0, width - W);
  const place = (n) => (drag && drag.id === n.id ? { left: drag.x, top: drag.y } : { left: Math.round((n.x || 0) * room), top: Math.max(0, n.y || 0) });
  const bottom = items.reduce((m, n) => Math.max(m, place(n).top + H), 0);
  const top = items.reduce((m, n) => Math.max(m, n.z || 0), 0);

  const start = (e, n) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const p = place(n);
    const s = { id: n.id, ox: e.clientX - p.left, oy: e.clientY - p.top, x: p.left, y: p.top, moved: false };
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDrag({ id: n.id, x: p.left, y: p.top });
    const move = (ev) => {
      s.x = Math.min(room, Math.max(0, ev.clientX - s.ox));
      s.y = Math.max(0, ev.clientY - s.oy);
      s.moved = true;
      setDrag({ id: n.id, x: s.x, y: s.y });
    };
    const up = async () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      const x = room ? s.x / room : 0;
      const y = Math.round(s.y);
      onSaved({ ...n, x, y, z: top + 1 });
      setDrag(null);
      try { await setPrefs(n, { x, y, z: top + 1 }); } catch (err) { reload(); }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  // Keyboard: arrows move the focused sticky's strip by 20 px.
  const key = async (e, n) => {
    const d = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
    if (!d) return;
    e.preventDefault();
    const p = place(n);
    const nx = Math.min(room, Math.max(0, p.left + d[0]));
    const ny = Math.max(0, p.top + d[1]);
    const x = room ? nx / room : 0;
    onSaved({ ...n, x, y: ny });
    try { await setPrefs(n, { x, y: ny }); } catch (err) { reload(); }
  };

  return html`<div class="stickies-board" ref=${ref} style=${{ height: `${Math.max(bottom + GAP, 520)}px` }}>
    ${width > 0 && items.map((n) => {
      const p = place(n);
      return html`<div key=${n.id} class=${cx('sticky-wrap', drag && drag.id === n.id && 'is-dragging')}
          style=${{ left: `${p.left}px`, top: `${p.top}px`, width: `${W}px`, zIndex: drag && drag.id === n.id ? 9999 : (n.z || 1) }}>
        <${Sticky} n=${n} onSaved=${onSaved} reload=${reload}
          grip=${{ onPointerDown: (e) => start(e, n), onKeyDown: (e) => key(e, n) }} />
      </div>`;
    })}
  </div>`;
}

/** One sticky note. `grip` makes its top strip the drag handle on the board. */
export function Sticky({ n, onSaved, reload, grip, inPop }) {
  const off = async () => {
    try {
      const r = await setPrefs(n, { sticky: false });
      onSaved && onSaved(r);
      reload && reload();
      toast('Taken off your stickies. The note is still in Notes.', {
        icon: 'sticky-note',
        action: { label: 'Undo', onClick: async () => { try { await setPrefs(n, { sticky: true }); reload && reload(); } catch (e) { /* toast */ } } },
      });
    } catch (e) { /* toast */ }
  };
  const pop = async () => {
    const kind = await popOut(PopStickies, [n.id]);
    if (kind === 'window') toast('Opened in a small window. This browser cannot keep it on top; Chrome and Edge can.', { icon: 'sticky-note', duration: 7000 });
  };
  return html`<article class=${cx('sticky', inPop && 'sticky--pop')} data-tone=${n.color} aria-label=${n.title || 'Sticky note'}>
    <div class=${cx('sticky__strip', grip && 'is-grip')} ...${grip ? { tabindex: 0, role: 'button', 'aria-label': `Move "${n.title || 'sticky note'}" (drag, or use the arrow keys)`, ...grip } : {}}>
      ${grip && html`<${Icon} name="grip-vertical" size=${16} class="sticky__grip" />`}
      <span class="sticky__who">${n.mine ? '' : (n.owner_name || '').split(' ')[0]}</span>
      <span class="sticky__acts" onPointerDown=${(e) => e.stopPropagation()}>
        ${!inPop && html`<${IconButton} size="sm" icon="square-arrow-out-up-right" label="Pop out" onClick=${pop} />`}
        ${!inPop && html`<${IconButton} size="sm" icon="x" label="Take off your stickies" onClick=${off} />`}
      </span>
    </div>
    <div class="sticky__body"><${NoteEditor} note=${n} compact onSaved=${onSaved} /></div>
  </article>`;
}

/**
 * What a popped-out window shows: your stickies (or the chosen ones), kept live. It runs inside this page's own code,
 * so it shares the sign-in and the live updates.
 */
export function PopStickies({ ids, kind, close }) {
  const { data, reload, set } = useApi('/api/team/notes', { params: { show: 'all' }, live: LIVE });
  const all = data ? data.items : null;
  const items = all ? (ids ? all.filter((n) => ids.includes(n.id)) : all.filter((n) => n.sticky)) : null;
  const replace = (n) => set && set((d) => (d ? { ...d, items: d.items.map((x) => (x.id === n.id ? { ...x, ...n } : x)) } : d));
  return html`<div class="note-pop" data-room="butter">
    <header class="note-pop__head">
      <strong><${Icon} name="sticky-note" size=${16} /> ${ids && ids.length === 1 ? 'Sticky note' : 'Your stickies'}</strong>
      <button type="button" class="note-pop__close" onClick=${close} aria-label="Close">Close</button>
    </header>
    ${kind === 'window' && html`<p class="note-pop__warn">This window will not stay on top of other windows in this browser. Chrome and Edge can keep it on top.</p>`}
    ${!items ? html`<p class="note-pop__muted">Loading</p>`
      : items.length === 0 ? html`<p class="note-pop__muted">${ids ? 'This note is gone or no longer shared with you.' : 'No stickies yet. Add some on the Stickies page.'}</p>`
      : items.map((n) => html`<${Sticky} key=${n.id} n=${n} onSaved=${replace} reload=${reload} inPop />`)}
  </div>`;
}
