// Studio: Euclidean's built-in editor. Same project model as Velo (projects open in either),
// Premiere-style layout: project bin + effects, program monitor, effect controls, multi-track timeline.
import { html, useRoute, useState, useEffect, useRef, useMemo, useCallback, useStore, useApi, navigate, Button, Seg, Toggle, Empty, Loading, Modal, Field, act, toast, closeToast, openMenu, confirmDialog, promptDialog, useEvent } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { play as sfx } from '../lib/sound.js';
import { tc, ago, dur } from '../lib/format.js';
import { FONT_GROUPS, HEAVY } from '../lib/fonts.js';
import { FormatFields, useFormats } from './compress.js';
import { LOOKS } from './clip.js';
import { RETRO_EFFECTS, RETRO_IDS, retroLook, retroOverlay } from '../lib/retro.js';
import { TRANSITIONS, transitionFx, cutPairs, titleFrame, fxCanvas, needsOffscreen, shaped, isPush, DIPS, transDur, fitTrans } from '../lib/transitions.js';

// ------------------------------------------------------------ Velo effect registry (mirrors src/effects/Effects.cpp)
const EFFECTS = [
  { id: 'gaussian_blur', name: 'Gaussian Blur', cat: 'Blur', params: [['radius', 'Radius', 0, 200, 10]] },
  { id: 'color_correction', name: 'Color Correction', cat: 'Color', params: [['brightness', 'Brightness', -100, 100, 0], ['contrast', 'Contrast', -100, 100, 0], ['saturation', 'Saturation', 0, 200, 100], ['temperature', 'Temperature', -100, 100, 0]] },
  { id: 'color_grade', name: 'Color Grade', cat: 'Color', params: [['exposure', 'Exposure (EV)', -4, 4, 0, 0.05], ['contrast', 'Contrast', -100, 100, 0], ['highlights', 'Highlights', -100, 100, 0], ['shadows', 'Shadows', -100, 100, 0], ['temperature', 'Temperature', -100, 100, 0], ['tint', 'Tint', -100, 100, 0], ['hue', 'Hue', -180, 180, 0], ['saturation', 'Saturation', 0, 200, 100], ['vibrance', 'Vibrance', -100, 100, 0]] },
  { id: 'sharpen', name: 'Sharpen', cat: 'Color', params: [['amount', 'Amount', 0, 300, 50]] },
  { id: 'black_white', name: 'Black & White', cat: 'Color', params: [['mix', 'Mix', 0, 100, 100]] },
  { id: 'crop', name: 'Crop', cat: 'Transform', params: [['left', 'Left %', 0, 100, 0], ['right', 'Right %', 0, 100, 0], ['top', 'Top %', 0, 100, 0], ['bottom', 'Bottom %', 0, 100, 0]] },
  { id: 'vignette', name: 'Vignette', cat: 'Stylize', params: [['amount', 'Amount', 0, 100, 40]] },
  { id: 'flip', name: 'Flip', cat: 'Transform', params: [['horizontal', 'Horizontal', 0, 1, 1, 1], ['vertical', 'Vertical', 0, 1, 0, 1]] },
  ...RETRO_EFFECTS, // VHS, camcorder, Y2K digicam, Super 8, old film, glitch, CRT, noir, night vision, 8-bit (lib/retro.js)
];
// Transitions. Types 1–3 are Velo's own; the rest render with FFmpeg's xfade filter on export
// (server/video/studio.js) and are drawn the same way in the program monitor below.
/** The frame shapes offered above the program monitor. */
const FRAMES = [['9:16', 1080, 1920], ['16:9', 1920, 1080], ['1:1', 1080, 1080], ['4:5', 1080, 1350]];
/**
 * Change the edit's frame shape: video and pictures that filled (or fit) the old frame fill (or fit) the new one,
 * everything else keeps its size, and positions keep their place relative to the frame.
 */
function reframe(s, W, H, mediaList) {
  const W0 = s.width, H0 = s.height; if (W0 === W && H0 === H) return;
  const mm = Object.fromEntries((mediaList || []).map((m) => [m.id, m]));
  const scaleAnim = (p, k) => (p && typeof p === 'object' ? { ...p, base: (p.base ?? 1) * k, keys: (p.keys || []).map(([t, v]) => [t, v * k]) } : p);
  for (const tr of s.videoTracks) for (const c of tr.clips) {
    c.posX = scaleAnim(c.posX, W / W0); c.posY = scaleAnim(c.posY, H / H0);
    const m = mm[c.mediaId]; if (!m || !m.width || !m.height || c.type === 3) continue;
    const sx = c.scaleX?.base ?? 1; const fill0 = Math.max(W0 / m.width, H0 / m.height), fit0 = Math.min(W0 / m.width, H0 / m.height);
    const near = (a, b) => Math.abs(a - b) / b < 0.02;
    const k = near(sx, fill0) ? Math.max(W / m.width, H / m.height) / fill0 : near(sx, fit0) ? Math.min(W / m.width, H / m.height) / fit0 : 1;
    if (k !== 1) { c.scaleX = scaleAnim(c.scaleX, k); c.scaleY = scaleAnim(c.scaleY, k); }
  }
  s.width = W; s.height = H;
}
const PRESETS = [{ label: 'Shorts / Reels / TikTok', w: 1080, h: 1920 }, { label: 'YouTube 1080p', w: 1920, h: 1080 }, { label: 'Instagram square', w: 1080, h: 1080 }, { label: 'YouTube 4K', w: 3840, h: 2160 }];

const base = (p, d = 0) => (p && typeof p === 'object' ? (p.base ?? d) : (p ?? d));
const anim = (v) => ({ base: v });
// ---- keyframes (Velo format: { base, keys: [[clipLocalSeconds, value], ...] }, smoothstep easing between keys)
const qt = (t) => Math.round(t * 1000) / 1000;
// A key within one frame of the playhead counts as "on" it, so clicking a frame off updates it instead of adding a near-duplicate.
const KEY_TOL = 0.034;
const sortedKeys = (p) => (p && typeof p === 'object' && Array.isArray(p.keys) ? p.keys.slice().sort((a, b) => a[0] - b[0]) : []);
const isAnimated = (p) => sortedKeys(p).length > 0;
/** Value of a (possibly keyframed) parameter at clip-local time t. */
function valAt(p, t, d = 0) {
  if (p == null) return d;
  if (typeof p !== 'object') return p;
  const k = sortedKeys(p);
  if (!k.length) return p.base ?? d;
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) if (t < k[i][0]) { const [t0, v0] = k[i - 1], [t1, v1] = k[i]; const span = t1 - t0; if (span <= 1e-9) return v1; const f = (t - t0) / span; return v0 + (v1 - v0) * f * f * (3 - 2 * f); }
  return k[k.length - 1][1];
}
/** Set the value at t: moves/creates a keyframe when animated, otherwise changes the plain value. */
function withValueAt(p, t, v, d = 0) {
  const o = p && typeof p === 'object' ? clone(p) : { base: p ?? d };
  if (o.keys?.length) { const near = o.keys.filter((k) => Math.abs(k[0] - t) <= KEY_TOL).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0]; const at = near ? near[0] : qt(t); o.keys = o.keys.filter((k) => Math.abs(k[0] - t) > KEY_TOL); o.keys.push([at, v]); o.keys.sort((a, b) => a[0] - b[0]); }
  else o.base = v;
  return o;
}
/** Stopwatch: start animating (first key at t) or stop (keep the value at t, drop all keys). */
function toggleAnimation(p, t, d = 0) {
  const o = p && typeof p === 'object' ? clone(p) : { base: p ?? d };
  if (o.keys?.length) { o.base = valAt(o, t, d); delete o.keys; } else o.keys = [[qt(t), o.base ?? d]];
  return o;
}
/** Add a keyframe at t (with the current value), or remove the one that's there. */
function toggleKeyAt(p, t, d = 0) {
  const o = p && typeof p === 'object' ? clone(p) : { base: p ?? d };
  const k = sortedKeys(o); const i = k.findIndex((x) => Math.abs(x[0] - t) <= KEY_TOL);
  if (i >= 0) { k.splice(i, 1); if (!k.length) { o.base = valAt(p, t, d); delete o.keys; } else o.keys = k; }
  else { o.keys = [...k, [qt(t), valAt(o, t, d)]].sort((a, b) => a[0] - b[0]); }
  return o;
}
const hasKeyAt = (p, t) => sortedKeys(p).some((k) => Math.abs(k[0] - t) <= KEY_TOL);
/** Every animatable parameter of a clip, as [object, key] pairs. */
function animParams(c) {
  const out = ['posX', 'posY', 'scaleX', 'scaleY', 'rotation', 'opacity', 'volume'].filter((k) => c[k] && typeof c[k] === 'object').map((k) => [c, k]);
  for (const e of c.effects || []) for (const k of Object.keys(e.params || {})) out.push([e.params, k]);
  return out;
}
/** Move every keyframe of a clip by dt seconds (used by split and trimming the start). */
function shiftKeys(c, dt) { for (const [o, k] of animParams(c)) if (o[k]?.keys?.length) o[k] = { ...o[k], keys: o[k].keys.map(([t, v]) => [qt(t + dt), v]) }; }
const keyTimesOf = (c) => [...new Set(animParams(c).flatMap(([o, k]) => sortedKeys(o[k]).map((x) => x[0])))].sort((a, b) => a - b);
const clone = (o) => JSON.parse(JSON.stringify(o));
/** The opening title made with the clip (stays recognised after you rename it). */
const isHook = (c) => c && c.type === 3 && (c.isHook || c.name === 'Hook');
/** Captions are marked as such (made from the transcript); titles you add yourself never count as captions. */
const isCaption = (c) => c && c.type === 3 && !isHook(c) && !!c.text && !!c.isCaption;
/** Older projects: the pieces on the "Captions" track (or with word timings) are the captions. */
function markCaptions(data) {
  for (const sq of data?.sequences || []) for (const tr of sq.videoTracks || []) for (const c of tr.clips || []) if (c.type === 3 && c.isCaption === undefined && !isHook(c) && (tr.name === 'Captions' || Array.isArray(c.text?.words))) c.isCaption = true;
  return data;
}
/**
 * Titles wider than the frame (projects made before titles were fitted, or long text) are split into 2 or 3 balanced
 * lines and shrunk just enough to fit, like renders do. Captions are left alone. Returns how many were changed.
 */
function fitTitles(data) {
  const g = document.createElement('canvas').getContext('2d'); let changed = 0;
  for (const sq of data?.sequences || []) {
    const W = sq.width || 1080;
    for (const tr of sq.videoTracks || []) for (const c of tr.clips || []) {
      const st = c.text; if (c.type !== 3 || c.isCaption || !st?.text) continue;
      const show = (t) => (st.uppercase ? t.toUpperCase() : t);
      const widthOf = (t, px) => { g.font = `${st.italic ? 'italic ' : ''}${st.bold === false ? 500 : 800} ${px}px ${JSON.stringify(st.family || 'Montserrat')}, Montserrat, sans-serif`; return Math.max(...t.split('\n').map((l) => g.measureText(show(l)).width)) + 2 * (st.box ? (st.boxPad ?? 18) : st.outlineWidth || 0); };
      const limit = (W * 0.93) / Math.max(0.1, base(c.scaleX, 1)); let px = st.pixelSize || 96; let text = String(st.text);
      if (widthOf(text, px) <= limit) continue;
      if (!text.includes('\n') && text.includes(' ')) {
        const ws = text.split(/\s+/); const len = (a, z) => ws.slice(a, z).join(' ').length; let best2 = null, best3 = null;
        for (let i = 1; i < ws.length; i++) { const m = Math.max(len(0, i), len(i, ws.length)); if (!best2 || m < best2.m) best2 = { m, t: `${ws.slice(0, i).join(' ')}\n${ws.slice(i).join(' ')}` }; for (let j = i + 1; j < ws.length; j++) { const m3 = Math.max(len(0, i), len(i, j), len(j, ws.length)); if (!best3 || m3 < best3.m) best3 = { m: m3, t: [ws.slice(0, i), ws.slice(i, j), ws.slice(j)].map((x) => x.join(' ')).join('\n') }; } }
        text = [best2?.t, best3?.t].filter(Boolean).find((t) => widthOf(t, px) <= limit) || best3?.t || best2?.t || text;
      }
      px = Math.max(20, Math.min(px, Math.floor((px * limit) / widthOf(text, px))));
      c.text = { ...st, text, pixelSize: px }; changed++;
    }
  }
  return changed;
}
/** What a clip is called on the timeline: its name, or for titles and captions their text unless you renamed them. */
const clipLabel = (c) => (c.type === 3 && !c.renamed ? c.text?.text || c.name || 'Title' : c.name || 'Clip');
const TRACK_H = { 0: 48, 1: 40 };
try { localStorage.removeItem('eu.trackH'); } catch { /* ignore */ } // the timeline's vertical zoom was taken back out
// Live scrubbing mutates the clip in place for instant preview; the original value is restored
// right before the committing edit() so undo snapshots stay correct.
const live = new Map();
const redraw = () => window.dispatchEvent(new Event('studio-redraw'));
// Copied clips (Ctrl+C / right-click → Copy), kept for the session so you can paste into another project too.
let clipboard = null;
/** URL the monitor plays: the smooth preview copy when one exists (phone HEVC, ProRes, 4K), else the file itself. */
const playUrl = (m, still) => api.url(`/api/media?path=${encodeURIComponent((!still && m.proxy) || m.path)}`);
function liveSet(obj, key, val, id) { if (!live.has(id)) live.set(id, { obj, key, orig: clone(obj[key]) }); obj[key] = val; redraw(); }
function revertLive() { for (const { obj, key, orig } of live.values()) obj[key] = orig; live.clear(); }
const HEAD_W = 132;
/**
 * Playback, shared by the monitor and the timeline. While playing, the monitor's loop owns the time and writes it here;
 * the timeline's playhead and the timecodes read it straight from here (no re-draw of the editor while it plays, which
 * made everything lag), and the editor gets the time once, when playback stops. stop() pauses every player at once,
 * seek(t) moves playback while it runs (both set by the monitor).
 */
const PB = { playing: false, t: 0, subs: new Set(), stop: null, seek: null, editorT: null };
/**
 * The last picture each video showed (kept while paused): when a video is still seeking after a pause or a scrub, its own
 * last frame is drawn in its place and the titles over it are drawn fresh. (Holding the whole preview instead showed an
 * old screenshot, old caption text included, for up to a second on footage that seeks slowly.)
 */
const FROZEN = new WeakMap();
function freezeFrame(el) {
  if (!(el instanceof HTMLVideoElement) || el.readyState < 2 || el.seeking || !el.videoWidth) return;
  let f = FROZEN.get(el); const k = Math.min(1, 1280 / Math.max(el.videoWidth, el.videoHeight));
  const w = Math.max(1, Math.round(el.videoWidth * k)), h = Math.max(1, Math.round(el.videoHeight * k));
  if (!f) { f = { cv: document.createElement('canvas') }; FROZEN.set(el, f); }
  if (f.cv.width !== w || f.cv.height !== h) { f.cv.width = w; f.cv.height = h; }
  try { f.cv.getContext('2d').drawImage(el, 0, 0, w, h); f.ok = true; } catch { f.ok = false; }
}
const onPlayhead = (fn) => { PB.subs.add(fn); return () => PB.subs.delete(fn); };
const livePlayhead = (t) => { PB.t = t; PB.editorT?.(t); for (const f of PB.subs) { try { f(t); } catch { /* a closed panel */ } } };
const SNAP_BACK_TIP = (on) => (on ? 'Snap back is on: cut a chunk out of the main video (Ctrl+B on both sides, select it, Delete) and that stretch leaves every track, so the rest of the video, captions, B-roll and music slide back with no gap. Click to turn off.' : 'Snap back: turn on and anything you delete leaves no empty space. Deleting a chunk of the main video takes that stretch out of every track, so the rest slides back with captions in sync. Turning it on also closes the gaps already there.');

export function Studio() {
  const route = useRoute();
  const id = route.path.split('/')[2];
  const clipId = route.query.clip;
  useEffect(() => { if (clipId && !id) act(() => api.post(`/api/clips/${clipId}/studio`), { sound: 'open' }).then((p) => navigate(`/studio/${p.id}`)).catch(() => {}); }, [clipId]);
  return id ? html`<${Editor} key=${id} id=${id} />` : html`<${Projects} />`;
}

// ------------------------------------------------------------ project list
function Projects() {
  const { data, loading, reload } = useApi('/api/projects', []);
  const { data: clients } = useApi('/api/clients', []);
  const [creating, setCreating] = useState(false);
  return html`<div class="page">
    <div class="page-head"><div class="grow"><h1>Studio</h1><div class="sub">Edit by hand when automation needs a human touch. Projects use Velo's format, so they open in Velo too, and any clip can go to Premiere through Astra.</div></div>
      <${Button} kind="primary" icon="plus" onClick=${() => setCreating(true)}>New project</${Button}></div>
    ${loading ? html`<${Loading} />` : !(data || []).length ? html`<div class="panel"><${Empty} icon="studio" title="No projects yet" action=${html`<${Button} kind="soft" icon="plus" onClick=${() => setCreating(true)}>New project</${Button}>`}>Open any clip with "Open in Studio" to get a project pre-built with footage, captions and hook, or start from scratch.</${Empty}></div>` : html`
      <div class="grid c3">${data.map((p) => html`<div class="panel pad" style="cursor:pointer" onClick=${() => { sfx('open'); navigate(`/studio/${p.id}`); }} onContextMenu=${(e) => openMenu(e, [{ label: 'Rename project', icon: 'edit', onClick: async () => { const v = await promptDialog({ title: 'Rename project', label: 'Project name', value: p.name || '', confirm: 'Rename' }); if (v && v.trim()) act(() => api.put(`/api/projects/${p.id}`, { name: v.trim() }), { ok: 'Renamed' }).then(reload); } }, { label: 'Delete project', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog({ title: 'Delete project?', text: `"${p.name}" will be removed. Media files are not deleted.`, confirm: 'Delete' })) act(() => api.del(`/api/projects/${p.id}`), { ok: 'Deleted' }).then(reload); } }])}>
        <div class="row"><div class="avatar" style="background:var(--slate-soft);color:var(--slate-ink)"><${Icon} name="studio" size=${17} /></div><div class="grow" style="min-width:0"><b class="ellipsis" style="display:block">${p.name || 'Untitled edit'}</b><div class="faint" style="font-size:var(--fs-sm)">${p.media} media · edited ${ago(p.updatedAt)}</div></div></div>
        ${(p.exports || []).length ? html`<div class="faint" style="font-size:var(--fs-xs);margin-top:10px">${p.exports.length} export${p.exports.length > 1 ? 's' : ''}</div>` : null}</div>`)}</div>`}
    ${creating ? html`<${NewProject} clients=${clients || []} onClose=${() => setCreating(false)} />` : null}
  </div>`;
}

