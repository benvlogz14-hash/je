'use strict';
/**
 * Notes: notebooks and notes, like Evernote (Dec 20, Ryan: "a good built-in note taker with folders and everything").
 * Collections: noteFolders { name, color, icon, parentId, order } and notes { folderId, title, body (markdown), tags [],
 * pinned, clientId, prospectId, color, createdBy, deletedAt (trash; emptied after 30 days) }.
 * Every change publishes a 'notes' event so open windows refresh.
 */
const ctx = require('../core/ctx');
const events = require('../core/events');
const audit = require('../core/audit');
const { HttpError, now } = require('../core/util');

const OWNER = ['owner'];
const STAFF = ['owner', 'contractor'];
const actorOf = (req) => req.user?.id || 'unknown';
const COLORS = ['grey', 'teal', 'gold', 'rose', 'moss', 'sky', 'lav', 'slate'];
const PAPERS = ['yellow', 'pink', 'blue', 'green', 'purple', 'orange', 'white']; // sticky-note paper colours
const TRASH_DAYS = 30;

const seed = [['Inbox', 'teal'], ['Clients', 'gold'], ['Ideas', 'lav'], ['Meetings', 'sky'], ['Admin', 'slate']];
/** First start: a few notebooks to begin with (once, `_notesV1`). */
function ensure() {
  if (ctx.setting('_notesV1', false)) return;
  if (!ctx.store.all('noteFolders').length) seed.forEach(([name, color], i) => ctx.store.insert('noteFolders', { name, color, icon: 'folder', parentId: null, order: i }));
  ctx.store.setSettings({ _notesV1: true });
}
function sweepTrash() {
  const cut = Date.now() - TRASH_DAYS * 864e5;
  for (const n of ctx.store.all('notes', (x) => x.deletedAt && new Date(x.deletedAt).getTime() < cut)) removeForGood(n.id);
}
/** Gone for good: the note and the files and pictures attached to it. */
function removeForGood(id) {
  ctx.store.remove('notes', id);
  try { fs.rmSync(filesDir(id), { recursive: true, force: true }); } catch { /* nothing attached */ }
}
const publish = (n) => events.publish('notes', { id: n?.id || null, folderId: n?.folderId || null }, { coalesceKey: 'notes' });

// ------------------------------------------------------------------ notebooks
function folders() {
  ensure();
  const all = ctx.store.all('noteFolders').slice().sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || String(a.name).localeCompare(String(b.name)));
  const live = ctx.store.all('notes', (n) => !n.deletedAt);
  const count = (id) => live.filter((n) => n.folderId === id).length;
  return all.map((f) => ({ ...f, count: count(f.id) + all.filter((c) => c.parentId === f.id).reduce((t, c) => t + count(c.id), 0) }));
}
function inbox() { ensure(); return ctx.store.find('noteFolders', (f) => /^inbox$/i.test(f.name) && !f.parentId) || ctx.store.all('noteFolders')[0] || ctx.store.insert('noteFolders', { name: 'Inbox', color: 'teal', icon: 'folder', parentId: null, order: 0 }); }
function cleanFolder(b, cur = {}) {
  const p = {};
  if (b.name !== undefined) { p.name = String(b.name).trim().slice(0, 60); if (!p.name) throw new HttpError(400, 'Give the notebook a name.'); }
  if (b.color !== undefined) p.color = COLORS.includes(b.color) ? b.color : 'grey';
  if (b.icon !== undefined) p.icon = String(b.icon || 'folder').slice(0, 30);
  if (b.parentId !== undefined) {
    const parent = b.parentId ? ctx.store.get('noteFolders', b.parentId) : null;
    if (b.parentId && !parent) throw new HttpError(400, 'That notebook is gone.');
    if (parent && parent.parentId) throw new HttpError(400, 'Notebooks go one level deep.');
    if (parent && parent.id === cur.id) throw new HttpError(400, "A notebook can't go inside itself.");
    if (parent && ctx.store.all('noteFolders', (f) => f.parentId === cur.id).length) throw new HttpError(400, 'This notebook has notebooks inside it, so it stays at the top.');
    p.parentId = parent ? parent.id : null;
  }
  if (b.order !== undefined) p.order = Number(b.order) || 0;
  return p;
}
function createFolder(b, actor) {
  ensure();
  const p = cleanFolder({ name: b.name, color: b.color || 'grey', icon: b.icon || 'folder', parentId: b.parentId || null });
  const f = ctx.store.insert('noteFolders', { ...p, order: ctx.store.all('noteFolders').length, createdBy: actor });
  publish(); return f;
}
function updateFolder(id, b) { const f = ctx.store.get('noteFolders', id); if (!f) throw new HttpError(404, 'Notebook not found'); const u = ctx.store.update('noteFolders', id, cleanFolder(b, f)); publish(); return u; }
/** Deleting a notebook moves its notes (and its sub-notebooks' notes) to the Inbox. */
function removeFolder(id, actor) {
  const f = ctx.store.get('noteFolders', id); if (!f) throw new HttpError(404, 'Notebook not found');
  const to = inbox(); if (to.id === f.id) throw new HttpError(400, 'The Inbox stays.');
  const kids = ctx.store.all('noteFolders', (x) => x.parentId === f.id);
  const ids = new Set([f.id, ...kids.map((k) => k.id)]);
  let moved = 0;
  for (const n of ctx.store.all('notes', (x) => ids.has(x.folderId))) { ctx.store.update('notes', n.id, { folderId: to.id }); moved++; }
  for (const k of kids) ctx.store.remove('noteFolders', k.id);
  ctx.store.remove('noteFolders', f.id);
  audit.log(actor, 'notes.folder_removed', { name: f.name, moved });
  publish(); return { ok: true, moved, to: to.id };
}

