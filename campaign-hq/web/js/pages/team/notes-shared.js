// Shared pieces for Notes and Stickies: the safe body renderer, the autosaving editor, and Pop out.
//
// A note's body is plain text. On screen: lines starting "- [ ]" / "- [x]" are boxes you can tick, "- " lines are
// bullets, **two stars** make bold, and http/https (or www.) addresses become links that open in a new tab with no
// access back to Campaign HQ. Nothing in a note is ever treated as HTML (htm escapes every piece of text).

import { html, render, useState, useEffect, useRef, useCallback } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import { relTime } from '/js/lib/format.js';
import { Button, IconButton, Icon, toast, cx } from '/js/ui/index.js';

export const NOTE_LIVE = ['team.note.changed'];

// ------------------------------------------------------------------------------------------------ the body

const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

function links(text, key) {
  const out = [];
  let i = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const shown = m[0].replace(/[.,!?;:)\]]+$/, '');
    if (!shown) continue;
    out.push(text.slice(i, m.index));
    const href = /^www\./i.test(shown) ? `https://${shown}` : shown;
    // Only web addresses: anything else stays text.
    if (/^https?:\/\//i.test(href)) {
      out.push(html`<a key=${`${key}-${m.index}`} href=${href} target="_blank" rel="noopener noreferrer nofollow" class="note-link"
        onClick=${(e) => e.stopPropagation()}>${shown}</a>`);
    } else out.push(shown);
    i = m.index + shown.length;
  }
  out.push(text.slice(i));
  return out;
}

/** One line's text: **bold** and links. */
export function inline(text, key = 'l') {
  const out = [];
  const parts = String(text).split(/(\*\*[^*\n]+\*\*)/g);
  parts.forEach((p, n) => {
    if (/^\*\*[^*\n]+\*\*$/.test(p)) out.push(html`<strong key=${`${key}b${n}`}>${links(p.slice(2, -2), `${key}b${n}`)}</strong>`);
    else if (p) out.push(...links(p, `${key}t${n}`));
  });
  return out;
}

const BOX_RE = /^(\s*)[-*] \[( |x|X)\] ?(.*)$/;
const BULLET_RE = /^(\s*)[-*] (.*)$/;

/** Counts the ticked and open boxes in a body. */
export function checklistCount(body) {
  let done = 0; let all = 0;
  for (const line of String(body || '').split('\n')) {
    const m = line.match(BOX_RE);
    if (m) { all++; if (m[2] !== ' ') done++; }
  }
  return { done, all };
}

/** The body with the box on line `i` ticked or unticked. */
export function toggleLine(body, i) {
  const lines = String(body || '').split('\n');
  const m = lines[i] && lines[i].match(BOX_RE);
  if (!m) return body;
  lines[i] = `${m[1]}- [${m[2] === ' ' ? 'x' : ' '}] ${m[3]}`;
  return lines.join('\n');
}