function NewProject({ clients, onClose }) {
  const [name, setName] = useState('Untitled edit');
  const [preset, setPreset] = useState(0);
  const [clientId, setClientId] = useState('');
  const create = () => act(() => api.post('/api/projects', { name, clientId: clientId || null, width: PRESETS[preset].w, height: PRESETS[preset].h, fps: 30 }), { sound: 'open' }).then((p) => navigate(`/studio/${p.id}`));
  return html`<${Modal} title="New project" icon="studio" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" onClick=${create}>Create</${Button}>`}>
    <div class="col" style="gap:14px">
      <${Field} label="Name" id="np-name"><input id="np-name" class="input" value=${name} onInput=${(e) => setName(e.target.value)} autofocus /></${Field}>
      <${Field} label="Client" id="np-client"><select id="np-client" class="select" value=${clientId} onChange=${(e) => setClientId(e.target.value)}><option value="">No client</option>${clients.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>
      <div class="field"><span class="label">Sequence preset</span><div class="chips">${PRESETS.map((p, i) => html`<button class=${'chip' + (i === preset ? ' on' : '')} onClick=${() => setPreset(i)}>${p.label} <span class="faint">${p.w}×${p.h}</span></button>`)}</div></div>
    </div></${Modal}>`;
}

// ------------------------------------------------------------ editor
function Editor({ id }) {
  const [proj, setProj] = useState(null);
  const [data, setDataRaw] = useState(null);
  const [sel, setSel] = useState([]); // clip ids (strings)
  const [tState, setTRaw] = useState(0);
  // The playhead time. While playing the editor isn't re-drawn, so the monitor's loop keeps this render's `t` current
  // (PB.editorT): cuts, pastes, titles and markers made during playback land where the playhead really is.
  let t = tState; PB.editorT = (x) => { const f = fpsRef.current || 30; t = Math.max(0, Math.round(x * f) / f); };
  const fpsRef = useRef(30);
  /** The playhead always sits exactly on a frame, so keyframes, splits and edits line up with what's shown. */
  const setT = useCallback((v) => {
    const f = fpsRef.current || 30; const rnd = (x) => Math.max(0, Math.round(x * f) / f);
    // While playing: carry on playing from the new spot.
    if (PB.playing) { const x = rnd(typeof v === 'function' ? v(PB.t) : v); PB.seek?.(x); setTRaw(x); return; }
    setTRaw((prev) => rnd(typeof v === 'function' ? v(prev) : v));
  }, []);
  const [playing, setPlayingRaw] = useState(false);
  // Pausing stops every player right away (before the editor re-draws), so nothing keeps sounding after you pause.
  const setPlaying = useCallback((v) => { const n = !!(typeof v === 'function' ? v(PB.playing) : v); if (!n) PB.stop?.(); else PB.playing = true; setPlayingRaw(n); }, []);
  useEffect(() => () => { PB.stop?.(); PB.playing = false; }, []);
  // Leaving the Studio tab (or the window being hidden) stops playback, so its sound doesn't carry on under other pages.
  const edRoot = useRef(null);
  useEffect(() => {
    const away = () => { const scr = edRoot.current?.closest('.screen'); if (document.hidden || (scr && !scr.classList.contains('on'))) setPlaying(false); };
    window.addEventListener('eu:screens', away); document.addEventListener('visibilitychange', away);
    return () => { window.removeEventListener('eu:screens', away); document.removeEventListener('visibilitychange', away); };
  }, []);
  const [tool, setTool] = useState('select');
  const [snap, setSnap] = useState(true);
  // Close gaps (magnet for deletes): on, deleting anything slides what comes after it back, so no hole is left.
  const [closeGapsOn, setCloseGapsOn] = useState(() => { try { return localStorage.getItem('eu.closeGaps') === '1'; } catch { return false; } });
  const [zoom, setZoom] = useState(60); // px per second
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false); dirtyRef.current = dirty;
  const [leftTab, setLeftTab] = useState('media');
  const undo = useRef([]); const redo = useRef([]);
  const saveTimer = useRef(null);

  useEffect(() => { api.get(`/api/projects/${id}`).then((p) => {
    setProj(p); setDataRaw(markCaptions(p.data));
    // Once the title fonts are loaded (so measuring is exact), titles running off the frame are fitted and saved.
    const fams = [...new Set((p.data?.sequences || []).flatMap((sq) => (sq.videoTracks || []).flatMap((tr) => (tr.clips || []).filter((c) => c.type === 3 && c.text).map((c) => c.text.family || 'Montserrat'))))];
    Promise.all(fams.map((f) => document.fonts?.load(`800 40px ${JSON.stringify(f)}`).catch(() => null))).then(() => {
      let n = 0; setDataRaw((prev) => { const next = JSON.parse(JSON.stringify(prev)); n = fitTitles(next); return n ? next : prev; });
      setTimeout(() => { if (n) { setDirty(true); toast(`Fitted ${n} title${n > 1 ? 's' : ''} that ran off the screen`, { kind: 'info' }); } }, 0);
    });
  }).catch((e) => toast(e.message, { kind: 'error' })); }, [id]);
  const seq = data ? (data.sequences.find((s) => s.id === data.activeSequence) || data.sequences[0]) : null;
  if (seq) fpsRef.current = seq.fps || 30;
  const media = useMemo(() => Object.fromEntries((data?.media || []).map((m) => [m.id, m])), [data]);
  const duration = seq ? Math.max(1, ...[...seq.videoTracks, ...seq.audioTracks].flatMap((tr) => tr.clips.map((c) => c.start + c.duration))) : 1;

  /** Every edit goes through here: snapshot for undo, mark dirty, autosave. */
  const edit = useCallback((fn) => {
    setDataRaw((prev) => {
      undo.current.push(JSON.stringify(prev)); if (undo.current.length > 200) undo.current.shift(); redo.current = [];
      const next = clone(prev); fn(next, next.sequences.find((s) => s.id === next.activeSequence) || next.sequences[0]);
      return next;
    });
    setDirty(true);
  }, []);
  const doUndo = () => { if (!undo.current.length) return; sfx('tap'); setDataRaw((prev) => { redo.current.push(JSON.stringify(prev)); return JSON.parse(undo.current.pop()); }); setDirty(true); };
  const doRedo = () => { if (!redo.current.length) return; sfx('tap'); setDataRaw((prev) => { undo.current.push(JSON.stringify(prev)); return JSON.parse(redo.current.pop()); }); setDirty(true); };
  const save = async (quiet) => { if (!data) return; clearTimeout(saveTimer.current); try { await api.put(`/api/projects/${id}`, { data }); setDirty(false); if (!quiet) { sfx('success'); toast('Project saved', { kind: 'ok' }); } } catch (e) { sfx('error'); toast(e.message, { kind: 'error', title: 'Not saved' }); } };
  useEffect(() => { if (!dirty) return; clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => save(true), 1500); return () => clearTimeout(saveTimer.current); }, [data, dirty]);

  // ---- importing (bin button, drag from the desktop onto the bin, the timeline or anywhere in the editor)
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [sending, setSending] = useState(false);
  useEvent('studio.exported', (x) => { if (x.projectId === id) toast(`Saved to ${x.path}${x.warnings?.length ? ` · ${x.warnings.join(' · ')}` : ''}`, { kind: 'ok', title: 'Export finished', ms: 9000 }); }, [id]);
  const acceptImported = (r) => {
    const added = Array.isArray(r) ? r : r?.media || [];
    if (r?.problems?.length) toast(r.problems.join(' · '), { kind: 'warn', title: 'Some files were skipped' });
    if (added.length) { setDataRaw((d) => ({ ...d, media: [...d.media, ...added] })); sfx('success'); }
    if (added.some((m) => m.proxyPending)) toast('Making a smooth preview copy of this footage (phone/HEVC, ProRes or 4K). It plays here when ready; exports always use the original.', { kind: 'info', ms: 7000 });
    return added;
  };
  const importPaths = async (list) => {
    setImporting(true);
    try { return acceptImported(await api.post(`/api/projects/${id}/media`, { paths: list })); }
    catch (e) { sfx('error'); toast(e.message, { kind: 'error', title: 'Import failed' }); return []; } finally { setImporting(false); }
  };
  const importFiles = async (files) => {
    files = [...files]; if (!files.length) return [];
    // Desktop app: use the files where they are (instant, even for huge videos). Browser: upload a copy.
    const local = window.euclidean?.pathForFile ? files.map((f) => window.euclidean.pathForFile(f)).filter(Boolean) : [];
    if (local.length === files.length) return importPaths(local);
    setImporting(true);
    try { return acceptImported(await api.upload(`/api/projects/${id}/media`, files, {}, null)); }
    catch (e) { sfx('error'); toast(e.message, { kind: 'error', title: 'Import failed' }); return []; } finally { setImporting(false); }
  };
  /** Files dropped from the desktop straight onto a timeline track. */
  const dropFilesOnTrack = async (files, lane, at, replace = false, dir = 'down') => {
    const added = await importFiles(files);
    let pos = at;
    for (const m of added) { addMedia(m, lane.type === 0 ? lane.i : 0, pos, lane.type === 1 ? lane.i : 0, replace, dir); pos += m.kind >= 2 ? 5 : Math.max(0.1, m.duration || 0); }
  };
  useEvent('studio.proxy', (p) => {
    if (p.projectId !== id) return;
    setDataRaw((d) => (d ? { ...d, media: d.media.map((m) => (m.id === p.mediaId ? { ...m, proxy: p.proxy || m.proxy, proxyPending: false, proxyError: p.error || null } : m)) } : d));
    if (p.error) toast(p.error, { kind: 'warn' });
  }, [id]);
  useEffect(() => {
    const over = (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); };
    const drop = (e) => { if (document.body.dataset.screen && document.body.dataset.screen !== '/studio') return; if (e.defaultPrevented || !e.dataTransfer?.files?.length) return; e.preventDefault(); importFiles(e.dataTransfer.files); };
    window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, [id]);

  const nextId = (d) => { const n = Number(d.nextClipId || 1); d.nextClipId = String(n + 1); return String(n); };
  const findClip = (s, cid) => { for (const tr of [...s.videoTracks, ...s.audioTracks]) { const c = tr.clips.find((x) => x.id === cid); if (c) return { c, tr }; } return null; };
  const linked = (s, c) => (c.linkId && c.linkId !== '0' ? [...s.videoTracks, ...s.audioTracks].flatMap((tr) => tr.clips).filter((x) => x.linkId === c.linkId) : [c]);

  /** Cut clips at time `at` (all unlocked tracks, or only `pick` clips). Returns how many were cut. */
  /** Cutting a caption: each half keeps only the words said on its side of the cut (by the middle of the word), timed from its own start. */
  const splitWords = (left, right, off) => {
    const st = left.text; const ws = st?.words; if (!ws?.length) return;
    const toks = String(st.text || '').split(/\s+/).filter(Boolean); if (toks.length !== ws.length) return; // edited words: leave as is
    const n = ws.filter((w) => (w.s + w.e) / 2 < off).length;
    const mk = (a, b, shift) => ({ text: toks.slice(a, b).join(' '), words: ws.slice(a, b).map((w) => ({ ...w, s: Math.max(0, w.s - shift), e: Math.max(0, w.e - shift) })) });
    left.text = { ...st, ...mk(0, n, 0) }; right.text = { ...right.text, ...mk(n, ws.length, off) };
    for (const c of [left, right]) if (!c.renamed) c.name = c.text.text || '(pause)';
  };
  const splitAt = (d, s, at, pick) => {
    const targets = [];
    for (const tr of [...s.videoTracks, ...s.audioTracks]) { if (tr.locked) continue; for (const c of tr.clips) if (at > c.start + 0.03 && at < c.start + c.duration - 0.03 && (!pick || pick(c))) targets.push({ c, tr }); }
    const t = at; const linkMap = {};
    for (const { c, tr } of targets) {
      const right = clone(c); right.id = nextId(d);
      const off = t - c.start; right.start = t; right.duration = c.duration - off; right.in = (c.in || 0) + off * (c.speed || 1); right.transIn = { type: 0, duration: 1 }; shiftKeys(right, -off);
      c.duration = off; c.transOut = { type: 0, duration: 1 };
      if (c.type === 3) splitWords(c, right, off);
      if (c.linkId && c.linkId !== '0') { linkMap[c.linkId] = linkMap[c.linkId] || nextId(d); right.linkId = linkMap[c.linkId]; }
      tr.clips.push(right); tr.clips.sort((a, b) => a.start - b.start);
    }
    return targets.length;
  };
  const split = (all) => edit((d, s) => { if (splitAt(d, s, t, all ? null : (c) => sel.includes(c.id) || !sel.length)) sfx('press'); });
  /** Premiere's ripple trim: Q removes everything before the playhead on every track (the rest moves to 0:00), W everything after. */
  const trimToPlayhead = (side) => edit((d, s) => {
    splitAt(d, s, t, null);
    for (const tr of [...s.videoTracks, ...s.audioTracks]) {
      if (tr.locked) continue;
      if (side === 'before') { tr.clips = tr.clips.filter((c) => c.start >= t - 1e-3); for (const c of tr.clips) c.start = Math.max(0, c.start - t); }
      else tr.clips = tr.clips.filter((c) => c.start < t - 1e-3);
    }
    setSel([]); if (side === 'before') setT(0); sfx('press');
  });
  /**
   * Take the stretch a..b out of the whole edit (Snap back / ripple delete of the main footage): on every unlocked track
   * what's inside goes, footage, sound and captions crossing an edge are cut there (a caption keeps only its own words),
   * titles and effect layers crossing it get shorter instead of being cut in two, and everything after slides back.
   */
  const cutSpan = (d, s, a, b) => {
    const len = b - a; if (len <= 1e-3) return;
    const splittable = (c) => c.type !== 5 && (c.type !== 3 || isCaption(c));
    splitAt(d, s, a, splittable); splitAt(d, s, b, splittable);
    const r6 = (x) => Math.round(x * 1e6) / 1e6;
    for (const tr of [...s.videoTracks, ...s.audioTracks]) {
      if (tr.locked) continue;
      tr.clips = tr.clips.filter((c) => !(c.start >= a - 1e-3 && c.start + c.duration <= b + 1e-3));
      for (const c of tr.clips) {
        const e = c.start + c.duration;
        if (c.start >= b - 1e-3) { c.start = r6(Math.max(a, c.start - len)); continue; }
        if (e <= a + 1e-3) continue;
        if (splittable(c)) { if (c.start < a) c.duration = r6(a - c.start); else { const cut = b - c.start; c.start = a; c.duration = r6(Math.max(0.04, c.duration - cut)); c.in = (c.in || 0) + cut * (c.speed || 1); } continue; }
        const ov = Math.min(e, b) - Math.max(c.start, a); if (c.start > a) c.start = a; c.duration = r6(Math.max(0.1, c.duration - ov));
      }
      tr.clips.sort((x, y) => x.start - y.start);
    }
  };
  /** The selection is the main footage (V1, or the sound that goes with it), so deleting it should take its time out of the edit. */
  const mainFootage = (s, c) => {
    if (c.type === 3 || c.type === 5) return false;
    if (s.videoTracks[0]?.clips.includes(c)) return true;
    const v1 = s.videoTracks[0]?.clips || [];
    if (c.type === 1 && c.linkId && c.linkId !== '0') return v1.some((x) => x.linkId === c.linkId);
    return c.type === 1 && !s.videoTracks.some((tr) => tr.clips.some((x) => x.type === 0 || x.type === 2)) && s.audioTracks[0]?.clips.includes(c);
  };
  const remove = (ripple, snap = false) => edit((d, s) => {
    const ids = new Set(sel.flatMap((cid) => { const f = findClip(s, cid); return f ? linked(s, f.c).map((x) => x.id) : []; }));
    const tracks = [...s.videoTracks, ...s.audioTracks];
    const all = tracks.flatMap((tr) => tr.clips.filter((c) => ids.has(c.id))); if (!all.length) return;
    const a = Math.min(...all.map((c) => c.start)), b = Math.max(...all.map((c) => c.start + c.duration));
    const main = all.filter((c) => mainFootage(s, c));
    if ((ripple || snap) && main.length) {
      // Cutting a chunk out of the main video: its time leaves every track, so the rest snaps back with captions in sync.
      const spans = []; for (const c of [...main].sort((x, y) => x.start - y.start)) { const e = c.start + c.duration; const last = spans[spans.length - 1]; if (last && c.start <= last[1] + 1e-3) last[1] = Math.max(last[1], e); else spans.push([c.start, e]); }
      for (const tr of tracks) tr.clips = tr.clips.filter((c) => !ids.has(c.id));
      for (const [x, y] of spans.reverse()) cutSpan(d, s, x, y);
      const rest = tracks.flatMap((tr) => tr.clips); const first = rest.length ? Math.min(...rest.map((c) => c.start)) : 0;
      if (first > 1e-3 && spans[spans.length - 1][0] <= 1e-3) for (const tr of tracks) for (const c of tr.clips) c.start = Math.round((c.start - first) * 1e6) / 1e6;
      let nt = t; for (const [x, y] of spans) if (t > x) nt -= Math.min(t, y) - x; if (nt !== t) setT(Math.max(0, nt)); setSel([]); return;
    }
    // A selected block with nothing else in its time span (e.g. everything before a Ctrl+B cut): ripple closes that whole
    // span on every track at once, so video, audio and captions stay in sync.
    const whole = !tracks.some((tr) => tr.clips.some((c) => !ids.has(c.id) && c.start < b - 1e-6 && c.start + c.duration > a + 1e-6));
    for (const tr of tracks) {
      const gone = tr.clips.filter((c) => ids.has(c.id));
      tr.clips = tr.clips.filter((c) => !ids.has(c.id));
      if (ripple && whole) { if (!tr.locked) for (const c of tr.clips) if (c.start >= b - 1e-6) c.start -= b - a; }
      else if (ripple) for (const g of gone) for (const c of tr.clips) if (c.start >= g.start + g.duration - 1e-6) c.start -= g.duration;
    }
    // Deleting the start of the edit leaves nothing to play at 0:00, so everything moves up to the start together.
    const rest = tracks.flatMap((tr) => tr.clips); const first = rest.length ? Math.min(...rest.map((c) => c.start)) : 0;
    if (first > 1e-3 && a <= 1e-3) { for (const tr of tracks) for (const c of tr.clips) c.start = Math.round((c.start - first) * 1e6) / 1e6; setT(0); }
    setSel([]);
  });

  /** Slide everything back over every stretch where nothing is on any track (and to 0:00), keeping tracks in sync. */
  const toggleSnapBack = () => { const v = !closeGapsOn; setCloseGapsOn(v); try { localStorage.setItem('eu.closeGaps', v ? '1' : '0'); } catch { /* ignore */ } sfx('toggle'); if (v) closeGaps(); };
  const closeGaps = (quiet = false) => {
    let closed = 0;
    edit((d, s) => {
      const tracks = [...s.videoTracks, ...s.audioTracks]; const all = tracks.flatMap((tr) => tr.clips);
      if (!all.length) return;
      const spans = all.map((c) => [c.start, c.start + c.duration]).sort((x, y) => x[0] - y[0]);
      const gaps = []; let end = 0;
      for (const [a, b] of spans) { if (a > end + 1 / (s.fps || 30)) gaps.push([end, a]); end = Math.max(end, b); }
      if (!gaps.length) return;
      for (const c of all) { const shift = gaps.filter(([, b]) => b <= c.start + 1e-6).reduce((n, [a, b]) => n + (b - a), 0); if (shift) c.start = Math.round((c.start - shift) * 1e6) / 1e6; }
      closed = gaps.length;
    });
    if (quiet) return;
    setTimeout(() => toast(closed ? `Closed ${closed} gap${closed > 1 ? 's' : ''}. Everything after them slid back.` : 'No gaps to close.', { kind: closed ? 'success' : 'info' }), 0);
    sfx(closed ? 'success' : 'tap');
  };

  // ---- clip operations (right-click menu and shortcuts), Premiere-style
  const groupOf = (s, ids) => [...new Set(ids.flatMap((cid) => { const f = findClip(s, cid); return f ? linked(s, f.c).map((x) => x.id) : []; }))];
  const trackRef = (s, cid) => { const v = s.videoTracks.findIndex((tr) => tr.clips.some((c) => c.id === cid)); if (v >= 0) return { kind: 'v', i: v }; return { kind: 'a', i: s.audioTracks.findIndex((tr) => tr.clips.some((c) => c.id === cid)) }; };
  const ensureTrack = (s, kind, i) => { const list = kind === 'v' ? s.videoTracks : s.audioTracks; while (list.length <= i) list.push({ type: kind === 'v' ? 0 : 1, name: `${kind === 'v' ? 'V' : 'A'}${list.length + 1}`, muted: false, locked: false, volume: { base: 1 }, clips: [] }); return list[i]; };
  const forGroup = (ids, fn) => edit((d, s) => { for (const cid of groupOf(s, ids)) { const f = findClip(s, cid); if (f) fn(f.c, f.tr, d, s); } });
  const copyClips = (ids = sel, quiet) => {
    if (!ids.length) return false;
    const g = groupOf(seq, ids); const items = g.map((cid) => ({ c: clone(findClip(seq, cid).c), ref: trackRef(seq, cid) }));
    const t0 = Math.min(...items.map((x) => x.c.start));
    clipboard = { items: items.map((x) => ({ ...x, off: x.c.start - t0 })), media: data.media.filter((m) => items.some((x) => x.c.mediaId === m.id)), span: Math.max(...items.map((x) => x.c.start + x.c.duration)) - t0 };
    if (!quiet) toast(`${items.length} clip${items.length > 1 ? 's' : ''} copied`, { kind: 'ok', ms: 1800 });
    return true;
  };
  const pasteAt = (at) => {
    if (!clipboard) return toast('Copy a clip first (Ctrl+C)', { kind: 'warn' });
    const ids = [];
    edit((d, s) => {
      for (const m of clipboard.media) if (!d.media.some((x) => x.id === m.id)) d.media.push(clone(m));
      const links = {};
      for (const it of clipboard.items) {
        const c = clone(it.c); c.id = nextId(d); c.start = at + it.off;
        if (c.linkId && c.linkId !== '0') { links[c.linkId] = links[c.linkId] || nextId(d); c.linkId = links[c.linkId]; }
        ensureTrack(s, it.ref.kind, Math.max(0, it.ref.i)); place(s, it.ref.kind, Math.max(0, it.ref.i), c); ids.push(c.id);
      }
    });
    setTimeout(() => setSel(ids), 0);
  };
  const duplicate = (ids = sel) => { if (!copyClips(ids, true)) return; const g = groupOf(seq, ids).map((cid) => findClip(seq, cid).c); pasteAt(Math.max(...g.map((c) => c.start + c.duration))); };
  const cut = (ids = sel) => { if (copyClips(ids, true)) { setSel(ids); setTimeout(() => remove(false), 0); } };
  const unlink = (ids = sel) => forGroup(ids, (c) => { c.linkId = '0'; });
  const link = (ids = sel) => edit((d, s) => { const L = nextId(d); for (const cid of ids) { const f = findClip(s, cid); if (f) f.c.linkId = L; } });
  const setEnabled = (ids, on) => forGroup(ids, (c) => { c.enabled = on; });
  const muteAudio = (ids, on) => forGroup(ids, (c) => { if (c.type === 1) c.volume = anim(on ? 0 : 1); });
  const speedDialog = async (ids = sel) => {
    const first = findClip(seq, ids[0])?.c; if (!first) return;
    const v = await promptDialog({ title: 'Speed / Duration', label: 'Speed in percent (100 = normal, 200 = twice as fast, 50 = slow motion)', value: String(Math.round((first.speed || 1) * 100)), confirm: 'Apply' });
    const pct = Number(v); if (!v || !(pct > 0) || pct > 2000) return v == null ? null : toast('Enter a number between 1 and 2000', { kind: 'warn' });
    forGroup(ids, (c) => { const old = c.speed || 1; c.duration = (c.duration * old) / (pct / 100); c.speed = pct / 100; });
  };
  const fitClip = (ids, mode) => forGroup(ids, (c, tr, d, s) => {
    const m = media[c.mediaId]; if (!m?.width || c.type === 1) return;
    const k = mode === 'fill' ? Math.max(s.width / m.width, s.height / m.height) : Math.min(s.width / m.width, s.height / m.height);
    c.scaleX = anim(k); c.scaleY = anim(k); c.posX = anim(0); c.posY = anim(0); c.rotation = anim(0);
  });
  const setTransitions = (ids, type) => forGroup(ids, (c) => { if (type) { c.transIn = { type, duration: Math.min(0.5, c.duration / 3) }; c.transOut = { type, duration: Math.min(0.5, c.duration / 3) }; } else { c.transIn = { type: 0, duration: 0.5 }; c.transOut = { type: 0, duration: 0.5 }; } });
  const renameClip = async (c) => { const v = await promptDialog({ title: 'Rename clip', label: 'Clip name (shown on the timeline)', value: clipLabel(c), confirm: 'Rename' }); if (v != null && v.trim()) forGroup([c.id], (x) => { if (x.id === c.id) { if (isHook(x)) x.isHook = true; x.name = v.trim().slice(0, 80); x.renamed = true; } }); };
  const renameProject = async () => { const v = await promptDialog({ title: 'Rename project', label: 'Project name', value: proj.name || '', confirm: 'Rename' }); if (v == null || !v.trim()) return; await act(() => api.put(`/api/projects/${id}`, { data, name: v.trim() }), { ok: 'Renamed' }); setProj((p) => ({ ...p, name: v.trim().slice(0, 120) })); setDirty(false); };
  /** Extract Audio: write the clip's sound to its own file, put it on a free audio track, unlink it from the picture. */
  const extractAudio = async (c) => {
    const m = media[c.mediaId]; if (!m?.hasAudio) return toast('This clip has no audio', { kind: 'warn' });
    const item = await act(() => api.post(`/api/projects/${id}/extract-audio`, { mediaId: m.id }), { ok: (x) => `Audio extracted to ${x.name}` });
    edit((d, s) => {
      d.media.push(item);
      const vid = findClip(s, c.id)?.c; if (!vid) return;
      for (const x of linked(s, vid)) if (x.type === 1) for (const tr of s.audioTracks) tr.clips = tr.clips.filter((y) => y.id !== x.id);
      vid.linkId = '0';
      const a = { ...clone(vid), id: nextId(d), type: 1, mediaId: item.id, name: item.name, linkId: '0', effects: [], volume: anim(1), transIn: { type: 0, duration: 0.5 }, transOut: { type: 0, duration: 0.5 } };
      let ti = s.audioTracks.findIndex((tr) => !tr.locked && !tr.clips.some((y) => y.start < a.start + a.duration - 1e-6 && y.start + y.duration > a.start + 1e-6));
      if (ti < 0) ti = s.audioTracks.length;
      ensureTrack(s, 'a', ti); place(s, 'a', ti, a);
    });
  };
  const reveal = (c) => { const m = media[c.mediaId]; if (m) act(() => api.post('/api/system/open', { path: m.path, reveal: true })); };

  const clipMenu = (e, c) => {
    const ids = sel.includes(c.id) ? sel : [c.id];
    if (!sel.includes(c.id)) setSel([c.id]);
    const grp = groupOf(seq, ids).map((cid) => findClip(seq, cid)?.c).filter(Boolean);
    const isLinked = grp.some((x) => x.linkId && x.linkId !== '0');
    const kinds = new Set(ids.map((cid) => findClip(seq, cid)?.c.type));
    const visual = grp.some((x) => x.type === 0 || x.type === 2);
    const m = media[c.mediaId];
    const allOn = grp.every((x) => x.enabled !== false);
    const audioMuted = grp.filter((x) => x.type === 1).every((x) => base(x.volume, 1) === 0);
    openMenu(e, [
      { label: 'Cut', icon: 'scissors', hint: 'Ctrl+X', onClick: () => cut(ids) },
      { label: 'Copy', icon: 'layers', hint: 'Ctrl+C', onClick: () => copyClips(ids) },
      { label: 'Paste at playhead', icon: 'paperclip', hint: 'Ctrl+V', disabled: !clipboard, onClick: () => pasteAt(t) },
      { label: 'Duplicate', icon: 'plus', hint: 'Ctrl+D', onClick: () => duplicate(ids) },
      'sep',
      { label: 'Split at playhead', icon: 'scissors', hint: 'S', disabled: !(t > c.start && t < c.start + c.duration), onClick: () => { setSel(ids); setTimeout(() => split(false), 0); } },
      { label: allOn ? 'Disable' : 'Enable', icon: allOn ? 'eyeOff' : 'eye', hint: 'Shift+E', onClick: () => setEnabled(ids, !allOn) },
      isLinked ? { label: 'Unlink audio and video', icon: 'link', onClick: () => unlink(ids) } : kinds.has(0) && kinds.has(1) ? { label: 'Link audio and video', icon: 'link', onClick: () => link(ids) } : null,
      grp.some((x) => x.type === 1) ? { label: audioMuted ? 'Unmute audio' : 'Mute audio', icon: audioMuted ? 'volume' : 'mute', onClick: () => muteAudio(ids, !audioMuted) } : null,
      c.type === 0 && m?.hasAudio ? { label: 'Extract audio to new file', icon: 'volume', onClick: () => extractAudio(c) } : null,
      grp.some((x) => (x.type === 0 || x.type === 1) && media[x.mediaId]?.path) ? { label: 'Add captions for this', icon: 'type', onClick: () => window.dispatchEvent(new CustomEvent('studio-captions', { detail: ids })) } : null,
      'sep',
      c.type !== 3 && c.type !== FX_LAYER ? { label: 'Speed / Duration…', icon: 'clock', hint: 'Ctrl+R', onClick: () => speedDialog(ids) } : null,
      visual ? { label: 'Scale to fill frame', icon: 'zoomIn', onClick: () => fitClip(ids, 'fill') } : null,
      visual ? { label: 'Fit inside frame', icon: 'zoomOut', onClick: () => fitClip(ids, 'fit') } : null,
      { label: 'Apply Cross Dissolve (in + out)', icon: 'layers', hint: 'Ctrl+Shift+D', onClick: () => setTransitions(ids, 1) },
      grp.some((x) => x.transIn?.type || x.transOut?.type) ? { label: 'Remove transitions', icon: 'x', onClick: () => setTransitions(ids, 0) } : null,
      grp.some((x) => x.effects?.length) ? { label: 'Remove effects', icon: 'wand', onClick: () => forGroup(ids, (x) => { x.effects = []; }) } : null,
      { label: 'Effects…', icon: 'wand', onClick: () => setLeftTab('effects') },
      'sep',
      c.type === 3 ? { label: 'Edit title…', icon: 'type', hint: 'Double-click', onClick: () => setTitleEdit({ clipId: c.id }) } : null,
      { label: 'Rename…', icon: 'edit', onClick: () => renameClip(c) },
      m && window.euclidean ? { label: 'Reveal in Explorer', icon: 'folder', onClick: () => reveal(c) } : null,
      'sep',
      { label: 'Delete', icon: 'trash', hint: 'Del', danger: true, onClick: () => { setSel(ids); setTimeout(() => { remove(false, closeGapsOn); if (closeGapsOn) setTimeout(() => closeGaps(true), 0); }, 0); } },
      { label: 'Ripple delete', icon: 'trash', hint: 'Alt+Del', danger: true, onClick: () => { setSel(ids); setTimeout(() => remove(true), 0); } },
    ]);
  };
  const addMedia = (m, trackIdx = 0, at = null, audioIdx = 0, replace = false, dir = 'down') => edit((d, s) => {
    const isAudio = m.kind === 1; const len = m.kind >= 2 ? 5 : Math.max(0.1, (m.srcOut > 0 ? m.srcOut : m.duration) - (m.srcIn || 0));
    const vt = s.videoTracks[trackIdx] || s.videoTracks[0]; const at_ = at ?? Math.max(0, ...(isAudio ? (s.audioTracks[audioIdx] || s.audioTracks[0]).clips : vt.clips).map((c) => c.start + c.duration), 0);
    const link = m.hasVideo && m.hasAudio && m.kind === 0 ? nextId(d) : '0';
    const W = s.width, H = s.height; const fit = m.width ? Math.max(W / m.width, H / m.height) : 1;
    const mk = (type) => ({ id: nextId(d), type, mediaId: m.id, name: m.name, start: at_, duration: len, in: m.srcIn || 0, speed: 1, preservePitch: false, linkId: link, enabled: true, posX: anim(0), posY: anim(0), scaleX: anim(type === 1 ? 1 : fit), scaleY: anim(type === 1 ? 1 : fit), rotation: anim(0), opacity: anim(1), volume: anim(1), uniformScale: true, effects: [], transIn: { type: 0, duration: 1 }, transOut: { type: 0, duration: 1 } });
    const vi = s.videoTracks.indexOf(vt);
    if (!isAudio) place(s, 'v', vi, mk(m.kind === 2 || m.kind === 3 ? 2 : 0), { replace, dir });
    if (m.hasAudio && m.kind !== 2) place(s, 'a', s.audioTracks[audioIdx] ? audioIdx : 0, mk(1), { replace, dir });
    sfx('press');
  });
  /** A B-roll bank shot (Studio → B-roll): picture only, from the middle of the shot, on the dropped video track or,
   *  double-clicked, on a "B-roll" track above everything at the playhead. */
  /** A new effect layer over the whole edit, on the top video track (a new "Effects" track if that one's busy);
   *  with fx, that effect goes straight on it. It's selected so its controls open on the right. */
  const addFxLayer = (fx = null) => {
    let made = null;
    edit((d, s) => {
      const end = Math.max(0, ...s.videoTracks.flatMap((tr) => tr.clips.filter((c) => c.type !== FX_LAYER).map((c) => c.start + c.duration)));
      const len = end > 0.5 ? end : 10;
      let vi = s.videoTracks.length - 1;
      if (vi < 0 || s.videoTracks[vi].locked || s.videoTracks[vi].clips.some((c) => c.start < len && c.start + c.duration > 0)) { s.videoTracks.push({ type: 0, name: 'Effects', muted: false, locked: false, volume: { base: 1 }, clips: [] }); vi = s.videoTracks.length - 1; }
      made = { id: nextId(d), type: FX_LAYER, name: fx ? `${fx.name} layer` : 'Effect layer', start: 0, duration: len, in: 0, speed: 1, linkId: '0', enabled: true, posX: anim(0), posY: anim(0), scaleX: anim(1), scaleY: anim(1), rotation: anim(0), opacity: anim(1), volume: anim(1), uniformScale: true,
        effects: fx ? [{ effectId: fx.id, enabled: true, params: Object.fromEntries(fx.params.map((p) => [p[0], anim(p[4])])) }] : [], transIn: { type: 0, duration: 1 }, transOut: { type: 0, duration: 1 } };
      place(s, 'v', vi, made);
    });
    if (made) { setSel([made.id]); toast(fx ? `${fx.name} added on an effect layer over the whole edit. Drag its ends to cover just part of it.` : 'Effect layer added over the whole edit. Pick effects in Effects on the left.', { kind: 'success' }); }
    sfx('success');
  };
  const addBroll = async (item, vi = null, at = null) => {
    const [m] = await importPaths([item.path]); if (!m) return;
    edit((d, s) => {
      if (vi == null) { vi = s.videoTracks.findIndex((tr) => tr.name === 'B-roll'); if (vi < 0) { s.videoTracks.push({ type: 0, name: 'B-roll', muted: false, locked: false, volume: { base: 1 }, clips: [] }); vi = s.videoTracks.length - 1; } }
      const inS = Math.max(0, item.s || 0); const len = Math.max(0.5, item.e ? item.e - inS : Math.min(3, m.duration || 3));
      const W = s.width, H = s.height; const fit = m.width ? Math.max(W / m.width, H / m.height) : 1;
      place(s, 'v', vi, { id: nextId(d), type: m.kind === 2 || m.kind === 3 ? 2 : 0, mediaId: m.id, name: item.what ? `B-roll: ${item.what}`.slice(0, 60) : `B-roll ${m.name}`, start: at ?? t, duration: len, in: inS, speed: 1, preservePitch: false, linkId: '0', enabled: true, posX: anim(0), posY: anim(0), scaleX: anim(fit), scaleY: anim(fit), rotation: anim(0), opacity: anim(1), volume: anim(0), uniformScale: true, effects: [], transIn: { type: 0, duration: 1 }, transOut: { type: 0, duration: 1 } }, { replace: true });
    });
    sfx('press');
  };
  const [titleEdit, setTitleEdit] = useState(null); // null | {} (new) | { clipId } | { clipId, ids } (style for many)
  const [musicOpen, setMusicOpen] = useState(false);
  // Isolate voices: every voice clip's sound swapped onto a cleaned copy (made in the background), or back to the original.
  const [voiceOpen, setVoiceOpen] = useState(false); const [voiceBusy, setVoiceBusy] = useState('');
  const voiceClips = (s) => s.audioTracks.filter((tr) => !tr.muted && !/^music/i.test(tr.name || '')).flatMap((tr) => tr.clips)
    .filter((c) => c.type === 1 && c.enabled !== false && base(c.volume, 1) > 0 && media[c.mediaId]?.hasAudio !== false && media[c.mediaId] && !/[\\/]music[\\/]/i.test(media[c.mediaId].path || ''));
  const origOf = (mid) => media[mid]?.isolatedFrom || mid;
  const isolateVoices = async (mode) => {
    const clips = voiceClips(seq); if (!clips.length) return toast('There\'s no voice on the timeline to clean (music and muted clips are left alone).', { kind: 'warn' });
    setVoiceOpen(false); setVoiceBusy('Starting…');
    try {
      if (dirty) await save(true);
      const job = await api.post(`/api/projects/${id}/isolate`, { mediaIds: [...new Set(clips.map((c) => origOf(c.mediaId)))], mode });
      let j = job; const t0 = Date.now();
      while (!['done', 'failed', 'cancelled'].includes(j.status) && Date.now() - t0 < 4 * 3600000) {
        await new Promise((ok) => setTimeout(ok, 1500)); j = await api.get(`/api/jobs/${job.id}`); j = j.job || j;
        setVoiceBusy(`${Math.round((j.progress || 0) * 100)}%`);
      }
      if (j.status !== 'done') throw new Error(j.error || 'Cleaning the voices stopped.');
      const made = j.result?.made || []; if (!made.length) throw new Error('None of those clips had sound to clean.');
      const map = new Map(made.map((x) => [x.from, x.item]));
      let n = 0;
      edit((d, s) => {
        for (const x of made) if (!d.media.some((m) => m.id === x.item.id)) d.media.push(x.item);
        for (const c of voiceClips(s)) { const it = map.get(origOf(c.mediaId)); if (it && c.mediaId !== it.id) { c.mediaId = it.id; n++; } }
      });
      sfx('success'); toast(`${n} voice clip${n === 1 ? '' : 's'} now use${n === 1 ? 's' : ''} the ${mode === 'clean' ? 'cleaned' : 'isolated'} voice, in the preview and the export. Undo (Ctrl+Z) or Isolate voices → Original sound puts it back.`, { kind: 'success', ms: 7000 });
    } catch (e) { sfx('error'); toast(e.message, { kind: 'error' }); } finally { setVoiceBusy(''); }
  };
  const originalVoices = () => { let n = 0; edit((d, s) => { for (const tr of s.audioTracks) for (const c of tr.clips) { const o = media[c.mediaId]?.isolatedFrom; if (o && media[o]) { c.mediaId = o; n++; } } }); setVoiceOpen(false); sfx('success'); toast(`${n} clip${n === 1 ? '' : 's'} back on the original sound.`, { kind: 'success' }); };
  // Timeline area height: drag the bar above it (▲ ▼) to give the timeline or the preview more room; remembered.
  const defBottom = () => Math.round(Math.max(260, window.innerHeight * 0.38));
  const [bottomH, setBottomH] = useState(() => { try { return Number(localStorage.getItem('eu.edBottom')) || defBottom(); } catch { return defBottom(); } });
  const setBottom = (v) => { const h = v == null ? defBottom() : Math.max(150, Math.min(window.innerHeight - 220, Math.round(v))); setBottomH(h); try { if (v == null) localStorage.removeItem('eu.edBottom'); else localStorage.setItem('eu.edBottom', String(h)); } catch { /* ignore */ } };
  const startResize = (e) => {
    e.preventDefault(); const y0 = e.clientY, h0 = bottomH;
    const move = (ev) => { if (ev.buttons === 0) return up(); setBottom(h0 - (ev.clientY - y0)); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  /** Add a library track at the playhead on the Music track, quiet under the voice and no longer than the edit. */
  const addMusic = async (trackId, title) => {
    const { path: file } = await api.post('/api/music/file', { id: trackId });
    const [m] = await importPaths([file]); if (!m) return;
    edit((d, s) => {
      let ai = s.audioTracks.findIndex((tr) => tr.name === 'Music');
      if (ai < 0) { s.audioTracks.push({ type: 1, name: 'Music', muted: false, locked: false, volume: { base: 1 }, clips: [] }); ai = s.audioTracks.length - 1; }
      const end = Math.max(0, ...s.videoTracks.flatMap((tr) => tr.clips.map((c) => c.start + c.duration)));
      const at = t < end - 0.5 ? t : 0; const len = Math.max(1, Math.min(m.duration || 30, (end > at ? end - at : m.duration || 30)));
      place(s, 'a', ai, { id: nextId(d), type: 1, mediaId: m.id, name: title || m.name, start: at, duration: len, in: 0, speed: 1, preservePitch: false, linkId: '0', enabled: true, posX: anim(0), posY: anim(0), scaleX: anim(1), scaleY: anim(1), rotation: anim(0), opacity: anim(1), volume: anim(0.25), uniformScale: true, effects: [], transIn: { type: 2, duration: 0.5 }, transOut: { type: 2, duration: 1.5 } }, { replace: true });
    });
    toast(`Added "${title}" on the Music track at 25% volume. Select it to change the volume.`, { kind: 'success' });
  };
  /** A YouTube (or other) link: the engine downloads its audio, and it goes on the timeline at the playhead, full length, on the first free audio track. */
  const [linkBusy, setLinkBusy] = useState(false);
  const addLink = async (url) => {
    url = String(url || '').trim(); if (!url || linkBusy) return;
    setLinkBusy(true); const tid = toast('Getting the audio from that link. It goes on the timeline in a moment.', { kind: 'info', ms: 60000 });
    try {
      const r = await api.post('/api/studio/link', { url });
      const [m] = await importPaths([r.path]); if (!m) return;
      edit((d, s) => {
        const len = Math.max(0.5, m.duration || 30); const at = t;
        const free = (tr) => !tr.locked && !tr.clips.some((x) => x.start < at + len - 1e-3 && x.start + x.duration > at + 1e-3);
        let ai = s.audioTracks.findIndex(free);
        if (ai < 0) { s.audioTracks.push({ type: 1, name: `Audio ${s.audioTracks.length + 1}`, muted: false, locked: false, volume: { base: 1 }, clips: [] }); ai = s.audioTracks.length - 1; }
        place(s, 'a', ai, { id: nextId(d), type: 1, mediaId: m.id, name: r.title || m.name, start: at, duration: len, in: 0, speed: 1, preservePitch: false, linkId: '0', enabled: true, posX: anim(0), posY: anim(0), scaleX: anim(1), scaleY: anim(1), rotation: anim(0), opacity: anim(1), volume: anim(1), uniformScale: true, effects: [], transIn: { type: 0, duration: 1 }, transOut: { type: 0, duration: 1 } });
      });
      sfx('success'); toast(`Added "${r.title}" at the playhead. Drag it, trim it or lower its volume like any clip.`, { kind: 'success' });
    } catch (e) { sfx('error'); toast(e.message, { kind: 'error', title: "Couldn't add that link", ms: 9000 }); }
    // The "getting it" note goes as soon as there's an answer (it used to outlast the error and promise audio that never came).
    finally { closeToast(tid); setLinkBusy(false); }
  };
  const askLink = async () => { const u = await promptDialog({ title: 'Add audio from a YouTube link', label: 'Paste the link', placeholder: 'https://www.youtube.com/watch?v=...', confirm: 'Add to timeline' }); if (u) addLink(u); };
  // Pasting a link anywhere in Studio (not into a text box) adds it straight to the timeline.
  useEffect(() => {
    const onPaste = (e) => {
      if (document.body.dataset.screen && document.body.dataset.screen !== '/studio') return;
      const el = e.target; if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const txt = (e.clipboardData?.getData('text') || '').trim();
      if (/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(txt)) { e.preventDefault(); addLink(txt); }
    };
    window.addEventListener('paste', onPaste); return () => window.removeEventListener('paste', onPaste);
  });
  /** Replace the project with a version the engine produced (AI / agent edit), keeping Ctrl+Z working. */
  const adoptServerData = (next) => { setDataRaw((prev) => { undo.current.push(JSON.stringify(prev)); redo.current = []; return markCaptions(next); }); setDirty(false); };
  const aiEdit = async (instruction) => {
    clearTimeout(saveTimer.current);
    const r = await api.post(`/api/projects/${id}/ai-edit`, { instruction, data });
    if (r.changed) adoptServerData(r.data);
    return r;
  };
  const aiUndo = async () => { const r = await act(() => api.post(`/api/projects/${id}/ai-undo`), { ok: 'Undid the last AI edit' }); adoptServerData(r.data); };
  useEvent('studio.updated', (x) => {
    if (x.projectId !== id || x.via?.startsWith('ai:') || x.via === 'undo') return; // our own AI edits are already applied
    if (dirtyRef.current) { toast(`${x.via?.startsWith('agent:') ? 'An agent' : 'Someone'} changed this project. Save or undo your changes, then reopen it to see theirs.`, { kind: 'warn', ms: 8000 }); return; }
    api.get(`/api/projects/${id}`).then((p) => { adoptServerData(p.data); toast(x.done?.slice(0, 3).join(' · ') || 'Project updated', { kind: 'info', title: x.via?.startsWith('agent:') ? `Edited by ${x.via.slice(6)}` : 'Project updated' }); });
  }, [id]);
  const addText = () => setTitleEdit({});
  const saveTitle = ({ text, posY, duration, fade }) => {
    const tid = titleEdit?.clipId; let newTitle = null;
    if (titleEdit?.ids?.length > 1) {
      // One style for many: every selected title/caption gets the look (and the position, if you moved it); words and timing stay.
      const first = findClip(seq, tid)?.c; const movedY = first && Math.abs(valAt(first.posY, 0) - posY) > 1;
      edit((d, s) => { for (const cid of titleEdit.ids) { const f = findClip(s, cid); if (!f || f.c.type !== 3) continue; for (const k of STYLE_KEYS) if (text[k] !== undefined) f.c.text[k] = text[k]; if (movedY && !isAnimated(f.c.posY)) f.c.posY = anim(posY); } });
      setTitleEdit(null); sfx('success'); return;
    }
    edit((d, s) => {
      if (tid) { const f = findClip(s, tid); if (!f) return; const c = f.c; c.text = text; c.name = text.text.slice(0, 40); c.duration = duration; c.posY = isAnimated(c.posY) ? c.posY : anim(posY); c.transIn = { type: fade ? 2 : 0, duration: fade || 0.25 }; c.transOut = { type: fade ? 2 : 0, duration: fade || 0.25 }; return; }
      newTitle = nextId(d); place(s, 'v', s.videoTracks.length - 1, { id: newTitle, type: 3, mediaId: '', name: text.text.slice(0, 40), start: t, duration, in: 0, speed: 1, preservePitch: false, linkId: '0', enabled: true, posX: anim(0), posY: anim(posY), scaleX: anim(1), scaleY: anim(1), rotation: anim(0), opacity: anim(1), volume: anim(1), uniformScale: true, effects: [], transIn: { type: fade ? 2 : 0, duration: fade || 0.25 }, transOut: { type: fade ? 2 : 0, duration: fade || 0.25 }, text });
    });
    if (newTitle) setSel([newTitle]); // selected, so text animations and effects go straight on it
    setTitleEdit(null); sfx('success');
  };

  // keyboard
  useEffect(() => {
    const k = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (document.querySelector('.modal')) return; // dialogs (title designer, export) get the keyboard
      const mod = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase();
      if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); }
      else if (mod && key === 's') { e.preventDefault(); save(); }
      else if (mod && key === 'c') { if (copyClips()) e.preventDefault(); }
      else if (mod && key === 'x') { e.preventDefault(); cut(); }
      else if (mod && key === 'v') { e.preventDefault(); pasteAt(t); }
      else if (mod && key === 'd' && e.shiftKey) { e.preventDefault(); if (sel.length) setTransitions(sel, 1); }
      else if (mod && key === 'd') { e.preventDefault(); duplicate(); }
      else if (mod && key === 'r') { e.preventDefault(); if (sel.length) speedDialog(); }
      else if (e.shiftKey && key === 'e' && sel.length) { e.preventDefault(); const on = sel.every((cid) => findClip(seq, cid)?.c.enabled !== false); setEnabled(sel, !on); }
      else if (key === ' ') { e.preventDefault(); setPlaying((p) => !p); }
      else if (key === 'l') setPlaying(true);
      else if (key === 'k') setPlaying(false);
      else if (key === 'j') { setPlaying(false); setT((x) => Math.max(0, x - 1)); }
      else if (key === 's' && !mod) { e.preventDefault(); split(e.shiftKey); }
      else if (mod && key === 'b') { e.preventDefault(); split(true); }
      else if (mod && key === 'a') { e.preventDefault(); setSel([...seq.videoTracks, ...seq.audioTracks].filter((tr) => !tr.locked).flatMap((tr) => tr.clips.map((c) => c.id))); }
      else if (key === 'm' && !mod) { e.preventDefault(); const at = Math.round(t * 1000) / 1000; edit((d, s) => { const ms = s.markers || []; s.markers = ms.some((m) => Math.abs(m.t - at) < 0.05) ? ms.filter((m) => Math.abs(m.t - at) >= 0.05) : [...ms, { t: at }].sort((a, b) => a.t - b.t); }); sfx('tap'); }
      else if ((key === ';' || key === "'") && !mod) { e.preventDefault(); const ms = (seq.markers || []).map((m) => m.t); const nx = key === "'" ? ms.find((x) => x > t + 0.01) : [...ms].reverse().find((x) => x < t - 0.01); if (nx != null) setT(nx); }
      else if (key === 'q' && !mod) { e.preventDefault(); trimToPlayhead('before'); }
      else if (key === 'w' && !mod) { e.preventDefault(); trimToPlayhead('after'); }
      else if (key === 'v') setTool('select');
      else if (key === 'c') setTool('razor');
      else if (key === 'f2' && sel.length) { e.preventDefault(); const f = findClip(seq, sel[0]); if (f) renameClip(f.c); }
      else if (key === 't' && !mod) addText();
      else if ((key === 'delete' || key === 'backspace') && sel.length) { e.preventDefault(); remove(e.altKey || e.shiftKey, closeGapsOn); if (closeGapsOn) setTimeout(() => closeGaps(true), 0); }
      else if (key === 'arrowleft') { e.preventDefault(); setT((x) => Math.max(0, x - (e.shiftKey ? 1 : 1 / (seq?.fps || 30)))); }
      else if (key === 'arrowright') { e.preventDefault(); setT((x) => x + (e.shiftKey ? 1 : 1 / (seq?.fps || 30))); }
      else if (key === 'home') setT(0);
      else if (key === 'end') setT(duration);
      else if (key === '=' || key === '+') setZoom((z) => Math.min(600, z * 1.25));
      else if (key === '-') setZoom((z) => Math.max(4, z / 1.25));
    };
    const k0 = k; const kk = (e) => { if (document.body.dataset.screen && document.body.dataset.screen !== '/studio') return; k0(e); }; window.addEventListener('keydown', kk); return () => window.removeEventListener('keydown', kk);
  }); // every draw: the keys always act on this draw's state, and the playhead as it is while playing (PB.editorT)

  // The Export window opens straight away; the save runs alongside and the export starts only once it has landed
  // (on a busy PC the save could take a while and the button just spun).
  const savingFor = useRef(null);
  if (!data || !seq) return html`<div class="page"><${Loading} /></div>`;
  const selected = sel.length === 1 ? findClip(seq, sel[0]) : null;

  // An empty timeline has nothing to export: say so instead of opening a window whose export can only fail.
  const isEmpty = () => ![...seq.videoTracks, ...seq.audioTracks].some((tr) => tr.clips?.length);
  const nothingYet = () => { toast('The timeline is empty. Import a video (left panel) or add a title first, then export.', { kind: 'warn', title: 'Nothing to export yet' }); };
  const exportNow = () => { if (isEmpty()) return nothingYet(); savingFor.current = save(true); setExporting(true); };
  return html`<div ref=${edRoot} style=${`position:absolute;inset:0;display:grid;grid-template-columns:minmax(0, 1fr);grid-template-rows:46px minmax(0, 1fr) min(${bottomH}px, calc(100% - 46px - 260px));background:var(--ed-bg)`}>
    <div class="row st-head" style="padding:0 12px;background:var(--surface);border-bottom:1px solid var(--line);gap:10px;min-width:0;overflow-x:auto">
      <${Button} kind="ghost" size="sm" icon="chevronLeft" title="All projects" onClick=${() => { if (dirty) save(true); navigate('/studio'); }} />
      <b class="ellipsis" style="max-width:260px;cursor:text" title="Click to rename the project" onClick=${renameProject}>${proj.name || 'Untitled edit'}</b><span class="faint tnum" style="font-size:var(--fs-sm)">${seq.width}×${seq.height} · ${seq.fps} fps</span>
      <span class="faint" style="font-size:var(--fs-xs)">${dirty ? 'Unsaved changes' : 'Saved'}</span>
      <div class="spacer" />
      <div class="btn-group"><button class=${tool === 'select' ? 'on' : ''} title="Selection (V)" onClick=${() => { sfx('tap'); setTool('select'); }}><${Icon} name="pointer" size=${14} /></button><button class=${tool === 'razor' ? 'on' : ''} title="Razor (C)" onClick=${() => { sfx('tap'); setTool('razor'); }}><${Icon} name="scissors" size=${14} /></button><button title="Add title (T)" onClick=${addText}><${Icon} name="type" size=${14} /></button></div>
      <button class=${'chip' + (snap ? ' on' : '')} title="Snapping (hold Alt to bypass)" onClick=${() => { sfx('toggle'); setSnap(!snap); }}><${Icon} name="magnet" size=${13} />Snap</button>
      <button class=${'chip' + (closeGapsOn ? ' on' : '')} title=${SNAP_BACK_TIP(closeGapsOn)} onClick=${toggleSnapBack}><${Icon} name="layers" size=${13} />Snap back${closeGapsOn ? ': on' : ''}</button>
      <${Button} kind="ghost" size="sm" icon="scissors" title="Split at playhead (S, Shift+S for all tracks)" onClick=${() => split(false)} />
      <${Button} kind="ghost" size="sm" icon="undo" title="Undo (Ctrl+Z)" disabled=${!undo.current.length} onClick=${doUndo} />
      <${Button} kind="ghost" size="sm" icon="redo" title="Redo (Ctrl+Shift+Z)" disabled=${!redo.current.length} onClick=${doRedo} />
      <div style="width:1px;height:22px;background:var(--line)" />
      <${Button} kind="ghost" size="sm" icon="volume" onClick=${() => setMusicOpen(true)} title="Free music library: listen and add">Music</${Button}>
      <${Button} kind="ghost" size="sm" icon="mic" disabled=${!!voiceBusy} onClick=${() => setVoiceOpen(true)} title="Clean every voice on the timeline: background noise, wind and room hum taken out (music is left alone)">${voiceBusy ? `Isolating voices ${voiceBusy}` : 'Isolate voices'}</${Button}>
      <${Button} kind="ghost" size="sm" icon="link" disabled=${linkBusy} onClick=${askLink} title="Paste a YouTube link and its audio goes on the timeline at the playhead (or just press Ctrl+V on the timeline)">${linkBusy ? 'Getting audio...' : 'YouTube link'}</${Button}>
      <${Button} kind="ghost" size="sm" icon="external" onClick=${() => act(() => api.post(`/api/projects/${id}/open-velo`), { ok: 'Opening in Velo', sound: 'open' })}>Open in Velo</${Button}>
      <div class="row st-actions" style="gap:10px"><${Button} kind="ghost" size="sm" onClick=${() => save()}>Save</${Button}>
      <${Button} kind="moss" size="sm" icon="check" onClick=${() => { if (isEmpty()) return nothingYet(); savingFor.current = save(true); setSending(true); }} title="Export this edit and send it to Approved: it becomes the clip's newest version, approved and on the schedule (no uploading to YouTube by hand)">Send to Approved</${Button}>
      <${Button} kind="primary" size="sm" icon="upload" onClick=${exportNow}>Export</${Button}></div>
    </div>
    <div style="display:grid;grid-template-columns:260px minmax(0, 1fr) 300px;grid-template-rows:minmax(0, 1fr);min-height:0;overflow:hidden">
      <${LeftPanel} tab=${leftTab} setTab=${setLeftTab} data=${data} onAdd=${addMedia} selected=${selected} edit=${edit} importFiles=${importFiles} importPaths=${importPaths} importing=${importing} aiEdit=${aiEdit} aiUndo=${aiUndo} projectId=${id} onBroll=${addBroll} onFxLayer=${addFxLayer} selIds=${sel} t=${t} />
      <${Monitor} seq=${seq} media=${media} t=${t} setT=${setT} playing=${playing} setPlaying=${setPlaying} duration=${duration} selected=${selected} sel=${sel} edit=${edit} setSel=${setSel} onEditTitle=${(cid) => setTitleEdit({ clipId: cid })} />
      <${EffectControls} selected=${selected} sel=${sel} findClip=${findClip} seq=${seq} edit=${edit} media=${media} t=${t} setT=${setT} onEditTitle=${(cid, ids) => setTitleEdit({ clipId: cid, ids })} />
    </div>
    <div style="display:flex;flex-direction:column;min-height:0;overflow:hidden;position:relative">
    <div class="ed-split" title="Drag up or down to resize the timeline (double-click to reset)" onPointerDown=${startResize} onDblClick=${() => setBottom(null)}><span>▲</span><span class="ed-grip" /><span>▼</span></div>
    <${CaptionsBar} seq=${seq} media=${media} sel=${sel} setSel=${setSel} edit=${edit} findClip=${findClip} nextId=${nextId} />
    <${Timeline} snapBack=${closeGapsOn} onSnapBack=${toggleSnapBack} seq=${seq} media=${media} t=${t} setT=${setT} sel=${sel} setSel=${setSel} tool=${tool} snap=${snap} zoom=${zoom} setZoom=${setZoom} duration=${duration} edit=${edit} findClip=${findClip} linked=${linked} onAdd=${addMedia} nextId=${nextId} onDropFiles=${dropFilesOnTrack} onBroll=${addBroll} onClipMenu=${clipMenu} onEditTitle=${(cid) => setTitleEdit({ clipId: cid })} /></div>
    ${exporting ? html`<${ExportDialog} id=${id} saving=${savingFor.current} onClose=${() => setExporting(false)} />` : null}
    ${sending ? html`<${SendApproved} id=${id} proj=${proj} saving=${savingFor.current} onClose=${() => setSending(false)} />` : null}
    ${musicOpen ? html`<${MusicLibrary} onClose=${() => setMusicOpen(false)} onAdd=${addMusic} />` : null}
    ${voiceOpen ? (() => { const vc = voiceClips(seq); const onCopy = vc.filter((c) => media[c.mediaId]?.isolatedFrom).length; return html`<${Modal} title="Isolate voices" onClose=${() => setVoiceOpen(false)}>
      <p class="muted" style="font-size:var(--fs-sm);margin:0 0 12px">Cleans the sound of every voice clip on the timeline (${vc.length} clip${vc.length === 1 ? '' : 's'}${onCopy ? `, ${onCopy} already cleaned` : ''}). Music, muted clips and the Music track are left alone. It runs in the background; the preview and the export both use the cleaned voice, and it stays in sync with the captions.</p>
      <div class="col" style="gap:8px">
        <${Button} kind="primary" icon="mic" disabled=${!vc.length} onClick=${() => isolateVoices('isolate')}>Isolate the voices (strong)</${Button}>
        <div class="faint" style="font-size:var(--fs-xs);margin:-2px 0 4px">Takes out background noise, wind, traffic and room hum and quiets the gaps between words. Best for outdoor and noisy footage.</div>
        <${Button} kind="soft" disabled=${!vc.length} onClick=${() => isolateVoices('clean')}>Clean them up (light)</${Button}>
        <div class="faint" style="font-size:var(--fs-xs);margin:-2px 0 4px">Takes off steady hiss and hum only; the voice sounds untouched. Good for footage that's already fairly clean.</div>
        ${onCopy ? html`<${Button} kind="ghost" onClick=${originalVoices}>Put the original sound back</${Button}>` : null}
      </div></${Modal}>`; })() : null}
    ${titleEdit ? html`<${TitleDesigner} seq=${seq} clip=${titleEdit.clipId ? findClip(seq, titleEdit.clipId)?.c : null} count=${titleEdit.ids?.length || 1} onClose=${() => setTitleEdit(null)} onSave=${saveTitle} />` : null}
  </div>`;
}

/**
 * Put a clip on a track without destroying anything: clips it lands on are pushed down one
 * layer (V2 → V1, A1 → A2), cascading, and a new track is added when the bottom is reached.
 * Hold Shift while dropping to push them up a layer instead, or Ctrl to overwrite
 * (Velo/Premiere behaviour: what's underneath is trimmed).
 * kind: 'v' | 'a'. Returns the number of clips that were moved.
 */
function place(s, kind, ti, c, { replace = false, keep = new Set(), dir = 'down' } = {}) {
  const list = kind === 'v' ? s.videoTracks : s.audioTracks;
  ti = Math.max(0, Math.min(list.length - 1, ti));
  if (replace) { overwrite(list[ti], c); return 0; }
  const tr = list[ti];
  const hit = (x) => x.id !== c.id && !keep.has(x.id) && x.start < c.start + c.duration - 1e-6 && x.start + x.duration > c.start + 1e-6;
  const bumped = tr.clips.filter(hit);
  tr.clips = [...tr.clips.filter((x) => !bumped.includes(x) && x.id !== c.id), c].sort((a, b) => a.start - b.start);
  let pushed = 0;
  for (const x of bumped) { pushed += 1 + pushAside(s, kind, list.indexOf(tr), x, keep, dir); }
  return pushed;
}
/**
 * The next layer down (or up) as it appears on screen: video tracks are drawn V1 at the bottom,
 * audio tracks A1 at the top. A new track is added when there's no layer left in that direction.
 */
function pushAside(s, kind, fromTi, x, keep, dir) {
  const list = kind === 'v' ? s.videoTracks : s.audioTracks;
  const step = (kind === 'v') === (dir === 'down') ? -1 : 1;
  let ti = fromTi + step;
  while (ti >= 0 && ti < list.length && list[ti].locked) ti += step;
  if (ti < 0 || ti >= list.length) {
    const fresh = { type: kind === 'v' ? 0 : 1, name: '', muted: false, locked: false, volume: { base: 1 }, clips: [] };
    if (ti < 0) { list.unshift(fresh); ti = 0; } else { list.push(fresh); ti = list.length - 1; }
    list.forEach((t, i) => { if (!t.name || /^[VA]\d+$/.test(t.name)) t.name = `${kind === 'v' ? 'V' : 'A'}${i + 1}`; });
  }
  return place(s, kind, ti, x, { keep, dir });
}

/** Velo's overwrite-insert: whatever the new clip covers on its track is trimmed or removed. */
function overwrite(track, c) {
  const s = c.start, e = c.start + c.duration;
  const out = [];
  for (const x of track.clips) {
    if (x.id === c.id) continue;
    const xe = x.start + x.duration;
    if (xe <= s + 1e-6 || x.start >= e - 1e-6) { out.push(x); continue; }
    if (x.start < s - 1e-6) { const left = { ...x, duration: s - x.start }; out.push(left); if (xe > e + 1e-6) out.push({ ...clone(x), id: x.id + 'r' + Math.round(e * 1000), start: e, duration: xe - e, in: (x.in || 0) + (e - x.start) * (x.speed || 1) }); }
    else if (xe > e + 1e-6) out.push({ ...x, start: e, duration: xe - e, in: (x.in || 0) + (e - x.start) * (x.speed || 1) });
  }
  out.push(c); out.sort((a, b) => a.start - b.start);
  track.clips = out.filter((x) => x.duration > 0.01);
}

// ------------------------------------------------------------ AI edit: describe a change, the connected AI makes it
const AI_EXAMPLES = ['Add a hook title "WAIT FOR IT" for the first 2 seconds', 'Slowly zoom in on the first clip from 100% to 120%', 'Cut the first 2 seconds', 'Add cross dissolves between the clips', 'Make the whole edit black and white', 'Add a subscribe banner for the last 3 seconds'];
/** Change all selected captions at once: size, font, and "2 words per line" so none run off the screen. */
const argbOf = (hex) => '#ff' + String(hex || '#ffffff').replace('#', '').slice(-6).toLowerCase();
/** A caption look (the same quick looks as the clip panel) as Studio text settings, for captions and for the Hook title. */
function lookText(v, hook) {
  if (hook) {
    const font = v.hookFont || v.font;
    return { family: font, bold: HEAVY.has(font), pixelSize: v.hookSize || Math.round((v.size || 84) * 0.72), uppercase: !!v.hookUpper, color: argbOf(v.hookColor || '#ffffff'),
      box: !!v.hookBox, boxColor: argbOf(v.hookBg || '#ffffff'), boxPad: 18, boxRadius: v.hookBox ? v.hookRadius || 0 : 0, outlineColor: argbOf(v.hookOutline || '#000000'), outlineWidth: v.hookBox ? 0 : Math.round((v.hookOutlineWidth ?? 8) / 2), shadow: v.hookBox ? 0 : v.shadow || 0 };
  }
  return { family: v.font, bold: HEAVY.has(v.font), pixelSize: v.size || 84, uppercase: v.uppercase !== false, color: argbOf(v.primary), outlineColor: argbOf(v.outline), outlineWidth: Math.round((v.outlineWidth ?? 7) / 2), shadow: v.shadow || 0, box: false, hlColor: argbOf(v.highlight) };
}

function CaptionsBar({ seq, media, sel, setSel, edit, findClip, nextId }) {
  // Open / closed (remembered), so the caption tools never crowd the timeline; the keyword word list has its own toggle.
  const [open, setOpenRaw] = useState(() => { try { return localStorage.getItem('eu.capOpen') !== '0'; } catch { return true; } });
  const setOpen = (v) => { setOpenRaw(v); try { localStorage.setItem('eu.capOpen', v ? '1' : '0'); } catch { /* ignore */ } };
  const [showWords, setShowWords] = useState(false);
  const [liveSize, setLiveSize] = useState(null); // while the size slider is dragged
  const [look, setLook] = useState('signature'); const [titleLook, setTitleLook] = useState(''); const [busy, setBusy] = useState('');
  const fromEvent = useRef(null);
  useEffect(() => { const f = (e) => fromEvent.current?.(e.detail || []); window.addEventListener('studio-captions', f); return () => window.removeEventListener('studio-captions', f); }, []);
  if (!seq) return null;
  const all = [...seq.videoTracks].flatMap((tr) => tr.clips.filter(isCaption));
  const lookV = (LOOKS.find((l) => l.id === look) || LOOKS[0]).v;
  // Captions follow what you hear: the clips on the audio tracks (or the video clips when there are none).
  const sources = () => {
    // Never the music: the Music track, library tracks and muted clips have no words to caption (asking for them used
    // to send the song off to be transcribed and the button just waited).
    const isMusic = (tr, c) => /^music/i.test(tr.name || '') || /[\\/]music[\\/]/i.test(media[c.mediaId]?.path || '') || base(c.volume, 1) === 0;
    const pick = (tracks, type) => tracks.filter((tr) => !tr.muted).flatMap((tr) => tr.clips.filter((c) => !isMusic(tr, c))).filter((c) => c.type === type && c.enabled !== false && media[c.mediaId]?.path);
    const a = pick(seq.audioTracks, 1); return (a.length ? a : pick(seq.videoTracks.filter((tr) => tr.name !== 'B-roll'), 0)).map((c) => ({ path: media[c.mediaId].path, in: c.in || 0, duration: c.duration, start: c.start, speed: c.speed || 1 }));
  };
  // The video / sound clips picked on the timeline (B-roll included): "Add captions" can make captions for just these.
  const pickedOf = (ids) => ids.map((id) => findClip(seq, id)?.c).filter((c) => c && (c.type === 0 || c.type === 1) && c.enabled !== false && media[c.mediaId]?.path);
  const picked = pickedOf(sel);
  const asSrc = (c) => ({ path: media[c.mediaId].path, in: c.in || 0, duration: c.duration, start: c.start, speed: c.speed || 1 });
  // spans: only the captions over those stretches are replaced (all of them when it's the whole edit).
  const insert = (caps, spans) => edit((d, s) => {
    const over = (c) => !spans || spans.some(([a, b]) => c.start < b - 1e-3 && c.start + c.duration > a + 1e-3);
    for (const tr of s.videoTracks) tr.clips = tr.clips.filter((c) => !(isCaption(c) && over(c)));
    let tr = s.videoTracks.find((x) => x.name === 'Captions');
    if (!tr) { tr = { type: 0, name: 'Captions', muted: false, locked: false, volume: { base: 1 }, clips: [] }; const hi = s.videoTracks.findIndex((x) => x.name === 'Hook'); s.videoTracks.splice(hi >= 0 ? hi : s.videoTracks.length, 0, tr); }
    const a = (v) => ({ base: v }); const posY = Math.round(s.height * 0.28);
    // Captions added for picked clips look like the captions already there (font, size, capitals...), else the chosen look.
    const like = spans ? s.videoTracks.flatMap((t) => t.clips).find(isCaption) : null;
    const look = like ? Object.fromEntries(STYLE_KEYS.filter((k) => like.text?.[k] !== undefined).map((k) => [k, clone(like.text[k])])) : lookText(lookV, false);
    for (const k of caps) tr.clips.push({ id: nextId(d), type: 3, mediaId: '', name: k.text, start: k.start, duration: k.duration, in: 0, speed: 1, preservePitch: false, linkId: '0', enabled: true, posX: a(0), posY: a(posY), scaleX: a(1), scaleY: a(1), rotation: a(0), opacity: a(1), volume: a(1), uniformScale: true, effects: [], transIn: { type: 0, duration: 1 }, transOut: { type: 0, duration: 1 },
      text: { text: k.text, ...look, hlMode: like?.text?.hlMode || 'word', words: k.words, keywords: [] }, isCaption: true });
    tr.clips.sort((x, y) => x.start - y.start);
  });
  const addCaptions = async (only) => {
    // only: clips picked on the timeline (any video or sound clip, B-roll too); captions for just those, from what's said in them.
    const mine = only?.length ? only : null;
    const src = mine ? mine.map(asSrc) : sources(); if (!src.length) return toast('Put a video or audio clip on the timeline first.', { kind: 'warn' });
    const spans = mine ? mine.map((c) => [c.start, c.start + c.duration]) : null;
    const replacing = spans ? all.filter((c) => spans.some(([a, b]) => c.start < b - 1e-3 && c.start + c.duration > a + 1e-3)).length : all.length;
    if (replacing && !(await confirmDialog({ title: mine ? 'Replace the captions there?' : 'Make the captions again?', text: mine ? `${replacing} caption${replacing === 1 ? '' : 's'} already over ${mine.length === 1 ? 'this clip' : 'these clips'} will be replaced with captions of what's said in ${mine.length === 1 ? 'it' : 'them'}. The rest stay. Undo (Ctrl+Z) brings the old ones back.` : 'The captions on the timeline are replaced with new ones from the transcript. Undo (Ctrl+Z) brings the old ones back.', confirm: 'Make captions' }))) return;
    // The words keep their real case; capitals are only the caption's Capitals switch, so it can always be turned off.
    const req = { clips: src, wordsPerLine: lookV.wordsPerLine || 3, uppercase: false };
    try {
      setBusy('Getting the words…');
      let r = await api.post('/api/studio/captions', req);
      if (r.missing.length) {
        // No transcript yet: transcribe those videos (free Whisper on this PC), then come back for the captions.
        await api.post('/api/studio/transcribe', { paths: r.missing });
        setBusy('Transcribing the audio (a few minutes for long videos)…');
        const t0 = Date.now();
        while (r.missing.length && Date.now() - t0 < 45 * 60000) {
          await new Promise((ok) => setTimeout(ok, 6000)); r = await api.post('/api/studio/captions', req);
          if (r.failed?.length) { const why = String(r.failed[0] || '').replace(/\.\.+/g, '.').replace(/[\s,;]+$/, ''); throw new Error(`Couldn't turn the speech into text. ${why}${/[.!?]$/.test(why) ? '' : '.'}`); }
          setBusy(`Transcribing the audio${r.progress != null ? ` (${Math.round(r.progress * 100)}%)` : ''}…`);
        }
        if (r.missing.length) throw new Error('Transcribing is taking a long time. Check Production → jobs, then press Add captions again.');
      }
      if (!r.captions.length) throw new Error(mine ? `No speech was found in ${mine.length === 1 ? 'that clip' : 'those clips'}.` : 'No speech was found in these clips.');
      insert(r.captions, spans); sfx('success'); toast(`${r.captions.length} captions added${mine ? ` for ${mine.length === 1 ? 'the selected clip' : `the ${mine.length} selected clips`}` : ''} with the spoken word highlighted. Change the look or highlight below.`, { kind: 'success' });
    } catch (e) { sfx('error'); toast(e.message, { kind: 'error' }); } finally { setBusy(''); }
  };
  fromEvent.current = (ids) => { const cs = pickedOf(ids); if (!cs.length) return toast('Pick a video or sound clip first.', { kind: 'warn' }); if (!busy) { if (!open) setOpen(true); addCaptions(cs); } };
  // Captions and the opening title have their own looks (e.g. a TikTok title over Signature captions).
  const applyLook = (id, which) => {
    const v = (LOOKS.find((l) => l.id === id) || LOOKS[0]).v; if (which === 'title') setTitleLook(id); else setLook(id);
    edit((d, s) => { for (const tr of s.videoTracks) for (const c of tr.clips) {
      if (which !== 'title' && isCaption(c)) c.text = { ...c.text, ...lookText(v, false) };
      else if (which === 'title' && isHook(c) && c.text) { c.text = { ...c.text, ...lookText(v, true) }; c.rotation = { base: v.hookTilt || 0 }; }
    } });
    sfx('tap');
  };
  const hasHook = seq.videoTracks.some((tr) => tr.clips.some(isHook));
  const top = html`<div class="row wrap" style="gap:8px;padding:6px 12px;border-top:1px solid var(--line);background:var(--surface-2);font-size:var(--fs-sm)">
    <button type="button" class="chip" style="font-weight:700" title=${open ? 'Hide the caption tools (more room for the timeline)' : 'Show the caption tools'} aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? '▾' : '▸'} Captions</button>
    <${Button} size="sm" kind=${all.length || picked.length ? 'ghost' : 'primary'} icon="type" disabled=${!!busy} onClick=${() => addCaptions()} title="Captions for the whole edit">${all.length ? 'Make captions again' : 'Add captions'}</${Button}>
    ${picked.length ? html`<${Button} size="sm" kind="primary" icon="type" disabled=${!!busy} onClick=${() => addCaptions(picked)} title="Captions of what's said in the selected clip(s) only; the other captions stay">Add captions for ${picked.length === 1 ? 'the selected clip' : `${picked.length} selected clips`}</${Button}>` : null}
    <span class="faint">Captions look</span>
    <select class="select sm" style="width:auto" value=${look} onChange=${(e) => applyLook(e.target.value, 'captions')} aria-label="Caption look" title="Applies to every caption">${LOOKS.map((l) => html`<option value=${l.id}>${l.label}</option>`)}</select>
    ${hasHook ? html`<span class="faint">Title look</span>
    <select class="select sm" style="width:auto" value=${titleLook} onChange=${(e) => applyLook(e.target.value, 'title')} aria-label="Title look" title="Applies to the opening title (the text at the top)"><option value="" disabled>Pick…</option>${LOOKS.map((l) => html`<option value=${l.id}>${l.label}</option>`)}</select>` : null}
    ${busy ? html`<span class="badge sky">${busy}</span>` : !all.length ? html`<span class="faint">Makes captions from what's said, with the spoken word highlighted in gold.</span>` : null}
  </div>`;
  if (!all.length || !open) return top;
  const chosen = sel.map((id) => findClip(seq, id)?.c).filter(isCaption);
  const ids = chosen.length ? chosen.map((c) => c.id) : [];
  const forAll = (fn) => edit((d, s) => { for (const cid of ids) { const f = findClip(s, cid); if (f && isCaption(f.c)) fn(f.c); } });
  const size = chosen[0]?.text?.pixelSize || 96;
  const scale = (k) => forAll((c) => { c.text.pixelSize = Math.max(20, Math.min(320, Math.round((c.text.pixelSize || 96) * k))); });
  const twoWords = () => edit((d, s) => {
    const made = [];
    for (const cid of ids.length ? ids : all.map((c) => c.id)) {
      const f = findClip(s, cid); if (!f || !isCaption(f.c)) continue;
      const c = f.c; const words = String(c.text.text || '').trim().split(/\s+/).filter(Boolean);
      if (words.length <= 2) { made.push(c.id); continue; }
      const parts = []; for (let i = 0; i < words.length; i += 2) parts.push(words.slice(i, i + 2).join(' '));
      // With word timings each piece starts when its first word is said (keeps the spoken-word highlight in step); else split by length.
      const tw = Array.isArray(c.text.words) && c.text.words.length === words.length ? c.text.words : null;
      const total = parts.reduce((n, x) => n + x.length + 1, 0); let at = c.start; const start0 = c.start; const end = c.start + c.duration;
      parts.forEach((txt, i) => {
        const next = i === parts.length - 1 ? end : tw ? start0 + tw[(i + 1) * 2].s : at + c.duration * ((txt.length + 1) / total);
        const piece = i === 0 ? c : clone(c); if (i > 0) { piece.id = nextId(d); f.tr.clips.push(piece); }
        const off = at - start0;
        piece.start = at; piece.duration = Math.max(0.05, next - at); piece.name = txt;
        piece.text = { ...piece.text, text: txt, words: tw ? tw.slice(i * 2, i * 2 + 2).map((w) => ({ ...w, s: Math.max(0, w.s - off), e: Math.max(0, w.e - off) })) : undefined };
        made.push(piece.id); at = next;
      });
    }
    setTimeout(() => setSel(made), 0);
  });
  // Highlight: applies to the selected captions, or to all of them when none are selected.
  const targets = ids.length ? chosen : all;
  const forTargets = (fn) => edit((d, s) => { for (const c0 of targets) { const f = findClip(s, c0.id); if (f && isCaption(f.c)) fn(f.c); } });
  const tSize = liveSize ?? (targets[0]?.text?.pixelSize || 96);
  /** One undo step per size change; captions keep their own size until you change it here. */
  const setSizeAll = (v) => { const n = Math.max(20, Math.min(320, Math.round(v))); setLiveSize(null); forTargets((c) => { c.text.pixelSize = n; }); };
  const hlMode = targets[0]?.text?.hlMode || 'none';
  const hlColor = '#' + String(targets[0]?.text?.hlColor || '#fff2c14e').replace('#', '').slice(-6);
  const keywords = all[0]?.text?.keywords || [];
  const kwSet = new Set(keywords.map(normWord));
  // Keywords are shared by every caption, so a word lights up wherever it appears.
  const setKeywords = (list) => edit((d, s) => { for (const c0 of all) { const f = findClip(s, c0.id); if (f) f.c.text.keywords = list; } });
  const toggleWord = (w) => { const k = normWord(w); if (!k) return; setKeywords(kwSet.has(k) ? keywords.filter((x) => normWord(x) !== k) : [...keywords, k]); };
  const autoPick = async () => {
    try { const r = await api.post('/api/captions/keywords', { text: all.map((c) => c.text?.text || '').join(' ') }); setKeywords(r.keywords || []); toast(`${(r.keywords || []).length} keyword${(r.keywords || []).length === 1 ? '' : 's'} picked. Click any word below to change them.`, { kind: 'success' }); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const wordsShown = [...new Set((ids.length ? chosen : all).flatMap((c) => String(c.text?.text || '').split(/\s+/)).filter((w) => normWord(w)))].slice(0, 60);
  return html`<div class="col" style="gap:0;border-top:1px solid var(--line);background:var(--surface-2);font-size:var(--fs-sm)">
  ${top}
  <div class="row wrap" style="gap:8px;padding:6px 12px">
    <b>Highlight</b>
    <${Seg} value=${hlMode} onChange=${(v) => forTargets((c) => { c.text.hlMode = v; if (!c.text.hlColor) c.text.hlColor = '#fff2c14e'; })} options=${[{ value: 'none', label: 'Off' }, { value: 'word', label: 'Spoken word' }, { value: 'keywords', label: 'Keywords' }]} />
    ${hlMode !== 'none' ? html`<input type="color" value=${hlColor} title="Highlight colour" aria-label="Highlight colour" style="width:34px;height:26px;padding:0;border:0;background:none;cursor:pointer" onInput=${(e) => forTargets((c) => { c.text.hlColor = '#ff' + e.target.value.slice(1); })} />` : null}
    ${hlMode === 'keywords' ? html`<${Button} size="sm" kind="soft" onClick=${autoPick}>Pick keywords for me</${Button}>${keywords.length ? html`<${Button} size="sm" kind="ghost" onClick=${() => setKeywords([])}>Clear</${Button}>` : null}` : null}
    ${hlMode === 'keywords' ? html`<button type="button" class="chip" aria-expanded=${showWords} onClick=${() => setShowWords(!showWords)} title="Show or hide the words to click">${showWords ? '▾' : '▸'} Words${keywords.length ? ` (${keywords.length} on)` : ''}</button>` : null}
    <span class="faint">${ids.length ? `for the ${ids.length} selected caption${ids.length > 1 ? 's' : ''}` : 'for all captions'}</span>
  </div>
  ${hlMode === 'keywords' && showWords ? html`<div class="row wrap" style="gap:4px;padding:0 12px 6px;max-height:86px;overflow:auto">
    <span class="faint" style="font-size:var(--fs-xs)">Click words to highlight:</span>
    ${wordsShown.map((w) => html`<button type="button" class="badge ${kwSet.has(normWord(w)) ? 'gold' : ''}" style="cursor:pointer;border:1px solid var(--line)" onClick=${() => toggleWord(w)}>${w}</button>`)}
  </div>` : null}
  <div class="row wrap cap-size" style="gap:8px;padding:6px 12px;align-items:center">
    <b>Text size</b>
    <button type="button" class="qc-ib" title="Smaller" onClick=${() => setSizeAll(tSize - 4)}>−</button>
    <input type="range" min="20" max="240" step="1" value=${tSize} style="width:min(260px,30vw)" aria-label="Caption text size"
      onInput=${(e) => { const v = Number(e.target.value); for (const c of targets) c.text.pixelSize = v; setLiveSize(v); redraw(); }}
      onChange=${(e) => setSizeAll(Number(e.target.value))} />
    <button type="button" class="qc-ib" title="Bigger" onClick=${() => setSizeAll(tSize + 4)}>+</button>
    <input class="input sm tnum" style="width:58px;text-align:center" value=${tSize} aria-label="Caption size in pixels" onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); }} onChange=${(e) => { const v = Number(e.target.value); if (v > 0) setSizeAll(v); }} />
    <div class="seg">${[['S', 60], ['M', 84], ['L', 110], ['XL', 140]].map(([l, v]) => html`<button type="button" class=${Math.abs(tSize - v) < 2 ? 'on' : ''} onClick=${() => setSizeAll(v)}>${l}</button>`)}</div>
    <span class="faint">${ids.length ? `for the ${ids.length} selected` : 'for all captions'}</span>
  </div>
  <div class="row wrap" style="gap:8px;padding:6px 12px">
    <b>Edit captions</b>
    ${ids.length ? html`<span class="faint">${ids.length} selected</span>` : html`<span class="faint">click a caption to pick it, or Select all captions</span>`}
    <${Button} size="sm" kind="ghost" onClick=${() => setSel(all.map((c) => c.id))}>Select all captions</${Button}>
    ${!ids.length ? html`<${Button} size="sm" kind="soft" onClick=${twoWords} title="Split every caption into 2-word pieces so none run off the screen">2 words per line (all captions)</${Button}>` : null}
    ${ids.length ? html`
      <select class="select sm" style="width:auto;font-family:'${chosen[0]?.text?.family || 'Montserrat'}'" value=${chosen[0]?.text?.family || 'Montserrat'} onChange=${(e) => forAll((c) => { c.text.family = e.target.value; c.text.bold = HEAVY.has(e.target.value); })} aria-label="Caption font">
        ${FONT_GROUPS.map(([g, list]) => html`<optgroup label=${g}>${list.map((f) => html`<option value=${f} style=${{ fontFamily: `'${f}'` }}>${f}</option>`)}</optgroup>`)}</select>
      <${Button} size="sm" kind="soft" onClick=${twoWords} title="Split every selected caption into 2-word pieces so none run off the screen">2 words per line</${Button}>
      <${Button} size="sm" kind="ghost" onClick=${() => setSel([])}>Done</${Button}>` : null}
  </div></div>`;
}

function AIPanel({ aiEdit, aiUndo, projectId, selected }) {
  const boot = useStore((st) => st.boot);
  const connected = Object.values(boot?.connections?.ai || {}).some(Boolean);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const send = async () => {
    const instruction = text.trim() + (selected ? ` (the selected clip is c${selected.c.id})` : '');
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await aiEdit(instruction);
      setLog((l) => [{ q: text.trim(), ...r }, ...l].slice(0, 20)); setText('');
      sfx(r.changed ? 'success' : 'error');
    } catch (e) { sfx('error'); setLog((l) => [{ q: text.trim(), errors: [e.message], done: [] }, ...l]); } finally { setBusy(false); }
  };
  return html`<div class="col" style="gap:10px;padding:2px">
    ${!connected ? html`<div class="notice gold" style="font-size:var(--fs-xs)"><${Icon} name="info" size=${14} />Connect Claude, GPT or Grok in Settings → Connections (or Agent Connections) to edit with AI.</div>` : null}
    <div class="faint" style="font-size:var(--fs-xs)">Describe the change. The AI edits the timeline with the same tools you use; every change can be undone.</div>
    <textarea class="textarea" rows="4" placeholder="e.g. Add a lower third saying “Jordan · host” at 3 seconds and zoom in slowly on the first clip" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} aria-label="Describe the edit" />
    <div class="row"><${Button} kind="primary" size="sm" icon="sparkle" busy=${busy} disabled=${!connected || !text.trim()} onClick=${send}>Edit with AI</${Button}><${Button} kind="ghost" size="sm" icon="undo" onClick=${aiUndo}>Undo AI edit</${Button}></div>
    <div class="chips">${AI_EXAMPLES.map((x) => html`<button class="chip" style="height:auto;padding:4px 9px;text-align:left" onClick=${() => setText(x)}>${x}</button>`)}</div>
    ${log.map((r) => html`<div class="panel pad col" style="gap:4px;font-size:var(--fs-xs)"><b style="font-size:var(--fs-sm)">${r.q}</b>
      ${r.say ? html`<div class="muted">${r.say}</div>` : null}
      ${(r.done || []).map((d) => html`<div style="color:var(--moss-ink)">✓ ${d}</div>`)}
      ${(r.errors || []).map((d) => html`<div style="color:var(--coral-ink)">• ${d}</div>`)}
      ${!r.done?.length && !r.errors?.length ? html`<div class="faint">No changes were needed.</div>` : null}</div>`)}
  </div>`;
}

// ------------------------------------------------------------ export: choose where the video is saved
// Studio → Send to Approved: export, then the clip's newest version (or a new clip for the client), approved and scheduled.
function SendApproved({ id, proj, saving, onClose }) {
  const needClient = !proj.clipId && !proj.clientId;
  const { data: clients } = useApi(needClient ? '/api/clients' : null, []);
  const [clientId, setClientId] = useState('');
  const go = () => act(async () => { await saving; return api.post(`/api/projects/${id}/send-to-approved`, needClient ? { clientId } : {}); }, { ok: 'Exporting, then it goes to Approved. Progress is in the status bar.' }).then(onClose);
  return html`<${Modal} title="Send to Approved" icon="check" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="moss" icon="check" disabled=${needClient && !clientId} onClick=${go}>Send to Approved</${Button}>`}>
    <div class="col" style="gap:12px">
      <div>This edit is exported at full quality, then ${proj.clipId ? 'it becomes the clip\'s newest version' : 'it becomes a new clip'}, <b>approved</b> and put in the next posting slot. Set its YouTube time, title, description and thumbnail on the Publishing page or the clip.</div>
      ${needClient ? html`<${Field} label="Which client is it for?" id="sa-client"><select id="sa-client" class="select" value=${clientId} onChange=${(e) => setClientId(e.target.value)}><option value="">Pick a client…</option>${(clients || []).filter((c) => c.status !== 'archived').map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>` : null}
      <div class="faint" style="font-size:var(--fs-sm)">While publishing is on hold (Publishing page), nothing uploads: it waits there until you switch the hold off.</div>
    </div></${Modal}>`;
}

