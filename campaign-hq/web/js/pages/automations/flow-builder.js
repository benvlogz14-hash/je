// Automations, Flows, one flow: the visual builder (full screen). A canvas with pan and zoom, steps as cards that show
// what they say, smooth connections from every outlet, drag from an outlet to make the next step, multi-select, copy and
// paste, undo and redo, autosave of the draft (with a clear answer when a teammate saved at the same time), triggers as
// the first card, an inspector per kind of step, a live phone preview, Play mode, problems on the steps, Publish with a
// check of what goes live, numbers per step, and version history. On phones the canvas becomes a simple list of steps.

import { html, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, Component } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { onLive } from '/js/lib/live.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { navigate, useLeaveGuard, Link } from '/js/lib/router.js';
import { money, num, pct, relTime, dateTime, plural } from '/js/lib/format.js';
import {
  Button, IconButton, Badge, Icon, Tile, Sheet, Segmented, Toggle, Field, Input, Select, Chip, Callout, EmptyState, Skeleton,
  Menu, Textarea, toast, confirm, prompt, usePhone, useMedia, cx,
} from '/js/ui/index.js';
import {
  TYPES, typeInfo, outlets, edges as graphEdges, connect, unlinkTo, newNode, summary, nodeTitle, cloneGraph, orderNodes, copyNodes,
  problemsByNode, NODE_W, TRIGGERS, TRIGGER, previewText, rulesWords, delayWords, actionWords, secondsWords,
} from './fb-model.js';
import { Inspector } from './fb-inspector.js';
import { NodePreview, Play } from './fb-play.js';

const STATUS = { live: { label: 'Live', tone: 'good' }, draft: { label: 'Draft', tone: 'slate' }, paused: { label: 'Paused', tone: 'warn' }, archived: { label: 'Archived', tone: 'slate' } };
const ZMIN = 0.2;
const ZMAX = 2;
const TRIG_ID = '__triggers';
const TRIG_W = 280;
const isTyping = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const CLIP_KEY = 'hq.flowbuilder.clipboard';

// ---------------------------------------------------------------------------------------------------------------------
// The page: loads the flow and the lists the pickers need, then hands over to the editor.