/** The body drawn safely. `onToggle(lineIndex)` makes boxes tickable (left out: read-only boxes). */
export function NoteBody({ text, onToggle, clamp, class: klass }) {
  const lines = String(text || '').split('\n');
  if (!String(text || '').trim()) return html`<p class=${cx('note-body note-body--empty', klass)}>Nothing written yet.</p>`;
  const shown = clamp ? lines.slice(0, clamp) : lines;
  return html`<div class=${cx('note-body', klass)}>
    ${shown.map((line, i) => {
      const box = line.match(BOX_RE);
      if (box) {
        const done = box[2] !== ' ';
        return html`<div key=${i} class=${cx('note-line note-line--box', done && 'is-done')} style=${box[1] ? { paddingLeft: `${Math.min(box[1].length, 8) * 6}px` } : null}>
          <button type="button" role="checkbox" aria-checked=${done} class=${cx('note-box', done && 'is-done')} disabled=${!onToggle}
            aria-label=${`${done ? 'Untick' : 'Tick'}: ${box[3] || 'item'}`} onClick=${(e) => { e.stopPropagation(); if (onToggle) onToggle(i); }}>
            <${Icon} name="check" size=${13} stroke=${3.2} />
          </button>
          <span class="note-line__text">${inline(box[3], `k${i}`)}</span>
        </div>`;
      }
      const bullet = line.match(BULLET_RE);
      if (bullet) return html`<div key=${i} class="note-line note-line--bullet"><span class="note-dot" aria-hidden="true"></span><span>${inline(bullet[2], `k${i}`)}</span></div>`;
      if (!line.trim()) return html`<div key=${i} class="note-line note-line--gap" aria-hidden="true"></div>`;
      return html`<div key=${i} class="note-line">${inline(line, `k${i}`)}</div>`;
    })}
    ${clamp && lines.length > clamp && html`<div class="note-line note-more">...</div>`}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ autosave

/** Which lines of `base` were changed to get `text`: `[from, to)` of base and the lines put there. */
function changed(base, text) {
  const b = base.split('\n');
  const t = text.split('\n');
  let start = 0;
  while (start < b.length && start < t.length && b[start] === t[start]) start += 1;
  let end = 0;
  while (end < b.length - start && end < t.length - start && b[b.length - 1 - end] === t[t.length - 1 - end]) end += 1;
  return { from: start, to: b.length - end, lines: t.slice(start, t.length - end) };
}

/**
 * Two people wrote in the same note at once. Changes to different lines are both put in; changes to the same lines keep
 * theirs where it was and put mine under it, so no words are ever lost.
 */
export function mergeText(base, mine, theirs) {
  if (mine === base || mine === theirs) return theirs;
  if (theirs === base) return mine;
  const a = changed(base, theirs);
  const b = changed(base, mine);
  if (a.from < b.to && b.from < a.to) return `${theirs}\n\nWritten at the same time:\n${b.lines.join('\n')}`;
  const lines = base.split('\n');
  // The later place first, so the earlier one's numbers still hold; at the same place theirs goes first.
  for (const c of a.from > b.from ? [a, b] : [b, a]) lines.splice(c.from, c.to - c.from, ...c.lines);
  return lines.join('\n');
}

/**
 * The editing state of one note. Saves 0.7 s after the last change with the version the change started from. If
 * someone else saved first the server answers 409: their version is fetched, both people's words are put together
 * and saved (if it cannot be fetched, `status` becomes 'conflict' and the text stays in the box). A newer version arriving while there is nothing unsaved is taken in
 * quietly, so two windows on the same note stay in step.
 */
export function useNoteDraft(note, onSaved) {
  const pick = (n) => ({ title: n.title || '', body: n.body || '', color: n.color || 'butter', tags: n.tags || [] });
  const [draft, setDraft] = useState(() => pick(note));
  const [status, setStatus] = useState('saved');
  const base = useRef({ id: note.id, version: note.version, ...pick(note) });
  const live = useRef({ draft, status });
  live.current = { draft, status };
  const timer = useRef(null);
  const sending = useRef(false);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  // Another note, or a newer version of this one.
  useEffect(() => {
    if (note.id !== base.current.id) {
      clearTimeout(timer.current);
      base.current = { id: note.id, version: note.version, ...pick(note) };
      setDraft(pick(note));
      setStatus('saved');
      return;
    }
    if (note.version > base.current.version) {
      const st = live.current.status;
      if (st === 'saved' && !sending.current) {
        base.current = { id: note.id, version: note.version, ...pick(note) };
        setDraft(pick(note));
      } else if (st !== 'conflict') {
        base.current.newer = note.version;
      }
    }
  }, [note.id, note.version]);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    if (sending.current) { timer.current = setTimeout(save, 400); return; }
    const d = live.current.draft;
    const b = base.current;
    const patch = { version: b.version };
    if (d.title !== b.title) patch.title = d.title;
    if (d.body !== b.body) patch.body = d.body;
    if (d.color !== b.color) patch.color = d.color;
    if (JSON.stringify(d.tags) !== JSON.stringify(b.tags)) patch.tags = d.tags;
    if (Object.keys(patch).length === 1) { setStatus('saved'); return; }
    sending.current = true;
    setStatus('saving');
    try {
      const n = await api.patch(`/api/team/notes/${b.id}`, patch, { quiet: true });
      if (base.current.id === n.id) {
        base.current = { id: n.id, version: n.version, ...pick(n) };
        const now = live.current.draft;
        const same = now.title === n.title && now.body === n.body && now.color === n.color && JSON.stringify(now.tags) === JSON.stringify(n.tags);
        setStatus(same ? 'saved' : 'unsaved');
        if (!same) timer.current = setTimeout(save, 700);
        if (saved.current) saved.current(n);
      }
    } catch (e) {
      if (e && e.status === 409) {
        if (await together(b)) { sending.current = false; timer.current = setTimeout(save, 50); return; }
        setStatus('conflict');
      } else { setStatus('error'); toast(e && e.message ? e.message : 'That change did not save. Try again.', { tone: 'bad' }); }
    }
    sending.current = false;
  }, []);

  /** Takes in what the other person saved, keeping what was typed here. `b` is the version this typing started from. */
  const together = async (b) => {
    try {
      const fresh = await api.get(`/api/team/notes/${b.id}`, null, { quiet: true });
      const n = pick(fresh);
      if (base.current.id !== b.id) return false;
      const d = live.current.draft;
      const merged = {
        title: d.title !== b.title ? d.title : n.title,
        body: mergeText(b.body, d.body, n.body),
        color: d.color !== b.color ? d.color : n.color,
        tags: JSON.stringify(d.tags) !== JSON.stringify(b.tags) ? d.tags : n.tags,
      };
      base.current = { id: fresh.id, version: fresh.version, ...n };
      live.current.draft = merged;
      setDraft(merged);
      setStatus('unsaved');
      toast('Someone else was writing in this note too. Both of your words are in it now.', { tone: 'info', duration: 7000 });
      return true;
    } catch { return false; }
  };

  const edit = useCallback((patch) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (live.current.status === 'conflict') return;
    setStatus('unsaved');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, 700);
  }, [save]);

  const loadTheirs = useCallback(async () => {
    try {
      const n = await api.get(`/api/team/notes/${base.current.id}`);
      base.current = { id: n.id, version: n.version, ...pick(n) };
      setDraft(pick(n));
      setStatus('saved');
      if (saved.current) saved.current(n);
    } catch (e) { /* toast shown */ }
  }, []);

  // Save straight away when leaving.
  useEffect(() => () => { if (live.current.status === 'unsaved') save(); clearTimeout(timer.current); }, []);

  return { draft, status, edit, save, loadTheirs };
}

export function SaveState({ status, at }) {
  const map = {
    saved: { icon: 'check', text: 'Saved', cls: 'is-saved' },
    saving: { icon: 'loader-circle', text: 'Saving', cls: 'is-saving' },
    unsaved: { icon: 'pen-line', text: 'Editing', cls: '' },
    error: { icon: 'cloud-off', text: 'Not saved', cls: 'is-bad' },
    conflict: { icon: 'triangle-alert', text: 'Not saved', cls: 'is-bad' },
  };
  const s = map[status] || map.saved;
  return html`<span class=${cx('note-save', s.cls)} role="status" aria-live="polite">
    <${Icon} name=${s.icon} size=${14} />${s.text}${status === 'saved' && at ? html`<span class="note-save__at"> · ${relTime(at)}</span>` : ''}
  </span>`;
}

export function ConflictBar({ onLoad }) {
  return html`<div class="note-conflict" role="alert">
    <${Icon} name="triangle-alert" size=${18} />
    <span>Someone else just changed this note. Your last change was not saved.</span>
    <${Button} size="sm" variant="primary" onClick=${onLoad}>Load their version<//>
  </div>`;
}

/**
 * Title and body, editable in place. The body shows as the finished note (boxes tickable) and turns into a text box
 * when clicked. `compact` is the sticky-note size.
 */
export function NoteEditor({ note, compact, onSaved, autoEdit, simple }) {
  const { draft, status, edit, save, loadTheirs } = useNoteDraft(note, onSaved);
  const [writing, setWriting] = useState(!!autoEdit);
  const area = useRef(null);
  const can = !!note.can_edit;
  useEffect(() => { setWriting(!!autoEdit); }, [note.id]);
  useEffect(() => {
    if (writing && area.current) {
      area.current.focus();
      autosize(area.current);
    }
  }, [writing]);

  const insert = (before, after = '') => {
    const el = area.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    const next = value.slice(0, a) + before + value.slice(a, b) + after + value.slice(b);
    edit({ body: next });
    requestAnimationFrame(() => { el.focus(); el.selectionStart = a + before.length; el.selectionEnd = b + before.length; autosize(el); });
  };
  const addBox = () => {
    const el = area.current;
    const v = el ? el.value : draft.body;
    const at = el ? el.selectionStart : v.length;
    const lineStart = v.lastIndexOf('\n', at - 1) + 1;
    const prefix = lineStart === at && (at === 0 || v[at - 1] === '\n') ? '' : '\n';
    const next = v.slice(0, at) + prefix + '- [ ] ' + v.slice(at);
    edit({ body: next });
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + prefix.length + 6; autosize(el); } });
  };
  // Enter on a checklist line starts the next box; Enter on an empty box ends the list.
  const onKey = (e) => {
    if (e.key === 'Escape') { e.currentTarget.blur(); return; }
    if (e.key !== 'Enter' || e.shiftKey) return;
    const el = e.currentTarget;
    const v = el.value;
    const at = el.selectionStart;
    const lineStart = v.lastIndexOf('\n', at - 1) + 1;
    const line = v.slice(lineStart, at);
    const m = line.match(/^(\s*)[-*] (\[[ xX]\] )?(.*)$/);
    if (!m) return;
    e.preventDefault();
    if (!m[3].trim()) {
      const next = v.slice(0, lineStart) + v.slice(at);
      edit({ body: next });
      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = lineStart; });
      return;
    }
    const lead = `\n${m[1]}- ${m[2] ? '[ ] ' : ''}`;
    edit({ body: v.slice(0, at) + lead + v.slice(at) });
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = at + lead.length; autosize(el); });
  };

  return html`<div class=${cx('note-ed', compact && 'note-ed--compact')}>
    ${status === 'conflict' && html`<${ConflictBar} onLoad=${loadTheirs} />`}
    <input class="note-ed__title" value=${draft.title} placeholder=${can ? 'Title' : 'No title'} readonly=${!can} maxlength="200"
      aria-label="Title" onInput=${(e) => edit({ title: e.currentTarget.value })} onBlur=${() => status === 'unsaved' && save()} />
    ${writing && can
      ? html`<div class="note-ed__write">
          ${!simple && html`<div class="note-ed__tools" role="toolbar" aria-label="Formatting">
            <${IconButton} size="sm" icon="square-check" label="Add a checkbox" onMouseDown=${(e) => e.preventDefault()} onClick=${addBox} />
            <${IconButton} size="sm" icon="bold" label="Bold" onMouseDown=${(e) => e.preventDefault()} onClick=${() => insert('**', '**')} />
            <span class="note-ed__hint">Start a line with - [ ] for a checkbox</span>
          </div>`}
          <textarea ref=${area} class="note-ed__area" value=${draft.body} aria-label="Note" maxlength="20000"
            placeholder=${simple ? 'Write here. It saves by itself.' : 'Write here. Start a line with - [ ] to make a checkbox.'}
            onInput=${(e) => { edit({ body: e.currentTarget.value }); autosize(e.currentTarget); }} onKeyDown=${onKey}
            onBlur=${() => { setWriting(false); if (status === 'unsaved') save(); }}></textarea>
        </div>`
      : html`<div class=${cx('note-ed__view', can && 'is-editable')} tabindex=${can ? 0 : undefined} role=${can ? 'button' : undefined}
          aria-label=${can ? 'Edit the note' : undefined}
          onClick=${(e) => { if (can && !e.target.closest('a,button')) setWriting(true); }}
          onKeyDown=${(e) => { if (can && (e.key === 'Enter') && e.target === e.currentTarget) { e.preventDefault(); setWriting(true); } }}>
          <${NoteBody} text=${draft.body} onToggle=${can ? (i) => edit({ body: toggleLine(draft.body, i) }) : null} />
          ${can && !draft.body.trim() && html`<span class="note-ed__tap">Click to write</span>`}
        </div>`}
    <div class="note-ed__foot">
      ${can ? html`<${SaveState} status=${status} at=${note.updated_at} />` : html`<span class="note-save"><${Icon} name="eye" size=${14} />Read only</span>`}
    </div>
  </div>`;
}

function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, 2000)}px`;
}