function ExportDialog({ id, saving, onClose }) {
  const [d, setD] = useState(null);
  const [reveal, setReveal] = useState(true);
  const formats = useFormats();
  const [opt, setOpt] = useState(() => { try { return { format: 'mp4', quality: 'high', targetMB: 0, height: 0, ...JSON.parse(localStorage.getItem('eu.exportOpt') || '{}') }; } catch { return { format: 'mp4', quality: 'high', targetMB: 0, height: 0 }; } });
  const setO = (o) => { setOpt(o); try { localStorage.setItem('eu.exportOpt', JSON.stringify(o)); } catch { /* fine */ } };
  useEffect(() => { api.get(`/api/projects/${id}/export-defaults`).then(setD).catch((e) => { toast(e.message, { kind: 'error' }); onClose(); }); }, [id]);
  const choose = async () => { const r = await act(() => api.post('/api/system/pick-folder', { title: 'Save the exported video in…', defaultPath: d.folder })); if (r?.path) setD({ ...d, folder: r.path }); };
  const start = () => act(async () => { await saving; return api.post(`/api/projects/${id}/export`, { folder: d.folder, fileName: d.fileName, reveal, ...opt }); }, { ok: 'Exporting. Progress is in the status bar; the folder opens when the video is ready.' }).then(onClose);
  return html`<${Modal} title="Export video" icon="upload" onClose=${onClose} footer=${html`<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" icon="upload" disabled=${!d} onClick=${start}>Export</${Button}>`}>
    ${!d ? html`<${Loading} rows=${2} />` : html`<div class="col" style="gap:14px">
      <${Field} label="Save in" id="ex-folder"><div class="row"><input id="ex-folder" class="input mono grow" value=${d.folder} onInput=${(e) => setD({ ...d, folder: e.target.value })} />${d.desktop ? html`<${Button} kind="soft" icon="folder" onClick=${choose}>Choose folder…</${Button}>` : null}</div></${Field}>
      <${Field} label="File name" hint="An existing file is never overwritten; a number is added instead." id="ex-name"><input id="ex-name" class="input" value=${String(d.fileName).replace(/\.mp4$/i, '')} onInput=${(e) => setD({ ...d, fileName: e.target.value })} /></${Field}>
      <div class="check-row"><${Toggle} on=${reveal} label="Open folder when done" onChange=${setReveal} /><span>Open the folder when the video is ready</span></div>
      <${FormatFields} value=${opt} onChange=${setO} formats=${formats} />
      <div class="faint" style="font-size:var(--fs-sm)">${opt.format === 'mp4' && !opt.targetMB && opt.quality === 'high' && !opt.height ? 'MP4 (H.264 + AAC) at the sequence size.' : `Rendered at full quality, then made into ${(formats.find((f) => f.id === opt.format)?.label || opt.format.toUpperCase())}${opt.targetMB ? ` under ${opt.targetMB} MB` : ''}.`} Progress shows in the status bar at the bottom.</div>
    </div>`}</${Modal}>`;
}

// ------------------------------------------------------------ left: project bin + effects
function LeftPanel({ tab, setTab, data, onAdd, selected, edit, importFiles, importPaths, importing, aiEdit, aiUndo, projectId, onBroll, onFxLayer, selIds = [], t = 0 }) {
  const fileRef = useRef(null);
  const busy = importing;
  const importDisk = async () => {
    if (!window.euclidean?.pickFiles) return fileRef.current.click();
    const r = await api.post('/api/system/pick', { multi: true, filters: [{ name: 'Video, audio and images', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', 'mxf', 'wmv', 'flv', '3gp', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'svg'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.paths?.length) await importPaths(r.paths);
  };
  const applyEffect = (fx) => {
    // Nothing (or just sound) selected: the effect goes on a new effect layer over everything, like Premiere's adjustment layer.
    if (!selected || selected.c.type === 1) return onFxLayer(fx);
    edit((d, s) => { const tr = [...s.videoTracks].find((x) => x.clips.some((c) => c.id === selected.c.id)); const c = tr.clips.find((x) => x.id === selected.c.id); c.effects.push({ effectId: fx.id, enabled: true, params: Object.fromEntries(fx.params.map((p) => [p[0], anim(p[4])])) }); });
    sfx('success');
  };
  /** Motion presets: zoom keyframes made for you on the selected video or image clip. */
  const applyMotion = (kind, label) => {
    if (!selected || ![0, 2].includes(selected.c.type)) return toast('Select a video or image clip first.', { kind: 'warn' });
    edit((d, s) => { for (const tr of s.videoTracks) { const c = tr.clips.find((x) => x.id === selected.c.id); if (!c) continue;
      const b = valAt(c.scaleX, 0, 1); const dur = c.duration; const lt = Math.max(0.05, Math.min(dur - 0.05, t - c.start)); let keys;
      if (kind === 'in') keys = [[0, b], [qt(dur), b * 1.15]];
      else if (kind === 'out') keys = [[0, b * 1.15], [qt(dur), b]];
      else { const end = Math.min(dur, lt + 1.5); keys = [[qt(Math.max(0, lt - 0.04)), b], [qt(lt), b * 1.18], [qt(Math.max(lt, end - 0.04)), b * 1.18], [qt(end), b]]; }
      c.scaleX = { base: b, keys }; c.scaleY = { base: b, keys: keys.map((k) => [...k]) }; } });
    sfx('success'); toast(`${label} added. The keyframes are on Scale in Effect controls if you want to tweak them.`, { kind: 'success' });
  };
  /** Text animations: on every selected title or caption at once. */
  const applyText = (key, k, label) => {
    if (!selected || selected.c.type !== 3) return toast('Select a title or captions on the timeline first (Shift-click for several, or "Select all captions").', { kind: 'warn' });
    edit((d, s) => { for (const tr of s.videoTracks) for (const c of tr.clips) if ((selIds.includes(c.id) || c.id === selected.c.id) && c.type === 3 && c.text) {
      c.text[key] = k; if (key === 'animIn' && k === 'fade') c.transIn = { type: 2, duration: 0.3 }; if (key === 'animOut' && k === 'fadeout') c.transOut = { type: 0, duration: 0.3 };
      if (k === 'type' || k === 'untype') { if (c.text.typeSound === undefined) c.text.typeSound = true; }
    } });
    if (k === 'type' || k === 'untype') typeClick();
    sfx('success'); toast(`${label} on ${Math.max(1, selIds.length)} title${selIds.length > 1 ? 's' : ''}.${k === 'type' ? ' Typing sound is on; change it in Edit title.' : ''}`, { kind: 'success' });
  };
  /** A transition from the Effects list: on every selected clip, title or caption. */
  const applyTransition = (tt, edge) => {
    if (!selected) return toast('Select a clip, title or captions on the timeline first (Shift-click for several, or "Select all captions").', { kind: 'warn' });
    const ids = new Set([...selIds, selected.c.id]); let n = 0;
    edit((d, s) => { for (const tr of [...s.videoTracks, ...s.audioTracks]) for (const c of tr.clips) if (ids.has(c.id) && c.type !== 5) {
      for (const e of edge === 'both' ? ['transIn', 'transOut'] : [edge]) c[e] = { type: tt.type, duration: c[e]?.type ? Math.min(c[e].duration, c.duration / 2) : Math.round(Math.min(c.type === 3 ? 0.4 : 0.5, Math.max(0.1, c.duration / 3)) * 100) / 100 };
      if (c.type === 3 && c.text) { if (edge !== 'transOut' && c.text.animIn === 'fade') c.text.animIn = 'none'; }
      n++;
    } });
    sfx('success'); toast(`${tt.name} ${edge === 'both' ? 'in and out' : edge === 'transIn' ? 'in' : 'out'} on ${n} clip${n === 1 ? '' : 's'}. Set its length in Effect controls.`, { kind: 'success' });
  };
  return html`<div style="display:flex;flex-direction:column;min-height:0;background:var(--ed-panel);border-right:1px solid var(--line)">
    <div class="row st-left-tabs" style="padding:8px 10px;border-bottom:1px solid var(--line)"><${Seg} value=${tab} onChange=${setTab} options=${[{ value: 'media', label: 'Project' }, { value: 'broll', label: 'B-roll' }, { value: 'effects', label: 'Effects' }, { value: 'ai', label: 'AI' }]} /><div class="spacer" />${tab === 'media' ? html`<${Button} size="sm" kind="soft" icon="plus" busy=${busy} title="Import media" onClick=${importDisk} />` : null}</div>
    <input type="file" ref=${fileRef} multiple accept="video/*,audio/*,image/*" hidden onChange=${(e) => { importFiles([...e.target.files]); e.target.value = ''; }} />
    <div style="flex:1;overflow:auto;padding:8px" onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); importFiles([...e.dataTransfer.files]); } }}>
      ${tab === 'ai' ? html`<${AIPanel} aiEdit=${aiEdit} aiUndo=${aiUndo} projectId=${projectId} selected=${selected} />` : tab === 'broll' ? html`<${BrollBank} projectId=${projectId} onAdd=${onBroll} />` : tab === 'media' ? (data.media.length ? data.media.map((m) => html`
        <div class="review-item" draggable="true" onDragStart=${(e) => e.dataTransfer.setData('text/x-media', m.id)} onDblClick=${() => onAdd(m)} title="Double-click to add at the end of V1, or drag onto a track">
          <div class="th" style=${{ width: '58px', aspectRatio: '16/9', backgroundImage: m.kind !== 1 ? `url(${api.url(`/api/media/thumb?path=${encodeURIComponent(m.path)}&t=${m.kind >= 2 ? 0 : 1}`)})` : 'none', display: 'grid', placeItems: 'center' }}>${m.kind === 1 ? html`<${Icon} name="volume" size=${16} />` : null}</div>
          <div class="grow" style="min-width:0"><div class="ellipsis" style="font-size:var(--fs-sm);font-weight:500">${m.name}</div><div class="faint tnum" style="font-size:var(--fs-xs)">${m.kind >= 2 ? 'Image' : dur(m.duration)}${m.width ? ` · ${m.width}×${m.height}` : ''}${m.proxyPending ? ' · preparing preview…' : m.proxyError ? ' · preview unavailable' : ''}</div></div></div>`)
        : html`<div class="empty" style="padding:30px 10px"><p style="font-size:var(--fs-sm)">Import or drop video, audio and images here.</p></div>`)
      : html`<div class="fx-layer-tip"><${Button} size="sm" kind="lav" icon="layers" onClick=${() => onFxLayer()}>New effect layer</${Button}><span class="faint">${selected?.c?.type === 5 ? 'Effects go on the selected effect layer, over everything below it.' : selected && selected.c.type !== 1 ? 'Effects go on the selected clip. Click empty timeline to put them on a layer over everything instead.' : 'With nothing selected, an effect goes on a new layer over the whole edit.'}</span></div>
        <div class="eyebrow" style="padding:8px 6px 4px">Motion</div>${[['in', 'Slow zoom in'], ['out', 'Slow zoom out'], ['punch', 'Punch-in at the playhead']].map(([k, l]) => html`<div class="review-item" onClick=${() => applyMotion(k, l)} title="Apply to the selected clip"><${Icon} name="zoomIn" size=${15} /><span style="font-size:var(--fs-sm)">${l}</span></div>`)}
        <div class="eyebrow" style="padding:8px 6px 4px">Text animations · in</div>${TEXT_IN.filter(([k]) => k !== 'none').map(([k, l]) => html`<div class="review-item" onClick=${() => applyText('animIn', k, l)} title="Apply to the selected titles"><${Icon} name="type" size=${15} /><span style="font-size:var(--fs-sm)">${l}${k === 'type' ? ' (with typing sound)' : ''}</span></div>`)}
        <div class="eyebrow" style="padding:8px 6px 4px">Text animations · out</div>${TEXT_OUT.filter(([k]) => k !== 'none').map(([k, l]) => html`<div class="review-item" onClick=${() => applyText('animOut', k, l)} title="Apply to the selected titles"><${Icon} name="type" size=${15} /><span style="font-size:var(--fs-sm)">${l}</span></div>`)}
        ${['Retro', 'Blur', 'Color', 'Transform', 'Stylize'].map((cat) => html`<div class="eyebrow" style="padding:8px 6px 4px">${cat}</div>${EFFECTS.filter((f) => f.cat === cat).map((f) => html`<div class="review-item" onDblClick=${() => applyEffect(f)} onClick=${() => applyEffect(f)} title="Apply to the selected clip"><${Icon} name="wand" size=${15} /><span style="font-size:var(--fs-sm)">${f.name}</span></div>`)}`)}
        ${['Dissolve', 'Wipe', 'Iris', 'Slide'].map((cat) => html`<div class="eyebrow" style="padding:12px 6px 4px">${cat === 'Dissolve' ? 'Transitions · ' : ''}${cat}</div>${TRANSITIONS.filter((x) => x.cat === cat).map((tt) => html`<div class="review-item" style="cursor:default"><${Icon} name="layers" size=${15} /><span class="grow" style="font-size:var(--fs-sm)">${tt.name}</span><${Button} size="sm" kind="ghost" title="Start of the selected clips" onClick=${() => applyTransition(tt, 'transIn')}>In</${Button}><${Button} size="sm" kind="ghost" title="End of the selected clips" onClick=${() => applyTransition(tt, 'transOut')}>Out</${Button}><${Button} size="sm" kind="ghost" title="Both ends" onClick=${() => applyTransition(tt, 'both')}>Both</${Button}></div>`)}`)}`}
    </div></div>`;
}

// ------------------------------------------------------------ B-roll bank
/** The client's best cut-away shots (drone first, from Look through) and your own B-roll files: drag one onto a video
 *  track, or double-click to drop it at the playhead on the B-roll track. */
function BrollBank({ projectId, onAdd }) {
  // One folder per video in this project: B-roll only ever comes from the video itself (and files you add to it).
  const { data, reload } = useApi(`/api/broll/bank?projectId=${projectId}`, ['assets']);
  const [kind, setKind] = useState('all'); const [shut, setShut] = useState({});
  const addFiles = async () => {
    const r = await api.post('/api/system/pick', { multi: true, filters: [{ name: 'Video and images', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'png', 'jpg', 'jpeg', 'webp'] }] }).catch(() => null);
    if (r?.paths?.length) act(() => api.post('/api/broll/bank', { paths: r.paths, projectId }), { ok: 'Added to this video\'s B-roll folder', sound: 'success' }).then(reload);
  };
  const hide = (it) => act(() => api.post('/api/broll/bank/hide', { key: it.key }), { ok: 'Removed from the folder', sound: 'tap' }).then(reload);
  const keep = (it) => kind === 'all' || (kind === 'drone' ? it.kind === 'drone' : kind === 'file' ? it.kind === 'file' : it.kind !== 'drone' && it.kind !== 'file');
  const thumb = (it) => api.url(`/api/media/thumb?path=${encodeURIComponent(it.path)}&t=${it.e ? ((it.s + it.e) / 2).toFixed(1) : 1}`);
  const folders = data?.folders || [];
  return html`<div class="col" style="gap:6px">
    <div class="row" style="gap:6px;flex-wrap:wrap"><${Seg} value=${kind} onChange=${setKind} options=${[{ value: 'all', label: 'All' }, { value: 'drone', label: 'Drone' }, { value: 'broll', label: 'Shots' }, { value: 'file', label: 'Mine' }]} /><div class="spacer" />${window.euclidean?.pickFiles ? html`<${Button} size="sm" kind="soft" icon="plus" onClick=${addFiles}>Add B-roll</${Button}>` : null}</div>
    <p class="faint" style="font-size:var(--fs-xs);margin:0">Every shot from this video's Shots list, in order. Drag one onto a video track, or double-click to put it at the playhead.</p>
    ${!data ? html`<div class="faint" style="padding:10px">Loading…</div>` : !folders.length ? html`<div class="empty" style="padding:24px 8px"><p style="font-size:var(--fs-sm)">This project isn't made from Production footage, so there are no shots to offer. Use Add B-roll to give it its own folder.</p></div>`
      : folders.map((f) => { const items = f.items.filter(keep); return html`<div key=${f.id} class="broll-folder">
        <button type="button" class="broll-folder-head" onClick=${() => setShut({ ...shut, [f.id]: !shut[f.id] })}><span>${shut[f.id] ? '▸' : '▾'}</span><${Icon} name="folder" size=${14} /><b class="ellipsis grow">${f.name}</b><span class="faint">${items.length}</span></button>
        ${shut[f.id] ? null : !items.length ? html`<p class="faint" style="font-size:var(--fs-xs);margin:4px 2px 8px">${f.looked ? 'No shots of this kind.' : 'Press "Look through" on this video in Production and all its shots show up here.'}</p>`
          : html`<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:4px 0 8px">${items.map((it) => html`<div key=${it.key} class="broll-card" draggable="true" onDragStart=${(e) => { e.dataTransfer.setData('text/x-broll', JSON.stringify({ path: it.path, s: it.s, e: it.e, what: it.what })); e.dataTransfer.effectAllowed = 'copy'; }} onDblClick=${() => onAdd(it)} title=${`${it.what || it.kind}${it.e ? ` · ${(it.e - it.s).toFixed(1)} s` : ''}. Drag onto a track or double-click.`}>
            <div class="broll-th" style=${{ backgroundImage: `url(${thumb(it)})` }}>${it.kind === 'drone' ? html`<span class="broll-tag">Drone</span>` : it.kind === 'file' ? html`<span class="broll-tag">Mine</span>` : null}<button type="button" class="broll-x" title="Remove from the folder" onClick=${(e) => { e.stopPropagation(); hide(it); }}>×</button></div>
            <div class="ellipsis" style="font-size:11px;padding:2px 2px 0">${it.at != null ? html`<span class="faint tnum">${Math.floor(it.at / 60)}:${String(Math.floor(it.at % 60)).padStart(2, '0')} </span>` : null}${it.what || it.from}</div></div>`)}</div>`}</div>`; })}
  </div>`;
}

// ------------------------------------------------------------ program monitor (canvas compositor)
/** Two-finger pinch on a touch screen: calls onScale(factor, x, y) as the fingers spread or close. (Trackpad pinches arrive as Ctrl+wheel.) */
function usePinch(ref, onScale) {
  const cb = useRef(onScale); cb.current = onScale;
  useEffect(() => {
    const el = ref.current; if (!el) return; let last = 0;
    const span = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    const start = (e) => { if (e.touches.length === 2) last = span(e); };
    const move = (e) => { if (e.touches.length !== 2 || !last) return; e.preventDefault(); const d = span(e); cb.current(d / last, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2); last = d; };
    const end = (e) => { if (e.touches.length < 2) last = 0; };
    el.addEventListener('touchstart', start, { passive: true }); el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', end);
    return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); };
  }, []);
}
const wheelFactor = (e) => Math.exp(-Math.max(-60, Math.min(60, e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY)) * 0.005);

