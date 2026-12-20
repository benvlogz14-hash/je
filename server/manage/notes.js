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
  for (const n of ctx.store.all('notes', (x) => x.deletedAt && new Date(x.deletedAt).getTime() < cut)) ctx.store.remove('notes', n.id);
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
  const p = cleanNote({ title: b.title || '', body: b.body || '', tags: b.tags || [], pinned: !!b.pinned, color: b.color || null, folderId: b.folderId || null, clientId: b.clientId || null, prospectId: b.prospectId || null });
  const n = ctx.store.insert('notes', { ...p, createdBy: actor, deletedAt: null });
  publish(n); return view(n);
}
function update(id, b) { const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found'); const u = ctx.store.update('notes', id, cleanNote(b)); publish(u); return view(u); }
function trash(id, actor, forever = false) {
  const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found');
  if (forever) { ctx.store.remove('notes', id); audit.log(actor, 'notes.removed', { title: n.title }); publish(n); return { ok: true, forever: true }; }
  ctx.store.update('notes', id, { deletedAt: now() }); publish(n); return { ok: true, forever: false };
}
function restore(id) { const n = ctx.store.get('notes', id); if (!n) throw new HttpError(404, 'Note not found'); const u = ctx.store.update('notes', id, { deletedAt: null, folderId: ctx.store.get('noteFolders', n.folderId) ? n.folderId : inbox().id }); publish(u); return view(u); }
function emptyTrash() { let n = 0; for (const x of ctx.store.all('notes', (y) => !!y.deletedAt)) { ctx.store.remove('notes', x.id); n++; } publish(); return { ok: true, removed: n }; }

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
  r.post('/api/notes', (req, b) => create(b, actorOf(req)), { roles: STAFF });
  r.get('/api/notes/:id', (req, b, p) => get(p.id), { roles: STAFF });
  r.patch('/api/notes/:id', (req, b, p) => update(p.id, b), { roles: STAFF });
  r.del('/api/notes/:id', (req, b, p) => trash(p.id, actorOf(req), req.query.forever === '1'), { roles: STAFF });
  r.post('/api/notes/:id/restore', (req, b, p) => restore(p.id), { roles: STAFF });
}

module.exports = { routes, list, get, create, update, trash, restore, search, tags, folders, createFolder, forClient, forProspect, ensure };