/** One quick change (colour, tags) outside the editor, with the version check. */
export async function patchNote(note, patch) {
  return api.patch(`/api/team/notes/${note.id}`, { version: note.version, ...patch }, { quiet: true });
}

export async function setPrefs(note, prefs) {
  return api.post(`/api/team/notes/${note.id}/prefs`, prefs);
}

// ------------------------------------------------------------------------------------------------ pop out

let popped = null; // { win, kind, dispose }

/** Copies the page's stylesheets and look into another window's document. */
function dress(doc) {
  const head = doc.head;
  for (const el of document.querySelectorAll('link[rel="stylesheet"], style')) {
    if (el.tagName === 'LINK') {
      const l = doc.createElement('link');
      l.rel = 'stylesheet';
      l.href = el.href;
      head.appendChild(l);
    } else {
      const s = doc.createElement('style');
      s.textContent = el.textContent;
      head.appendChild(s);
    }
  }
  for (const { name, value } of document.documentElement.attributes) {
    if (name !== 'style') doc.documentElement.setAttribute(name, value);
  }
  doc.documentElement.setAttribute('data-room', 'butter');
  doc.body.className = 'note-pop-body';
}

/**
 * Pops sticky notes out into their own small window. Chrome and Edge (116 and later) use Document Picture-in-Picture,
 * a window that stays on top of everything else on the computer. Other browsers get a small ordinary window, which
 * says it will not stay on top. The notes in it are the same live notes: edits go both ways.
 *
 * `Component` is rendered in the window with `{ ids, kind, close }`. Returns 'pip', 'window' or null.
 */