/** Clip type for an effect layer (like Premiere's adjustment layer): no picture of its own; its effects apply to
 *  everything on the tracks below it while it's on the timeline. Titles on tracks above it stay untouched. */
const FX_LAYER = 5;
let fxScratch = null;
/** Preview of an effect layer: copy what's drawn so far, run it through the layer's effects, lay it back on top at the
 *  layer's opacity (and each retro look's intensity). Same looks and numbers as the export (server/video/studio.js). */
function drawFxLayer(g, cv, c, local, W, H) {
  const filters = []; let flipH = 1, flipV = 1, vig = 0; const retros = [];
  for (const e of c.effects || []) {
    if (e.enabled === false) continue; const p = Object.fromEntries(Object.entries(e.params || {}).map(([k, x]) => [k, valAt(x, local)]));
    const q = W / (cv.__seqW || W);
    if (e.effectId === 'gaussian_blur') filters.push(`blur(${(p.radius / 2) * q}px)`);
    if (e.effectId === 'color_correction' || e.effectId === 'color_grade') { filters.push(`brightness(${1 + (p.brightness || 0) / 200 + (p.exposure || 0) * 0.25})`, `contrast(${1 + (p.contrast || 0) / 100})`, `saturate(${(p.saturation ?? 100) / 100})`); if (p.hue) filters.push(`hue-rotate(${p.hue}deg)`); if (p.temperature) filters.push(`sepia(${Math.max(0, p.temperature) / 400})`); }
    if (e.effectId === 'black_white') filters.push(`grayscale(${(p.mix ?? 100) / 100})`);
    if (e.effectId === 'sharpen') filters.push(`contrast(${1 + p.amount / 1200})`);
    if (e.effectId === 'flip') { if (p.horizontal >= 0.5) flipH = -1; if (p.vertical >= 0.5) flipV = -1; }
    if (e.effectId === 'vignette') vig = p.amount / 100;
    if (RETRO_IDS.has(e.effectId)) retros.push([e.effectId, p]);
  }
  const ru = Math.min(W, H) / 1080; const looks = retros.map(([id, p]) => retroLook(id, p, local, ru));
  for (const L of looks) filters.push(...L.css);
  const pixel = Math.max(0, ...looks.map((L) => L.pixel || 0)) * (W / (cv.__seqW || W));
  const mix = Math.max(0, Math.min(1, valAt(c.opacity, local, 1))) * (looks.length ? Math.max(...looks.map((L) => L.mix)) : 1);
  if (mix <= 0.001 || (!filters.length && !vig && !looks.length && flipH === 1 && flipV === 1)) return;
  fxScratch = fxScratch || document.createElement('canvas');
  if (fxScratch.width !== W || fxScratch.height !== H) { fxScratch.width = W; fxScratch.height = H; }
  const sg = fxScratch.getContext('2d'); sg.clearRect(0, 0, W, H); sg.drawImage(cv, 0, 0);
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = mix; g.filter = filters.join(' ') || 'none';
  g.translate(W / 2, H / 2); g.scale(flipH, flipV);
  if (pixel > 1) { const off = document.createElement('canvas'); off.width = Math.max(1, Math.round(W / pixel)); off.height = Math.max(1, Math.round(H / pixel)); off.getContext('2d').drawImage(fxScratch, 0, 0, off.width, off.height); g.imageSmoothingEnabled = false; g.drawImage(off, -W / 2, -H / 2, W, H); g.imageSmoothingEnabled = true; }
  else g.drawImage(fxScratch, -W / 2, -H / 2, W, H);
  g.scale(flipH, flipV); g.filter = 'none';
  if (vig) { const rg = g.createRadialGradient(0, 0, Math.min(W, H) * 0.25, 0, 0, Math.max(W, H) * 0.6); rg.addColorStop(0, 'rgba(0,0,0,0)'); rg.addColorStop(1, `rgba(0,0,0,${vig * 0.85})`); g.fillStyle = rg; g.fillRect(-W / 2, -H / 2, W, H); }
  g.globalAlpha = Math.max(0, Math.min(1, valAt(c.opacity, local, 1)));
  for (const L of looks) retroOverlay(g, L, W, H, local, ru, { x: 0, y: 0, w: W, h: H });
  g.restore();
}