// ------------------------------------------------------------------ notes
const tagsOf = (v) => [...new Set([].concat(v || []).flatMap((t) => String(t).split(',')).map((t) => t.trim().replace(/^#/, '').toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 30);
function view(n) { return { ...n, preview: preview(n.body), words: words(n.body) }; }
function preview(body) { return String(body || '').split('\n').map((l) => l.replace(/^#+\s*|^[-*]\s*(\[[ x]\]\s*)?|^\d+\.\s*/, '').trim()).filter(Boolean).slice(0, 2).join(' ').slice(0, 160); }
function words(body) { const t = String(body || '').trim(); return t ? t.split(/\s+/).length : 0; }
function cleanNote(b) {
  const p = {};
  if (b.title !== undefined) p.title = String(b.title).slice(0, 200);
  if (b.body !== undefined) p.body = String(b.body).slice(0, 400000);
  if (b.tags !== undefined) p.tags = tagsOf(b.tags);
  if (b.pinned !== undefined) p.pinned = !!b.pinned;
  if (b.color !== undefined) p.color = COLORS.includes(b.color) ? b.color : null;
  if (b.paper !== undefined) p.paper = PAPERS.includes(b.paper) ? b.paper : null;
  if (b.sticky !== undefined) p.sticky = !!b.sticky;
  if (b.paperColor !== undefined) p.paperColor = /^#[0-9a-f]{6}$/i.test(String(b.paperColor || '')) ? String(b.paperColor).toLowerCase() : null;
  if (b.texture !== undefined) p.texture = ['lined', 'wool', 'photo', 'plain'].includes(b.texture) ? b.texture : null;
  if (b.textSize !== undefined) p.textSize = ['s', 'm', 'l', 'xl'].includes(b.textSize) ? b.textSize : null;
  if (b.folderId !== undefined) { const f = b.folderId ? ctx.store.get('noteFolders', b.folderId) : null; if (b.folderId && !f) throw new HttpError(400, 'That notebook is gone.'); p.folderId = f ? f.id : inbox().id; }
  if (b.clientId !== undefined) { if (b.clientId && !ctx.store.get('clients', b.clientId)) throw new HttpError(400, 'That client is gone.'); p.clientId = b.clientId || null; }
  if (b.prospectId !== undefined) { if (b.prospectId && !ctx.store.get('prospects', b.prospectId)) throw new HttpError(400, 'That lead is gone.'); p.prospectId = b.prospectId || null; }
  return p;
}
function list(q = {}) {
  ensure(); sweepTrash();
  const kids = (id) => ctx.store.all('noteFolders', (f) => f.parentId === id).map((f) => f.id);
  const inFolder = q.folderId ? new Set([q.folderId, ...kids(q.folderId)]) : null;
  const term = String(q.q || '').trim().toLowerCase();
  return ctx.store.all('notes', (n) => (q.trash ? !!n.deletedAt : !n.deletedAt)
    && (!inFolder || inFolder.has(n.folderId))
    && (!q.clientId || n.clientId === q.clientId)
    && (!q.prospectId || n.prospectId === q.prospectId)
    && (!q.tag || (n.tags || []).includes(String(q.tag).toLowerCase()))
    && (!q.pinned || n.pinned)
    && (!term || `${n.title} ${n.body} ${(n.tags || []).join(' ')}`.toLowerCase().includes(term)))
    .sort((a, b) => (q.trash ? String(b.deletedAt).localeCompare(String(a.deletedAt)) : (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.updatedAt).localeCompare(String(a.updatedAt))))
    .map(view);
}
function get(id) { const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found'); return view(n); }
function create(b = {}, actor = 'user') {
  ensure();
  const p = cleanNote({ title: b.title || '', body: b.body || '', tags: b.tags || [], pinned: !!b.pinned, color: b.color || null, paper: b.paper || null, sticky: !!b.sticky, paperColor: b.paperColor || null, texture: b.texture || null, textSize: b.textSize || null, folderId: b.folderId || null, clientId: b.clientId || null, prospectId: b.prospectId || null });
  const n = ctx.store.insert('notes', { ...p, createdBy: actor, deletedAt: null });
  publish(n); return view(n);
}
function update(id, b, { keepVersion = false } = {}) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  const p = cleanNote(b);
  // Version history (like Evernote's): the text as it was, kept at most every 5 minutes while it changes; last 20.
  // `taken` is when the copy was made (`at` is when that text was written), so a note last edited long ago doesn't get a
  // second copy on the very next keystroke. Putting an old version back always keeps the text it replaces.
  if ((p.body !== undefined && p.body !== n.body) || (p.title !== undefined && p.title !== n.title)) {
    const h = n.history || []; const last = h[h.length - 1];
    const lastTaken = last ? new Date(last.taken || last.at).getTime() : 0;
    const same = last && last.title === (n.title || '') && last.body === (n.body || '');
    if ((n.body || n.title) && !same && (keepVersion || !last || Date.now() - lastTaken > 5 * 60000)) p.history = [...h, { at: n.updatedAt || now(), taken: now(), title: n.title || '', body: n.body || '' }].slice(-20);
  }
  const u = ctx.store.update('notes', id, p); publish(u); return view(u);
}
function history(id) { const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found'); return (n.history || []).map((h, i) => ({ i, at: h.at, title: h.title, words: words(h.body), preview: preview(h.body) })).reverse(); }
function restoreVersion(id, i) { const n = ctx.store.get('notes', id); const h = n?.history?.[Number(i)]; if (!h) throw new HttpError(404, 'That version is gone.'); return update(id, { title: h.title, body: h.body }, { keepVersion: true }); }

// ------------------------------------------------------------------ files and pictures in a note
const fs = require('fs'); const path = require('path');
const filesDir = (id) => path.join(require('../core/paths').root, 'notes', id);
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const safeName = (s) => (decode(String(s || 'file')).replace(/[^\w .()-]/g, '').trim().slice(-80) || 'file');
// Brackets in a file name would end the Markdown link early, so they're written as %28 / %29 too.
const urlName = (s) => encodeURIComponent(s).replace(/\(/g, '%28').replace(/\)/g, '%29');
async function attach(req, id) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  const dir = filesDir(id); fs.mkdirSync(dir, { recursive: true });
  const name = `${Date.now().toString(36)}-${safeName(req.headers['x-file-name'])}`; const file = path.join(dir, name);
  await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let size = 0; req.on('data', (c) => { size += c.length; if (size > 100e6) { req.destroy(); bad(new HttpError(400, 'That file is too big (100 MB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); req.on('error', bad); });
  const image = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
  const label = name.replace(/^[a-z0-9]+-/, '');
  const url = `/api/notes/${id}/files/${urlName(name)}`;
  return { name, label, image, url, markdown: `${image ? '!' : ''}[${label.replace(/[[\]]/g, '')}](${url})` };
}

// ------------------------------------------------------------------ clip a web page into a note (Evernote's web clipper)
async function clip(b, actor) {
  const url = String(b.url || '').trim(); if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'Paste a link that starts with http.');
  let page; try { page = await require('../integrations/websearch').read(url, { maxChars: 40000 }); } catch (e) { throw new HttpError(400, clipError(e)); }
  if (!String(page?.text || '').trim() && !page?.title) throw new HttpError(400, "That page didn't have any words to clip. Try the link to the article itself.");
  const text = String(page.text || '').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).join('\n\n');
  const body = `Clipped from ${page.url || url} on ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}\n${page.description ? `\n> ${page.description}\n` : ''}\n${text}`;
  return create({ title: String(page.title || url).slice(0, 200), body, tags: ['clipped'], folderId: b.folderId || null, clientId: b.clientId || null }, actor);
}

/** Why a page couldn't be clipped, in plain words. */
function clipError(e) {
  const m = String(e?.message || '');
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) return "Couldn't find that website. Check the link is typed right.";
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|timed? ?out|socket hang up/i.test(m)) return "That website didn't answer. It may be down, or try again in a minute.";
  if (/\b404\b/.test(m)) return "That page doesn't exist any more (the site says it's not found). Check the link.";
  if (/\b(401|403)\b/.test(m)) return "That page is private or blocks copying (it needs a login). Copy the words in by hand instead.";
  if (/not allowed|blocked|private|local|internal/i.test(m)) return "For safety, Euclidean can't open pages on this computer or your home network.";
  return `Couldn't read that page. ${m}`.trim();
}

// ------------------------------------------------------------------ links between notes and every to-do in one place
const linksIn = (body) => [...String(body || '').matchAll(/\[\[([^\]\n]{1,200})\]\]/g)].map((m) => m[1].trim().toLowerCase());
function backlinks(id) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  const t = String(n.title || '').trim().toLowerCase(); if (!t) return [];
  return ctx.store.all('notes', (x) => !x.deletedAt && x.id !== id && linksIn(x.body).includes(t)).map((x) => ({ id: x.id, title: x.title || 'Untitled', preview: preview(x.body) }));
}
function byTitle(title) { const t = String(title || '').trim().toLowerCase(); return ctx.store.find('notes', (x) => !x.deletedAt && String(x.title || '').trim().toLowerCase() === t) || null; }
function todos({ done = false } = {}) {
  const out = [];
  for (const n of ctx.store.all('notes', (x) => !x.deletedAt)) {
    String(n.body || '').split('\n').forEach((l, line) => { const m = /^\s*[-*]\s+\[( |x)\]\s*(.*)/i.exec(l); if (m && (done || m[1] === ' ') && m[2].trim()) out.push({ noteId: n.id, title: n.title || 'Untitled', line, text: m[2].trim(), done: m[1].toLowerCase() === 'x', updatedAt: n.updatedAt, paper: n.paper || null }); });
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
function check(id, line, done) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  const lines = String(n.body || '').split('\n'); const i = Number(line);
  if (!/^\s*[-*]\s+\[( |x)\]/i.test(lines[i] || '')) throw new HttpError(409, 'That to-do moved. Open the note.');
  lines[i] = lines[i].replace(/^(\s*[-*]\s+)\[( |x)\]/i, (m, a, b) => `${a}[${done === undefined ? (b === ' ' ? 'x' : ' ') : (done ? 'x' : ' ')}]`);
  return update(id, { body: lines.join('\n') });
}
function trash(id, actor, forever = false) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  if (forever) { removeForGood(id); audit.log(actor, 'notes.removed', { title: n.title }); publish(n); return { ok: true, forever: true }; }
  ctx.store.update('notes', id, { deletedAt: now() }); publish(n); return { ok: true, forever: false };
}
function restore(id) { const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found'); const u = ctx.store.update('notes', id, { deletedAt: null, folderId: ctx.store.get('noteFolders', n.folderId) ? n.folderId : inbox().id }); publish(u); return view(u); }
function emptyTrash() { let n = 0; for (const x of ctx.store.all('notes', (y) => !!y.deletedAt)) { removeForGood(x.id); n++; } publish(); return { ok: true, removed: n }; }

/** Search titles, bodies and tags: each hit with a snippet around the first matched word. */
function search(q, { limit = 60 } = {}) {
  const terms = String(q || '').toLowerCase().split(/\s+/).map((t) => t.trim()).filter(Boolean);
  if (!terms.length) return [];
  const out = [];
  for (const n of ctx.store.all('notes', (x) => !x.deletedAt)) {
    const hay = `${n.title}\n${n.body}\n${(n.tags || []).map((t) => `#${t}`).join(' ')}`; const low = hay.toLowerCase();
    if (!terms.every((t) => low.includes(t))) continue;
    const score = terms.reduce((s, t) => s + (String(n.title).toLowerCase().includes(t) ? 3 : 0) + ((n.tags || []).includes(t) ? 2 : 0) + 1, 0) + (n.pinned ? 1 : 0);
    const i = Math.max(0, low.indexOf(terms[0], (n.title || '').length + 1)); const at = i >= 0 ? i : 0;
    const start = Math.max(0, at - 60); const snippet = (start ? '…' : '') + hay.slice(start, at + 110).replace(/\s+/g, ' ').trim() + (at + 110 < hay.length ? '…' : '');
    out.push({ ...view(n), snippet, score, matched: terms });
  }
  return out.sort((a, b) => b.score - a.score || String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, limit);
}
function tags() { const m = {}; for (const n of ctx.store.all('notes', (x) => !x.deletedAt)) for (const t of n.tags || []) m[t] = (m[t] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ tag, count })); }
function forClient(clientId) { return list({ clientId }); }
function forProspect(prospectId) { return list({ prospectId }); }

// ------------------------------------------------------------------ routes
function routes(r) {
  r.get('/api/notes', (req) => list({ folderId: req.query.folderId || null, clientId: req.query.clientId || null, prospectId: req.query.prospectId || null, tag: req.query.tag || null, q: req.query.q || '', trash: req.query.trash === '1', pinned: req.query.pinned === '1' }), { roles: STAFF });
  r.get('/api/notes/folders', () => folders(), { roles: STAFF });
  r.post('/api/notes/folders', (req, b) => createFolder(b, actorOf(req)), { roles: STAFF });
  r.patch('/api/notes/folders/:id', (req, b, p) => updateFolder(p.id, b), { roles: STAFF });
  r.del('/api/notes/folders/:id', (req, b, p) => removeFolder(p.id, actorOf(req)), { roles: STAFF });
  r.get('/api/notes/search', (req) => search(req.query.q || ''), { roles: STAFF });
  r.get('/api/notes/tags', () => tags(), { roles: STAFF });
  r.post('/api/notes/trash/empty', () => emptyTrash(), { roles: OWNER });
  // Every unticked to-do across all notes (?done=1 includes ticked ones); tick one: POST /api/notes/:id/check { line, done }.
  r.get('/api/notes/todos', (req) => todos({ done: req.query.done === '1' }), { roles: STAFF });
  // Sticky notes: the ones on the screen; ?all=1 every sticky note (any note with a paper colour), newest first.
  r.get('/api/notes/stickies', (req) => ctx.store.all('notes', (n) => !n.deletedAt && (n.sticky || (req.query.all === '1' && n.paper))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(view), { roles: STAFF });
  // Clip a web page into a note: { url, folderId? }.
  r.post('/api/notes/clip', (req, b) => clip(b, actorOf(req)), { roles: STAFF });
  // A note by its exact title (for [[links]]).
  r.get('/api/notes/by-title', (req) => { const n = byTitle(req.query.title); if (!n) throw new HttpError(404, 'No note has that title yet.'); return view(n); }, { roles: STAFF });
  r.post('/api/notes', (req, b) => create(b, actorOf(req)), { roles: STAFF });
  r.get('/api/notes/:id', (req, b, p) => get(p.id), { roles: STAFF });
  r.patch('/api/notes/:id', (req, b, p) => update(p.id, b), { roles: STAFF });
  r.del('/api/notes/:id', (req, b, p) => trash(p.id, actorOf(req), req.query.forever === '1'), { roles: STAFF });
  r.post('/api/notes/:id/restore', (req, b, p) => restore(p.id), { roles: STAFF });
  r.post('/api/notes/:id/check', (req, b, p) => check(p.id, b.line, b.done), { roles: STAFF });
  r.get('/api/notes/:id/history', (req, b, p) => history(p.id), { roles: STAFF });
  r.post('/api/notes/:id/history/:i/restore', (req, b, p) => restoreVersion(p.id, p.i), { roles: STAFF });
  r.get('/api/notes/:id/backlinks', (req, b, p) => backlinks(p.id), { roles: STAFF });
  // Files and pictures: upload raw with x-file-name; served back for the note.
  r.post('/api/notes/:id/files', async (req, res, p) => { const { send } = require('../core/http'); try { send(res, 200, await attach(req, p.id)); } catch (e) { send(res, e.status || 400, { error: e.message }); } }, { stream: true, raw: true, roles: STAFF });
  r.get('/api/notes/:id/files/:name', (req, res, p) => { const { send, serveFile } = require('../core/http'); const f = path.join(filesDir(p.id), safeName(p.name)); return fs.existsSync(f) ? serveFile(req, res, f, { cache: true }) : send(res, 404, { error: 'Not found' }); }, { stream: true, roles: STAFF });
}

module.exports = { routes, list, get, create, update, trash, restore, search, tags, folders, createFolder, forClient, forProspect, ensure };