export default function FlowBuilderPage({ route }) {
  useCss('/css/pages/flow-builder.css');
  const id = route.params.id;
  const [state, setState] = useState({ flow: null, error: null });
  const lookups = useApi('/api/flows/lookups', { live: ['flows.*', 'settings.changed'] });
  const tags = useApi('/api/flows/merge-tags');
  const load = useCallback(() => api.get(`/api/flows/${encodeURIComponent(id)}`, null, { quiet: true }).then(
    (flow) => setState({ flow, error: null }),
    (error) => setState({ flow: null, error }),
  ), [id]);
  useEffect(() => { setState({ flow: null, error: null }); load(); }, [id]);

  if (state.error) {
    return html`<div class="fb-root fb-root--msg">
      <${EmptyState} icon="workflow" title=${state.error.status === 404 ? 'We could not find this flow' : 'This flow did not load'}
        action=${html`<${Button} variant="primary" href="/automations">Back to flows<//>`}>
        ${state.error.status === 404 ? 'It may have been deleted. Your other flows are on the Flows page.' : state.error.message}
      <//>
    </div>`;
  }
  if (!state.flow || !lookups.data) {
    return html`<div class="fb-root" aria-busy="true" aria-label="Loading the flow">
      <div class="fb-top"><${Skeleton} h=${32} w=${220} /><span style="flex:1"></span><${Skeleton} h=${36} w=${120} round /></div>
      <div class="fb-loading"><${Skeleton} h=${160} w=${264} /><${Skeleton} h=${200} w=${264} /><${Skeleton} h=${120} w=${264} /></div>
    </div>`;
  }
  return html`<${Editor} key=${state.flow.id} initial=${state.flow} reloadFlow=${load} lookups=${lookups.data} reloadLookups=${lookups.reload}
    mergeTags=${(tags.data && tags.data.items) || []} />`;
}

function ZoomPct({ subs, view, onClick }) {
  const [pct, setPct] = useState(() => Math.round(((view.current && view.current.k) || 1) * 100));
  useEffect(() => { subs.add(setPct); return () => subs.delete(setPct); }, [subs]);
  return html`<button type="button" class="fb-zoom__pct" onClick=${onClick} title="Fit to screen" aria-label=${`Zoom ${pct}%. Fit to screen`}>${pct}%</button>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The editor.

function Editor({ initial, lookups, reloadLookups, mergeTags }) {
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const phone = usePhone();
  const wide = useMedia('(min-width: 1280px)');
  const flowId = initial.id;

  const [flow, setFlow] = useState(initial);                // name, status, triggers, version...
  const archived = flow.status === 'archived';
  const readOnly = !canEdit || archived;                    // an archived flow is shown as it was; restore it to change it
  const [graph, setGraphState] = useState(() => normalize(initial.graph));
  const graphRef = useRef(graph);
  const [problems, setProblems] = useState(initial.problems || { problems: [] });
  const [sel, setSel] = useState(() => new Set());
  const [selEdge, setSelEdge] = useState(null);
  const [save, setSave] = useState({ state: 'saved', at: null, error: null });
  const [conflict, setConflict] = useState(false);
  const [panel, setPanel] = useState(null);                 // null | 'play'
  const [sheet, setSheet] = useState(null);                 // 'publish' | 'versions' | 'problems' | { trigger } | 'triggerNew'
  const [numbers, setNumbers] = useState(false);
  const [days, setDays] = useState('30');
  const [playAt, setPlayAt] = useState(null);
  const [previewTab, setPreviewTab] = useState('edit');
  const [addMenu, setAddMenu] = useState(null);             // { sx, sy, wx, wy, from, key, hadTarget }
  const [, force] = useState(0);
  const rev = useRef(initial.draft_rev || 0);
  const hist = useRef({ past: [], future: [], lastKey: null, lastAt: 0 });
  const saving = useRef({ timer: null, inflight: false, again: false });
  const dirty = save.state === 'unsaved' || save.state === 'saving' || save.state === 'error';
  useLeaveGuard(dirty && !readOnly, 'Your latest changes to this flow are not saved yet. Leave anyway?');

  const setGraph = (g) => { graphRef.current = g; setGraphState(g); };

  // ---- saving ----
  const doSave = useCallback(async (baseOverride) => {
    if (readOnly) return;
    const s = saving.current;
    clearTimeout(s.timer); s.timer = null;
    if (s.inflight) { s.again = true; return; }
    s.inflight = true;
    setSave((x) => ({ ...x, state: 'saving' }));
    const sent = graphRef.current;
    try {
      const r = await api.put(`/api/flows/${flowId}/graph`, { graph: sent, base_rev: baseOverride ?? rev.current }, { quiet: true });
      rev.current = r.draft_rev;
      setProblems(r.problems || { problems: [] });
      setFlow((f) => ({ ...f, unpublished_changes: true, draft_rev: r.draft_rev }));
      setConflict(false);
      setSave({ state: graphRef.current === sent ? 'saved' : 'unsaved', at: new Date().toISOString(), error: null });
      if (graphRef.current !== sent) s.again = true;
    } catch (e) {
      if (e && e.status === 409) { setConflict(true); setSave({ state: 'error', at: null, error: e.message }); s.again = false; }
      else setSave({ state: 'error', at: null, error: (e && e.message) || 'We could not save.' });
    } finally {
      s.inflight = false;
      if (s.again) { s.again = false; s.timer = setTimeout(() => doSave(), 400); }
    }
  }, [flowId, readOnly]);
  const scheduleSave = () => {
    clearTimeout(saving.current.timer);
    saving.current.timer = setTimeout(() => doSave(), 900);
  };
  useEffect(() => () => clearTimeout(saving.current.timer), []);

  /** Every change goes through here: history, the draft and autosave. `key` merges quick edits (typing) into one undo. */
  const commit = (next, key = null) => {
    if (readOnly) return;
    const h = hist.current;
    const now = Date.now();
    if (!(key && key === h.lastKey && now - h.lastAt < 1200)) {
      h.past.push(graphRef.current);
      if (h.past.length > 200) h.past.shift();
    }
    h.future = [];
    h.lastKey = key; h.lastAt = now;
    setGraph(next);
    setSave((x) => ({ ...x, state: 'unsaved' }));
    scheduleSave();
  };
  const undo = () => {
    const h = hist.current;
    if (!h.past.length || readOnly) return;
    h.future.push(graphRef.current);
    const g = h.past.pop();
    h.lastKey = null;
    setGraph(g); setSave((x) => ({ ...x, state: 'unsaved' })); scheduleSave();
    setSel((s) => new Set([...s].filter((id) => g.nodes.some((n) => n.id === id))));
  };
  const redo = () => {
    const h = hist.current;
    if (!h.future.length || readOnly) return;
    h.past.push(graphRef.current);
    const g = h.future.pop();
    h.lastKey = null;
    setGraph(g); setSave((x) => ({ ...x, state: 'unsaved' })); scheduleSave();
  };

  const keepMine = async () => {
    try {
      const f = await api.get(`/api/flows/${flowId}`, null, { quiet: true });
      rev.current = f.draft_rev;
      setConflict(false);
      doSave(f.draft_rev);
    } catch (e) { toast(e.message, { tone: 'bad' }); }
  };
  const useTheirs = async () => {
    try {
      const f = await api.get(`/api/flows/${flowId}`, null, { quiet: true });
      hist.current.past.push(graphRef.current);
      rev.current = f.draft_rev;
      setFlow(f); setGraph(normalize(f.graph)); setProblems(f.problems || { problems: [] });
      setConflict(false); setSave({ state: 'saved', at: new Date().toISOString(), error: null });
      toast('Loaded the latest saved version. Undo brings yours back.');
    } catch (e) { toast(e.message, { tone: 'bad' }); }
  };

  // ---- live updates: a teammate's save, a publish, trigger changes ----
  useEffect(() => onLive(['flows.flow.changed'], async (ev) => {
    if (!ev || !ev.data || ev.data.id !== flowId) return;
    try {
      const f = await api.get(`/api/flows/${flowId}`, null, { quiet: true });
      setFlow((old) => ({ ...old, ...f, graph: undefined }));
      const busy = saving.current.inflight || saving.current.timer;
      if (f.draft_rev > rev.current && !busy && !hist.current.lastAt) {
        rev.current = f.draft_rev; setGraph(normalize(f.graph)); setProblems(f.problems || { problems: [] });
      } else if (f.draft_rev > rev.current && !busy && Date.now() - hist.current.lastAt > 1500 && save.state === 'saved') {
        hist.current.past.push(graphRef.current);
        rev.current = f.draft_rev; setGraph(normalize(f.graph)); setProblems(f.problems || { problems: [] });
        toast('A teammate changed this flow. You are seeing their changes. Undo brings yours back.');
      }
    } catch (_) { /* the page shows what it has */ }
  }), [flowId, save.state]);

  // ---- numbers ----
  const nodeStats = useApi(numbers ? `/api/flows/${flowId}/stats/nodes` : null, { params: { days }, live: ['flows.run.changed', 'links.link.clicked'] });
  const flowStats = useApi(numbers ? `/api/flows/${flowId}/stats` : null, { params: { days }, live: ['flows.run.changed'] });

  // ---- helpers over the graph ----
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const probs = useMemo(() => problemsByNode(problems), [problems]);
  const selected = sel.size === 1 ? byId.get([...sel][0]) : null;
  const trigSelected = sel.size === 1 && sel.has(TRIG_ID);
  const taken = () => new Set(graphRef.current.nodes.map((n) => n.id));

  const updateNode = (node, key) => {
    const g = graphRef.current;
    commit({ ...g, nodes: g.nodes.map((n) => (n.id === node.id ? node : n)) }, key);
  };
  const setOutlet = (fromId, key, target) => {
    const g = graphRef.current;
    if (fromId === TRIG_ID) { commit({ ...g, start: target || null }); return; }
    commit({ ...g, nodes: g.nodes.map((n) => (n.id === fromId ? connect(n, key, target) : n)) });
  };
  const addNode = (type, wx, wy, from, key) => {
    const g = graphRef.current;
    const n = newNode(type, wx, wy, taken(), { flowId });
    let nodes = [...g.nodes, n];
    let start = g.start;
    if (from === TRIG_ID || !start || !g.nodes.length) start = start && from !== TRIG_ID && g.nodes.length ? start : n.id;
    if (from && from !== TRIG_ID) nodes = nodes.map((x) => (x.id === from ? connect(x, key, n.id) : x));
    commit({ ...g, nodes, start });
    setSel(new Set([n.id])); setSelEdge(null);
    return n;
  };
  const deleteNodes = (ids) => {
    if (readOnly || !ids.size) return;
    const g = graphRef.current;
    const nodes = g.nodes.filter((n) => !ids.has(n.id)).map((n) => unlinkTo(n, ids));
    let start = g.start;
    if (start && ids.has(start)) start = null;
    commit({ ...g, nodes, start });
    setSel(new Set());
    toast(`${plural(ids.size, 'step')} deleted`, { action: { label: 'Undo', onClick: undo } });
  };
  const deleteEdge = (e) => { if (!e) return; setOutlet(e.from, e.key, null); setSelEdge(null); };

  const copySel = () => {
    const nodes = graphRef.current.nodes.filter((n) => sel.has(n.id));
    if (!nodes.length) return false;
    const text = JSON.stringify({ kind: 'campaign-hq-steps', nodes });
    try { localStorage.setItem(CLIP_KEY, text); } catch (_) { /* private mode */ }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(() => {});
    toast(`Copied ${plural(nodes.length, 'step')}`);
    return true;
  };
  const pasteNodes = (raw) => {
    let parsed = null;
    try { parsed = JSON.parse(raw || localStorage.getItem(CLIP_KEY) || 'null'); } catch (_) { parsed = null; }
    if (!parsed || parsed.kind !== 'campaign-hq-steps' || !Array.isArray(parsed.nodes) || !parsed.nodes.length) { toast('Nothing to paste yet. Copy some steps first.'); return; }
    const clean = parsed.nodes.filter((n) => n && typeof n.id === 'string' && TYPES.some((t) => t.type === n.type)).slice(0, 100);
    const copies = copyNodes(clean, taken(), 48, 48);
    const g = graphRef.current;
    commit({ ...g, nodes: [...g.nodes, ...copies], start: g.start || (copies[0] && copies[0].id) });
    setSel(new Set(copies.map((n) => n.id)));
    toast(`Pasted ${plural(copies.length, 'step')}`);
  };
  const duplicateSel = () => {
    const nodes = graphRef.current.nodes.filter((n) => sel.has(n.id));
    if (!nodes.length || readOnly) return;
    const copies = copyNodes(nodes, taken(), 48, 48);
    const g = graphRef.current;
    commit({ ...g, nodes: [...g.nodes, ...copies] });
    setSel(new Set(copies.map((n) => n.id)));
  };
  const createField = async (label) => {
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field';
    try {
      await api.post('/api/inbox/fields', { key, label, type: 'text' }, { quiet: true });
      reloadLookups();
      toast(`Added the field "${label}"`);
      return key;
    } catch (e) {
      if (e && e.status === 404) {
        toast('Fields are added on Automations, People. Saving the answer under the new name anyway.', { tone: 'warn' });
        return key;
      }
      toast(e.message, { tone: 'bad' });
      return null;
    }
  };

  const ctx = { lookups, tags: mergeTags, readOnly, flowId, createField };

  // ---- the canvas view ----
  const view = useRef({ x: 80, y: 80, k: 1 });
  const canvasRef = useRef(null);
  const worldRef = useRef(null);
  // The zoom number has its own tiny listener, so zooming never re-draws the editor (smooth with 150 steps).
  const zoomSubs = useRef(new Set());
  const zoomPct = zoomSubs.current;
  const applyView = () => {
    const v = view.current;
    if (worldRef.current) worldRef.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
    if (canvasRef.current) canvasRef.current.style.setProperty('--fb-grid', `${24 * v.k}px`), canvasRef.current.style.backgroundPosition = `${v.x}px ${v.y}px`;
    const pct = Math.round(v.k * 100);
    zoomSubs.current.forEach((fn) => fn(pct));
  };
  const zoomAt = (factor, sx, sy) => {
    const v = view.current;
    const k = Math.min(ZMAX, Math.max(ZMIN, v.k * factor));
    const r = canvasRef.current.getBoundingClientRect();
    const px = (sx ?? r.width / 2);
    const py = (sy ?? r.height / 2);
    v.x = px - ((px - v.x) * k) / v.k;
    v.y = py - ((py - v.y) * k) / v.k;
    v.k = k;
    applyView();
  };
  const layout = useRef(new Map());                         // id -> { w, h, outs: { key: y } }
  // Fit everything on screen. On first open it never shrinks below 70%, so the words stay readable: a long flow starts
  // at its trigger on the left and you pan along it.
  const fit = (readable) => {
    const c = canvasRef.current;
    if (!c) return;
    const g = graphRef.current;
    const boxes = g.nodes.map((n) => { const l = layout.current.get(n.id) || { w: NODE_W, h: 140 }; return [n.x, n.y, n.x + l.w, n.y + l.h]; });
    const tp = trigPos(g);
    const tl = layout.current.get(TRIG_ID) || { w: TRIG_W, h: 160 };
    boxes.push([tp.x, tp.y, tp.x + tl.w, tp.y + tl.h]);
    const minX = Math.min(...boxes.map((b) => b[0])); const minY = Math.min(...boxes.map((b) => b[1]));
    const maxX = Math.max(...boxes.map((b) => b[2])); const maxY = Math.max(...boxes.map((b) => b[3]));
    const r = c.getBoundingClientRect();
    const pad = 48;
    const all = Math.min((r.width - pad * 2) / Math.max(1, maxX - minX), (r.height - pad * 2) / Math.max(1, maxY - minY));
    const k = Math.min(1, Math.max(readable ? 0.7 : ZMIN, all));
    const x = (maxX - minX) * k > r.width - pad * 2 ? pad - minX * k : (r.width - (maxX - minX) * k) / 2 - minX * k;
    const y = (maxY - minY) * k > r.height - pad * 2 ? pad + 40 - minY * k : Math.max(pad, (r.height - (maxY - minY) * k) / 2) - minY * k;
    view.current = { k, x, y };
    applyView();
  };
  const centerOn = (id) => {
    const n = graphRef.current.nodes.find((x) => x.id === id);
    const c = canvasRef.current;
    if (!n || !c) return;
    const l = layout.current.get(id) || { w: NODE_W, h: 140 };
    const r = c.getBoundingClientRect();
    const v = view.current;
    v.x = r.width / 2 - (n.x + l.w / 2) * v.k;
    v.y = r.height / 2 - (n.y + l.h / 2) * v.k;
    applyView();
  };
  const focusNode = (id) => { setSel(new Set([id])); setSelEdge(null); setSheet(null); if (!phone) requestAnimationFrame(() => centerOn(id)); };

  // ---- keys ----
  const spaceDown = useRef(false);
  const keysRef = useRef(null);
  keysRef.current = { undo, redo, copySel, pasteNodes, duplicateSel, deleteNodes, deleteEdge, sel, selEdge, doSave, zoomAt, fit };
  useEffect(() => {
    if (phone) return undefined;
    const down = (e) => {
      const k = keysRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const typing = isTyping(e.target) || isTyping(document.activeElement);
      if (mod && (e.key === 's' || e.key === 'S')) { e.preventDefault(); k.doSave(); return; }
      if (typing) return;
      if (document.querySelector('.hq-sheet-wrap')) return;  // a sheet is open: its own keys
      if (e.key === ' ' && !spaceDown.current) { spaceDown.current = true; canvasRef.current && canvasRef.current.classList.add('is-space'); e.preventDefault(); return; }
      if (mod && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); k.undo(); return; }
      if (mod && ((e.shiftKey && (e.key === 'z' || e.key === 'Z')) || e.key === 'y')) { e.preventDefault(); k.redo(); return; }
      if (mod && e.key === 'c') { if (k.copySel()) e.preventDefault(); return; }
      if (mod && e.key === 'v') { if (readOnly) return; e.preventDefault(); if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then((t) => k.pasteNodes(t.startsWith('{') ? t : null), () => k.pasteNodes(null)); else k.pasteNodes(null); return; }
      if (mod && e.key === 'd') { e.preventDefault(); k.duplicateSel(); return; }
      if (mod && e.key === 'a') { e.preventDefault(); setSel(new Set(graphRef.current.nodes.map((n) => n.id))); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (k.selEdge) { e.preventDefault(); k.deleteEdge(k.selEdge); return; }
        const ids = new Set([...k.sel].filter((id) => id !== TRIG_ID));
        if (ids.size) { e.preventDefault(); k.deleteNodes(ids); }
        return;
      }
      if (e.key === 'Escape') { setSel(new Set()); setSelEdge(null); setAddMenu(null); return; }
      if (e.key === '=' || e.key === '+') { k.zoomAt(1.2); return; }
      if (e.key === '-') { k.zoomAt(1 / 1.2); return; }
      if (e.key === '0' && !mod) { k.fit(); }
    };
    const up = (e) => { if (e.key === ' ') { spaceDown.current = false; canvasRef.current && canvasRef.current.classList.remove('is-space'); } };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [phone, readOnly]);

  // ---- publish, pause, archive ----
  const act = async (path, body, okText) => {
    try {
      if (saving.current.timer || saving.current.inflight) await doSave();
      const f = await api.post(`/api/flows/${flowId}/${path}`, body || {});
      setFlow((old) => ({ ...old, ...f, graph: undefined }));
      if (okText) toast(okText);
      return f;
    } catch (_) { return null; }
  };
  const rename = async () => {
    const name = await prompt({ title: 'Rename this flow', label: 'Name', value: flow.name, confirmLabel: 'Rename' });
    if (!name || !name.trim() || name.trim() === flow.name) return;
    try { const f = await api.patch(`/api/flows/${flowId}`, { name: name.trim() }); setFlow((o) => ({ ...o, ...f, graph: undefined })); toast('Renamed'); } catch (_) { /* toast */ }
  };
  const restoreVersion = async (v) => {
    const ok = await confirm({ title: `Use version ${v} as the draft?`, body: 'Your current draft is replaced with that version. Undo brings it back. Nothing goes live until you publish.', confirmLabel: 'Use this version' });
    if (!ok) return;
    try {
      await doSave();
      const f = await api.post(`/api/flows/${flowId}/versions/${v}/restore`, {});
      hist.current.past.push(graphRef.current);
      rev.current = f.draft_rev;
      setFlow(f); setGraph(normalize(f.graph)); setProblems(f.problems || { problems: [] });
      setSave({ state: 'saved', at: new Date().toISOString(), error: null });
      setSheet(null); setSel(new Set());
      toast(`Version ${v} is now the draft`);
      requestAnimationFrame(fit);
    } catch (_) { /* toast */ }
  };
  const exportFile = async () => {
    try {
      const data = await api.get(`/api/flows/${flowId}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(flow.name || 'flow').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (_) { /* toast */ }
  };

  const errors = (problems.problems || []).filter((p) => p.level === 'error').length;
  const warnings = (problems.problems || []).length - errors;
  const status = STATUS[flow.status] || STATUS.draft;

  // ---- the top bar ----
  const saveLabel = readOnly ? 'View only'
    : save.state === 'saving' ? 'Saving...'
      : save.state === 'unsaved' ? 'Not saved yet'
        : save.state === 'error' ? (conflict ? 'Not saved: changed elsewhere' : 'Could not save')
          : 'Saved';
  const top = html`<div class="fb-top">
    <${Link} class="fb-top__back" href="/automations" aria-label="Back to flows"><${Icon} name="chevron-left" size=${22} /><span>Flows</span><//>
    <div class="fb-top__name">
      <button type="button" class="fb-top__title" onClick=${readOnly ? undefined : rename} disabled=${readOnly} title=${readOnly ? flow.name : 'Rename'}>${flow.name}</button>
      <div class="fb-top__meta">
        <${Badge} tone=${status.tone} dot>${status.label}<//>
        ${flow.version > 0 && html`<span>Version ${flow.version}</span>`}
        <span class=${cx('fb-save', `is-${save.state}`)} role="status" aria-live="polite">
          ${save.state === 'saved' && !readOnly && html`<${Icon} name="check" size=${14} />`}${saveLabel}
          ${save.state === 'error' && !conflict && html` <button type="button" class="fb-link" onClick=${() => doSave()}>Try again</button>`}
        </span>
      </div>
    </div>
    <div class="fb-top__tools">
      ${!phone && !readOnly && html`<${IconButton} icon="undo-2" label="Undo (Ctrl+Z)" onClick=${undo} disabled=${!hist.current.past.length} />
        <${IconButton} icon="redo-2" label="Redo (Ctrl+Shift+Z)" onClick=${redo} disabled=${!hist.current.future.length} />`}
      ${!phone && html`<${FindStep} graph=${graph} lookups=${lookups} onPick=${focusNode} />`}
      <${Button} size="sm" variant=${errors ? 'danger' : 'secondary'} icon=${errors ? 'circle-alert' : warnings ? 'info' : 'check'}
        onClick=${() => setSheet('problems')} aria-label=${`Problems: ${errors} to fix, ${warnings} to look at`}>
        ${phone ? (errors + warnings || '') : errors ? plural(errors, 'problem') : warnings ? plural(warnings, 'note') : 'No problems'}<//>
      ${!phone && html`<${Button} size="sm" variant=${numbers ? 'primary' : 'secondary'} icon="chart-column" onClick=${() => setNumbers((v) => !v)} aria-pressed=${numbers}>Numbers<//>`}
      ${!phone && html`<${Button} size="sm" variant=${panel === 'play' ? 'primary' : 'secondary'} icon="play" onClick=${() => { setPanel((p) => (p === 'play' ? null : 'play')); setSel(new Set()); }}>Play<//>`}
      <${Menu} label="More" align="end" width=${240} trigger=${html`<${IconButton} icon="ellipsis" label="More" variant="secondary" />`}
        items=${[
          ...(phone ? [{ label: 'Play it like a supporter', icon: 'play', onClick: () => setPanel('play') }, { label: numbers ? 'Hide numbers' : 'Show numbers', icon: 'chart-column', onClick: () => setNumbers((v) => !v) }] : []),
          { label: 'Version history', icon: 'clock', onClick: () => setSheet('versions') },
          ...(!readOnly ? [{ label: 'Rename', icon: 'pencil', onClick: rename }] : []),
          { label: 'Download a copy', icon: 'download', onClick: exportFile },
          ...(!readOnly ? [
            'divider',
            ...(flow.status === 'live' ? [{ label: 'Pause this flow', icon: 'pause', onClick: () => act('pause', {}, 'Paused. Nobody new starts it.') }] : []),
            ...(flow.status === 'paused' ? [{ label: 'Turn it back on', icon: 'play', onClick: () => act('resume', {}, 'It is live again') }] : []),
            { label: 'Duplicate', icon: 'copy', onClick: async () => { try { const f = await api.post(`/api/flows/${flowId}/duplicate`, {}); toast('Copy made'); navigate(`/automations/flows/${f.id}`); } catch (_) { /* toast */ } } },
            ...(flow.status !== 'archived' ? [{ label: 'Archive', icon: 'trash-2', danger: true, onClick: async () => {
              if (await confirm({ title: 'Archive this flow?', body: 'It stops at once and anyone in it is taken out. You can restore it from the Archived list.', confirmLabel: 'Archive', danger: true })) {
                const f = await act('archive', {}, 'Archived'); if (f) navigate('/automations');
              }
            } }] : []),
          ] : []),
        ]} />
      ${!readOnly && html`<${Button} variant="primary" size="sm" icon=${phone ? undefined : 'send'} onClick=${() => setSheet('publish')}>${flow.status === 'live' && !flow.unpublished_changes ? 'Published' : 'Publish'}<//>`}
    </div>
  </div>`;

  const archivedBar = archived && html`<div class="fb-banner" role="status">
    <${Icon} name="archive" size=${18} />
    <span>This flow is archived, so nothing starts it and it cannot be changed.${canEdit ? ' Restore it to work on it again.' : ''}</span>
    ${canEdit && html`<${Button} size="sm" variant="primary" icon="refresh-cw" onClick=${() => act('restore', {}, 'Restored. It is a draft again.')}>Restore<//>`}
  </div>`;

  const conflictBar = conflict && html`<div class="fb-banner" role="alert">
    <${Icon} name="circle-alert" size=${18} />
    <span>Someone else saved this flow while you were editing. Your changes are still here.</span>
    <${Button} size="sm" onClick=${useTheirs}>Load their version<//>
    <${Button} size="sm" variant="primary" onClick=${keepMine}>Keep mine<//>
  </div>`;

  const numbersBar = numbers && html`<div class="fb-numbers">
    <${Segmented} size="sm" value=${days} label="Date range" options=${[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '3650', label: 'All time' }]} onChange=${setDays} />
    ${flowStats.data ? html`<span><b>${num(flowStats.data.started)}</b> started</span>
      <span><b>${flowStats.data.started ? pct(flowStats.data.completion_rate || 0) : '0%'}</b> finished</span>
      <span><b>${num(flowStats.data.clicked)}</b> taps</span>
      <span><b>${money(flowStats.data.raised_cents || 0)}</b> raised</span>` : html`<${Skeleton} h=${16} w=${260} />`}
  </div>`;

  // ---- phone: the list editor ----
  if (phone) {
    return html`<div class="fb-root fb-root--phone">
      ${top}${archivedBar}${conflictBar}${numbersBar}
      <${PhoneList} graph=${graph} flow=${flow} probs=${probs} lookups=${lookups} readOnly=${readOnly} stats=${numbers && nodeStats.data && nodeStats.data.nodes}
        onOpen=${(id) => setSel(new Set([id]))} onTriggers=${() => setSel(new Set([TRIG_ID]))}
        onAdd=${(type) => { const last = graph.nodes.reduce((m, n) => Math.max(m, n.y), 0); addNode(type, 80, last + 220, null, null); }} />
      <${Sheet} open=${!!selected} onClose=${() => setSel(new Set())} title=${selected ? typeInfo(selected.type).label : ''} size="full">
        <div class="fb-sheetbody">${selected && html`<${Segmented} full value=${previewTab} label="Edit or preview" options=${[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Phone preview' }]} onChange=${setPreviewTab} />
          ${previewTab === 'preview' ? html`<${NodePreview} node=${selected} ctx=${ctx} />`
            : html`<${Inspector} node=${selected} graph=${graph} ctx=${ctx} problems=${probs.get(selected.id)} isStart=${graph.start === selected.id}
            onChange=${updateNode} onConnect=${(key, t) => setOutlet(selected.id, key, t)}
            onNew=${(key, type) => { const n = addNode(type, selected.x + 340, selected.y, selected.id, key); setSel(new Set([n.id])); }}
            onDelete=${() => deleteNodes(new Set([selected.id]))} onDuplicate=${duplicateSel}
            onMakeStart=${() => commit({ ...graphRef.current, start: selected.id })} />`}`}</div>
      <//>
      <${Sheet} open=${trigSelected} onClose=${() => setSel(new Set())} title="When this flow starts" size="full">
        <div class="fb-sheetbody"><${TriggerPanel} flow=${flow} lookups=${lookups} readOnly=${readOnly} onChanged=${(f) => setFlow((o) => ({ ...o, ...f }))} openSheet=${setSheet} flowId=${flowId} /></div>
      <//>
      <${Sheet} open=${panel === 'play'} onClose=${() => setPanel(null)} title="Play it like a supporter" size="full">
        <div class="fb-sheetbody">${panel === 'play' && html`<${Play} graph=${graph} ctx=${ctx} />`}</div>
      <//>
      ${sheets()}
    </div>`;
  }

  function sheets() {
    return html`
      <${ProblemsSheet} open=${sheet === 'problems'} onClose=${() => setSheet(null)} problems=${problems} byId=${byId} onPick=${focusNode} />
      <${VersionsSheet} open=${sheet === 'versions'} onClose=${() => setSheet(null)} flowId=${flowId} readOnly=${readOnly} onRestore=${restoreVersion} current=${flow.version} />
      <${PublishSheet} open=${sheet === 'publish'} onClose=${() => setSheet(null)} flow=${flow} graph=${graph} problems=${problems} onPick=${focusNode}
        onPublish=${async (note) => { const f = await act('publish', { note }, null); if (f) { setSheet(null); toast(`Published. Version ${f.version} is live.`); } }} />
      <${TriggerSheet} open=${!!(sheet && sheet.trigger !== undefined)} trigger=${sheet && sheet.trigger} onClose=${() => setSheet(null)} flowId=${flowId} lookups=${lookups}
        onSaved=${async () => { setSheet(null); const f = await api.get(`/api/flows/${flowId}`, null, { quiet: true }).catch(() => null); if (f) { setFlow((o) => ({ ...o, ...f, graph: undefined })); setProblems(f.problems || problems); } }} />`;
  }

  // ---- wide screens: the canvas ----
  const showInspector = !panel && (selected || trigSelected);
  return html`<div class="fb-root">
    ${top}${archivedBar}${conflictBar}${numbersBar}
    <div class="fb-main">
      <div class="fb-stage">
        <${Canvas} graph=${graph} flow=${flow} readOnly=${readOnly} sel=${sel} setSel=${setSel} selEdge=${selEdge} setSelEdge=${setSelEdge}
          probs=${probs} lookups=${lookups} stats=${numbers ? (nodeStats.data && nodeStats.data.nodes) || {} : null} playAt=${playAt}
          view=${view} canvasRef=${canvasRef} worldRef=${worldRef} applyView=${applyView} zoomAt=${zoomAt} fit=${fit} layout=${layout}
          spaceDown=${spaceDown} commit=${commit} graphRef=${graphRef} setOutlet=${setOutlet} deleteEdge=${deleteEdge}
          openAdd=${setAddMenu} zoomPct=${zoomPct} />
        ${addMenu && html`<${AddMenu} at=${addMenu} onClose=${() => setAddMenu(null)}
          onPick=${(type) => { const a = addMenu; setAddMenu(null); addNode(type, a.wx, a.wy, a.from, a.key); }}
          onClear=${addMenu.hadTarget ? () => { const a = addMenu; setAddMenu(null); setOutlet(a.from, a.key, null); } : null} />`}
        ${!readOnly && html`<div class="fb-addbar">
          <${Button} variant="glass" icon="plus" onClick=${() => {
            const r = canvasRef.current.getBoundingClientRect(); const v = view.current;
            setAddMenu({ sx: 24, sy: 72, wx: (r.width / 2 - v.x) / v.k - NODE_W / 2, wy: (r.height / 2 - v.y) / v.k - 60, from: null, key: null });
          }}>Add a step<//>
          ${sel.size > 1 && html`<span class="fb-selcount">${plural([...sel].filter((s) => s !== TRIG_ID).length, 'step')} picked</span>
            <${Button} size="sm" variant="glass" icon="copy" onClick=${copySel}>Copy<//>
            <${Button} size="sm" variant="glass" icon="trash-2" onClick=${() => deleteNodes(new Set([...sel].filter((s) => s !== TRIG_ID)))}>Delete<//>`}
        </div>`}
        ${!graph.nodes.length && html`<div class="fb-empty"><${EmptyState} icon="workflow" title="This flow has no steps yet"
          action=${!readOnly && html`<${Button} variant="primary" icon="plus" onClick=${() => addNode('message', 80, 120, null, null)}>Add the first message<//>`}>
          Start with a message. Then drag from its dot to add what happens next.<//></div>`}
      </div>
      ${showInspector && html`<aside class=${cx('fb-side', wide && 'is-wide')} aria-label="Edit the step">
        ${trigSelected ? html`<div class="fb-side__scroll"><${TriggerPanel} flow=${flow} lookups=${lookups} readOnly=${readOnly}
            onChanged=${(f) => setFlow((o) => ({ ...o, ...f }))} openSheet=${setSheet} flowId=${flowId} /></div>`
          : html`
          ${!wide && html`<div class="fb-side__tabs"><${Segmented} full size="sm" value=${previewTab} label="Edit or preview"
            options=${[{ value: 'edit', label: 'Edit' }, { value: 'preview', label: 'Phone preview' }]} onChange=${setPreviewTab} /></div>`}
          <div class="fb-side__cols">
            ${(wide || previewTab === 'edit') && html`<div class="fb-side__scroll">
              <${Inspector} node=${selected} graph=${graph} ctx=${ctx} problems=${probs.get(selected.id)} isStart=${graph.start === selected.id}
                onChange=${updateNode} onConnect=${(key, t) => setOutlet(selected.id, key, t)}
                onNew=${(key, type) => { addNode(type, selected.x + NODE_W + 90, selected.y, selected.id, key); }}
                onDelete=${() => deleteNodes(new Set([selected.id]))} onDuplicate=${duplicateSel}
                onMakeStart=${() => commit({ ...graphRef.current, start: selected.id })} />
            </div>`}
            ${(wide || previewTab === 'preview') && html`<div class="fb-side__preview"><${NodePreview} node=${selected} ctx=${ctx} /></div>`}
          </div>`}
        <${IconButton} class="fb-side__close" icon="x" label="Close" variant="secondary" size="sm" onClick=${() => setSel(new Set())} />
      </aside>`}
      ${panel === 'play' && html`<aside class="fb-side fb-side--play" aria-label="Play">
        <div class="fb-side__head"><h2>Play it like a supporter</h2><${IconButton} icon="x" label="Close Play" variant="secondary" size="sm" onClick=${() => { setPanel(null); setPlayAt(null); }} /></div>
        <${Play} key=${graph.start} graph=${graph} ctx=${ctx} onAt=${setPlayAt} />
      </aside>`}
    </div>
    ${sheets()}
  </div>`;
}

function normalize(g) {
  const graph = g && typeof g === 'object' ? g : {};
  return { version: graph.version || 1, start: graph.start || null, nodes: Array.isArray(graph.nodes) ? graph.nodes.map((n) => ({ ...n, data: n.data || {} })) : [] };
}
function trigPos(g) {
  const s = g.nodes.find((n) => n.id === g.start) || g.nodes[0];
  return s ? { x: s.x - TRIG_W - 100, y: s.y } : { x: -TRIG_W - 100, y: 120 };
}

// ---------------------------------------------------------------------------------------------------------------------
// The canvas: pan and zoom with CSS transforms, connections in one SVG, steps as HTML cards.

function Canvas(props) {
  const {
    graph, flow, readOnly, sel, setSel, selEdge, setSelEdge, probs, lookups, stats, playAt, view, canvasRef, worldRef, applyView, zoomAt, fit,
    layout, spaceDown, commit, graphRef, setOutlet, deleteEdge, openAdd, zoomPct,
  } = props;
  const [drag, setDrag] = useState(null);                   // { ids, dx, dy }
  const [wire, setWire] = useState(null);                   // { from, key, x1, y1, x2, y2 }
  const [box, setBox] = useState(null);                     // marquee in screen coords
  const [layoutVer, setLayoutVer] = useState(0);
  const g = useRef({ mode: null });
  const pointers = useRef(new Map());
  const first = useRef(true);
  const selRef = useRef(sel); selRef.current = sel;

  // Measure the cards (sizes and where each outlet row sits) after every change to the steps.
  useLayoutEffect(() => {
    const w = worldRef.current;
    if (!w) return;
    let changed = false;
    const seen = new Set();
    for (const el of w.querySelectorAll('[data-node-id]')) {
      const id = el.getAttribute('data-node-id');
      seen.add(id);
      const outs = {};
      for (const o of el.querySelectorAll('[data-out]')) outs[o.getAttribute('data-out')] = o.offsetTop + o.offsetHeight / 2;
      const next = { w: el.offsetWidth, h: el.offsetHeight, outs };
      const prev = layout.current.get(id);
      if (!prev || prev.w !== next.w || prev.h !== next.h || JSON.stringify(prev.outs) !== JSON.stringify(outs)) { layout.current.set(id, next); changed = true; }
    }
    for (const id of [...layout.current.keys()]) if (!seen.has(id)) { layout.current.delete(id); changed = true; }
    if (changed) setLayoutVer((v) => v + 1);
    if (first.current) { first.current = false; requestAnimationFrame(() => fit(true)); }
  });

  // Wheel: pinch (or Ctrl + wheel) zooms around the pointer; two-finger scroll pans.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return undefined;
    const wheel = (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.0075), e.clientX - r.left, e.clientY - r.top);
      else {
        const v = view.current;
        const scale = e.deltaMode === 1 ? 16 : 1;
        if (e.shiftKey && !e.deltaX) v.x -= e.deltaY * scale; else { v.x -= e.deltaX * scale; v.y -= e.deltaY * scale; }
        applyView();
      }
    };
    c.addEventListener('wheel', wheel, { passive: false });
    applyView();
    return () => c.removeEventListener('wheel', wheel);
  }, []);

  const toWorld = (cx, cy) => {
    const r = canvasRef.current.getBoundingClientRect();
    const v = view.current;
    return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k };
  };

  const raf = useRef(0);
  const later = (fn) => { cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(fn); };

  const onPointerDown = (e) => {
    if (e.button === 2) return;
    const c = canvasRef.current;
    // Pressing on the canvas leaves any text box, so the builder's keys (undo, delete, copy) work straight away.
    if (!e.target.closest('input, textarea, select, [contenteditable]') && isTyping(document.activeElement)) document.activeElement.blur();
    if (!e.target.closest('button, a, input, textarea, select') && document.activeElement !== c) c.focus({ preventScroll: true });
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      g.current = { mode: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      setDrag(null); setWire(null); setBox(null);
      return;
    }
    const t = e.target;
    const dot = t.closest && t.closest('[data-dot]');
    const nodeEl = t.closest && t.closest('[data-node-id]');
    const edgeEl = t.closest && t.closest('[data-edge]');
    if (t.closest && t.closest('.fb-zoom, .fb-edge-del, button:not([data-dot]), a, input, select, textarea, label')) return;
    try { c.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
    const start = { x: e.clientX, y: e.clientY };
    if (spaceDown.current || e.button === 1) { g.current = { mode: 'pan', start, v0: { ...view.current }, moved: false }; c.classList.add('is-panning'); return; }
    if (dot && nodeEl) {
      const from = nodeEl.getAttribute('data-node-id');
      const key = dot.getAttribute('data-dot');
      const p = anchor(from, key);
      if (readOnly) { g.current = { mode: 'none' }; return; }
      g.current = { mode: 'wire', from, key, start, moved: false, target: dot.getAttribute('data-target') || null };
      setWire({ from, key, x1: p.x, y1: p.y, x2: p.x, y2: p.y });
      return;
    }
    if (edgeEl) {
      const [from, key] = edgeEl.getAttribute('data-edge').split('|');
      setSelEdge({ from, key, to: edgeEl.getAttribute('data-to') });
      setSel(new Set());
      g.current = { mode: 'none' };
      return;
    }
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node-id');
      const cur = selRef.current;
      let next = cur;
      if (e.shiftKey || e.metaKey || e.ctrlKey) { next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); }
      else if (!cur.has(id)) next = new Set([id]);
      setSel(next); setSelEdge(null);
      const ids = [...next].filter((x) => x !== TRIG_ID);
      g.current = { mode: readOnly || id === TRIG_ID || !ids.length ? 'none' : 'drag', start, ids, moved: false, k: view.current.k, clickId: id, toggled: e.shiftKey || e.metaKey || e.ctrlKey };
      return;
    }
    if (e.shiftKey && !readOnly) { g.current = { mode: 'box', start }; return; }
    g.current = { mode: 'pan', start, v0: { ...view.current }, moved: false, clear: true };
    c.classList.add('is-panning');
  };

  const onPointerMove = (e) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const s = g.current;
    if (!s || !s.mode || s.mode === 'none') return;
    if (s.mode === 'pinch') {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const r = canvasRef.current.getBoundingClientRect();
      zoomAt(d / s.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      const v = view.current; v.x += (a.x + b.x) / 2 - s.mx; v.y += (a.y + b.y) / 2 - s.my; applyView();
      s.d = d; s.mx = (a.x + b.x) / 2; s.my = (a.y + b.y) / 2;
      return;
    }
    const dx = e.clientX - s.start.x;
    const dy = e.clientY - s.start.y;
    if (!s.moved && Math.hypot(dx, dy) < 4) return;
    s.moved = true;
    if (s.mode === 'pan') { view.current.x = s.v0.x + dx; view.current.y = s.v0.y + dy; applyView(); return; }
    if (s.mode === 'drag') { const k = s.k; later(() => setDrag({ ids: new Set(s.ids), dx: dx / k, dy: dy / k })); return; }
    if (s.mode === 'wire') { const p = toWorld(e.clientX, e.clientY); later(() => setWire((w) => (w ? { ...w, x2: p.x, y2: p.y } : w))); return; }
    if (s.mode === 'box') {
      const r = canvasRef.current.getBoundingClientRect();
      later(() => setBox({ x1: s.start.x - r.left, y1: s.start.y - r.top, x2: e.clientX - r.left, y2: e.clientY - r.top }));
    }
  };

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    const s = g.current;
    g.current = { mode: null };
    canvasRef.current && canvasRef.current.classList.remove('is-panning');
    cancelAnimationFrame(raf.current);
    if (!s || !s.mode) return;
    if (s.mode === 'pinch') return;
    if (s.mode === 'pan') { if (!s.moved && s.clear) { setSel(new Set()); setSelEdge(null); } return; }
    if (s.mode === 'drag') {
      setDrag(null);
      if (!s.moved) { if (!s.toggled) setSel(new Set([s.clickId])); return; }
      const dx = (e.clientX - s.start.x) / s.k;
      const dy = (e.clientY - s.start.y) / s.k;
      const ids = new Set(s.ids);
      const gr = graphRef.current;
      commit({ ...gr, nodes: gr.nodes.map((n) => (ids.has(n.id) ? { ...n, x: Math.round((n.x + dx) / 8) * 8, y: Math.round((n.y + dy) / 8) * 8 } : n)) });
      return;
    }
    if (s.mode === 'wire') {
      setWire(null);
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const target = el && el.closest && el.closest('[data-node-id]');
      const tid = target && target.getAttribute('data-node-id');
      if (tid && tid !== TRIG_ID && (s.moved || tid !== s.from)) {
        if (tid === s.from && s.from !== TRIG_ID && !s.moved) return;
        setOutlet(s.from, s.key, tid);
        return;
      }
      const r = canvasRef.current.getBoundingClientRect();
      if (!s.moved) {
        if (s.target) { setSelEdge({ from: s.from, key: s.key, to: s.target }); setSel(new Set()); return; }
        const p = anchor(s.from, s.key);
        const v = view.current;
        openAdd({ sx: Math.min(r.width - 300, (p.x + 60) * v.k + v.x), sy: Math.max(8, Math.min(r.height - 420, (p.y - 20) * v.k + v.y)), wx: p.x + 90, wy: p.y - 30, from: s.from, key: s.key, hadTarget: !!s.target });
        return;
      }
      const p = toWorld(e.clientX, e.clientY);
      openAdd({ sx: Math.min(r.width - 300, e.clientX - r.left + 8), sy: Math.max(8, Math.min(r.height - 420, e.clientY - r.top - 20)), wx: p.x, wy: p.y - 30, from: s.from, key: s.key, hadTarget: !!s.target });
      return;
    }
    if (s.mode === 'box') {
      setBox(null);
      if (!s.moved) return;
      const a = toWorld(s.start.x, s.start.y);
      const b = toWorld(e.clientX, e.clientY);
      const [x1, x2] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const [y1, y2] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const ids = graphRef.current.nodes.filter((n) => { const l = layout.current.get(n.id) || { w: NODE_W, h: 120 }; return n.x < x2 && n.x + l.w > x1 && n.y < y2 && n.y + l.h > y1; }).map((n) => n.id);
      setSel(new Set(ids));
    }
  };

  const offset = (id) => (drag && drag.ids.has(id) ? { dx: drag.dx, dy: drag.dy } : null);
  const posOf = (n) => { const o = offset(n.id); return o ? { x: n.x + o.dx, y: n.y + o.dy } : { x: n.x, y: n.y }; };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const tp = trigPos(graph);
  const startNode = byId.get(graph.start);
  const tpos = startNode && offset(startNode.id) ? { x: tp.x + drag.dx, y: tp.y + drag.dy } : tp;

  function anchor(id, key) {
    if (id === TRIG_ID) { const l = layout.current.get(TRIG_ID) || { w: TRIG_W, outs: {} }; return { x: tpos.x + l.w, y: tpos.y + ((l.outs && l.outs.start) || 40) }; }
    const n = byId.get(id);
    if (!n) return { x: 0, y: 0 };
    const p = posOf(n);
    const l = layout.current.get(id) || { w: NODE_W, outs: {} };
    return { x: p.x + l.w, y: p.y + ((l.outs && l.outs[key]) || 40) };
  }
  const inlet = (id) => { const n = byId.get(id); const p = posOf(n); return { x: p.x, y: p.y + 27 }; };

  const es = graphEdges(graph);
  if (startNode) es.unshift({ from: TRIG_ID, key: 'start', to: startNode.id, kind: 'start' });
  const curve = (a, b) => {
    const dx = Math.max(56, Math.abs(b.x - a.x) * 0.5);
    const back = b.x < a.x + 20;
    const c1 = { x: a.x + dx, y: a.y };
    const c2 = { x: b.x - dx, y: b.y };
    if (back) { const lift = Math.max(80, Math.abs(b.y - a.y) * 0.3); return `M${a.x},${a.y} C${a.x + 120},${a.y} ${a.x + 120},${a.y + lift} ${(a.x + b.x) / 2},${(a.y + b.y) / 2 + lift / 2} S${b.x - 120},${b.y} ${b.x},${b.y}`; }
    return `M${a.x},${a.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.x},${b.y}`;
  };
  const isSelEdge = (e) => selEdge && selEdge.from === e.from && selEdge.key === e.key;
  const selEdgeMid = selEdge && (() => { const a = anchor(selEdge.from, selEdge.key); const b = selEdge.to && byId.get(selEdge.to) ? inlet(selEdge.to) : a; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; })();

  void layoutVer;
  // The lines' drawing area covers every step with room to spare (a zero-sized SVG is skipped by the browser's painter).
  const xs = [tpos.x, ...graph.nodes.map((n) => posOf(n).x)];
  const ys = [tpos.y, ...graph.nodes.map((n) => posOf(n).y)];
  if (wire) { xs.push(wire.x2); ys.push(wire.y2); }
  const bx = Math.floor(Math.min(...xs) - 600); const by = Math.floor(Math.min(...ys) - 600);
  const bw = Math.ceil(Math.max(...xs) + NODE_W + 1200 - bx); const bh = Math.ceil(Math.max(...ys) + 1400 - by);
  return html`<div class="fb-canvas" ref=${canvasRef} onPointerDown=${onPointerDown} onPointerMove=${onPointerMove} onPointerUp=${onPointerUp} onPointerCancel=${onPointerUp}
      role="application" aria-label="Flow canvas. Drag to move around, pinch or Ctrl and scroll to zoom." tabindex="-1">
    <div class="fb-world" ref=${worldRef}>
      <svg class="fb-edges" width=${bw} height=${bh} style=${{ left: `${bx}px`, top: `${by}px` }} aria-hidden="true"><g transform=${`translate(${-bx} ${-by})`}>
        ${es.map((e) => {
          if (!byId.has(e.to)) return null;
          const d = curve(anchor(e.from, e.key), inlet(e.to));
          const hot = playAt && (e.to === playAt || e.from === playAt);
          return html`<g key=${`${e.from}|${e.key}`} class=${cx('fb-edge', `is-${e.kind}`, isSelEdge(e) && 'is-sel', hot && 'is-hot', sel.has(e.from) && 'is-from', sel.has(e.to) && 'is-to')}
              data-edge=${`${e.from}|${e.key}`} data-to=${e.to}>
            <path class="fb-edge__hit" d=${d} />
            <path class="fb-edge__line" d=${d} />
          </g>`;
        })}
        ${wire && html`<path class="fb-wire" d=${curve({ x: wire.x1, y: wire.y1 }, { x: wire.x2, y: wire.y2 })} />`}
      </g></svg>
      <${TriggerCard} flow=${flow} pos=${tpos} selected=${sel.has(TRIG_ID)} hasStart=${!!startNode} readOnly=${readOnly} />
      ${graph.nodes.map((n) => html`<${NodeCard} key=${n.id} node=${n} x=${posOf(n).x} y=${posOf(n).y} selected=${sel.has(n.id)} isStart=${graph.start === n.id}
        problems=${probs.get(n.id)} lookups=${lookups} stats=${stats ? stats[n.id] || EMPTY_STATS : null} playing=${playAt === n.id} readOnly=${readOnly} dragging=${!!offset(n.id)} />`)}
      ${selEdge && selEdgeMid && !readOnly && html`<button type="button" class="fb-edge-del" style=${{ transform: `translate(${selEdgeMid.x - 16}px, ${selEdgeMid.y - 16}px)` }}
        aria-label="Remove this connection" title="Remove this connection" onClick=${() => deleteEdge(selEdge)}><${Icon} name="x" size=${16} /></button>`}
    </div>
    ${box && html`<div class="fb-box" style=${{ left: `${Math.min(box.x1, box.x2)}px`, top: `${Math.min(box.y1, box.y2)}px`, width: `${Math.abs(box.x2 - box.x1)}px`, height: `${Math.abs(box.y2 - box.y1)}px` }}></div>`}
    <div class="fb-zoom" role="toolbar" aria-label="Zoom">
      <${IconButton} icon="minus" label="Zoom out" size="sm" onClick=${() => zoomAt(1 / 1.25)} />
      <${ZoomPct} subs=${zoomPct} view=${view} onClick=${() => fit()} />
      <${IconButton} icon="plus" label="Zoom in" size="sm" onClick=${() => zoomAt(1.25)} />
      <${IconButton} icon="maximize-2" label="Fit to screen" size="sm" onClick=${fit} />
    </div>
    <p class="fb-tip" aria-hidden="true">${readOnly ? 'Drag to look around. Click a step to see it.' : 'Drag from a dot to add the next step. Shift and drag to pick several.'}</p>
  </div>`;
}

const EMPTY_STATS = { entered: 0, sent: 0, clicked: 0, replied: 0, raised_cents: 0, outlets: {} };

// ---------------------------------------------------------------------------------------------------------------------
// Cards on the canvas. Class components so a card only re-draws when its own step changes.

const same = (a, b) => {
  for (const k in a) if (a[k] !== b[k]) return false;
  for (const k in b) if (!(k in a)) return false;
  return true;
};

class NodeCard extends Component {
  shouldComponentUpdate(next) { return !same(this.props, next); }
  render({ node, x, y, selected, isStart, problems, lookups, stats, playing, dragging }) {
    const t = typeInfo(node.type);
    const errs = (problems || []).filter((p) => p.level === 'error').length;
    const warns = (problems || []).length - errs;
    return html`<div class=${cx('fb-node', selected && 'is-sel', isStart && 'is-start', errs && 'has-error', !errs && warns && 'has-warn', playing && 'is-playing', dragging && 'is-dragging')}
        data-node-id=${node.id} data-tone=${t.tone} style=${{ transform: `translate3d(${x}px, ${y}px, 0)` }}>
      <span class="fb-node__in" aria-hidden="true"></span>
      <header class="fb-node__head">
        <${Tile} icon=${t.icon} tone=${t.tone} size=${28} />
        <div class="fb-node__titles"><strong>${nodeTitle(node)}</strong><span>${t.short}${isStart ? ', first step' : ''}</span></div>
        ${(errs || warns) ? html`<span class=${cx('fb-node__flag', errs ? 'is-error' : 'is-warn')} title=${(problems || []).map((p) => p.message).join('\n')}>
          <${Icon} name=${errs ? 'circle-alert' : 'info'} size=${14} />${errs + warns}</span>` : null}
      </header>
      <div class="fb-node__body">${nodeBody(node, lookups)}</div>
      ${outRows(node, stats)}
      ${stats && html`<div class="fb-node__stats" aria-label="Numbers for this step">
        <span><b>${num(stats.entered || 0)}</b>entered</span>
        ${node.type === 'message' || node.type === 'ask' ? html`<span><b>${num(stats.sent || 0)}</b>sent</span>` : null}
        ${node.type === 'message' ? html`<span><b>${num(stats.clicked || 0)}</b>tapped</span>` : null}
        ${node.type === 'ask' || node.type === 'ai' ? html`<span><b>${num(stats.replied || 0)}</b>replied</span>` : null}
        ${stats.raised_cents ? html`<span class="is-money"><b>${money(stats.raised_cents)}</b>raised</span>` : null}
      </div>`}
    </div>`;
  }
}

function clamp(s, n = 140) { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}...` : t; }

function nodeBody(node, lookups) {
  const d = node.data || {};
  const tx = (s) => clamp(previewText(s, lookups));
  switch (node.type) {
    case 'message': {
      const parts = d.parts || [];
      if (!parts.length) return html`<p class="fb-muted">Nothing written yet</p>`;
      return parts.slice(0, 3).map((p, i) => (p.kind === 'text'
        ? html`<p key=${i} class=${cx('fb-bubble', !p.text && 'is-empty')}>${p.text ? tx(p.text) : 'Write the message'}</p>`
        : p.kind === 'image'
          ? (p.url ? html`<img key=${i} class="fb-thumb" src=${p.url} alt="" loading="lazy" />` : html`<p key=${i} class="fb-muted"><${Icon} name="image" size=${14} /> Picture not added yet</p>`)
          : html`<div key=${i} class="fb-cardp">${p.image_url && html`<img src=${p.image_url} alt="" loading="lazy" />`}<strong>${clamp(p.title || 'Card title', 60)}</strong>${p.subtitle && html`<span>${clamp(p.subtitle, 60)}</span>`}</div>`));
    }
    case 'ask': {
      const save = d.save_to ? ` Saved to ${String(d.save_to).replace(/_/g, ' ')}.` : '';
      return html`<p class="fb-bubble">${tx(d.prompt) || 'Write the question'}</p><p class="fb-muted">Expects ${({ text: 'any text', email: 'an email', phone: 'a phone number', zip: 'a ZIP code', number: 'a number', date: 'a date', yes_no: 'yes or no' })[d.validate || 'text']}.${save}</p>`;
    }
    case 'condition': return html`<p class="fb-plain">${clamp(rulesWords(d.rules, lookups), 160)}</p>`;
    case 'split': return html`<div class="fb-splitbar">${(d.branches || []).map((b, i) => html`<span key=${b.id || i} style=${{ flexGrow: Math.max(1, Number(b.weight) || 0) }}>${b.label}</span>`)}</div>`;
    case 'delay': return html`<p class="fb-plain"><${Icon} name="timer" size=${14} /> ${delayWords(d)}</p>`;
    case 'action': return (d.actions || []).length ? html`<ul class="fb-list">${d.actions.slice(0, 4).map((a, i) => html`<li key=${i}>${actionWords(a, lookups)}</li>`)}${d.actions.length > 4 ? html`<li>and ${d.actions.length - 4} more</li>` : null}</ul>` : html`<p class="fb-muted">Nothing to do yet</p>`;
    case 'ai': return html`<p class="fb-plain">${clamp(d.instructions || 'No instructions yet', 120)}</p>`;
    case 'follow_gate': return html`<p class="fb-bubble">${tx(d.prompt)}</p>`;
    case 'comment_reply': return html`<p class="fb-plain">"${clamp((d.variants || [])[0] || '', 80)}"${(d.variants || []).length > 1 ? html` <span class="fb-muted">and ${(d.variants || []).length - 1} more</span>` : null}</p>`;
    case 'handoff': return html`<p class="fb-bubble">${tx(d.message || 'Someone from the team will reply soon.')}</p>${d.assign_to && html`<p class="fb-muted">Assigned to ${((lookups.teammates || []).find((u) => u.id === d.assign_to) || {}).name || 'a teammate'}</p>`}`;
    case 'start_flow': return html`<p class="fb-plain">${summary(node, lookups)}</p>`;
    case 'end': return html`<p class="fb-muted">The flow ends here</p>`;
    default: return null;
  }
}

function outRows(node, stats) {
  const rows = [];
  const o = outlets(node);
  const statFor = (x) => (stats && stats.outlets ? stats.outlets[x.stat || x.key] ?? stats.outlets[x.key] : undefined);
  const dot = (x) => html`<span class="fb-out__label">${x.label}</span>
    ${stats && statFor(x) != null ? html`<span class="fb-out__n">${num(statFor(x))}</span>` : null}
    <button type="button" class=${cx('fb-dot', x.target && 'is-on')} data-dot=${x.key} data-target=${x.target || ''} aria-label=${`Connect "${x.label}" to a step`}></button>`;
  if (node.type === 'message') {
    const d = node.data || {};
    for (const b of d.buttons || []) {
      if ((b.action || 'next') === 'next') { const x = o.find((y) => y.key === `button:${b.id}`); rows.push(html`<div key=${x.key} class="fb-out is-button" data-out=${x.key}>${dot(x)}</div>`); }
      else rows.push(html`<div key=${b.id} class="fb-out is-button is-static"><span class="fb-out__label"><${Icon} name=${b.action === 'donate' ? 'heart' : 'external-link'} size=${13} />${b.title || 'Button'}${b.action === 'donate' && b.amount_cents ? ` (${money(b.amount_cents)}${b.recurring ? ' monthly' : ''})` : ''}</span></div>`);
    }
    const quick = o.filter((x) => x.kind === 'quick');
    if (quick.length) rows.push(html`<div key="qh" class="fb-out__head">Quick replies</div>`);
    for (const x of quick) rows.push(html`<div key=${x.key} class="fb-out is-quick" data-out=${x.key}>${dot(x)}</div>`);
    for (const x of o.filter((y) => y.kind !== 'quick' && y.kind !== 'button')) rows.push(html`<div key=${x.key} class=${cx('fb-out', `is-${x.kind}`)} data-out=${x.key}>${dot(x)}</div>`);
  } else for (const x of o) rows.push(html`<div key=${x.key} class=${cx('fb-out', `is-${x.kind}`)} data-out=${x.key}>${dot(x)}</div>`);
  return rows.length ? html`<div class="fb-node__outs">${rows}</div>` : null;
}

class TriggerCard extends Component {
  shouldComponentUpdate(next) { return !same(this.props, next); }
  render({ flow, pos, selected, hasStart }) {
    const list = flow.triggers || [];
    return html`<div class=${cx('fb-node fb-trig', selected && 'is-sel')} data-node-id=${TRIG_ID} style=${{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` }}>
      <header class="fb-node__head">
        <${Tile} icon="zap" tone="lavender" size=${28} />
        <div class="fb-node__titles"><strong>When this starts</strong><span>${list.length ? plural(list.length, 'trigger') : 'No triggers yet'}</span></div>
      </header>
      <div class="fb-node__body">
        ${list.length ? html`<ul class="fb-trig__list">${list.slice(0, 5).map((t) => html`<li key=${t.id} class=${cx(!t.enabled && 'is-off')}>
            <${Icon} name=${(TRIGGER[t.kind] || {}).icon || 'zap'} size=${14} /><span>${t.summary}${t.enabled ? '' : ' (off)'}</span></li>`)}</ul>`
          : html`<p class="fb-muted">Click here to choose what starts this flow, like a comment with a word on your post.</p>`}
      </div>
      <div class="fb-node__outs"><div class="fb-out is-start" data-out="start">
        <span class="fb-out__label">${hasStart ? 'Then' : 'Connect the first step'}</span>
        <button type="button" class=${cx('fb-dot', hasStart && 'is-on')} data-dot="start" aria-label="Connect the first step"></button>
      </div></div>
    </div>`;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The "what comes next" menu (from an outlet, or Add a step).

function AddMenu({ at, onPick, onClose, onClear }) {
  const ref = useRef(null);
  useEffect(() => {
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => document.addEventListener('pointerdown', away), 0);
    document.addEventListener('keydown', esc);
    const first = ref.current && ref.current.querySelector('button');
    if (first) first.focus();
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, []);
  return html`<div class="fb-addmenu" ref=${ref} style=${{ left: `${Math.max(8, at.sx)}px`, top: `${Math.max(8, at.sy)}px` }} role="menu" aria-label="Add a step">
    <p class="fb-addmenu__title">${at.from ? 'What happens next?' : 'Add a step'}</p>
    ${TYPES.map((t) => html`<button key=${t.type} type="button" role="menuitem" class="fb-addmenu__item" onClick=${() => onPick(t.type)}>
      <${Tile} icon=${t.icon} tone=${t.tone} size=${30} /><span><strong>${t.label}</strong><small>${t.hint}</small></span></button>`)}
    ${onClear && html`<button type="button" role="menuitem" class="fb-addmenu__item is-clear" onClick=${onClear}><${Icon} name="x" size=${18} /><span><strong>Remove this connection</strong></span></button>`}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Find a step (search by its name or words).

function FindStep({ graph, lookups, onPick }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return graph.nodes.filter((n) => `${nodeTitle(n)} ${summary(n, lookups)} ${typeInfo(n.type).label}`.toLowerCase().includes(s)).slice(0, 8);
  }, [q, graph]);
  return html`<div class="fb-find">
    <${Input} value=${q} icon="search" placeholder="Find a step" aria-label="Find a step" clearable
      onInput=${(v) => { setQ(v); setOpen(true); }} onFocus=${() => setOpen(true)} onBlur=${() => setTimeout(() => setOpen(false), 150)}
      onEnter=${() => { if (hits[0]) { onPick(hits[0].id); setOpen(false); } }} />
    ${open && q.trim() && html`<div class="fb-find__list" role="listbox">
      ${hits.length ? hits.map((n) => html`<button key=${n.id} type="button" role="option" class="fb-find__hit" onMouseDown=${(e) => e.preventDefault()} onClick=${() => { onPick(n.id); setOpen(false); }}>
        <${Tile} icon=${typeInfo(n.type).icon} tone=${typeInfo(n.type).tone} size=${24} /><span><strong>${nodeTitle(n)}</strong><small>${clamp(summary(n, lookups), 60)}</small></span></button>`)
        : html`<p class="fb-muted">No step matches "${q}".</p>`}
    </div>`}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The phone list editor.

function PhoneList({ graph, flow, probs, lookups, readOnly, stats, onOpen, onTriggers, onAdd }) {
  const { reachable, unreachable } = orderNodes(graph);
  const row = (n) => {
    const t = typeInfo(n.type);
    const p = probs.get(n.id) || [];
    const errs = p.filter((x) => x.level === 'error').length;
    const s = stats && stats[n.id];
    return html`<li key=${n.id}><button type="button" class="fb-prow" onClick=${() => onOpen(n.id)}>
      <${Tile} icon=${t.icon} tone=${t.tone} size=${36} />
      <span class="fb-prow__text"><strong>${nodeTitle(n)}${graph.start === n.id ? html` <${Badge}>First step<//>` : ''}</strong>
        <small>${clamp(summary(n, lookups), 90)}</small>
        ${s && html`<small class="fb-prow__n">${num(s.entered || 0)} entered${s.clicked ? `, ${num(s.clicked)} tapped` : ''}${s.raised_cents ? `, ${money(s.raised_cents)} raised` : ''}</small>`}
      </span>
      ${p.length > 0 && html`<span class=${cx('fb-node__flag', errs ? 'is-error' : 'is-warn')}><${Icon} name=${errs ? 'circle-alert' : 'info'} size=${14} />${p.length}</span>`}
      <${Icon} name="chevron-right" size=${18} class="fb-prow__chev" />
    </button></li>`;
  };
  const trig = flow.triggers || [];
  return html`<div class="fb-plist">
    <button type="button" class="fb-prow fb-prow--trig" onClick=${onTriggers}>
      <${Tile} icon="zap" tone="lavender" size=${36} />
      <span class="fb-prow__text"><strong>When this starts</strong><small>${trig.length ? trig.map((t) => t.summary).join('; ') : 'No triggers yet. Tap to add one.'}</small></span>
      <${Icon} name="chevron-right" size=${18} class="fb-prow__chev" />
    </button>
    <h3 class="fb-plist__h">Steps, in order</h3>
    ${reachable.length ? html`<ol class="fb-plist__list">${reachable.map(row)}</ol>` : html`<p class="fb-muted">No steps are joined to the start yet.</p>`}
    ${unreachable.length > 0 && html`<h3 class="fb-plist__h">Not joined up yet</h3><ul class="fb-plist__list">${unreachable.map(row)}</ul>`}
    ${!readOnly && html`<${Menu} label="Add a step" width=${280} trigger=${html`<${Button} full variant="primary" icon="plus">Add a step<//>`}
      items=${TYPES.map((t) => ({ label: t.label, icon: t.icon, onClick: () => onAdd(t.type) }))} />`}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Triggers: the list (with switches) and the editor.

function TriggerPanel({ flow, lookups, readOnly, onChanged, openSheet, flowId }) {
  const list = flow.triggers || [];
  const toggle = async (t, on) => {
    try {
      await api.patch(`/api/flows/triggers/${t.id}`, { enabled: on });
      onChanged({ triggers: list.map((x) => (x.id === t.id ? { ...x, enabled: on } : x)) });
      toast(on ? 'Trigger switched on' : 'Trigger switched off');
    } catch (_) { /* toast */ }
  };
  const remove = async (t) => {
    if (!(await confirm({ title: 'Remove this trigger?', body: t.summary, confirmLabel: 'Remove', danger: true }))) return;
    try { await api.del(`/api/flows/triggers/${t.id}`); onChanged({ triggers: list.filter((x) => x.id !== t.id) }); toast('Trigger removed'); } catch (_) { /* toast */ }
  };
  void flowId;
  return html`<div class="fb-insp">
    <div class="fb-insp__head"><${Tile} icon="zap" tone="lavender" size=${36} /><div class="fb-insp__titles"><strong class="fb-insp__name">When this starts</strong>
      <span class="fb-insp__kind">${flow.status === 'live' ? 'The flow is live, so switched-on triggers work now.' : 'Triggers work once the flow is published.'}</span></div></div>
    ${list.length === 0 && html`<p class="fb-hint fb-insp__pad">Nothing starts this flow yet. Add a trigger, like a comment with a word on your post.</p>`}
    <ul class="fb-triglist">
      ${list.map((t) => html`<li key=${t.id} class="fb-triglist__row">
        <${Tile} icon=${(TRIGGER[t.kind] || {}).icon || 'zap'} size=${30} />
        <div class="fb-triglist__text"><strong>${(TRIGGER[t.kind] || {}).label || t.kind}</strong><span>${t.summary}</span>
          ${t.hits ? html`<small>Started it ${plural(t.hits, 'time')}${t.last_hit_at ? `, last ${relTime(t.last_hit_at)}` : ''}</small>` : null}</div>
        <${Toggle} checked=${!!t.enabled} disabled=${readOnly} label=${`Switch ${t.enabled ? 'off' : 'on'}: ${t.summary}`} class="fb-triglist__switch" onChange=${(v) => toggle(t, v)} />
        ${!readOnly && html`<${Menu} label="Trigger options" align="end" trigger=${html`<${IconButton} icon="ellipsis" label="Trigger options" size="sm" />`}
          items=${[{ label: 'Edit', icon: 'pencil', onClick: () => openSheet({ trigger: t }) }, { label: 'Remove', icon: 'trash-2', danger: true, onClick: () => remove(t) }]} />`}
      </li>`)}
    </ul>
    ${!readOnly && list.length < 20 && html`<div class="fb-insp__pad"><${Button} full icon="plus" onClick=${() => openSheet({ trigger: null })}>Add a trigger<//></div>`}
  </div>`;
}

// The saved words plus whatever is still typed in the box, so a word nobody pressed Add on is not lost.
const withTyped = (list, typed) => [...new Set([...(list || []), ...String(typed || '').split(',').map((s) => s.trim()).filter(Boolean)])].slice(0, 30);

function Words({ value, onChange, placeholder, label, onDraft }) {
  const [draft, setText] = useState('');
  const setDraft = (v) => { setText(v); if (onDraft) onDraft(v); };
  const add = () => {
    if (!draft.split(',').some((s) => s.trim())) return;
    onChange(withTyped(value, draft));
    setDraft('');
  };
  return html`<div class="fb-words">
    <div class="fb-chips">${(value || []).map((w) => html`<${Chip} key=${w} onRemove=${() => onChange(value.filter((x) => x !== w))}>${w}<//>`)}</div>
    <div class="fb-inline"><${Input} value=${draft} placeholder=${placeholder} aria-label=${label} onInput=${setDraft} onEnter=${add} /><${Button} size="sm" onClick=${add} disabled=${!draft.trim()}>Add<//></div>
  </div>`;
}

function TriggerSheet({ open, trigger, onClose, flowId, lookups, onSaved }) {
  const editing = !!(trigger && trigger.id);
  const [kind, setKind] = useState(null);
  const [config, setConfig] = useState({});
  const [channel, setChannel] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState({});
  const typing = (k) => (v) => setTyped((t) => ({ ...t, [k]: v }));
  useEffect(() => {
    if (!open) return;
    setTyped({});
    setKind(editing ? trigger.kind : null);
    setConfig(editing ? { ...(trigger.config || {}) } : {});
    setChannel(editing ? trigger.channel_id || '' : '');
    setEnabled(editing ? !!trigger.enabled : true);
  }, [open, trigger && trigger.id]);
  const pick = (k) => {
    setTyped({});
    setKind(k);
    const base = {
      keyword: { match: 'contains', keywords: [], exclude: [] },
      comment: { posts: 'any', match: 'contains', keywords: [], exclude: [], once_per_person: true, public_replies: ['Sent you a DM!', 'Check your messages!'] },
      story_reply: { keywords: [] }, live_comment: { keywords: [] }, default_reply: { cooldown_hours: 12 }, ref_link: { ref: '' }, ice_breaker: { question: '' }, menu: { title: '' },
    }[k] || {};
    setConfig(base);
  };
  const set = (p) => setConfig((c) => ({ ...c, ...p }));
  const full = { ...config };
  for (const k of ['keywords', 'exclude', 'public_replies']) if (String(typed[k] || '').trim()) full[k] = withTyped(config[k], typed[k]);
  const submit = async () => {
    setBusy(true);
    try {
      const body = { config: full, channel_id: channel || null, enabled };
      if (editing) await api.patch(`/api/flows/triggers/${trigger.id}`, body);
      else await api.post(`/api/flows/${flowId}/triggers`, { kind, ...body });
      toast(editing ? 'Trigger saved' : 'Trigger added');
      onSaved();
    } catch (_) { /* toast */ } finally { setBusy(false); }
  };
  const channels = lookups.channels || [];
  const canSave = kind && !(kind === 'keyword' && !(full.keywords || []).length) && !(kind === 'ref_link' && !String(config.ref || '').trim())
    && !(kind === 'ice_breaker' && !String(config.question || '').trim()) && !(kind === 'menu' && !String(config.title || '').trim());
  return html`<${Sheet} open=${open} onClose=${onClose} title=${editing ? 'Edit the trigger' : kind ? (TRIGGER[kind] || {}).label : 'What starts this flow?'} size="md"
    footer=${kind && html`<div class="fb-sheetfoot">
      ${!editing && html`<${Button} variant="ghost" onClick=${() => setKind(null)}>Back<//>`}<span style="flex:1"></span>
      <${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!canSave} onClick=${submit}>${editing ? 'Save' : 'Add trigger'}<//></div>`}>
    ${!kind ? html`<div class="fb-trigpick">${TRIGGERS.map((t) => html`<button key=${t.kind} type="button" class="fb-trigpick__item" onClick=${() => pick(t.kind)}>
        <${Tile} icon=${t.icon} size=${34} /><span><strong>${t.label}</strong><small>${t.hint}</small></span></button>`)}</div>`
      : html`<div class="fb-stack">
        ${(kind === 'keyword' || kind === 'comment') && html`<${Field} label="Match"><${Segmented} size="sm" full value=${config.match || 'contains'} label="How words match"
          options=${[{ value: 'contains', label: 'Contains' }, { value: 'is', label: 'Is exactly' }, { value: 'starts_with', label: 'Starts with' }]} onChange=${(v) => set({ match: v })} /><//>`}
        ${['keyword', 'comment', 'story_reply', 'live_comment'].includes(kind) && html`<${Field} label="Words" hint=${kind === 'keyword' ? 'Capitals do not matter.' : 'Leave empty to answer every one.'}>
          <${Words} value=${config.keywords} label="Add a word" onDraft=${typing('keywords')} placeholder=${kind === 'comment' ? 'VOLUNTEER' : 'rally'} onChange=${(v) => set({ keywords: v })} /><//>`}
        ${(kind === 'keyword' || kind === 'comment') && html`<${Field} label="But not when it has" optional><${Words} value=${config.exclude} label="Add a word to leave out" onDraft=${typing('exclude')} placeholder="unsubscribe" onChange=${(v) => set({ exclude: v })} /><//>`}
        ${kind === 'comment' && html`<${PostPicker} value=${config.posts} channels=${channels} onChange=${(v) => set({ posts: v })} />
          <${Toggle} checked=${config.once_per_person !== false} label="Only once per person" hint="Someone who comments again does not get the DM twice." onChange=${(v) => set({ once_per_person: v })} />
          <${Field} label="Public replies under the comment" hint="We rotate them. Leave empty to reply only by DM.">
            <${Words} value=${config.public_replies} label="Add a public reply" onDraft=${typing('public_replies')} placeholder="Sent! Check your DMs." onChange=${(v) => set({ public_replies: v })} /><//>`}
        ${kind === 'default_reply' && html`<${Field} label="At most once every" hint="So people are not answered again and again.">
          <${Select} value=${String(config.cooldown_hours ?? 12)} options=${[1, 6, 12, 24, 72].map((h) => ({ value: String(h), label: `${h} hours` }))} onChange=${(v) => set({ cooldown_hours: Number(v) })} /><//>`}
        ${kind === 'ref_link' && html`<${Field} label="The word in your link" hint="Letters and numbers. People who open the link or scan the code start this flow.">
          <${Input} value=${config.ref || ''} placeholder="rally" onInput=${(v) => set({ ref: v.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) })} /><//>
          ${config.ref && channels.filter((c) => c.kind === 'instagram' && c.username).map((c) => html`<p key=${c.id} class="fb-hint">Your Instagram link: ig.me/m/${c.username}?ref=${config.ref}</p>`)}`}
        ${kind === 'ice_breaker' && html`<${Field} label="The question people can tap"><${Input} value=${config.question || ''} placeholder="How can I volunteer?" onInput=${(v) => set({ question: v.slice(0, 80) })} /><//>`}
        ${kind === 'menu' && html`<${Field} label="Menu item"><${Input} value=${config.title || ''} placeholder="Volunteer" onInput=${(v) => set({ title: v.slice(0, 30) })} /><//>`}
        ${(kind === 'story_mention' || kind === 'welcome') && html`<p class="fb-hint">${(TRIGGER[kind] || {}).hint} There is nothing else to set.</p>`}
        ${channels.length > 1 && html`<${Field} label="Which account"><${Select} value=${channel} onChange=${setChannel}
          options=${[{ value: '', label: 'Every connected account' }, ...channels.map((c) => ({ value: c.id, label: `${c.name} (${c.kind === 'instagram' ? 'Instagram' : c.kind === 'messenger' ? 'Facebook' : 'phone simulator'})` }))]} /><//>`}
        <${Toggle} checked=${enabled} label="Switched on" onChange=${setEnabled} />
      </div>`}
  <//>`;
}

function PostPicker({ value, channels, onChange }) {
  const chosen = Array.isArray(value) ? value : null;
  const usable = channels.filter((c) => c.kind === 'instagram' || c.kind === 'messenger' || c.kind === 'simulator');
  const [ch, setCh] = useState(usable[0] ? usable[0].id : '');
  const posts = useApi(chosen && ch ? `/api/channels/${encodeURIComponent(ch)}/posts` : null, { quiet: true });
  const items = (posts.data && posts.data.items) || [];
  return html`<${Field} label="Which posts">
    <${Segmented} size="sm" full value=${chosen ? 'some' : 'any'} label="Which posts" options=${[{ value: 'any', label: 'Any post' }, { value: 'some', label: 'Chosen posts' }]}
      onChange=${(v) => onChange(v === 'any' ? 'any' : [])} />
    ${chosen && html`<div class="fb-posts">
      ${usable.length > 1 && html`<${Select} value=${ch} options=${usable.map((c) => ({ value: c.id, label: c.name }))} onChange=${setCh} aria-label="Account" />`}
      ${!usable.length ? html`<p class="fb-hint">Connect Instagram or Facebook on Settings, Connections to pick posts.</p>`
        : posts.loading && !posts.data ? html`<${Skeleton} h=${90} />`
          : posts.error ? html`<p class="fb-hint">We could not load the posts. ${posts.error.message}</p>`
            : !items.length ? html`<p class="fb-hint">No posts found on this account yet.</p>`
              : html`<div class="fb-posts__grid">${items.slice(0, 24).map((p) => {
                const on = chosen.includes(p.external_id);
                return html`<button key=${p.external_id} type="button" class=${cx('fb-post', on && 'is-on')} aria-pressed=${on}
                  onClick=${() => onChange(on ? chosen.filter((x) => x !== p.external_id) : [...chosen, p.external_id])}>
                  ${p.thumb_url ? html`<img src=${p.thumb_url} alt="" loading="lazy" />` : html`<span class="fb-post__ph"><${Icon} name="image" size=${18} /></span>`}
                  <span class="fb-post__cap">${clamp(p.caption || 'No caption', 50)}</span>
                  ${on && html`<span class="fb-post__tick"><${Icon} name="check" size=${14} /></span>`}
                </button>`;
              })}</div>`}
      ${chosen.length > 0 && html`<p class="fb-hint">${plural(chosen.length, 'post')} picked.</p>`}
    </div>`}
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sheets: problems, publish, versions.

function ProblemsSheet({ open, onClose, problems, byId, onPick }) {
  const list = (problems && problems.problems) || [];
  return html`<${Sheet} open=${open} onClose=${onClose} title="Problems" subtitle=${list.length ? 'Fix the red ones before publishing. The others are worth a look.' : ''} size="md">
    ${!list.length ? html`<${EmptyState} icon="check" title="Nothing to fix">Every step is connected and within Meta's limits.<//>`
      : html`<ul class="fb-plistp">${list.map((p, i) => {
        const n = p.node_id && byId.get(p.node_id);
        return html`<li key=${i}><button type="button" class=${cx('fb-problem-row', `is-${p.level}`)} onClick=${() => (n ? onPick(n.id) : onClose())} disabled=${!n}>
          <${Icon} name=${p.level === 'error' ? 'circle-alert' : 'info'} size=${18} />
          <span><strong>${n ? nodeTitle(n) : 'The whole flow'}</strong><small>${p.message}</small></span>
          ${n && html`<${Icon} name="chevron-right" size=${16} />`}
        </button></li>`;
      })}</ul>`}
  <//>`;
}

function PublishSheet({ open, onClose, flow, graph, problems, onPublish, onPick }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setNote(''); }, [open]);
  const list = (problems && problems.problems) || [];
  const errs = list.filter((p) => p.level === 'error');
  const warns = list.length - errs.length;
  const trig = flow.triggers || [];
  const on = trig.filter((t) => t.enabled);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return html`<${Sheet} open=${open} onClose=${onClose} title=${flow.status === 'live' ? 'Publish your changes?' : 'Publish this flow?'} size="md"
    footer=${html`<div class="fb-sheetfoot"><span style="flex:1"></span><${Button} onClick=${onClose}>Not yet<//>
      <${Button} variant="primary" icon="send" loading=${busy} disabled=${errs.length > 0} onClick=${async () => { setBusy(true); await onPublish(note.trim()); setBusy(false); }}>Publish<//></div>`}>
    ${errs.length > 0 ? html`<${Callout} tone="bad" icon="circle-alert" title=${`Fix ${plural(errs.length, 'problem')} first`}>
        <ul class="fb-plistp">${errs.map((p, i) => html`<li key=${i}><button type="button" class="fb-link" onClick=${() => p.node_id && onPick(p.node_id)}>${p.node_id && byId.get(p.node_id) ? `${nodeTitle(byId.get(p.node_id))}: ` : ''}${p.message}</button></li>`)}</ul><//>`
      : html`<div class="fb-golive">
        <p>This is what goes live:</p>
        <ul>
          <li><${Icon} name="workflow" size=${16} />${plural(graph.nodes.length, 'step')}, starting with "${graph.start && byId.get(graph.start) ? nodeTitle(byId.get(graph.start)) : 'nothing'}"</li>
          <li><${Icon} name="zap" size=${16} />${on.length ? `${plural(on.length, 'trigger')} switched on: ${on.map((t) => t.summary).join('; ')}` : 'No triggers are switched on, so it only starts from a broadcast, a sequence or another flow'}</li>
          ${flow.status === 'live' && html`<li><${Icon} name="repeat" size=${16} />Replaces version ${flow.version}. People already in it finish the version they started.</li>`}
          ${warns > 0 && html`<li><${Icon} name="info" size=${16} />${plural(warns, 'note')} worth a look (it can still go live)</li>`}
        </ul>
        <p class="fb-hint">Nothing is sent by publishing. Messages only go to people who trigger the flow, inside Meta's rules.</p>
        <${Field} label="What changed" optional hint="A short note for version history."><${Input} value=${note} placeholder="New wording for the welcome" onInput=${setNote} /><//>
      </div>`}
  <//>`;
}

function VersionsSheet({ open, onClose, flowId, readOnly, onRestore, current }) {
  const v = useApi(open ? `/api/flows/${flowId}/versions` : null, { live: ['flows.flow.changed'] });
  const items = (v.data && v.data.items) || [];
  return html`<${Sheet} open=${open} onClose=${onClose} title="Version history" subtitle="Every time the flow was published." size="md">
    ${v.loading && !v.data ? html`<${Skeleton} lines=${4} />`
      : !items.length ? html`<${EmptyState} icon="clock" title="Not published yet">When you publish, each version is kept here so you can go back to it.<//>`
        : html`<ul class="fb-versions">${items.map((x) => html`<li key=${x.version} class="fb-versions__row">
          <div><strong>Version ${x.version}${x.version === current ? html` <${Badge} tone="good">Live<//>` : ''}</strong>
            <span>${x.note || 'No note'}</span>
            <small>${dateTime(x.published_at)}${x.published_by_name ? ` by ${x.published_by_name}` : ''}, ${plural(x.runs || 0, 'person', 'people')} went through it</small></div>
          ${!readOnly && html`<${Button} size="sm" onClick=${() => onRestore(x.version)}>Use as draft<//>`}
        </li>`)}</ul>`}
  <//>`;
}