function Monitor({ seq, media, t, setT, playing, setPlaying, duration, selected, sel = [], edit, setSel, onEditTitle }) {
  const canvas = useRef(null);
  const hits = useRef([]); // what's drawn where (canvas pixels), topmost last: for clicking and dragging on the monitor
  const els = useRef(new Map());   // clipId -> HTMLVideoElement | HTMLImageElement | HTMLAudioElement
  const clock = useRef({ wall: 0, t0: 0 });
  // While playing, the playback loop owns the time; the editor's own t (for the timeline playhead) is only updated ~15
  // times a second, which keeps playback smooth. On pause the last played time is handed back (playedTo).
  const tRef = useRef(t); const playedTo = useRef(null);
  if (!playing && playedTo.current == null) tRef.current = t;
  const typedSeen = useRef(new Map()); // typewriter titles: letters showing at the last frame (for the key clicks)
  const hold = useRef({ since: 0, drawn: false, retry: 0 });
  const drawErr = useRef(null); const [drawNote, setDrawNote] = useState(null); // a layer that failed to draw, shown on the preview
  // The clock follows the sound: the player you hear (the "master", the first audible audio clip, else the video) is
  // never pulled back, so sound never repeats; the picture and the other players follow it. Before, the clock was the
  // wall clock and held still whenever a video buffered while the sound played on, then the sound was dragged back
  // to match (heard as repeats).
  const ms = useRef({ id: null, ct: -1, moved: 0, waitFrom: 0, bad: new Set() });
  const tcEl = useRef(null);
  const [qualitySel, setQuality] = useState(0.5);
  const raf = useRef(0);
  // Fit the sequence frame inside the monitor area at any window size.
  const box = useRef(null);
  const [fit, setFit] = useState({ x: 0, y: 0, w: 0, h: 0 });
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => {
      const pad = 12; const bw = el.clientWidth - pad * 2, bh = el.clientHeight - pad * 2;
      const k = Math.max(0.01, Math.min(bw / seq.width, bh / seq.height));
      const w = Math.floor(seq.width * k), h = Math.floor(seq.height * k);
      setFit({ x: Math.floor((el.clientWidth - w) / 2), y: Math.floor((el.clientHeight - h) / 2), w, h });
    });
    ro.observe(el); return () => ro.disconnect();
  }, [seq.width, seq.height]);
  // View zoom and pan (pinch, Ctrl+wheel; drag the grey area or with the middle button to move around; double-click empty space to fit).
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const viewRef = useRef(view); viewRef.current = view; const fitRef = useRef(fit); fitRef.current = fit;
  const zoomAt = (factor, cx, cy) => {
    const el = box.current; if (!el) return; const r = el.getBoundingClientRect(); const mx = cx - r.left, my = cy - r.top;
    const v = viewRef.current, f = fitRef.current; const k = Math.max(1, Math.min(8, v.k * factor));
    if (k === 1) { setView({ k: 1, x: 0, y: 0 }); return; }
    const left = f.x + v.x, top = f.y + v.y; const rx = (mx - left) / (f.w * v.k), ry = (my - top) / (f.h * v.k);
    setView({ k, x: mx - rx * f.w * k - f.x, y: my - ry * f.h * k - f.y });
  };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const onWheel = (e) => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomAt(wheelFactor(e), e.clientX, e.clientY); return; }
      if (viewRef.current.k > 1) { e.preventDefault(); setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })); }
    };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  }, []);
  usePinch(box, zoomAt);
  const quality = view.k > 1.4 ? 1 : qualitySel; // zoomed in: draw at full size so it stays sharp
  const pan = useRef(null);
  const onBoxDown = (e) => { if (e.target !== box.current && e.button !== 1) return; e.preventDefault(); pan.current = { x0: e.clientX, y0: e.clientY, v: viewRef.current }; e.currentTarget.setPointerCapture(e.pointerId); };
  const onBoxMove = (e) => { const p = pan.current; if (!p) return; setView({ ...p.v, x: p.v.x + e.clientX - p.x0, y: p.v.y + e.clientY - p.y0 }); };
  const onBoxUp = () => { pan.current = null; };

  // Cuts with a transition: B's transition plays over A, which carries on under it (its tail) for that long.
  const pairs = useMemo(() => cutPairs(seq), [seq]);
  /** Where a clip's player should be at this time (a tail past the end of its footage holds the last frame). */
  const wantAt = (c, time, el) => { const w = (c.in || 0) + (time - c.start) * (c.speed || 1); return el instanceof HTMLMediaElement && isFinite(el.duration) && el.duration > 0 && time > c.start + c.duration ? Math.min(w, el.duration - 0.04) : w; };
  const getEl = (c) => {
    let el = els.current.get(c.id); const m = media[c.mediaId]; if (!m) return null;
    const still = c.type === 2 || m.kind === 2 || m.kind === 3; const src = playUrl(m, still);
    if (el && el.__src !== src) { if (el instanceof HTMLMediaElement) { el.pause(); el.removeAttribute('src'); el.load(); } el = null; }
    if (!el) {
      if (still) { el = new Image(); el.src = src; el.onload = () => draw(); }
      else { el = document.createElement(c.type === 1 ? 'audio' : 'video'); el.preload = 'auto'; el.playsInline = true; el.muted = c.type !== 1; el.src = src; el.addEventListener('seeked', () => draw()); el.addEventListener('loadeddata', () => draw()); }
      el.__src = src; els.current.set(c.id, el);
    }
    return el;
  };
  const activeAt = (time) => {
    const v = []; const a = [];
    seq.videoTracks.forEach((tr, i) => {
      if (tr.muted) return;
      // A clip carrying on past a cut (under the next clip's transition) goes first, so it's drawn underneath.
      for (const c of tr.clips) { const tl = pairs.tailOf.get(c.id); if (tl && c.enabled !== false && time >= c.start + c.duration && time < c.start + c.duration + tl.ext) v.push({ c, i, tail: tl }); }
      for (const c of tr.clips) if (c.enabled !== false && time >= c.start && time < c.start + c.duration) v.push({ c, i });
    });
    seq.audioTracks.forEach((tr) => { if (tr.muted) return; for (const c of tr.clips) if (c.enabled !== false && time >= c.start && time < c.start + c.duration) a.push({ c, tr }); });
    return { v, a };
  };
  /** The player the clock follows: the first audible audio clip, else the topmost video. */
  const pickMaster = (time) => {
    const { v, a } = activeAt(time); const bad = ms.current.bad;
    for (const { c, tr } of a) { if (c.type !== 1 || bad.has(c.id)) continue; const el = els.current.get(c.id); if (el instanceof HTMLMediaElement && !el.ended && !el.error && valAt(c.volume, time - c.start, 1) * base(tr?.volume, 1) > 0.01) return { c, el }; }
    for (let i = v.length - 1; i >= 0; i--) { const { c } = v[i]; if (c.type !== 0 || bad.has(c.id)) continue; const el = els.current.get(c.id); if (el instanceof HTMLVideoElement && !el.ended && !el.error) return { c, el }; }
    return null;
  };
  const sync = (time, isPlaying, masterId = null) => {
    const { v, a } = activeAt(time); const live = new Set();
    for (const { c } of [...v, ...a.map((x) => ({ c: x.c, tr: x.tr }))]) {
      if (c.type === 3) continue;
      const el = getEl(c); if (!el || !(el instanceof HTMLMediaElement)) { if (el) live.add(c.id); continue; }
      live.add(c.id);
      const want = wantAt(c, time, el); const held = want < (c.in || 0) + (time - c.start) * (c.speed || 1) - 0.01; // footage ran out in a tail
      if (c.type === 1) { const tr = a.find((x) => x.c.id === c.id)?.tr; el.volume = Math.max(0, Math.min(1, valAt(c.volume, time - c.start, 1) * base(tr?.volume, 1))); }
      const rate = Math.min(4, Math.max(0.25, c.speed || 1));
      if (isPlaying && !held) {
        const drift = want - el.currentTime;
        if (c.id === masterId) {
          // The clock follows this one: it plays at its own speed and is only moved when it's really off (after a seek).
          if (!el.seeking && (drift > 0.25 || drift < -0.6 || (el.paused && Math.abs(drift) > 0.1))) el.currentTime = want;
          el.playbackRate = rate;
        } else {
          // Small drift is evened out by playing a touch faster or slower; only a real jump seeks (each seek stutters).
          const far = c.type === 1 ? 0.3 : 0.5, nudge = c.type === 1 ? 0.05 : 0.08;
          if (!el.seeking && (Math.abs(drift) > far || (el.paused && Math.abs(drift) > 0.1))) { el.currentTime = want; el.playbackRate = rate; }
          else el.playbackRate = Math.min(4, Math.max(0.25, rate * (1 + Math.max(-nudge, Math.min(nudge, drift * 0.8)))));
        }
        if (el.paused) el.play().catch(() => {});
      } else { el.playbackRate = rate; if (!el.paused) el.pause(); if (Math.abs(el.currentTime - want) > 0.5 / (seq.fps || 30)) el.currentTime = want; }
    }
    for (const [cid, el] of els.current) if (!live.has(cid) && el instanceof HTMLMediaElement && !el.paused) el.pause();
    // Get the next clips ready ahead of time (loaded and parked on their first frame), so they don't flash black (or
    // start late) when they begin.
    for (const tr of [...seq.videoTracks, ...seq.audioTracks]) for (const c of tr.clips) {
      if (c.type === 3 || c.enabled === false || c.start <= time || c.start - time > 2.5) continue;
      const el = getEl(c); if (el instanceof HTMLMediaElement && el.paused && Math.abs(el.currentTime - (c.in || 0)) > 0.05) el.currentTime = c.in || 0;
    }
    return v;
  };
  const draw = () => {
    const cv = canvas.current; if (!cv) return;
    const W = Math.round(seq.width * quality), H = Math.round(seq.height * quality);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; } cv.__seqW = seq.width;
    const time = tRef.current; const { v } = activeAt(time);
    // How far a video's frame may be from the exact time and still be shown. While playing a frame a little behind is
    // far better than black (it was 0.35 s, and videos sitting 0.35-0.6 s behind were skipped: the black flashes).
    const tol = PB.playing ? 1.0 : 0.35;
    // A video still seeking or loading its frame: keep the last picture up instead of flashing black (for up to ~0.7 s;
    // after that it draws what it has, so a file that can't play never freezes the preview).
    const waiting = v.some(({ c }) => {
      if (c.type === 3 || c.type === FX_LAYER) return false; const el = getEl(c);
      if (el instanceof HTMLImageElement) return !(el.complete && el.naturalWidth);
      return el instanceof HTMLVideoElement && (el.readyState < 2 || el.seeking || Math.abs(el.currentTime - wantAt(c, time, el)) > tol);
    });
    const now = performance.now();
    if (waiting && PB.playing && hold.current.drawn && cv.width === W && cv.height === H) {
      if (!hold.current.since) hold.current.since = now;
      if (now - hold.current.since < 1200) { clearTimeout(hold.current.retry); hold.current.retry = setTimeout(() => draw(), 40); return; }
    }
    // Paused: draw now (titles as they are now), with a seeking video's own last picture standing in, and again when it lands.
    if (waiting && !PB.playing) { if (!hold.current.since) hold.current.since = now; if (now - hold.current.since < 4000) { clearTimeout(hold.current.retry); hold.current.retry = setTimeout(() => draw(), 40); } }
    else hold.current.since = 0;
    hold.current.drawn = true;
    const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    hits.current = [];
    const failed = [];
    for (const { c, tail: inTail } of v) {
      // Each layer on its own: one that fails to draw (a bad frame, a font, an effect) must never take the layers above
      // it with it (titles and captions vanished from the paused picture when the video under them failed).
      try {
      const local = time - c.start;
      if (c.type === FX_LAYER) { drawFxLayer(g, cv, c, local, W, H); continue; }
      if (!inTail) { const m0 = media[c.mediaId]; const sx0 = valAt(c.scaleX, local, 1), sy0 = c.uniformScale === false ? valAt(c.scaleY, local, 1) : sx0; const tb = c.type === 3 ? titleBox(c.text || {}, sx0 * quality) : null;
        hits.current.push({ id: c.id, cx: W / 2 + valAt(c.posX, local) * quality, cy: H / 2 + valAt(c.posY, local) * quality, w: tb ? tb.w : (m0?.width || seq.width) * Math.abs(sx0) * quality, h: tb ? tb.h : (m0?.height || seq.height) * Math.abs(sy0) * quality, rot: (valAt(c.rotation, local) * Math.PI) / 180 }); }
      let alpha = valAt(c.opacity, local, 1);
      // Transitions (lib/transitions.js; the export makes the same). At a cut, B's transition plays over A (pairs).
      const pin = c.type === 3 ? null : pairs.inOf.get(c.id), ptail = c.type === 3 ? null : pairs.tailOf.get(c.id);
      const tin = pin || (c.transIn?.type ? c.transIn : null), tout = ptail ? null : (c.transOut?.type ? c.transOut : null);
      const [ti, to] = fitTrans(tin ? transDur(tin) : 0, tout ? transDur(tout) : 0, c.duration, !!pin);
      const e01 = (x) => Math.max(0, Math.min(1, x));
      // Titles: fades and dips fade them; the rest are made inside the title's box (or the whole picture when it's keyframed).
      const tfx = [];
      if (c.type === 3) {
        if (ti && local < ti) { if (shaped(tin.type)) tfx.push([tin.type, e01(local / ti), false]); else alpha *= local / ti; }
        if (to && local > c.duration - to) { if (shaped(tout.type)) tfx.push([tout.type, e01((local - (c.duration - to)) / to), true]); else alpha *= Math.max(0, (c.duration - local) / to); }
      }
      g.save(); g.globalAlpha = Math.max(0, Math.min(1, alpha));
      const tKeyed = tfx.length > 0 && ['posX', 'posY', 'scaleX', 'rotation', 'opacity'].some((k) => isAnimated(c[k]));
      if (tKeyed) {
        const fr = tfx.map(([ty, e, o]) => transitionFx(ty, e, W, H, o)); g.translate(W / 2, H / 2); transGeo(g, fr, W, H);
        const paintT = (ctx) => { ctx.translate(valAt(c.posX, local) * quality, valAt(c.posY, local) * quality); ctx.rotate((valAt(c.rotation, local) * Math.PI) / 180); drawText(ctx, c.text || {}, valAt(c.scaleX, local, 1) * quality, local, c.duration); };
        if (needsOffscreen(fr)) { const f0 = g.filter; g.filter = 'none'; g.drawImage(fxCanvas(fr, W, H, paintT), -W / 2, -H / 2); g.filter = f0; } else paintT(g);
        g.restore(); continue;
      }
      g.translate(W / 2 + valAt(c.posX, local) * quality, H / 2 + valAt(c.posY, local) * quality);
      g.rotate((valAt(c.rotation, local) * Math.PI) / 180);
      const sx = valAt(c.scaleX, local, 1), sy = c.uniformScale === false ? valAt(c.scaleY, local, 1) : sx;
      const filters = []; let flipH = 1, flipV = 1, crop = null, vig = 0; const retros = [];
      for (const e of c.effects || []) {
        if (e.enabled === false) continue; const p = Object.fromEntries(Object.entries(e.params || {}).map(([k, x]) => [k, valAt(x, local)]));
        if (e.effectId === 'gaussian_blur') filters.push(`blur(${(p.radius / 2) * quality}px)`);
        if (e.effectId === 'color_correction' || e.effectId === 'color_grade') { filters.push(`brightness(${1 + (p.brightness || 0) / 200 + (p.exposure || 0) * 0.25})`, `contrast(${1 + (p.contrast || 0) / 100})`, `saturate(${(p.saturation ?? 100) / 100})`); if (p.hue) filters.push(`hue-rotate(${p.hue}deg)`); if (p.temperature) filters.push(`sepia(${Math.max(0, p.temperature) / 400})`); }
        if (e.effectId === 'black_white') filters.push(`grayscale(${(p.mix ?? 100) / 100})`);
        if (e.effectId === 'sharpen') filters.push(`contrast(${1 + p.amount / 1200})`);
        if (e.effectId === 'flip') { if (p.horizontal >= 0.5) flipH = -1; if (p.vertical >= 0.5) flipV = -1; }
        if (e.effectId === 'crop') crop = p;
        if (e.effectId === 'vignette') vig = p.amount / 100;
        if (RETRO_IDS.has(e.effectId)) retros.push([e.effectId, p]);
      }
      g.filter = filters.join(' ') || 'none';
      if (c.type === 3) {
        if (tfx.length) {
          const st = c.text || {}; const tb = titleBox(st, sx * quality); const fr = titleFrame(tb.w, tb.h, (st.pixelSize || 96) * sx * quality, sx * quality);
          const fxt = tfx.map(([ty, e, o]) => transitionFx(ty, e, fr.w, fr.h, o)); transGeo(g, fxt, fr.w, fr.h);
          if (needsOffscreen(fxt)) { const f0 = g.filter; const off = fxCanvas(fxt, fr.w, fr.h, (ctx) => { ctx.filter = f0; drawText(ctx, st, sx * quality, local, c.duration); }); g.filter = 'none'; g.drawImage(off, -fr.w / 2, -fr.h / 2); g.filter = f0; }
          else drawText(g, st, sx * quality, local, c.duration);
        } else drawText(g, c.text || {}, sx * quality, local, c.duration);
        // Typewriter sound while playing: a click for each new letter (softer when typing away).
        const stt = c.text || {};
        if ((stt.animIn === 'type' || stt.animOut === 'untype') && stt.typeSound !== false) {
          const shown = typedCount(stt, stt.uppercase ? String(stt.text || '').toUpperCase() : stt.text || '', local, c.duration); const prev = typedSeen.current.get(c.id);
          if (playing && prev != null && shown !== prev && Math.abs(shown - prev) <= 3) typeClick(shown < prev, stt.typeVol ?? 0.7);
          typedSeen.current.set(c.id, shown);
        }
      }
      else {
        const el = getEl(c); const m = media[c.mediaId];
        // A player still on the wrong spot (catching up after a jump) is skipped, so the layer underneath shows instead of a wrong or black frame.
        const onSpot = !(el instanceof HTMLVideoElement) || Math.abs(el.currentTime - wantAt(c, time, el)) < tol;
        const ready = el && onSpot && ((el instanceof HTMLVideoElement && el.readyState >= 2 && !(!PB.playing && el.seeking)) || (el instanceof HTMLImageElement && el.complete && el.naturalWidth));
        if (ready && !PB.playing) freezeFrame(el);
        const fz = !ready && !PB.playing && el instanceof HTMLVideoElement ? FROZEN.get(el) : null;
        const src = ready ? el : fz?.ok ? fz.cv : null;
        if (src) {
          const nw = (m.width || el.videoWidth || el.naturalWidth) * sx * quality, nh = (m.height || el.videoHeight || el.naturalHeight) * sy * quality;
          const iw = src === el ? el.videoWidth || el.naturalWidth : src.width, ih = src === el ? el.videoHeight || el.naturalHeight : src.height;
          let sxp = 0, syp = 0, sw = iw, sh = ih, dx = -nw / 2, dy = -nh / 2, dw = nw, dh = nh;
          if (crop) { sxp = iw * crop.left / 100; syp = ih * crop.top / 100; sw = iw * (1 - (crop.left + crop.right) / 100); sh = ih * (1 - (crop.top + crop.bottom) / 100); dx += nw * crop.left / 100; dy += nh * crop.top / 100; dw = nw * sw / iw; dh = nh * sh / ih; }
          const fxs = [];
          if (ti && local < ti) fxs.push(transitionFx(tin.type, e01(local / ti), nw, nh, false, !!pin));
          if (to && local > c.duration - to) fxs.push(transitionFx(tout.type, e01((local - (c.duration - to)) / to), nw, nh, true));
          // Carrying on past a cut: a push moves it out, a dip takes it to the colour; otherwise it just sits under the next clip.
          if (ptail && local >= c.duration && (isPush(ptail.type) || DIPS[ptail.type])) fxs.push(transitionFx(ptail.type, e01((local - c.duration) / ptail.duration), nw, nh, true, true));
          const a0 = g.globalAlpha;
          // Flips turn the transition with the picture, as in the export (xfade runs before the effects there).
          g.scale(flipH, flipV);
          const dips = transGeo(g, fxs, nw, nh); let pixel = Math.max(0, ...fxs.map((f) => f.pixel || 0));
          const masked = fxs.filter((f) => f.mask || f.hblur > 1).map((f) => ({ mask: f.mask, hblur: f.hblur }));
          // Retro looks: their colour filters go on the picture, their grain/lines/stamps are drawn on top below.
          // The on-screen part of the picture (a wide video filling a tall frame has its sides off screen): stamps go there.
          const left = W / 2 + valAt(c.posX, local) * quality - nw / 2, top = H / 2 + valAt(c.posY, local) * quality - nh / 2;
          const vx0 = Math.max(0, -left), vy0 = Math.max(0, -top), view = { x: vx0, y: vy0, w: Math.max(16, Math.min(nw, W - left) - vx0), h: Math.max(16, Math.min(nh, H - top) - vy0) };
          const ru = Math.min(view.w, view.h) / 1080; const looks = retros.map(([id, p]) => retroLook(id, p, local, ru));
          // Below 100% intensity the untouched picture is drawn first and the look is laid over it at that strength.
          const plainFilter = g.filter; const lookMix = looks.length ? Math.max(...looks.map((L) => L.mix)) : 1;
          for (const L of looks) { if (L.css.length) g.filter = (g.filter === 'none' ? '' : g.filter + ' ') + L.css.join(' '); if (L.pixel) pixel = Math.max(pixel, L.pixel * quality); }
          if (sw > 0 && sh > 0 && g.globalAlpha > 0) {
            const lookFilter = g.filter;
            const paint = (ctx) => {
              const aBefore = ctx.globalAlpha; ctx.filter = lookFilter;
              if (lookMix < 0.995) { ctx.filter = plainFilter; ctx.drawImage(src, sxp, syp, sw, sh, dx, dy, dw, dh); ctx.filter = lookFilter; ctx.globalAlpha = aBefore * lookMix; }
              if (pixel > 1) {
                const off = document.createElement('canvas'); off.width = Math.max(1, Math.round(dw / pixel)); off.height = Math.max(1, Math.round(dh / pixel));
                off.getContext('2d').drawImage(src, sxp, syp, sw, sh, 0, 0, off.width, off.height);
                ctx.imageSmoothingEnabled = false; ctx.drawImage(off, dx, dy, dw, dh); ctx.imageSmoothingEnabled = true;
              } else ctx.drawImage(src, sxp, syp, sw, sh, dx, dy, dw, dh);
              ctx.globalAlpha = aBefore;
            };
            // Soft wipes, irises, slats, dissolves and the blur go through a mask drawn offscreen.
            if (masked.length) { g.filter = 'none'; g.drawImage(fxCanvas(masked, nw, nh, paint), -nw / 2, -nh / 2, nw, nh); g.filter = lookFilter; }
            else paint(g);
          }
          for (const d of dips) { g.filter = 'none'; g.globalAlpha = a0 * Math.max(0, Math.min(1, d.a)); g.fillStyle = d.color; g.fillRect(-nw / 2, -nh / 2, nw, nh); }
          if (vig) { g.filter = 'none'; const rg = g.createRadialGradient(0, 0, Math.min(nw, nh) * 0.25, 0, 0, Math.max(nw, nh) * 0.6); rg.addColorStop(0, 'rgba(0,0,0,0)'); rg.addColorStop(1, `rgba(0,0,0,${vig * 0.85})`); g.fillStyle = rg; g.fillRect(-nw / 2, -nh / 2, nw, nh); }
          if (looks.length && g.globalAlpha > 0) { g.scale(flipH, flipV); for (const L of looks) retroOverlay(g, L, nw, nh, local, ru, view); }
        }
      }
      g.restore();
          } catch (err) {
        failed.push(`${c.name || 'a clip'}: ${err?.message || err}`);
        try { g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.filter = 'none'; g.globalCompositeOperation = 'source-over'; g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetX = g.shadowOffsetY = 0; } catch { /* fine */ }
      }
    }
    if (failed.length) { if (drawErr.current !== failed[0]) { drawErr.current = failed[0]; console.warn('Studio preview: a layer could not be drawn', failed); setDrawNote(failed[0]); } } else if (drawErr.current) { drawErr.current = null; setDrawNote(null); }
    // selection outline with a resize handle on each corner
    const hs = selected && hits.current.find((x) => x.id === selected.c.id);
    if (hs) {
      g.save(); g.translate(hs.cx, hs.cy); g.rotate(hs.rot);
      g.strokeStyle = 'rgba(102,189,180,0.95)'; g.lineWidth = 2; g.setLineDash([6, 4]); g.strokeRect(-hs.w / 2, -hs.h / 2, hs.w, hs.h); g.setLineDash([]);
      g.fillStyle = '#ffffff'; g.strokeStyle = 'rgba(35,102,95,1)'; const k = 9;
      for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { g.fillRect(x * hs.w / 2 - k / 2, y * hs.h / 2 - k / 2, k, k); g.strokeRect(x * hs.w / 2 - k / 2, y * hs.h / 2 - k / 2, k, k); }
      g.restore();
    }
    if (snapGuide.current) { g.save(); g.strokeStyle = 'rgba(208,113,95,0.9)'; g.lineWidth = 1; if (snapGuide.current.x) { g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke(); } if (snapGuide.current.y) { g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke(); } g.restore(); }
  };
  // Where the master player really is, on the timeline (or null).
  const masterTime = () => { const st = ms.current; const c = st.id && st.c; const el = c && els.current.get(c.id); if (!(el instanceof HTMLMediaElement) || el.seeking) return null; return c.start + (el.currentTime - (c.in || 0)) / (c.speed || 1); };
  // The loop runs the newest sync/draw, so edits made while playing (a cut, a moved clip) show straight away.
  const fns = useRef(null); fns.current = { sync, draw, pickMaster, duration };
  // Set once: stop() and seek() for the editor (they read only refs, so the first ones are always right).
  if (!PB.__mon || PB.__mon !== els) {
    PB.__mon = els;
    PB.stop = () => {
      cancelAnimationFrame(raf.current);
      if (PB.playing) { const mt = masterTime(); if (mt != null && playedTo.current != null && Math.abs(mt - playedTo.current) < 0.3) { playedTo.current = mt; tRef.current = mt; } }
      PB.playing = false;
      for (const el of els.current.values()) if (el instanceof HTMLMediaElement && !el.paused) { el.pause(); freezeFrame(el); }
    };
    PB.seek = (x) => { clock.current = { wall: performance.now(), t0: x }; tRef.current = x; playedTo.current = x; ms.current.id = null; ms.current.bad.clear(); livePlayhead(x); };
  }
  // playback loop
  useEffect(() => {
    if (!playing) {
      cancelAnimationFrame(raf.current); PB.playing = false;
      if (playedTo.current != null) { const at = playedTo.current; playedTo.current = null; tRef.current = at; setT(at); livePlayhead(at); }
      sync(tRef.current, false); draw(); return;
    }
    PB.playing = true; PB.t = tRef.current;
    clock.current = { wall: performance.now(), t0: tRef.current }; let prev = performance.now();
    ms.current = { id: null, ct: -1, moved: 0, waitFrom: 0, bad: new Set() };
    sync(tRef.current, true);
    const loop = () => {
      if (!PB.playing) return;
      const { sync, draw, pickMaster, duration } = fns.current;
      const perf = performance.now(); const dt = perf - prev; prev = perf;
      const wallNow = clock.current.t0 + (perf - clock.current.wall) / 1000;
      // Follow the sound: wait for it to start (or finish buffering), and jump the picture to it when it runs ahead.
      const M = pickMaster(wallNow); const st = ms.current;
      if (M) {
        const el = M.el;
        if (st.id !== M.c.id) { st.id = M.c.id; st.ct = el.currentTime; st.moved = 0; st.waitFrom = perf; }
        st.c = M.c;
        if (el.currentTime !== st.ct) { st.ct = el.currentTime; st.moved = perf; }
        const moving = !el.paused && !el.seeking && st.moved && perf - st.moved < 160;
        const mt = M.c.start + (el.currentTime - (M.c.in || 0)) / (M.c.speed || 1);
        if (moving && Math.abs(mt - wallNow) < 1) {
          st.waitFrom = 0; const err = mt - wallNow;
          if (err > 0.04) clock.current = { wall: perf, t0: mt };
          else if (err > -0.25) clock.current.t0 += err * 0.1; // else it's behind: sync() moves it up to the clock
        } else if (!moving) {
          if (!st.waitFrom) st.waitFrom = perf;
          // Starting or buffering: the clock waits (up to 0.4 s to start, 1.5 s mid-play), else carry on without it.
          if (perf - st.waitFrom < (st.moved ? 1500 : 400)) {
            clock.current.wall += dt;
            // Held on the clip's own start (at a cut the clock was a hair before it, so its sound was never started).
            if (clock.current.t0 + (perf - clock.current.wall) / 1000 < M.c.start) clock.current = { wall: perf, t0: M.c.start };
          } else { st.bad.add(st.id); st.id = null; }
        }
      }
      const now = clock.current.t0 + (perf - clock.current.wall) / 1000;
      if (now >= duration) { playedTo.current = null; tRef.current = duration; setPlaying(false); setT(duration); livePlayhead(duration); return; }
      tRef.current = now; playedTo.current = now; livePlayhead(now);
      sync(now, true, ms.current.id); draw();
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf.current);
  }, [playing]);
  useEffect(() => { if (!playing) { sync(t, false); draw(); } }, [t, seq, quality, selected?.c?.id]);
  // The timecode under the monitor follows playback without re-drawing the panel.
  useEffect(() => onPlayhead((x) => { const s = tc(x, seq.fps); if (tcEl.current && tcEl.current.textContent !== s) tcEl.current.textContent = s; }), [seq.fps]);
  useEffect(() => { const f = () => draw(); window.addEventListener('studio-redraw', f); return () => window.removeEventListener('studio-redraw', f); }, [seq, quality, selected]);
  useEffect(() => () => { for (const el of els.current.values()) if (el instanceof HTMLMediaElement) { el.pause(); el.removeAttribute('src'); el.load(); } }, []);

  // Click anything visible on the monitor to select it; drag to move it, drag a corner to resize.
  // Moves snap to the centre lines (hold Alt for free movement). Keyframed settings get a keyframe at the playhead.
  const drag = useRef(null); const snapGuide = useRef(null);
  const toCanvas = (e) => { const r = canvas.current.getBoundingClientRect(); const k = canvas.current.width / r.width; return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, k }; };
  const local = (h, x, y) => { const dx = x - h.cx, dy = y - h.cy, c = Math.cos(-h.rot), s2 = Math.sin(-h.rot); return { x: dx * c - dy * s2, y: dx * s2 + dy * c }; };
  const hitAt = (p) => {
    const grab = 12 * p.k; const hsel = selected && hits.current.find((x) => x.id === selected.c.id);
    if (hsel) { const l = local(hsel, p.x, p.y); if (Math.abs(Math.abs(l.x) - hsel.w / 2) < grab && Math.abs(Math.abs(l.y) - hsel.h / 2) < grab) return { mode: 'scale', hit: hsel }; }
    for (let i = hits.current.length - 1; i >= 0; i--) { const h = hits.current[i]; const l = local(h, p.x, p.y); if (Math.abs(l.x) <= h.w / 2 && Math.abs(l.y) <= h.h / 2) return { mode: 'move', hit: h }; }
    return null;
  };
  const onHover = (e) => { if (drag.current || pan.current) return; const h = hitAt(toCanvas(e)); e.currentTarget.style.cursor = !h ? 'default' : h.mode === 'scale' ? 'nwse-resize' : 'move'; };
  const onDbl = (e) => {
    const h = hitAt(toCanvas(e));
    const c = h && [...seq.videoTracks].flatMap((tr) => tr.clips).find((x) => x.id === h.hit.id);
    if (c?.type === 3) onEditTitle?.(c.id); else if (!h) setView({ k: 1, x: 0, y: 0 });
  };
  const onDown = (e) => {
    if (e.button === 1) return; // middle button pans the view
    const p = toCanvas(e); const grab = 12 * p.k;
    // corner handle of the selected clip first, then the topmost clip under the pointer
    const hsel = selected && hits.current.find((x) => x.id === selected.c.id);
    let mode = 'move', hit = null;
    if (hsel) { const l = local(hsel, p.x, p.y); if (Math.abs(Math.abs(l.x) - hsel.w / 2) < grab && Math.abs(Math.abs(l.y) - hsel.h / 2) < grab) { mode = 'scale'; hit = hsel; } }
    if (!hit) for (let i = hits.current.length - 1; i >= 0; i--) { const h = hits.current[i]; const l = local(h, p.x, p.y); if (Math.abs(l.x) <= h.w / 2 && Math.abs(l.y) <= h.h / 2) { hit = h; break; } }
    if (!hit) { setSel([]); return; }
    const f = [...seq.videoTracks].flatMap((tr) => tr.clips).find((x) => x.id === hit.id); if (!f) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) { setSel(sel.includes(f.id) ? sel.filter((x) => x !== f.id) : [...sel, f.id]); return; }
    if (!sel.includes(f.id)) setSel([f.id]);
    const lt = Math.max(0, Math.min(f.duration, tRef.current - f.start));
    drag.current = { mode, clip: f, lt, x0: p.x, y0: p.y, k: seq.width / canvas.current.width, cx: hit.cx, cy: hit.cy, px: valAt(f.posX, lt), py: valAt(f.posY, lt), s0: valAt(f.scaleX, lt, 1), started: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    const d = drag.current; if (!d) { onHover(e); return; }
    const p = toCanvas(e); const dx = (p.x - d.x0) * d.k, dy = (p.y - d.y0) * d.k;
    if (!d.started) { if (Math.hypot(dx, dy) < 3 * d.k) return; d.started = true; }
    const c = d.clip;
    if (d.mode === 'move') {
      let nx = Math.round(d.px + dx), ny = Math.round(d.py + dy); const snap = !e.altKey ? 14 * d.k * 2 : 0;
      snapGuide.current = { x: snap && Math.abs(nx) < snap, y: snap && Math.abs(ny) < snap }; if (snapGuide.current.x) nx = 0; if (snapGuide.current.y) ny = 0;
      d.nx = nx; d.ny = ny;
      liveSet(c, 'posX', withValueAt(c.posX, d.lt, nx), c.id + 'mx'); liveSet(c, 'posY', withValueAt(c.posY, d.lt, ny), c.id + 'my');
    } else {
      const r0 = Math.hypot(d.x0 - d.cx, d.y0 - d.cy) || 1, r1 = Math.hypot(p.x - d.cx, p.y - d.cy);
      d.ns = Math.max(0.01, Math.round(d.s0 * (r1 / r0) * 1000) / 1000);
      liveSet(c, 'scaleX', withValueAt(c.scaleX, d.lt, d.ns, 1), c.id + 'msx'); liveSet(c, 'scaleY', withValueAt(c.scaleY, d.lt, d.ns, 1), c.id + 'msy');
    }
  };
  const onUp = () => {
    const d = drag.current; drag.current = null; snapGuide.current = null; if (!d?.started) { draw(); return; }
    revertLive();
    edit((dd, s) => { for (const tr of s.videoTracks) { const c = tr.clips.find((x) => x.id === d.clip.id); if (!c) continue;
      if (d.mode === 'move') { c.posX = withValueAt(c.posX, d.lt, d.nx); c.posY = withValueAt(c.posY, d.lt, d.ny); }
      else { c.scaleX = withValueAt(c.scaleX, d.lt, d.ns, 1); c.scaleY = withValueAt(c.scaleY, d.lt, d.ns, 1); } }
      // The other selected titles/captions move (or resize) by the same amount, so a group of captions stays lined up.
      if (sel.length > 1 && sel.includes(d.clip.id)) for (const tr of s.videoTracks) for (const c of tr.clips) {
        if (c.id === d.clip.id || c.type !== 3 || !sel.includes(c.id)) continue; const lt = 0;
        if (d.mode === 'move') { c.posX = withValueAt(c.posX, lt, valAt(c.posX, lt) + (d.nx - d.px)); c.posY = withValueAt(c.posY, lt, valAt(c.posY, lt) + (d.ny - d.py)); }
        else { const k = d.ns / (d.s0 || 1); c.scaleX = withValueAt(c.scaleX, lt, valAt(c.scaleX, lt, 1) * k, 1); c.scaleY = withValueAt(c.scaleY, lt, valAt(c.scaleY, lt, 1) * k, 1); }
      } });
  };

  return html`<div style="display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden">
    <div class="row" style="padding:6px 12px;gap:8px"><span class="eyebrow">Program</span>
      <div class="btn-group" title="The shape of the video: changes the whole edit (clips that filled or fit the old frame fill or fit the new one; titles keep their place)">${FRAMES.map(([lbl, w, h]) => html`<button class=${seq.width === w && seq.height === h ? 'on' : ''} onClick=${() => edit((d, s) => reframe(s, w, h, d.media))}>${lbl}</button>`)}</div>
      <span class="grow" />
      <span class="faint" style="font-size:var(--fs-xs)" title="Pinch or Ctrl + scroll to zoom. Drag the grey area to move around. Double-click empty space to fit.">${view.k > 1 ? `${Math.round(view.k * 100)}%` : 'Pinch to zoom'}</span>
      ${view.k > 1 ? html`<${Button} size="sm" kind="ghost" onClick=${() => setView({ k: 1, x: 0, y: 0 })}>Fit</${Button}>` : null}
      <select class="select sm" style="width:90px" value=${qualitySel} onChange=${(e) => setQuality(Number(e.target.value))} aria-label="Preview quality"><option value="1">Full</option><option value="0.5">1/2</option><option value="0.25">1/4</option></select></div>
    <div ref=${box} style=${{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden', touchAction: 'none', cursor: view.k > 1 ? 'grab' : 'default' }} onPointerDown=${onBoxDown} onPointerMove=${onBoxMove} onPointerUp=${onBoxUp} onDblClick=${(e) => { if (e.target === box.current) setView({ k: 1, x: 0, y: 0 }); }}>
      <canvas ref=${canvas} style=${{ position: 'absolute', left: fit.x + view.x + 'px', top: fit.y + view.y + 'px', width: fit.w * view.k + 'px', height: fit.h * view.k + 'px', background: '#000', borderRadius: '8px', boxShadow: 'var(--shadow-2)', cursor: 'default' }} onPointerDown=${onDown} onPointerMove=${onMove} onPointerUp=${onUp} onDblClick=${onDbl} />
      ${drawNote ? html`<div title=${drawNote} style="position:absolute;left:8px;bottom:8px;max-width:70%;padding:4px 8px;border-radius:8px;background:rgba(200,40,40,.85);color:#fff;font-size:11px;pointer-events:none" class="ellipsis">A layer couldn't be drawn: ${drawNote}</div>` : null}
    </div>
    <div class="row" style="padding:6px 12px 10px;justify-content:center;gap:6px">
      <span ref=${tcEl} class="mono tnum" style="width:100px;color:var(--teal-ink)">${tc(t, seq.fps)}</span>
      <${Button} kind="ghost" size="sm" icon="skipBack" title="Go to start (Home)" onClick=${() => setT(0)} />
      <${Button} kind="ghost" size="sm" icon="chevronLeft" title="Previous frame (←)" onClick=${() => setT((x) => Math.max(0, x - 1 / seq.fps))} />
      <button class="send-btn" style="width:36px;height:36px" aria-label=${playing ? 'Pause' : 'Play'} onClick=${() => { sfx('tap'); setPlaying(!playing); }}><${Icon} name=${playing ? 'pause' : 'play'} size=${16} /></button>
      <${Button} kind="ghost" size="sm" icon="chevronRight" title="Next frame (→)" onClick=${() => setT((x) => x + 1 / seq.fps)} />
      <${Button} kind="ghost" size="sm" icon="skipFwd" title="Go to end (End)" onClick=${() => setT(duration)} />
      <span class="mono tnum faint" style="width:100px;text-align:right">${tc(duration, seq.fps)}</span>
    </div></div>`;
}

const easeOut = (f) => 1 - (1 - f) ** 3;
const rgbaOf = (s, d) => { const h = String(s || d).replace('#', ''); if (h.length === 8) return `rgba(${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${parseInt(h.slice(6, 8), 16)},${parseInt(h.slice(0, 2), 16) / 255})`; return '#' + h; };
/** Size of a title's box in canvas pixels (for selecting and dragging it on the monitor). */
let measureCtx = null;
/**
 * A transition's clip paths, moves, squashes, see-through-ness and colour filters, for a w×h frame centred on the
 * current origin. Returns the dips (colour washes) to draw over the picture afterwards.
 */
function transGeo(g, fxs, w, h) {
  const dips = [];
  for (const f of fxs) {
    g.globalAlpha *= f.alpha;
    if (f.filter) g.filter = (g.filter === 'none' ? '' : g.filter + ' ') + f.filter;
    if (f.clip || f.dx || f.dy) { g.translate(-w / 2, -h / 2); g.clip(f.clip || new Path2D(`M0 0H${w}V${h}H0Z`), 'evenodd'); g.translate(w / 2 + f.dx, h / 2 + f.dy); }
    if (f.sx !== 1 || f.sy !== 1) g.scale(f.sx, f.sy);
    if (f.dip) dips.push(f.dip);
  }
  return dips;
}
function titleBox(st, scale) {
  measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
  const size = (st.pixelSize || 96) * scale; const g = measureCtx;
  g.font = `${st.italic ? 'italic ' : ''}${st.bold === false ? 500 : 800} ${size}px ${JSON.stringify(st.family || 'Montserrat')}, Montserrat, sans-serif`;
  try { g.letterSpacing = `${(st.letterSpacing || 0) * scale}px`; } catch { /* older engines */ }
  const lines = (st.uppercase ? String(st.text || '').toUpperCase() : String(st.text || '')).split('\n');
  const pad = st.box ? (st.boxPad ?? 18) * scale : (st.outlineWidth || 0) * scale;
  return { w: Math.max(size, ...lines.map((l) => g.measureText(l).width)) + pad * 2, h: lines.length * size * 1.15 + pad * 1.2 };
}

const normWord = (w) => String(w).toLowerCase().replace(/[^a-z0-9$%']/g, '');
/** Start/end of each word in a caption: its own timings, or (text edited, or none) spread over the caption by length. Same as the export. */
function hlTimes(st, flat, dur) {
  const ws = Array.isArray(st.words) ? st.words : [];
  if (ws.length && ws.length === flat.length) return ws;
  const total = flat.reduce((n, w) => n + w.length + 1, 0) || 1; let at = 0;
  return flat.map((w) => { const s = at; at += ((dur || 1) * (w.length + 1)) / total; return { s, e: at }; });
}
/** Lines of [{ w, hl }]: which words are lit at `local` seconds (spoken word or keywords). */
function hlLines(st, text, local, dur) {
  const lines = text.split('\n').map((l) => l.split(/\s+/).filter(Boolean));
  const mode = st.hlMode; let active = -1;
  if (mode === 'word') { const times = hlTimes(st, lines.flat(), dur); for (let i = 0; i < times.length; i++) if (local >= times[i].s) active = i; }
  const kw = new Set((st.keywords || []).map(normWord)); let k = 0;
  return lines.map((ws) => ws.map((w) => { const i = k++; return { w, hl: mode === 'word' ? i === active : mode === 'keywords' && kw.has(normWord(w)) }; }));
}

/**
 * Title entrances and exits (same numbers as the export, server/video/studio.js textAnim). Adjustable per title:
 * animInDur / animOutDur (seconds; fitted so in + out never take more than the title's length), animDist (px a slide
 * moves, default 70) and animAmt (strength of pop / zoom / blur, 1 = the usual).
 */
const IN_S = { pop: 0.25, slide: 0.35, drop: 0.35, zoom: 0.3, blur: 0.35 }; const OUT_S = 0.3;
function animLens(st, dur) {
  const ai = IN_S[st.animIn] ? Math.max(0.05, Number(st.animInDur) || IN_S[st.animIn]) : 0;
  const ao = st.animOut && st.animOut !== 'none' && st.animOut !== 'untype' ? Math.max(0.05, Number(st.animOutDur) || OUT_S) : 0;
  const k = dur && ai + ao > dur ? dur / (ai + ao) : 1; return [ai * k, ao * k];
}
function textAnim(st, lt, dur) {
  const r = { sc: 1, dy: 0, op: 1, blur: 0 }; const [li, lo] = animLens(st, dur);
  const dist = Number.isFinite(Number(st.animDist)) && st.animDist !== '' && st.animDist != null ? Number(st.animDist) : 70; const amt = Number(st.animAmt) > 0 ? Number(st.animAmt) : 1;
  const ai = st.animIn; const pi = li ? easeOut(Math.min(1, Math.max(0, lt) / li)) : 1;
  if (ai === 'pop') r.sc *= Math.max(0.02, 1 - 0.4 * amt) + Math.min(0.98, 0.4 * amt) * pi; if (ai === 'slide') r.dy += dist * (1 - pi); if (ai === 'drop') r.dy -= dist * (1 - pi);
  if (ai === 'zoom') { r.sc *= 1 + 0.6 * amt * (1 - pi); r.op *= pi; } if (ai === 'blur') { r.blur += 18 * amt * (1 - pi); r.op *= pi; }
  const ao = st.animOut; if (lo && dur) {
    const po = Math.min(1, Math.max(0, (lt - (dur - lo)) / lo)); const e = po * po;
    if (ao === 'popout') r.sc *= 1 - Math.min(0.98, 0.7 * amt) * e; if (ao === 'zoomout') r.sc *= 1 + 0.7 * amt * e; if (ao === 'slideout') r.dy += dist * e; if (ao === 'blurout') r.blur += 18 * amt * e;
    r.op *= 1 - po;
  }
  return r;
}
/** How many letters of a typewriter title show at `local` (same timing as the export). */
function typedCount(st, text, local, dur) {
  const N = [...String(text).replace(/\n/g, '')].length;
  const cps = Math.max(Math.max(4, Math.min(60, Number(st.typeSpeed) || 18)), dur ? (N * ((st.animIn === 'type' ? 1 : 0) + (st.animOut === 'untype' ? 1 : 0))) / Math.max(0.2, dur * 0.7) : 0);
  return Math.max(0, Math.min(N, st.animIn === 'type' ? Math.floor(local * cps + 1e-6) : N, st.animOut === 'untype' && dur ? Math.floor((dur - local) * cps + 1e-6) : N));
}
/** The typewriter's key click in the preview (made with Web Audio, like the export's). */
let typeAC = null;
function typeClick(soft = false, vol = 0.7) {
  try {
    typeAC = typeAC || new (window.AudioContext || window.webkitAudioContext)(); const ac = typeAC; const t0 = ac.currentTime;
    const len = Math.round(ac.sampleRate * 0.045); const b = ac.createBuffer(1, len, ac.sampleRate); const d = b.getChannelData(0); const f = 150 + Math.random() * 90; let lp = 0;
    const g = (soft ? 0.35 : 0.7) * (0.75 + Math.random() * 0.5) * vol;
    for (let i = 0; i < len; i++) { const x = i / ac.sampleRate; lp += 0.55 * ((Math.random() * 2 - 1) - lp); d[i] = g * (lp * Math.exp(-x * 160) * 0.9 + Math.sin(2 * Math.PI * f * x) * Math.exp(-x * 70) * 0.5); }
    const src = ac.createBufferSource(); src.buffer = b; src.connect(ac.destination); src.start(t0);
  } catch { /* no audio */ }
}

/** Draw a title centred on the current origin. local = seconds into the clip (for pop / slide-up and the spoken-word highlight). */
function drawText(g, st, scale, local = 10, dur = 0) {
  const size = (st.pixelSize || 96) * scale;
  const text = st.uppercase ? String(st.text || '').toUpperCase() : String(st.text || '');
  g.font = `${st.italic ? 'italic ' : ''}${st.bold === false ? 500 : 800} ${size}px ${JSON.stringify(st.family || 'Montserrat')}, Montserrat, "Segoe UI", sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  try { g.letterSpacing = `${(st.letterSpacing || 0) * scale}px`; } catch { /* older engines */ }
  { const an = textAnim(st, local, dur); if (an.sc !== 1) g.scale(an.sc, an.sc); if (an.dy) g.translate(0, an.dy * scale); if (an.op < 1) g.globalAlpha *= Math.max(0, an.op); if (an.blur > 0.2) g.filter = `${g.filter && g.filter !== 'none' ? g.filter + ' ' : ''}blur(${(an.blur * scale) / 2}px)`; }
  const lines = text.split('\n'); const lh = size * 1.15;
  if (st.box && st.boxRadius > 0) {
    // Rounded box per line (TikTok / Instagram titles), as in the export.
    const pad = (st.boxPad ?? 18) * scale; g.fillStyle = rgbaOf(st.boxColor, 'ffffffff');
    lines.forEach((l, i) => { const w = g.measureText(l).width; const y = (i - (lines.length - 1) / 2) * lh; g.beginPath(); g.roundRect(-w / 2 - pad, y - lh / 2, w + pad * 2, lh, st.boxRadius * scale); g.fill(); });
  } else if (st.box) {
    const pad = (st.boxPad ?? 18) * scale; const w = Math.max(...lines.map((l) => g.measureText(l).width));
    g.fillStyle = rgbaOf(st.boxColor, 'cc000000');
    g.fillRect(-w / 2 - pad, -(lines.length * lh) / 2 - pad * 0.6, w + pad * 2, lines.length * lh + pad * 1.2);
  }
  const lit = st.hlMode === 'word' || st.hlMode === 'keywords' ? hlLines(st, text, local, dur) : null;
  // Typewriter (same timing as the export): only the first `left` letters show, each where it sits in the full line.
  const N = [...text.replace(/\n/g, '')].length;
  // A short title clip types faster so the whole title is still up for ~30% of it (same as the export).
  const cps = Math.max(Math.max(4, Math.min(60, Number(st.typeSpeed) || 18)), dur ? (N * ((st.animIn === 'type' ? 1 : 0) + (st.animOut === 'untype' ? 1 : 0))) / Math.max(0.2, dur * 0.7) : 0);
  let left = Math.max(0, Math.min(N, st.animIn === 'type' ? Math.floor(local * cps + 1e-6) : N, st.animOut === 'untype' && dur ? Math.floor((dur - local) * cps + 1e-6) : N));
  const cut = (str, n) => [...str].slice(0, Math.max(0, n)).join('');
  lines.forEach((line, i) => {
    const y = (i - (lines.length - 1) / 2) * lh;
    if (st.shadow) { g.shadowColor = rgbaOf(st.shadowColor, 'b3000000'); g.shadowOffsetX = g.shadowOffsetY = st.shadow * scale; g.shadowBlur = st.shadow * scale; }
    const len = [...line].length; const show = Math.min(len, left); left -= len;
    if (!lit) {
      const part = show < len ? cut(line, show) : line; const x = show < len ? -g.measureText(line).width / 2 : 0; if (show < len) g.textAlign = 'left';
      if (st.outlineWidth && !st.box && part) { g.lineJoin = 'round'; g.lineWidth = st.outlineWidth * 2 * scale; g.strokeStyle = rgbaOf(st.outlineColor, 'ff000000'); g.strokeText(part, x, y); }
      g.fillStyle = rgbaOf(st.color, 'ffffffff'); if (part) g.fillText(part, x, y); g.textAlign = 'center';
    } else {
      // Word by word, so the lit words get the highlight colour.
      const parts = lit[i] || []; const sp = g.measureText(' ').width; const ws = parts.map((p) => g.measureText(p.w).width);
      const x0 = -(ws.reduce((n, w) => n + w, 0) + sp * Math.max(0, parts.length - 1)) / 2; g.textAlign = 'left';
      // letters of each word still to show (the space before a word counts as one)
      let budget = show; const vis = parts.map((p, k) => { if (k) budget -= 1; const v = Math.max(0, Math.min([...p.w].length, budget)); budget -= [...p.w].length; return cut(p.w, v); });
      if (st.outlineWidth && !st.box) { g.lineJoin = 'round'; g.lineWidth = st.outlineWidth * 2 * scale; g.strokeStyle = rgbaOf(st.outlineColor, 'ff000000'); let x = x0; parts.forEach((p, k) => { if (vis[k]) g.strokeText(vis[k], x, y); x += ws[k] + sp; }); }
      let x = x0; parts.forEach((p, k) => { g.fillStyle = p.hl ? rgbaOf(st.hlColor, 'fff2c14e') : rgbaOf(st.color, 'ffffffff'); if (vis[k]) g.fillText(vis[k], x, y); x += ws[k] + sp; });
      g.textAlign = 'center';
    }
    g.shadowColor = 'transparent';
  });
}