export async function popOut(Component, ids) {
  if (popped && popped.win && !popped.win.closed) {
    try { popped.dispose(); } catch { /* already gone */ }
    try { popped.win.close(); } catch { /* already gone */ }
    popped = null;
  }
  const size = { width: 360, height: ids && ids.length === 1 ? 420 : 560 };
  let win = null;
  let kind = 'window';
  const dpip = globalThis.documentPictureInPicture;
  if (dpip && typeof dpip.requestWindow === 'function') {
    try {
      win = await dpip.requestWindow(size);
      kind = 'pip';
    } catch (e) {
      win = null;
    }
  }
  if (!win) {
    win = window.open('', 'hq-stickies', `popup,width=${size.width},height=${size.height}`);
    if (!win) {
      toast('Your browser blocked the window. Allow pop-ups for Campaign HQ, then try again.', { tone: 'warn' });
      return null;
    }
    win.document.title = 'Stickies · Campaign HQ';
    win.document.body.innerHTML = '';
  }
  dress(win.document);
  const mount = win.document.createElement('div');
  mount.className = 'note-pop-root';
  win.document.body.appendChild(mount);
  const close = () => { try { win.close(); } catch { /* gone */ } };
  render(html`<${Component} ids=${ids} kind=${kind} close=${close} />`, mount);
  const dispose = () => render(null, mount);
  win.addEventListener('pagehide', dispose, { once: true });
  popped = { win, kind, dispose };
  return kind;
}

export function poppedKind() {
  return popped && popped.win && !popped.win.closed ? popped.kind : null;
}