// ------------------------------------------------------------ title designer (T)
const TITLE_PRESETS = [
  { name: 'TikTok', st: { family: 'TikTok Sans', pixelSize: 66, bold: false, uppercase: false, color: '#ff000000', outlineWidth: 0, shadow: 0, box: true, boxColor: '#ffffffff', boxPad: 18, boxRadius: 18, animIn: 'none' }, pos: 'top' },
  { name: 'TikTok plain', st: { family: 'TikTok Sans', pixelSize: 66, bold: false, uppercase: false, color: '#ffffffff', outlineWidth: 0, shadow: 3, shadowColor: '#b3000000', box: false, animIn: 'none' }, pos: 'top' },
  { name: 'Instagram', st: { family: 'Inter', pixelSize: 62, bold: false, uppercase: false, color: '#ff000000', outlineWidth: 0, shadow: 0, box: true, boxColor: '#ffffffff', boxPad: 18, boxRadius: 20, animIn: 'none' }, pos: 'top' },
  { name: 'Hook', st: { family: 'Anton', pixelSize: 150, bold: true, uppercase: true, color: '#ffffffff', outlineColor: '#ff000000', outlineWidth: 8, shadow: 0, box: false, animIn: 'pop' }, pos: 'top' },
  { name: 'Title', st: { family: 'Montserrat', pixelSize: 96, bold: true, color: '#ffffffff', outlineColor: '#ff111111', outlineWidth: 4, shadow: 4, box: false, animIn: 'fade' }, pos: 'center' },
  { name: 'Lower third', st: { family: 'Montserrat', pixelSize: 54, bold: true, color: '#ffffffff', outlineWidth: 0, shadow: 0, box: true, boxColor: '#e6111a22', boxPad: 22, animIn: 'slide' }, pos: 'lower' },
  { name: 'Caption', st: { family: 'Montserrat', pixelSize: 64, bold: true, uppercase: true, color: '#ffffffff', outlineColor: '#ff000000', outlineWidth: 6, shadow: 0, box: false, animIn: 'none' }, pos: 'bottom' },
  { name: 'Subscribe', st: { family: 'Montserrat', pixelSize: 58, bold: true, uppercase: true, color: '#ff111111', outlineWidth: 0, shadow: 0, box: true, boxColor: '#ffffd23f', boxPad: 24, animIn: 'pop' }, pos: 'bottom' },
  { name: 'Quote', st: { family: 'Georgia', pixelSize: 68, bold: false, italic: true, color: '#ffffffff', outlineWidth: 0, shadow: 6, box: false, animIn: 'fade' }, pos: 'center' },
];
const POS_Y = { top: -0.32, center: 0, lower: 0.26, bottom: 0.36 };
/** Every font (bundled and Windows ones), grouped like the clip panel's picker. */
const fontOptions = () => FONT_GROUPS.map(([g, list]) => html`<optgroup label=${g}>${list.map((f) => html`<option value=${f} style=${{ fontFamily: `'${f}'` }}>${f}</option>`)}</optgroup>`);
/** The look of a title (not its words, timing or highlight), copied when one style is applied to many titles/captions. */
const STYLE_KEYS = ['family', 'pixelSize', 'bold', 'italic', 'uppercase', 'color', 'outlineColor', 'outlineWidth', 'shadow', 'shadowColor', 'box', 'boxColor', 'boxPad', 'boxRadius', 'letterSpacing', 'animIn', 'animOut', 'animInDur', 'animOutDur', 'animDist', 'animAmt', 'typeSpeed', 'typeSound', 'typeVol', 'hlColor'];
const TEXT_IN = [['none', 'None'], ['fade', 'Fade in'], ['pop', 'Pop'], ['slide', 'Slide up'], ['drop', 'Drop in'], ['zoom', 'Zoom in'], ['blur', 'Blur in'], ['type', 'Typewriter']];
const TEXT_OUT = [['none', 'None'], ['fadeout', 'Fade out'], ['popout', 'Pop out'], ['slideout', 'Slide down'], ['zoomout', 'Zoom out'], ['blurout', 'Blur out'], ['untype', 'Type away']];
const hex6 = (c, d) => '#' + String(c || d).replace('#', '').slice(-6);
const withAlpha = (rgb, a) => '#' + Math.round(a * 255).toString(16).padStart(2, '0') + rgb.replace('#', '');

function TitleDesigner({ seq, clip, count = 1, onClose, onSave }) {
  const start = clip?.text ? { ...TITLE_PRESETS[1].st, ...clip.text } : { ...TITLE_PRESETS[1].st, text: 'NEW TITLE' };
  const [st, setSt] = useState(start);
  const [posY, setPosY] = useState(clip ? valAt(clip.posY, 0) : Math.round(seq.height * POS_Y.center));
  const [dur, setDur] = useState(clip?.duration || 3);
  const [fade, setFade] = useState(clip ? (clip.transIn?.type ? clip.transIn.duration : 0) : 0.25);
  const cv = useRef(null); const t0 = useRef(performance.now());
  const set = (patch) => { t0.current = performance.now(); setSt((x) => ({ ...x, ...patch })); };
  // live preview, replaying the entrance animation every 2.5 s
  useEffect(() => {
    let raf;
    const tick = () => {
      const c = cv.current; if (!c) return;
      const W = c.width, H = c.height, k = W / seq.width; const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, W, H); grad.addColorStop(0, '#2c3540'); grad.addColorStop(1, '#5a6b7a'); g.fillStyle = grad; g.fillRect(0, 0, W, H);
      const loop = st.animOut === 'untype' || st.animIn === 'type' ? Math.max(2.5, dur + 0.6) : 2.5; // typing: play the whole title, typing out to the end
      const local = ((performance.now() - t0.current) / 1000) % loop;
      const a = st.animIn === 'fade' || fade ? Math.min(1, fade ? local / Math.max(0.05, fade) : local / 0.25) : 1;
      g.save(); g.globalAlpha = st.animIn === 'none' && !fade ? 1 : a; g.translate(W / 2, H / 2 + posY * k); drawText(g, st, k, local, dur); g.restore();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [st, posY, fade, dur]);
  const save = () => onSave({ text: { ...st, text: st.text || 'TITLE' }, posY, duration: Math.max(0.2, dur), fade: st.animIn === 'fade' ? Math.max(fade, 0.2) : fade });
  const chip = (on, label, fn, title) => html`<button type="button" class=${'chip' + (on ? ' on' : '')} title=${title} onClick=${fn}>${label}</button>`;
  const prevW = 220; const prevH = Math.round((prevW * seq.height) / seq.width);
  return html`<${Modal} wide title=${count > 1 ? `Style for ${count} titles and captions (each keeps its own words)` : clip ? 'Edit title' : 'New title'} icon="type" onClose=${onClose} footer=${html`<span class="faint grow" style="font-size:var(--fs-xs)">Enter saves · Shift+Enter adds a line</span><${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" icon=${clip ? 'check' : 'plus'} onClick=${save}>${clip ? 'Save title' : 'Add to timeline'}</${Button}>`}>
    <div style="display:grid;grid-template-columns:${prevW}px minmax(0, 1fr);gap:18px;align-items:start">
      <div class="col" style="gap:8px;position:sticky;top:0"><canvas ref=${cv} width=${prevW * 2} height=${prevH * 2} style=${{ width: prevW + 'px', height: prevH + 'px', borderRadius: '10px', boxShadow: 'var(--shadow-1)' }} /><div class="faint" style="font-size:var(--fs-xs)">Live preview at ${seq.width}×${seq.height}</div></div>
      <div class="col" style="gap:12px">
        <div class="field"><span class="label">Style</span><div class="chips">${TITLE_PRESETS.map((pr) => chip(false, pr.name, () => { set({ ...pr.st }); setPosY(Math.round(seq.height * POS_Y[pr.pos])); if (pr.st.animIn === 'fade') setFade(0.3); }))}</div></div>
        <${Field} label="Text" id="td-text"><textarea id="td-text" class="textarea" rows="2" value=${st.text} autofocus onInput=${(e) => set({ text: e.target.value })} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } }} /></${Field}>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit, minmax(170px, 1fr))">
          <${Field} label="Font" id="td-font"><select id="td-font" class="select" value=${st.family} style=${{ fontFamily: `'${st.family}'` }} onChange=${(e) => set({ family: e.target.value, bold: HEAVY.has(e.target.value) })}>${fontOptions()}</select></${Field}>
          <div class="field"><span class="label">Look</span><div class="chips">${chip(st.bold !== false, 'Bold', () => set({ bold: st.bold === false }))}${chip(st.italic, 'Italic', () => set({ italic: !st.italic }))}${chip(st.uppercase, 'ALL CAPS', () => set({ uppercase: !st.uppercase }))}</div></div>
        </div>
        <${ParamField} label="Size" p=${st.pixelSize} animatable=${false} min=${8} max=${600} smin=${16} smax=${300} unit="px" onLive=${(v) => set({ pixelSize: Math.round(v.base) })} onCommit=${(v) => set({ pixelSize: Math.round(v.base) })} />
        <${ParamField} label="Letter spacing" p=${st.letterSpacing || 0} animatable=${false} min=${-20} max=${80} smin=${-10} smax=${40} unit="px" onLive=${(v) => set({ letterSpacing: Math.round(v.base) })} onCommit=${(v) => set({ letterSpacing: Math.round(v.base) })} />
        <div class="row wrap" style="gap:14px">
          <label class="row" style="gap:6px;font-size:var(--fs-sm)">Text <input type="color" value=${hex6(st.color, 'ffffff')} onInput=${(e) => set({ color: withAlpha(e.target.value, 1) })} aria-label="Text colour" /></label>
          <label class="row" style="gap:6px;font-size:var(--fs-sm)">Outline <input type="color" value=${hex6(st.outlineColor, '000000')} onInput=${(e) => set({ outlineColor: withAlpha(e.target.value, 1) })} aria-label="Outline colour" /></label>
          <label class="row" style="gap:6px;font-size:var(--fs-sm)">Shadow <input type="color" value=${hex6(st.shadowColor, '000000')} onInput=${(e) => set({ shadowColor: withAlpha(e.target.value, 0.7) })} aria-label="Shadow colour" /></label>
        </div>
        <${ParamField} label="Outline" p=${st.outlineWidth || 0} animatable=${false} min=${0} max=${40} smin=${0} smax=${20} unit="px" onLive=${(v) => set({ outlineWidth: Math.round(v.base) })} onCommit=${(v) => set({ outlineWidth: Math.round(v.base) })} />
        <${ParamField} label="Shadow" p=${st.shadow || 0} animatable=${false} min=${0} max=${30} smin=${0} smax=${20} unit="px" onLive=${(v) => set({ shadow: Math.round(v.base) })} onCommit=${(v) => set({ shadow: Math.round(v.base) })} />
        <div class="row wrap" style="gap:10px"><div class="check-row"><${Toggle} on=${!!st.box} label="Background box" onChange=${(v) => set({ box: v })} /><span>Background box</span></div>
          ${st.box ? html`<label class="row" style="gap:6px;font-size:var(--fs-sm)">Colour <input type="color" value=${hex6(st.boxColor, '000000')} onInput=${(e) => set({ boxColor: withAlpha(e.target.value, 0.9) })} aria-label="Box colour" /></label>` : null}</div>
        ${st.box ? html`<${ParamField} label="Rounded corners" p=${st.boxRadius || 0} animatable=${false} min=${0} max=${80} smin=${0} smax=${40} unit="px" onLive=${(v) => set({ boxRadius: Math.round(v.base) })} onCommit=${(v) => set({ boxRadius: Math.round(v.base) })} />` : null}
        ${st.box ? html`<${ParamField} label="Box padding" p=${st.boxPad ?? 18} animatable=${false} min=${0} max=${120} smin=${0} smax=${60} unit="px" onLive=${(v) => set({ boxPad: Math.round(v.base) })} onCommit=${(v) => set({ boxPad: Math.round(v.base) })} />` : null}
        <div class="field"><span class="label">Position</span><div class="chips">${Object.entries({ top: 'Top', center: 'Centre', lower: 'Lower third', bottom: 'Bottom' }).map(([k, l]) => chip(Math.abs(posY - Math.round(seq.height * POS_Y[k])) < 2, l, () => setPosY(Math.round(seq.height * POS_Y[k]))))}</div></div>
        <${ParamField} label="Height on screen" p=${posY} animatable=${false} min=${-seq.height} max=${seq.height} smin=${-seq.height / 2} smax=${seq.height / 2} unit="px" onLive=${(v) => setPosY(Math.round(v.base))} onCommit=${(v) => setPosY(Math.round(v.base))} />
        <div class="field"><span class="label">Entrance</span><div class="chips">${TEXT_IN.map(([k, l]) => chip((st.animIn || 'none') === k, l, () => { set({ animIn: k }); if (k === 'fade' && !fade) setFade(0.3); }))}</div></div>
        <div class="field"><span class="label">Exit</span><div class="chips">${TEXT_OUT.map(([k, l]) => chip((st.animOut || 'none') === k, l, () => set({ animOut: k })))}</div></div>
        ${st.animIn === 'type' || st.animOut === 'untype' ? html`<div class="field"><span class="label">Typing speed</span><div class="chips">${[[10, 'Slow'], [18, 'Normal'], [30, 'Fast']].map(([k, l]) => chip((st.typeSpeed || 18) === k, l, () => set({ typeSpeed: k })))}</div></div>
          <div class="field"><span class="label">Typing sound</span><div class="row" style="gap:10px"><${Toggle} on=${st.typeSound !== false} label="Typing sound" onChange=${(on) => { set({ typeSound: on }); if (on) typeClick(false, st.typeVol ?? 0.7); }} />${st.typeSound !== false ? html`<input type="range" class="range" min="0" max="2" step="0.05" value=${st.typeVol ?? 0.7} onInput=${(e) => set({ typeVol: Number(e.target.value) })} onChange=${(e) => typeClick(false, Number(e.target.value))} aria-label="Typing sound volume" style="width:160px" /><span class="faint tnum" style="font-size:var(--fs-xs)">volume ${Math.round((st.typeVol ?? 0.7) * 100)}%</span>` : null}</div></div>` : null}
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit, minmax(170px, 1fr))">
          <${ParamField} label="On screen for" p=${dur} animatable=${false} min=${0.2} max=${600} smin=${0.5} smax=${15} step=${0.1} digits=${1} unit="s" onLive=${(v) => setDur(v.base)} onCommit=${(v) => setDur(v.base)} />
          <${ParamField} label="Fade in/out" p=${fade} animatable=${false} min=${0} max=${5} smin=${0} smax=${2} step=${0.05} digits=${2} unit="s" onLive=${(v) => setFade(v.base)} onCommit=${(v) => setFade(v.base)} />
        </div>
      </div>
    </div></${Modal}>`;
}


// ------------------------------------------------------------ effect controls
/**
 * One adjustable setting: a slider for quick changes, a box for an exact number, and (when
 * animatable) a stopwatch to start keyframing, ◆ to add/remove a key at the playhead and ◀ ▶ to jump between keys.
 * p is the stored value (plain number or Velo { base, keys }); the field shows its value at clip time lt.
 */
function ParamField({ label, p, d = 0, mult = 1, lt = 0, inClip = true, min, max, smin, smax, step = 1, digits = 0, unit = '', animatable = true, dflt, onLive, onCommit, onJump }) {
  const value = valAt(p, lt, d) * mult;
  const [draft, setDraft] = useState(null);
  const lo = smin ?? min ?? -1000, hi = smax ?? max ?? 1000;
  const clampV = (v) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  const make = (v) => withValueAt(p, lt, clampV(v) / mult, d);
  const keyed = animatable && isAnimated(p); const onKey = keyed && hasKeyAt(p, lt);
  const keys = sortedKeys(p).map((k) => k[0]);
  const prev = keys.filter((k) => k < lt - KEY_TOL).pop(), next = keys.find((k) => k > lt + KEY_TOL);
  const commitDraft = () => { if (draft == null) return; const v = Number(String(draft).replace(',', '.')); setDraft(null); if (Number.isFinite(v)) onCommit(make(v)); };
  const ib = (on) => ({ width: '22px', height: '22px', border: 0, borderRadius: '5px', display: 'grid', placeItems: 'center', cursor: 'pointer', background: on ? 'var(--gold-soft)' : 'transparent', color: on ? 'var(--gold-ink)' : 'var(--ink-3)', padding: 0 });
  return html`<div class="col" style="gap:2px;padding:4px 0">
    <div class="row" style="gap:4px">
      ${animatable ? html`<button type="button" style=${ib(keyed)} title=${keyed ? 'Stop animating (keeps the current value)' : 'Animate: start keyframing this setting'} disabled=${!inClip && !keyed} onClick=${() => onCommit(toggleAnimation(p, lt, d))} aria-pressed=${keyed}><${Icon} name="clock" size=${13} /></button>` : null}
      <span class="grow" style="font-size:var(--fs-sm);color:var(--ink-2)" title=${dflt != null ? 'Double-click to reset' : ''} onDblClick=${() => dflt != null && onCommit(make(dflt))}>${label}</span>
      ${keyed ? html`<button type="button" style=${ib(false)} title="Previous keyframe" disabled=${prev == null} onClick=${() => onJump(prev)}>‹</button>
        <button type="button" style=${{ ...ib(onKey), fontSize: '12px' }} title=${onKey ? 'Remove keyframe here' : 'Add keyframe at the playhead'} disabled=${!inClip} onClick=${() => onCommit(toggleKeyAt(p, lt, d))}>${onKey ? '◆' : '◇'}</button>
        <button type="button" style=${ib(false)} title="Next keyframe" disabled=${next == null} onClick=${() => onJump(next)}>›</button>` : null}
      <input class="input sm tnum" style="width:70px;text-align:right" inputmode="decimal" value=${draft ?? Number(value).toFixed(digits)} onFocus=${(e) => e.target.select()} onInput=${(e) => setDraft(e.target.value)} onBlur=${commitDraft} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); commitDraft(); e.target.blur(); } else if (e.key === 'Escape') { setDraft(null); e.target.blur(); } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault(); }} aria-label=${label} />
      <span class="faint" style="width:16px;font-size:var(--fs-xs)">${unit}</span>
    </div>
    <input type="range" class="range" style="width:100%" min=${lo} max=${hi} step=${step} value=${Math.min(hi, Math.max(lo, value))} disabled=${keyed && !inClip}
      onInput=${(e) => onLive(make(Number(e.target.value)))} onChange=${(e) => onCommit(make(Number(e.target.value)))} aria-label=${`${label} slider`} />
  </div>`;
}

/** The music library on the Studio screen: every mood, listen to any track, add it at the playhead. */
function MusicLibrary({ onClose, onAdd }) {
  const { data, reload } = useApi('/api/music/catalog');
  const [mood, setMood] = useState(null); const [playing, setPlaying] = useState(null); const [busy, setBusy] = useState(null);
  const audio = useRef(null);
  useEffect(() => () => audio.current?.pause(), []);
  const listen = (id) => { if (!audio.current) { audio.current = new Audio(); audio.current.onended = () => setPlaying(null); } if (playing === id) { audio.current.pause(); setPlaying(null); return; } audio.current.src = api.url(`/api/music/play?id=${encodeURIComponent(id)}`); audio.current.volume = 0.7; audio.current.play().catch(() => toast('That track could not play.', { kind: 'warn' })); setPlaying(id); };
  const moods = data?.moods || []; const cur = moods.find((m) => m.mood === mood) || moods[0];
  const add = async (tr) => { setBusy(tr.id); try { audio.current?.pause(); setPlaying(null); await onAdd(tr.id, tr.title); onClose(); } catch (e) { toast(e.message, { kind: 'error' }); } finally { setBusy(null); } };
  return html`<${Modal} wide title="Music" icon="volume" onClose=${onClose} footer=${html`<span class="faint grow" style="font-size:var(--fs-xs)">Free to use: your own music folder, CC0/CC BY tracks (credit shown) and Euclidean originals.</span><${Button} kind="ghost" onClick=${() => act(() => api.post('/api/music/fill'), { ok: 'Getting free music. New tracks show up here in a minute.' }).then(() => setTimeout(reload, 60000))}>Get more free music</${Button}><${Button} kind="soft" icon="download" title="About 40 royalty-free tracks each of suspense, creepy, scary/horror and dark beat" onClick=${() => act(() => api.post('/api/music/dark'), { ok: 'Downloading the dark music library in the background (suspense, creepy, scary, dark beat). Tracks show up here as they arrive.' }).then(() => setTimeout(reload, 60000))}>Get the dark music library</${Button}><${Button} kind="ghost" onClick=${onClose}>Close</${Button}>`}>
    ${!data ? html`<${Loading} />` : html`<div style="display:grid;grid-template-columns:170px minmax(0, 1fr);gap:16px;min-height:340px">
      <div class="col" style="gap:4px">${moods.map((m) => html`<button type="button" class=${'chip' + (cur?.mood === m.mood ? ' on' : '')} style="justify-content:space-between;width:100%" onClick=${() => setMood(m.mood)}>${m.label}<span class="faint">${m.tracks.length}</span></button>`)}</div>
      <div class="col" style="gap:6px;max-height:420px;overflow:auto">${(cur?.tracks || []).map((tr) => html`<div class="row" style="gap:10px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:${playing === tr.id ? 'var(--surface-2)' : 'transparent'}">
        <${Button} size="sm" kind=${playing === tr.id ? 'primary' : 'soft'} icon=${playing === tr.id ? 'pause' : 'play'} onClick=${() => listen(tr.id)}>${playing === tr.id ? 'Stop' : 'Listen'}</${Button}>
        <div class="col grow" style="gap:0;min-width:0"><b class="ellipsis">${tr.title}</b><span class="faint" style="font-size:var(--fs-xs)">${tr.source} · ${tr.license}</span></div>
        <${Button} size="sm" kind="primary" icon="plus" disabled=${!!busy} onClick=${() => add(tr)}>${busy === tr.id ? 'Adding…' : 'Add'}</${Button}>
      </div>`)}</div></div>`}
  </${Modal}>`;
}

/** Text settings for several selected titles/captions at once (their words stay their own). */
function MultiTextControls({ texts, seq, edit, onEditTitle }) {
  const c = texts[0]; const st = c.text || {}; const ids = texts.map((x) => x.id); const allCaps = texts.every(isCaption);
  const setAll = (fn) => edit((d, s) => { for (const tr of s.videoTracks) for (const x of tr.clips) if (ids.includes(x.id) && x.text) fn(x.text, x); });
  const hex = (v, d) => '#' + String(v || d).replace('#', '').slice(-6);
  const col = (key, label, d) => html`<label class="row" style="gap:6px;font-size:var(--fs-sm)">${label} <input type="color" value=${hex(st[key], d)} onInput=${(e) => setAll((x) => { x[key] = '#ff' + e.target.value.slice(1); })} aria-label=${label} /></label>`;
  const slider = (key, label, min, max, d) => html`<${ParamField} label=${label} p=${st[key] ?? d} animatable=${false} min=${min} max=${max} unit="px" onLive=${(v) => { for (const x of texts) x.text[key] = Math.round(v.base); window.dispatchEvent(new Event('studio-redraw')); }} onCommit=${(v) => setAll((x) => { x[key] = Math.round(v.base); })} />`;
  return html`<div style="background:var(--ed-panel);border-left:1px solid var(--line);overflow:auto;padding:12px 14px">
    <div class="row"><span class="eyebrow grow">${allCaps ? 'Captions' : 'Text'}: ${texts.length} selected</span><span class="badge outline">${allCaps ? 'Spoken words' : 'Titles'}</span></div>
    <div class="faint" style="font-size:var(--fs-xs);margin:6px 0 10px">Changes here apply to all ${texts.length}; each keeps its own words and timing.</div>
    <div class="col" style="gap:8px">
      <${Button} size="sm" kind="lav" icon="type" onClick=${() => onEditTitle?.(c.id, ids)}>Style all ${texts.length} (full designer)…</${Button}>
      ${allCaps ? html`<div class="field"><span class="label">Caption look</span><div class="chips">${LOOKS.map((l) => html`<button type="button" class="chip" style=${{ fontFamily: `'${l.v.font}'` }} onClick=${() => setAll((x) => Object.assign(x, lookText(l.v, false)))}>${l.label}</button>`)}</div></div>` : html`<div class="field"><span class="label">Look</span><div class="chips">${TITLE_PRESETS.slice(0, 3).map((pr) => html`<button type="button" class="chip" onClick=${() => setAll((x) => { for (const k of STYLE_KEYS) if (pr.st[k] !== undefined) x[k] = pr.st[k]; if (!pr.st.box) x.box = false; })}>${pr.name}</button>`)}</div></div>`}
      <select class="select sm" value=${st.family || 'Montserrat'} style=${{ fontFamily: `'${st.family || 'Montserrat'}'` }} onChange=${(e) => setAll((x) => { x.family = e.target.value; x.bold = HEAVY.has(e.target.value); })} aria-label="Font">${fontOptions()}</select>
      ${slider('pixelSize', 'Text size', 8, 600, 96)}
      ${slider('outlineWidth', 'Outline', 0, 40, 0)}
      ${slider('shadow', 'Shadow', 0, 30, 0)}
      <div class="row wrap" style="gap:12px">${col('color', 'Text', 'ffffff')}${col('outlineColor', 'Outline', '000000')}${col('hlColor', 'Highlight', 'f2c14e')}</div>
      <div class="row wrap" style="gap:10px">
        <div class="check-row"><${Toggle} on=${!!st.box} label="Background box" onChange=${(v) => setAll((x) => { x.box = v; if (v && !x.boxColor) x.boxColor = '#ffffffff'; })} /><span>Box</span></div>
        <div class="check-row"><${Toggle} on=${!!st.uppercase} label="Capitals" onChange=${(v) => setAll((x) => { x.uppercase = v; })} /><span>CAPITALS</span></div>
        ${st.box ? col('boxColor', 'Box colour', 'ffffff') : null}
      </div>
      ${st.box ? slider('boxRadius', 'Rounded corners', 0, 80, 0) : null}
    </div>
    <${TextMotion} clips=${texts} edit=${edit} seq=${seq} /></div>`;
}

/**
 * Transitions and text animations for one or many titles / captions in one place (Effect controls), with how long each
 * takes, how far a slide moves and how strong a pop / zoom / blur is. Changes go to every clip in `clips`; "Use on every
 * caption" copies them to all captions.
 */
const MOTION_KEYS = ['animIn', 'animOut', 'animInDur', 'animOutDur', 'animDist', 'animAmt', 'typeSpeed'];
function TextMotion({ clips, edit, seq }) {
  const c = clips[0]; const st = c.text || {}; const ids = clips.map((x) => x.id);
  const setAll = (fn) => edit((d, s) => { for (const tr of s.videoTracks) for (const x of tr.clips) if (ids.includes(x.id) && x.text) fn(x, x.text); });
  const live = (fn) => { for (const x of clips) if (x.text) fn(x, x.text); redraw(); };
  const minDur = Math.max(0.1, Math.min(...clips.map((x) => x.duration)));
  const defLen = (x) => Math.round(Math.min(0.5, Math.max(0.1, x.duration / 3)) * 100) / 100;
  const field = (label, val, min, max, unit, apply, o = {}) => html`<${ParamField} label=${label} p=${val} animatable=${false} min=${min} max=${max} smin=${min} smax=${max} step=${o.step ?? 0.05} digits=${o.digits ?? 2} unit=${unit} dflt=${o.dflt}
    onLive=${(v) => live((x, t) => apply(x, t, v.base))} onCommit=${(v) => setAll((x, t) => apply(x, t, v.base))} />`;
  const lenMax = Math.max(0.1, Math.min(3, minDur));
  const trRow = (edge) => { const cur = c[edge]?.type ? c[edge] : null; return html`
    <div class="row" style="padding:4px 0"><span class="muted" style="width:34px;font-size:var(--fs-sm)">${edge === 'transIn' ? 'In' : 'Out'}</span>
      <select class="select sm" style="flex:1" value=${cur?.type || 0} aria-label=${edge === 'transIn' ? 'Transition in' : 'Transition out'}
        onChange=${(e) => { const ty = Number(e.target.value); setAll((x) => { x[edge] = ty ? { type: ty, duration: x[edge]?.type ? x[edge].duration : defLen(x) } : { type: 0, duration: x[edge]?.duration || 0.5 }; }); }}>
        <option value="0">None</option>${['Dissolve', 'Wipe', 'Iris', 'Slide'].map((cat) => html`<optgroup label=${cat}>${TRANSITIONS.filter((tt) => tt.cat === cat).map((tt) => html`<option value=${tt.type}>${tt.name}</option>`)}</optgroup>`)}</select></div>
    ${cur ? field(`${edge === 'transIn' ? 'In' : 'Out'} length`, Math.min(cur.duration || 0.5, lenMax), 0.04, lenMax, 's', (x, t, v) => { if (x[edge]?.type) x[edge] = { ...x[edge], duration: Math.max(0.04, v) }; }) : null}`; };
  const ai = st.animIn || 'none', ao = st.animOut || 'none';
  const setIn = (k) => setAll((x, t) => { const was = t.animIn; t.animIn = k; if (k === 'fade') x.transIn = { type: 2, duration: x.transIn?.type ? x.transIn.duration : Math.min(0.3, defLen(x)) }; else if (was === 'fade' && x.transIn?.type === 2) x.transIn = { type: 0, duration: 0.5 }; if (k === 'type' && t.typeSound === undefined) t.typeSound = true; });
  const setOut = (k) => setAll((x, t) => { t.animOut = k; if (k !== 'none' && x.transOut?.type && !shaped(x.transOut.type)) x.transOut = { type: 0, duration: 0.5 }; if (k === 'untype' && t.typeSound === undefined) t.typeSound = true; });
  const moves = ['slide', 'drop'].includes(ai) || ao === 'slideout'; const strong = ['pop', 'zoom', 'blur'].includes(ai) || ['popout', 'zoomout', 'blurout'].includes(ao);
  const typing = ai === 'type' || ao === 'untype';
  const caps = [...seq.videoTracks].flatMap((tr) => tr.clips.filter(isCaption));
  const copyCaps = () => { const src = { transIn: clone(c.transIn || { type: 0, duration: 0.5 }), transOut: clone(c.transOut || { type: 0, duration: 0.5 }), anim: Object.fromEntries(MOTION_KEYS.map((k) => [k, st[k]])) };
    edit((d, s) => { for (const tr of s.videoTracks) for (const x of tr.clips) if (isCaption(x)) { x.transIn = clone(src.transIn); x.transOut = clone(src.transOut); for (const k of MOTION_KEYS) { if (src.anim[k] === undefined) delete x.text[k]; else x.text[k] = src.anim[k]; } } });
    toast(`Same transitions and animations on all ${caps.length} captions.`, { kind: 'success' }); };
  return html`<div class="divider" /><div class="eyebrow">Text animation</div>
    <div class="faint" style="font-size:var(--fs-xs);margin:2px 0 4px">How the words move in and out.${clips.length > 1 ? ` Applies to all ${clips.length}.` : ''}</div>
    <div class="row" style="padding:4px 0"><span class="muted" style="width:34px;font-size:var(--fs-sm)">In</span><select class="select sm" style="flex:1" value=${ai} onChange=${(e) => setIn(e.target.value)} aria-label="Text animation in">${TEXT_IN.map(([k, l]) => html`<option value=${k}>${l}</option>`)}</select></div>
    ${IN_S[ai] ? field('In length', Math.min(Number(st.animInDur) || IN_S[ai], lenMax), 0.05, lenMax, 's', (x, t, v) => { t.animInDur = Math.max(0.05, v); }, { dflt: IN_S[ai] }) : null}
    <div class="row" style="padding:4px 0"><span class="muted" style="width:34px;font-size:var(--fs-sm)">Out</span><select class="select sm" style="flex:1" value=${ao} onChange=${(e) => setOut(e.target.value)} aria-label="Text animation out">${TEXT_OUT.map(([k, l]) => html`<option value=${k}>${l}</option>`)}</select></div>
    ${ao !== 'none' && ao !== 'untype' ? field('Out length', Math.min(Number(st.animOutDur) || OUT_S, lenMax), 0.05, lenMax, 's', (x, t, v) => { t.animOutDur = Math.max(0.05, v); }, { dflt: OUT_S }) : null}
    ${moves ? field('Move distance', st.animDist ?? 70, 0, 800, 'px', (x, t, v) => { t.animDist = Math.round(v); }, { step: 1, digits: 0, dflt: 70 }) : null}
    ${strong ? field('Strength', Math.round((Number(st.animAmt) || 1) * 100), 10, 300, '%', (x, t, v) => { t.animAmt = Math.max(0.1, v / 100); }, { step: 1, digits: 0, dflt: 100 }) : null}
    ${typing ? field('Typing speed', Number(st.typeSpeed) || 18, 4, 60, 'letters/s', (x, t, v) => { t.typeSpeed = Math.round(v); }, { step: 1, digits: 0, dflt: 18 }) : null}
    <div class="divider" /><div class="eyebrow">Transitions</div>
    <div class="faint" style="font-size:var(--fs-xs);margin:2px 0 4px">Wipes, slides and irises play inside the text's own box; fades and dips fade it. In and out always fit inside the ${clips.length > 1 ? 'shortest one' : 'clip'} (${minDur.toFixed(2)} s).</div>
    ${trRow('transIn')}${trRow('transOut')}
    ${caps.length > 1 && clips.some(isCaption) && clips.length < caps.length ? html`<${Button} size="sm" kind="soft" icon="layers" style="margin-top:8px" onClick=${copyCaps}>Use on every caption (${caps.length})</${Button}>` : null}`;
}

function EffectControls({ selected, sel = [], findClip, seq, edit, media, t, setT, onEditTitle }) {
  const texts = findClip ? sel.map((id) => findClip(seq, id)?.c).filter((x) => x && x.type === 3 && x.text) : [];
  if (texts.length > 1 && texts.length === sel.length) return html`<${MultiTextControls} texts=${texts} seq=${seq} edit=${edit} onEditTitle=${onEditTitle} />`;
  if (!selected) return html`<div style="background:var(--ed-panel);border-left:1px solid var(--line);padding:14px"><div class="eyebrow">Effect controls</div><p class="faint" style="font-size:var(--fs-sm);margin-top:10px">Select a clip on the timeline to adjust and animate position, scale, rotation, opacity, volume, speed, effects and transitions.</p>
    <div class="divider" /><div class="eyebrow">Shortcuts</div><div class="col" style="gap:4px;margin-top:8px;font-size:var(--fs-sm)" class="muted">${[['Space', 'Play / pause'], ['J K L', 'Shuttle'], ['S', 'Split selected'], ['Shift S / Ctrl B', 'Split all tracks'], ['Ctrl A', 'Select everything'], ['Drag on empty space', 'Box-select clips'], ['Q / W', 'Delete everything before / after the playhead'], ['Del', 'Delete'], ['Alt / Shift Del', 'Ripple delete (closes the gap)'], ['V / C / T', 'Select / razor / title'], ['Ctrl Z', 'Undo'], ['Ctrl C / X / V', 'Copy / cut / paste'], ['Ctrl V a YouTube link', 'Puts its audio on the timeline'], ['Ctrl D', 'Duplicate'], ['Ctrl R', 'Speed / duration'], ['F2', 'Rename clip'], ['Shift E', 'Enable / disable'], ['Right-click', 'All clip tools'], ['Drop on a clip', 'Pushes it down a layer'], ['Shift + drop', 'Pushes it up instead'], ['Ctrl + drop', 'Replaces it'], ['+ / −', 'Zoom timeline'], ['M', 'Add / remove a marker'], ['; and \'', 'Previous / next marker']].map(([k, d]) => html`<div class="row"><kbd>${k}</kbd><span class="faint">${d}</span></div>`)}</div></div>`;
  const c = selected.c;
  // Live-preview while dragging a slider (mutate in place); commit one undo step on release.
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); window.addEventListener('studio-redraw', f); return () => window.removeEventListener('studio-redraw', f); }, []);
  const setRaw = (fn) => { revertLive(); edit((d, s) => { for (const tr of [...s.videoTracks, ...s.audioTracks]) { const x = tr.clips.find((y) => y.id === c.id); if (x) fn(x, tr); } }); };
  const lt = Math.max(0, Math.min(c.duration, t - c.start)); const inClip = t >= c.start - 1e-6 && t <= c.start + c.duration + 1e-6;
  const jump = (kt) => { if (kt != null) setT(c.start + kt); };
  // a clip setting: live while sliding, saved on release
  const F = (key, props) => html`<${ParamField} p=${c[key]} lt=${lt} inClip=${inClip} onJump=${jump} onLive=${(v) => liveSet(c, key, v, c.id + key)} onCommit=${(v) => setRaw((x) => { x[key] = v; })} ...${props} />`;
  const scaleField = html`<${ParamField} label="Scale" p=${c.scaleX} d=${1} mult=${100} lt=${lt} inClip=${inClip} onJump=${jump} min=${1} max=${2000} smin=${1} smax=${400} step=${0.5} digits=${1} unit="%" dflt=${100}
    onLive=${(v) => { liveSet(c, 'scaleX', v, c.id + 'sx'); liveSet(c, 'scaleY', clone(v), c.id + 'sy'); }} onCommit=${(v) => setRaw((x) => { x.scaleX = v; x.scaleY = clone(v); })} />`;
  return html`<div style="background:var(--ed-panel);border-left:1px solid var(--line);overflow:auto;padding:12px 14px">
    <div class="row"><span class="eyebrow grow">Effect controls</span><span class="badge outline">${['Video', 'Audio', 'Image', 'Title', 'Nested', 'Effect layer'][c.type]}</span></div>
    <input class="input sm" style="font-weight:600;margin:6px 0 4px;width:100%" key=${c.id} value=${c.type === 3 && !c.renamed ? clipLabel(c) : c.name || media[c.mediaId]?.name || 'Clip'} title="Clip name: type a new one and press Enter (F2 also renames)" aria-label="Clip name"
      onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); }} onChange=${(e) => { const v = e.target.value.trim().slice(0, 80); if (v) setRaw((x) => { if (isHook(x)) x.isHook = true; x.name = v; x.renamed = true; }); }} />
    <div class="faint" style="font-size:var(--fs-xs);margin-bottom:8px">${inClip ? html`Playhead ${lt.toFixed(2)}s into this clip. Click <${Icon} name="clock" size=${11} /> to animate a setting, then move the playhead and change the value to add keyframes.` : 'Move the playhead over this clip to set keyframes.'}</div>
    ${c.type === 3 ? html`<div class="col" style="gap:8px;margin-bottom:10px">
      <${Button} size="sm" kind="lav" icon="type" onClick=${() => onEditTitle?.(c.id)}>Edit title, style & animation…</${Button}>
      <textarea class="textarea" rows="2" id="ec-text" value=${c.text?.text || ''} onInput=${(e) => liveSet(c.text, 'text', e.target.value, c.id + 'txt')} onBlur=${(e) => { const v = e.target.value; setRaw((x) => { x.text.text = v; x.name = v.slice(0, 40); }); }} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.blur(); } }} aria-label="Title text" title="Enter applies · Shift+Enter adds a line" />
      <select class="select sm" value=${c.text?.family || 'Montserrat'} style=${{ fontFamily: `'${c.text?.family || 'Montserrat'}'` }} onChange=${(e) => setRaw((x) => { x.text.family = e.target.value; x.text.bold = HEAVY.has(e.target.value); })} aria-label="Font">${fontOptions()}</select>
      <${ParamField} label="Text size" p=${c.text?.pixelSize || 96} animatable=${false} min=${8} max=${600} smin=${12} smax=${300} unit="px" onLive=${(v) => liveSet(c.text, 'pixelSize', Math.round(v.base), c.id + 'tsize')} onCommit=${(v) => setRaw((x) => { x.text.pixelSize = Math.round(v.base); })} />
      <${ParamField} label="Outline" p=${c.text?.outlineWidth || 0} animatable=${false} min=${0} max=${40} unit="px" onLive=${(v) => liveSet(c.text, 'outlineWidth', Math.round(v.base), c.id + 'tow')} onCommit=${(v) => setRaw((x) => { x.text.outlineWidth = Math.round(v.base); })} />
      ${c.text?.animIn === 'type' || c.text?.animOut === 'untype' ? html`<div class="eyebrow" style="margin-top:6px">Typing sound</div>
        <div class="row" style="gap:8px;font-size:var(--fs-sm)"><${Toggle} on=${c.text?.typeSound !== false} label="Typing sound" onChange=${(on) => { setRaw((x) => { x.text.typeSound = on; }); if (on) typeClick(false, c.text?.typeVol ?? 0.7); }} /><span>${c.text?.typeSound !== false ? 'On' : 'Off'}</span></div>
        ${c.text?.typeSound !== false ? html`<${ParamField} label="Typing volume" p=${Math.round((c.text?.typeVol ?? 0.7) * 100)} animatable=${false} min=${0} max=${200} smin=${0} smax=${150} unit="%" dflt=${70}
          onLive=${(v) => liveSet(c.text, 'typeVol', Math.max(0, v.base) / 100, c.id + 'tvol')} onCommit=${(v) => { setRaw((x) => { x.text.typeVol = Math.max(0, v.base) / 100; }); typeClick(false, Math.max(0, v.base) / 100); }} />` : null}` : null}</div>` : null}
    ${(c.type === 0 || c.type === 1) && media[c.mediaId]?.path ? html`<${Button} size="sm" kind="soft" icon="type" style="margin:0 0 10px" title="Captions of what's said in this clip (and any other selected clips); other captions stay" onClick=${() => window.dispatchEvent(new CustomEvent('studio-captions', { detail: sel.includes(c.id) ? sel : [c.id] }))}>Add captions for ${sel.length > 1 && sel.includes(c.id) ? `the ${sel.length} selected` : 'this clip'}</${Button}>` : null}
    ${c.type === FX_LAYER ? html`<div class="faint" style="font-size:var(--fs-xs);margin:2px 0 8px">Everything on the tracks below this layer gets its effects while it's on the timeline. Stretch it over the part you want, add effects from Effects on the left, and use Opacity for how strong the whole layer is.</div>
      ${F('opacity', { label: 'Opacity', d: 1, mult: 100, min: 0, max: 100, smin: 0, smax: 100, unit: '%', dflt: 100 })}
      ${!(c.effects || []).length ? html`<div class="empty" style="padding:14px 6px"><p style="font-size:var(--fs-sm)">No effects yet. Pick one in Effects on the left (VHS, blur, colour…) and it goes on this layer.</p></div>` : null}` : null}
    ${c.type !== 1 && c.type !== FX_LAYER ? html`<div class="eyebrow" style="margin-top:6px">Motion</div>
      ${F('posX', { label: 'Position X', min: -20000, max: 20000, smin: -seq.width, smax: seq.width, unit: 'px', dflt: 0 })}
      ${F('posY', { label: 'Position Y', min: -20000, max: 20000, smin: -seq.height, smax: seq.height, unit: 'px', dflt: 0 })}
      ${scaleField}
      ${F('rotation', { label: 'Rotation', min: -3600, max: 3600, smin: -180, smax: 180, step: 0.5, digits: 1, unit: '°', dflt: 0 })}
      ${F('opacity', { label: 'Opacity', d: 1, mult: 100, min: 0, max: 100, smin: 0, smax: 100, unit: '%', dflt: 100 })}` : null}
    ${c.type === 0 || c.type === 1 ? html`<div class="eyebrow" style="margin-top:10px">Time</div>
      <${ParamField} label="Speed" p=${(c.speed || 1)} mult=${100} animatable=${false} min=${10} max=${1000} smin=${10} smax=${400} unit="%" dflt=${100} onLive=${() => {}} onCommit=${(v) => setRaw((x) => { const old = x.speed || 1; x.speed = Math.max(0.1, v.base); x.duration = (x.duration * old) / x.speed; const k = old / x.speed; for (const [o, kk] of animParams(x)) if (o[kk]?.keys?.length) o[kk] = { ...o[kk], keys: o[kk].keys.map(([tt, v]) => [qt(tt * k), v]) }; })} />` : null}
    ${c.type === 1 ? html`<div class="eyebrow" style="margin-top:10px">Audio</div>${F('volume', { label: 'Volume', d: 1, mult: 100, min: 0, max: 400, smin: 0, smax: 200, unit: '%', dflt: 100 })}` : null}
    ${(c.effects || []).map((e, i) => { const def = EFFECTS.find((f) => f.id === e.effectId); return html`<div class="divider" /><div class="row"><${Toggle} on=${e.enabled !== false} label="Enable effect" onChange=${(on) => setRaw((x) => { x.effects[i].enabled = on; })} /><b class="grow" style="font-size:var(--fs-sm)">${def?.name || e.effectId}</b><${Button} size="sm" kind="ghost" icon="trash" title="Remove effect" onClick=${() => setRaw((x) => { x.effects.splice(i, 1); })} /></div>
      ${(def?.params || []).map(([k, label, mn, mx, dflt, stp]) => html`<${ParamField} label=${label} p=${e.params?.[k]} d=${dflt} lt=${lt} inClip=${inClip} onJump=${jump} min=${mn} max=${mx} step=${stp || (mx - mn > 50 ? 1 : 0.05)} digits=${stp && stp < 1 ? 2 : 0} dflt=${dflt}
        onLive=${(v) => liveSet(e.params, k, v, c.id + 'fx' + i + k)} onCommit=${(v) => setRaw((x) => { x.effects[i].params[k] = v; })} />`)}`; })}
    ${c.type === 3 ? html`<${TextMotion} clips=${[c]} edit=${edit} seq=${seq} />` : c.type === FX_LAYER ? null : html`<div class="divider" /><div class="eyebrow">Transitions</div>
    ${(() => { const pr = cutPairs(seq); const pin = pr.inOf.get(c.id), tl = pr.tailOf.get(c.id); return pin || tl ? html`<div class="faint" style="font-size:var(--fs-xs);margin:2px 0 4px">${pin ? 'This clip starts at a cut: its In plays over the clip before, which carries on underneath. ' : ''}${tl ? 'The next clip\'s transition plays over the end of this one (this one carries on under it), so its Out isn\'t used.' : ''}</div>` : null; })()}
    ${['transIn', 'transOut'].map((edge) => html`<div class="row" style="padding:4px 0"><span class="muted" style="width:34px;font-size:var(--fs-sm)">${edge === 'transIn' ? 'In' : 'Out'}</span>
      <select class="select sm" style="flex:1" value=${c[edge]?.type || 0} onChange=${(e) => setRaw((x) => { const ty = Number(e.target.value); x[edge] = { type: ty, duration: x[edge]?.type ? x[edge].duration : ty ? Math.round(Math.min(0.5, Math.max(0.1, x.duration / 3)) * 100) / 100 : x[edge]?.duration || 0.5 }; })} aria-label=${edge}><option value="0">None</option>${['Dissolve', 'Wipe', 'Iris', 'Slide'].map((cat) => html`<optgroup label=${cat}>${TRANSITIONS.filter((tt) => tt.cat === cat).map((tt) => html`<option value=${tt.type}>${tt.name}</option>`)}</optgroup>`)}</select>
      <input class="input sm tnum" style="width:62px" inputmode="decimal" value=${c[edge]?.duration || 0.5} onChange=${(e) => { const v = Number(e.target.value); if (v > 0) setRaw((x) => { x[edge] = { ...(x[edge] || { type: 0 }), duration: Math.max(0.04, v) }; }); }} aria-label="Duration" /><span class="faint" style="font-size:var(--fs-xs)">s</span></div>`)}`}
  </div>`;
}

// ------------------------------------------------------------ timeline
function Timeline({ snapBack, onSnapBack, seq, media, t, setT, sel, setSel, tool, snap, zoom, setZoom, duration, edit, findClip, linked, onAdd, onDropFiles, onBroll, onClipMenu, onEditTitle }) {
  const scroller = useRef(null);
  const [drag, setDrag] = useState(null);
  // Box select: drag on empty timeline space to select every clip the box touches (Shift/Ctrl adds to the selection).
  const [box, setBox] = useState(null);
  const startBox = (e) => {
    if (e.button !== 0) return;
    const b0 = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, add: e.shiftKey || e.ctrlKey || e.metaKey, base: sel };
    setBox(b0);
    const move = (ev) => setBox((b) => b && { ...b, x1: ev.clientX, y1: ev.clientY });
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setBox(null);
      const x0 = Math.min(b0.x0, ev.clientX), x1 = Math.max(b0.x0, ev.clientX), y0 = Math.min(b0.y0, ev.clientY), y1 = Math.max(b0.y0, ev.clientY);
      if (x1 - x0 < 4 && y1 - y0 < 4) { if (!b0.add) setSel([]); return; }
      const hit = [...(scroller.current?.querySelectorAll('[data-clip]') || [])].filter((el) => { const r = el.getBoundingClientRect(); return r.right > x0 && r.left < x1 && r.bottom > y0 && r.top < y1; }).map((el) => el.dataset.clip);
      setSel(b0.add ? [...new Set([...b0.base, ...hit])] : hit); if (hit.length) sfx('tap');
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  // Pinch / Ctrl+wheel zooms around the mouse; the plain wheel scrolls along the timeline.
  const zoomRef = useRef(zoom); zoomRef.current = zoom; const anchor = useRef(null);
  const TH = (type) => TRACK_H[type === 1 ? 1 : 0];
  const zoomAround = (factor, cx) => {
    const el = scroller.current; if (!el) return; const mx = Math.max(0, cx - el.getBoundingClientRect().left - HEAD_W);
    const nz = Math.max(4, Math.min(600, zoomRef.current * factor)); if (nz === zoomRef.current) return;
    anchor.current = { at: (mx + el.scrollLeft) / zoomRef.current, mx }; zoomRef.current = nz; setZoom(nz);
  };
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const onWheel = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) { e.preventDefault(); zoomAround(wheelFactor(e), e.clientX); return; }
      if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollHeight <= el.clientHeight + 2) { e.preventDefault(); el.scrollLeft += e.deltaY; }
    };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  }, []);
  usePinch(scroller, (f, x) => zoomAround(f, x));
  useEffect(() => { const a = anchor.current; if (a && scroller.current) { scroller.current.scrollLeft = Math.max(0, a.at * zoom - a.mx); anchor.current = null; } }, [zoom]);
  const [redrawN, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); window.addEventListener('studio-redraw', f); return () => window.removeEventListener('studio-redraw', f); }, []);
  // While playing, the playhead and timecode move straight on the page (no re-draw of every clip), and the view
  // scrolls along a page at a time when the playhead reaches its right edge.
  const phEl = useRef(null); const tcEl = useRef(null);
  // The view's width and scroll position are kept from events (reading them each frame made the browser lay out the
  // whole timeline every frame).
  const vw = useRef({ w: 0, sl: 0 });
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const ro = new ResizeObserver(() => { vw.current.w = el.clientWidth; }); ro.observe(el);
    const on = () => { vw.current.sl = el.scrollLeft; }; el.addEventListener('scroll', on, { passive: true });
    vw.current = { w: el.clientWidth, sl: el.scrollLeft };
    return () => { ro.disconnect(); el.removeEventListener('scroll', on); };
  }, []);
  useEffect(() => onPlayhead((x) => {
    const el = scroller.current; const px = x * zoomRef.current; const { w, sl } = vw.current;
    const turn = el && PB.playing && w && (px > sl + w - HEAD_W - 24 || px < sl);
    if (phEl.current) phEl.current.style.left = HEAD_W + px + 'px';
    const s = tc(x, seq.fps || 30); if (tcEl.current && tcEl.current.textContent !== s) tcEl.current.textContent = s;
    if (turn) { el.scrollLeft = Math.max(0, px - 40); vw.current.sl = Math.max(0, px - 40); }
  }), [seq.fps]);
  const lanes = [...seq.videoTracks.map((tr, i) => ({ tr, type: 0, i })).reverse(), ...seq.audioTracks.map((tr, i) => ({ tr, type: 1, i }))];
  const width = Math.max(800, (duration + 30) * zoom);
  const xOf = (s) => s * zoom; const sOf = (x) => Math.max(0, x / zoom);
  const fps = seq.fps || 30;
  // Snap to clip edges, the playhead, and the keyframes of selected clips.
  const snapPoints = () => [t, 0, ...(seq.markers || []).map((m) => m.t), ...[...seq.videoTracks, ...seq.audioTracks].flatMap((tr) => tr.clips.flatMap((c) => [c.start, c.start + c.duration, ...(sel.includes(c.id) ? keyTimesOf(c).map((k) => c.start + k) : [])]))];
  const doSnap = (s, alt, exclude = new Set()) => {
    if (!snap || alt) return Math.round(s * fps) / fps;
    let best = s, bd = 8 / zoom;
    for (const p of snapPoints()) { if (exclude.has(p)) continue; const d = Math.abs(p - s); if (d < bd) { bd = d; best = p; } }
    return Math.round(best * fps) / fps;
  };

  // ruler ticks
  const step = zoom > 120 ? 1 : zoom > 40 ? 2 : zoom > 15 ? 5 : zoom > 6 ? 15 : 30;
  const ticks = []; for (let s = 0; s <= duration + 30; s += step) ticks.push(s);

  const onRuler = (e) => {
    // the playhead snaps to clip edges and the selected clip's keyframes (hold Alt to scrub freely)
    // Scrubbing moves the playhead at most once per screen frame (every mouse move re-drew the whole editor).
    const r = scroller.current.getBoundingClientRect(); const skip = new Set([t]); let pend = null, fr = 0;
    const apply = () => { fr = 0; if (pend) setT(doSnap(sOf(pend.x - r.left + scroller.current.scrollLeft - HEAD_W), pend.alt, skip)); };
    const move = (ev) => { pend = { x: ev.clientX, alt: ev.altKey }; if (!fr) fr = requestAnimationFrame(apply); };
    move(e); const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (fr) { cancelAnimationFrame(fr); apply(); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  // A press just outside a clip's edge (on the selection ring, or a few px past it) grabs that edge, so text boxes can be
  // stretched without hitting a thin strip exactly: grabbing the box itself used to move it (and snap) instead.
  const nearEdge = (e, lane) => {
    if (lane.tr.locked || tool === 'razor') return false;
    const r = scroller.current.getBoundingClientRect(); const s = sOf(e.clientX - r.left + scroller.current.scrollLeft - HEAD_W);
    let best = null, bd = 9;
    for (const c of lane.tr.clips) {
      const dl = (c.start - s) * zoom, dr = (s - c.start - c.duration) * zoom;
      if (dl >= 0 && dl < bd) { bd = dl; best = [c, 'trimL']; }
      if (dr >= 0 && dr < bd) { bd = dr; best = [c, 'trimR']; }
    }
    if (!best) return false;
    onClipDown(e, best[0], lane, best[1]); return true;
  };
  const onClipDown = (e, c, lane, forced) => {
    e.stopPropagation();
    if (lane.tr.locked) return;
    const r = e.currentTarget.getBoundingClientRect();
    const scrollerRect = scroller.current.getBoundingClientRect();
    const pointerS = sOf(e.clientX - scrollerRect.left + scroller.current.scrollLeft - HEAD_W);
    if (tool === 'razor') { setT(Math.round(pointerS * fps) / fps); setSel([c.id]); setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' })), 0); return; }
    // Edge zones are up to 10 px but never more than a third of the clip each. On a narrow clip (a short caption) the
    // two edges overlapped and the left one always won, so pulling its right end dragged the start instead: there the
    // direction you pull decides (right = longer at the end, left = longer at the start, up/down = move it).
    const zone = Math.min(12, r.width / 3);
    const narrow = r.width < 26;
    const edgeL = e.clientX - r.left < zone, edgeR = r.right - e.clientX < zone;
    const mode = forced || (narrow ? 'auto' : edgeL ? 'trimL' : edgeR ? 'trimR' : 'move');
    const additive = e.shiftKey || e.ctrlKey;
    // A click picks that one clip (captions too; "Select all captions" picks them all). Shift/Ctrl-click adds to the
    // selection; clicking a clip that's already selected keeps the selection, so a group drags together.
    const ids = additive ? [...new Set([...sel, c.id])] : sel.includes(c.id) ? sel : [c.id];
    setSel(ids); sfx('tap');
    const moveGroup = [...new Set(ids.flatMap((id) => { const f = findClip(seq, id); return f ? linked(seq, f.c).map((x) => x.id) : []; }))];
    const trimGroup = [c.id, ...linked(seq, c).filter((x) => x.id !== c.id).map((x) => x.id)];
    const group = mode === 'move' ? moveGroup : mode === 'auto' ? [...new Set([...moveGroup, ...trimGroup])] : trimGroup;
    const orig = Object.fromEntries(group.map((id) => [id, clone(findClip(seq, id).c)]));
    setDrag({ mode, startX: e.clientX, startY: e.clientY, clipId: c.id, lane, group, orig, moveGroup, trimGroup, dt: 0, dTrack: 0, moved: false });
  };
  useEffect(() => {
    if (!drag) return;
    const move = (e) => {
      // Button already up (a quick click can release before this listener exists): end the drag instead of dragging a loose clip.
      if (!(e.buttons & 1)) { setDrag(null); return; }
      const ds = (e.clientX - drag.startX) / zoom; if (!drag.moved && Math.abs(e.clientX - drag.startX) < 3 && Math.abs(e.clientY - drag.startY) < 4) return;
      if (drag.mode === 'auto') { // a narrow clip: the first pull decides (see onClipDown)
        const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
        const m = Math.abs(dy) > Math.abs(dx) * 1.5 ? 'move' : dx > 0 ? 'trimR' : 'trimL';
        setDrag({ ...drag, mode: m, group: m === 'move' ? drag.moveGroup : drag.trimGroup }); return;
      }
      const o = drag.orig[drag.clipId]; let dt = ds;
      // Trims snap while dragging (what you see is where it lands), never to the clip's own old edges: a short pull used to
      // snap straight back to where it started on release, so text boxes couldn't be stretched without zooming way in.
      const own = new Set([o.start, o.start + o.duration]);
      if (drag.mode === 'trimL') dt = doSnap(o.start + ds, e.altKey, own) - o.start;
      if (drag.mode === 'trimR') dt = doSnap(o.start + o.duration + ds, e.altKey, own) - o.start - o.duration;
      if (drag.mode === 'move') { const ns = doSnap(o.start + ds, e.altKey, new Set([o.start, o.start + o.duration])); const ne = doSnap(o.start + o.duration + ds, e.altKey, new Set([o.start, o.start + o.duration])); dt = Math.abs(ns - (o.start + ds)) <= Math.abs(ne - (o.start + o.duration + ds)) ? ns - o.start : ne - o.start - o.duration; dt = Math.max(-Math.min(...Object.values(drag.orig).map((x) => x.start)), dt); }
      const dTrack = drag.mode === 'move' ? Math.round((e.clientY - drag.startY) / TH(drag.lane.type)) : 0;
      setDrag({ ...drag, dt, dTrack, moved: true, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    };
    const up = (ev) => {
      const d = drag; setDrag(null);
      if (!d.moved || d.mode === 'auto') return;
      const replace = !!(ev?.ctrlKey || ev?.metaKey) && d.mode === 'move'; const dir = ev?.shiftKey ? 'up' : 'down';
      let pushed = 0; const keep = new Set(d.group);
      edit((dd, s) => {
        for (const id of d.group) {
          const f = findClip(s, id); if (!f) continue; const o = d.orig[id]; const c = f.c;
          if (d.mode === 'move') {
            c.start = Math.max(0, Math.round((o.start + d.dt) * fps) / fps);
            const list = c.type === 1 ? s.audioTracks : s.videoTracks; let ti = list.indexOf(f.tr);
            if (id === d.clipId || sel.includes(id)) { const dir = c.type === 1 ? d.dTrack : -d.dTrack; ti = Math.max(0, Math.min(list.length - 1, ti + dir)); }
            f.tr.clips = f.tr.clips.filter((x) => x.id !== id);
            // Captions slide freely along their own track (they may overlap; nothing gets pushed to another layer).
            if (isCaption(c) && !replace && list[ti] === f.tr) { f.tr.clips.push(c); f.tr.clips.sort((a, b) => a.start - b.start); continue; }
            pushed += place(s, c.type === 1 ? 'a' : 'v', ti, c, { replace, keep, dir });
          } else if (d.mode === 'trimL') {
            // Titles, captions, effect layers and pictures have no footage before them, so their start can move back freely.
            const mm = media[o.mediaId]; const free = o.type === 3 || o.type === 5 || o.type === 2 || !mm || mm.kind >= 2;
            const maxIn = free ? Math.max(0, o.start) : (o.in || 0) / (o.speed || 1);
            const ns = Math.round(Math.min(o.start + o.duration - 1 / fps, Math.max(o.start - maxIn, o.start + d.dt)) * fps) / fps;
            const delta = ns - o.start; c.start = ns; c.duration = o.duration - delta; c.in = free ? (o.in || 0) : Math.max(0, (o.in || 0) + delta * (o.speed || 1)); shiftKeys(c, -delta);
            // A caption's word times count from its own start: keep each word on the same moment of the video.
            if (c.type === 3 && Array.isArray(c.text?.words)) c.text = { ...c.text, words: c.text.words.map((w) => ({ ...w, s: Math.max(0, w.s - delta), e: Math.max(0, w.e - delta) })) };
          } else {
            const m = media[o.mediaId]; const maxDur = m && m.kind < 2 ? ((m.duration - (o.in || 0)) / (o.speed || 1)) : 3600;
            const ne = Math.round((o.start + Math.max(1 / fps, Math.min(maxDur, o.duration + d.dt))) * fps) / fps;
            c.duration = Math.max(1 / fps, Math.min(maxDur, ne - o.start));
          }
        }
      });
      sfx('press');
      if (pushed) toast(`${pushed} clip${pushed > 1 ? 's' : ''} moved ${dir} a layer. Hold Shift to push up, Ctrl to replace.`, { kind: 'info', ms: 3200 });
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [drag]);

  const view = (c) => {
    if (!drag || !drag.moved || !drag.group.includes(c.id)) return { start: c.start, duration: c.duration, dy: 0 };
    const o = drag.orig[c.id];
    if (drag.mode === 'move') return { start: Math.max(0, o.start + drag.dt), duration: o.duration, dy: c.id === drag.clipId || sel.includes(c.id) ? drag.dTrack * TH(c.type) : 0 };
    if (drag.mode === 'trimL') {
      const mm = media[o.mediaId]; const free = o.type === 3 || o.type === 5 || o.type === 2 || !mm || mm.kind >= 2;
      const ns = Math.min(o.start + o.duration - 0.05, Math.max(o.start - (free ? o.start : (o.in || 0) / (o.speed || 1)), o.start + drag.dt)); return { start: ns, duration: o.duration - (ns - o.start), dy: 0 }; }
    return { start: o.start, duration: Math.max(0.05, o.duration + drag.dt), dy: 0 };
  };

  // While dragging a clip over others, say what will happen on release.
  const dragHint = (() => {
    if (!drag || !drag.moved || drag.mode !== 'move') return '';
    const o = drag.orig[drag.clipId]; const f = findClip(seq, drag.clipId); if (!f || !o) return '';
    const list = o.type === 1 ? seq.audioTracks : seq.videoTracks;
    const ti = Math.max(0, Math.min(list.length - 1, list.indexOf(f.tr) + (o.type === 1 ? drag.dTrack : -drag.dTrack)));
    const st = o.start + drag.dt, en = st + o.duration;
    const n = list[ti].clips.filter((x) => !drag.group.includes(x.id) && x.start < en - 1e-6 && x.start + x.duration > st + 1e-6).length;
    if (!n || (isCaption(o) && !drag.ctrl && list[ti] === f.tr)) return '';
    return drag.ctrl ? `Release to replace ${n} clip${n > 1 ? 's' : ''} (Ctrl)` : `Release to push ${n} clip${n > 1 ? 's' : ''} ${drag.shift ? 'up' : 'down'} a layer · Shift = up · Ctrl = replace`;
  })();
  const toggleTrack = (lane, key) => edit((d, s) => { (lane.type === 1 ? s.audioTracks : s.videoTracks)[lane.i][key] = !(lane.type === 1 ? s.audioTracks : s.videoTracks)[lane.i][key]; });
  const addTrack = (type) => edit((d, s) => { const list = type === 1 ? s.audioTracks : s.videoTracks; list.push({ type, name: `${type === 1 ? 'A' : 'V'}${list.length + 1}`, muted: false, locked: false, volume: { base: 1 }, clips: [] }); });
  const onDropMedia = (e, lane) => {
    const r = scroller.current.getBoundingClientRect(); const at = doSnap(sOf(e.clientX - r.left + scroller.current.scrollLeft - HEAD_W), e.altKey);
    if (e.dataTransfer.files?.length) { e.preventDefault(); if (lane.tr.locked) return toast('That track is locked', { kind: 'warn' }); onDropFiles(e.dataTransfer.files, lane, at, e.ctrlKey || e.metaKey, e.shiftKey ? 'up' : 'down'); return; }
    const br = e.dataTransfer.getData('text/x-broll');
    if (br) { e.preventDefault(); if (lane.type === 1) return toast('B-roll goes on a video track', { kind: 'warn' }); if (lane.tr.locked) return toast('That track is locked', { kind: 'warn' }); try { onBroll(JSON.parse(br), lane.i, at); } catch { /* bad drag */ } return; }
    const mid = e.dataTransfer.getData('text/x-media'); if (!mid || !media[mid]) return; e.preventDefault();
    onAdd(media[mid], lane.type === 0 ? lane.i : 0, at, lane.type === 1 ? lane.i : 0, e.ctrlKey || e.metaKey, e.shiftKey ? 'up' : 'down');
  };

  const cb = useRef(null); cb.current = { toggleTrack, onDropMedia, startBox, onClipMenu, onEditTitle, onClipDown, nearEdge };
  const lanesV = useMemo(() => html`<${TimelineLanes} lanes=${lanes} media=${media} sel=${sel} tool=${tool} zoom=${zoom} drag=${drag} view=${view} cb=${cb} pairs=${cutPairs(seq)} />`, [seq, media, sel, tool, zoom, drag, redrawN]);
  return html`<div style="flex:1;display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--ed-panel);border-top:1px solid var(--line)">
    <div class="row" style="padding:6px 12px;border-bottom:1px solid var(--line);gap:10px">
      <span class="eyebrow">Timeline</span><span ref=${tcEl} class="mono tnum" style="color:var(--teal-ink)">${tc(t, fps)}</span><span class="faint" style="font-size:var(--fs-xs)">${sel.length ? `${sel.length} selected` : ''}</span>${dragHint ? html`<span class="badge ${drag?.ctrl ? 'coral' : drag?.shift ? 'lav' : 'sky'}">${dragHint}</span>` : null}
      <div class="spacer" /><${Button} kind="ghost" size="sm" icon="plus" onClick=${() => addTrack(0)}>Video track</${Button}><${Button} kind="ghost" size="sm" icon="plus" onClick=${() => addTrack(1)}>Audio track</${Button}>
      <${Icon} name="zoomOut" size=${15} style="color:var(--ink-3)" /><input type="range" class="range" style="width:140px" min="4" max="600" value=${zoom} onInput=${(e) => setZoom(Number(e.target.value))} aria-label="Timeline zoom" title="Or pinch / Ctrl + scroll on the timeline" /><${Icon} name="zoomIn" size=${15} style="color:var(--ink-3)" />
    </div>
    <div ref=${scroller} style="flex:1;overflow:auto;position:relative;touch-action:pan-x pan-y" onPointerDown=${(e) => { if (e.target === e.currentTarget) startBox(e); }}>
      ${box ? html`<div style=${{ position: 'fixed', left: Math.min(box.x0, box.x1) + 'px', top: Math.min(box.y0, box.y1) + 'px', width: Math.abs(box.x1 - box.x0) + 'px', height: Math.abs(box.y1 - box.y0) + 'px', border: '1px dashed var(--teal-ink)', background: 'rgba(102,189,180,0.12)', zIndex: 50, pointerEvents: 'none' }} />` : null}
      <div style=${{ width: width + HEAD_W + 'px', position: 'relative', minHeight: '100%' }} onPointerDown=${(e) => { if (e.target === e.currentTarget) startBox(e); }}>
        <div style=${{ position: 'sticky', top: 0, zIndex: 3, display: 'flex', height: '24px', background: 'var(--ed-panel)', borderBottom: '1px solid var(--line)' }}>
          <div style=${{ width: HEAD_W + 'px', flex: 'none', position: 'sticky', left: 0, background: 'var(--ed-panel)', zIndex: 4, borderRight: '1px solid var(--line)', display: 'flex', alignItems: 'center', padding: '0 4px' }}>${onSnapBack ? html`<button type="button" class=${'chip' + (snapBack ? ' on' : '')} style="height:18px;padding:0 7px;font-size:10px;gap:4px" title=${SNAP_BACK_TIP(snapBack)} onClick=${onSnapBack}><${Icon} name="layers" size=${11} />Snap back</button>` : null}</div>
          <div style="position:relative;flex:1;cursor:text" onPointerDown=${onRuler}>${(seq.markers || []).map((m) => html`<div class="tl-marker" style=${{ left: xOf(m.t) - 5 + 'px' }} title="Marker (M adds or removes at the playhead, ; and ' jump between them). Right-click to remove." onPointerDown=${(e) => { e.stopPropagation(); setT(m.t); }} onContextMenu=${(e) => { e.preventDefault(); edit((d, s) => { s.markers = (s.markers || []).filter((x) => Math.abs(x.t - m.t) > 1e-6); }); }} />`)}${ticks.map((s) => html`<div style=${{ position: 'absolute', left: xOf(s) + 'px', top: 0, bottom: 0, borderLeft: '1px solid var(--line-strong)', paddingLeft: '4px', fontSize: '10px', color: 'var(--ink-3)', lineHeight: '22px' }} class="tnum">${dur(s)}</div>`)}</div>
        </div>
        ${lanesV}
        <div ref=${phEl} style=${{ position: 'absolute', top: 0, bottom: 0, left: HEAD_W + xOf(t) + 'px', width: '2px', background: 'var(--playhead)', zIndex: 6, pointerEvents: 'none' }}><div style="position:absolute;top:0;left:-5px;width:12px;height:12px;border-radius:3px;background:var(--playhead)" /></div>
      </div>
    </div></div>`;
}

/**
 * The timeline's tracks and clips. Drawn only when the clips, selection, zoom, tool or a drag change: moving the
 * playhead (playing, scrubbing, stepping frames) no longer re-draws hundreds of clips. Handlers come through `cb`, so
 * they always see the newest state.
 */
function TimelineLanes({ lanes, media, sel, tool, zoom, drag, view, cb, pairs }) {
  const xOf = (s) => s * zoom; const TH = (type) => TRACK_H[type === 1 ? 1 : 0];
  return html`${lanes.map((lane) => html`<div style=${{ display: 'flex', height: TH(lane.type) + 'px', borderBottom: '1px solid var(--line)' }}>
          <div style=${{ width: HEAD_W + 'px', flex: 'none', position: 'sticky', left: 0, zIndex: 2, background: lane.type === 1 ? 'var(--ed-track-alt)' : 'var(--ed-track)', borderRight: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: '2px', padding: '0 6px' }}>
            <b class="ellipsis" style="font-size:var(--fs-sm);flex:1">${lane.tr.name}</b>
            <button class="btn ghost sm icon" title=${lane.type === 1 ? (lane.tr.muted ? 'Unmute' : 'Mute') : lane.tr.muted ? 'Show track' : 'Hide track'} onClick=${() => { sfx('toggle'); cb.current.toggleTrack(lane, 'muted'); }}><${Icon} name=${lane.type === 1 ? (lane.tr.muted ? 'mute' : 'volume') : lane.tr.muted ? 'eyeOff' : 'eye'} size=${14} /></button>
            <button class="btn ghost sm icon" title=${lane.tr.locked ? 'Unlock' : 'Lock'} onClick=${() => { sfx('toggle'); cb.current.toggleTrack(lane, 'locked'); }}><${Icon} name=${lane.tr.locked ? 'lock' : 'unlock'} size=${14} /></button>
          </div>
          <div style=${{ position: 'relative', flex: 1, background: lane.tr.locked ? 'repeating-linear-gradient(135deg, transparent 0 6px, var(--surface-3) 6px 7px)' : 'transparent', opacity: lane.tr.muted ? 0.5 : 1 }} onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => cb.current.onDropMedia(e, lane)} onPointerDown=${(e) => { if (e.button === 0 && cb.current.nearEdge(e, lane)) return; cb.current.startBox(e); }}>
            ${lane.tr.clips.map((c) => { const v = view(c); const isSel = sel.includes(c.id); const colors = c.type === 1 ? ['--clip-a', '--clip-a-line'] : c.type === 3 ? ['--clip-t', '--clip-t-line'] : c.type === FX_LAYER ? ['--clip-fx', '--clip-fx-line'] : ['--clip-v', '--clip-v-line'];
              return html`<div key=${c.id} data-clip=${c.id} title=${clipLabel(c)} onContextMenu=${(e) => cb.current.onClipMenu(e, c)} onDblClick=${() => { if (c.type === 3) cb.current.onEditTitle(c.id); }} onPointerDown=${(e) => { if (e.button === 2) return; cb.current.onClipDown(e, c, lane); }} style=${{ position: 'absolute', left: xOf(v.start) + 'px', width: Math.max(8, xOf(v.duration) - 1) + 'px', top: 3 + v.dy + 'px', bottom: 3 - v.dy + 'px', borderRadius: '6px', background: `var(${colors[0]})`, border: `1.5px solid ${isSel ? 'var(--ink)' : `var(${colors[1]})`}`, cursor: tool === 'razor' ? 'crosshair' : xOf(v.duration) < 26 ? 'ew-resize' : 'grab', overflow: 'hidden', zIndex: drag?.group?.includes(c.id) ? 5 : 1, boxShadow: isSel ? '0 0 0 2px var(--focus)' : 'none', opacity: c.enabled === false ? 0.45 : 1 }}>
                ${c.type === 0 && media[c.mediaId] && xOf(v.duration) > 50 ? html`<div style=${{ position: 'absolute', inset: 0, backgroundImage: `url(${api.url(`/api/media/thumb?path=${encodeURIComponent(media[c.mediaId].path)}&t=${Math.round(c.in || 0) + 1}`)})`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x', opacity: 0.45 }} />` : null}
                <div class="ellipsis" style="position:relative;font-size:11px;font-weight:600;padding:3px 7px;color:var(--ink)">${clipLabel(c)}${c.effects?.length ? ' ·fx' : ''}${(c.speed || 1) !== 1 ? ` · ${Math.round((c.speed || 1) * 100)}%` : ''}</div>
                ${keyTimesOf(c).map((kt) => html`<span title=${`Keyframe at ${kt.toFixed(2)}s`} style=${{ position: 'absolute', left: Math.max(0, xOf(kt) - 4) + 'px', bottom: '3px', width: '7px', height: '7px', background: 'var(--gold)', border: '1px solid var(--gold-ink)', transform: 'rotate(45deg)', pointerEvents: 'none' }} />`)}
                ${(() => { const pin = pairs?.inOf.get(c.id); const t = pin || (c.transIn?.type ? c.transIn : null); return t ? html`<div title=${pin ? 'Transition from the clip before (it carries on underneath)' : 'Transition in'} style=${{ position: 'absolute', left: 0, top: 0, bottom: 0, width: xOf(Math.min(t.duration || 1, v.duration)) + 'px', background: pin ? 'linear-gradient(90deg, rgba(0,0,0,0.32), rgba(0,0,0,0.08))' : 'linear-gradient(90deg, rgba(0,0,0,0.25), transparent)', borderLeft: pin ? '2px solid rgba(255,255,255,0.7)' : 'none' }} />` : null; })()}
                ${c.transOut?.type && !pairs?.tailOf.has(c.id) ? html`<div title="Transition out" style=${{ position: 'absolute', right: 0, top: 0, bottom: 0, width: xOf(Math.min(c.transOut.duration || 1, v.duration)) + 'px', background: 'linear-gradient(270deg, rgba(0,0,0,0.25), transparent)' }} />` : null}
                ${tool !== 'razor' && xOf(v.duration) >= 26 ? ['left', 'right'].map((side) => html`<div class="tl-grip" style=${{ position: 'absolute', [side]: 0, top: 0, bottom: 0, width: Math.min(12, xOf(v.duration) / 3) + 'px', cursor: 'ew-resize' }} />`) : null}
              </div>`; })}
          </div></div>`)}`;
}
