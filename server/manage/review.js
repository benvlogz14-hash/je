'use strict';
/**
 * The review board, tied to your Google Drive (Dec 20, Ryan: "we're not even using approvals ... link the approvals to
 * our own Google Drive and have it interactive").
 *
 * Works with the folder Google Drive for desktop syncs (Settings → Connections → Footage inbox, or its own
 * `review.folder`): every active client gets `<Client>/For review/`. A video dropped there (from Studio, from an
 * editor, from your phone) shows up as a card: play it, leave notes, Approve (moves it to `<Client>/Approved/` and
 * offers to schedule it), Ask for changes (with what to change: logged on the client, a hand-off in the Team chat if
 * you want), Reject (to `<Client>/Rejected/`), or Schedule (Post a video with the file filled in). Posted when its
 * post goes out. Drive syncs every move, so the folders always show where each video stands.
 * Records in `reviews`; checked about every minute and when the page opens.
 */
const fs = require('fs');
const path = require('path');
const ctx = require('../core/ctx');
const audit = require('../core/audit');
const events = require('../core/events');
const { HttpError, now } = require('../core/util');
const STAFF = ['owner', 'contractor'];
const COL = 'reviews';
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const safeName = (s) => String(s || '').replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 80);

function root() { const f = String(ctx.setting('review.folder', '') || ctx.setting('inbox.folder', '') || '').trim(); return f && fs.existsSync(f) ? f : null; }
const dirOf = (c, sub) => { const r = root(); return r ? path.join(r, safeName(c.name), sub) : null; };
function ensure() { const out = []; if (!root()) return out; for (const c of ctx.store.all('clients', (x) => x.status === 'active')) { const d = dirOf(c, 'For review'); try { fs.mkdirSync(d, { recursive: true }); out.push(d); } catch { /* read-only */ } } return out; }

/** Find new videos in every client's For review folder; mark ones that disappeared. */
function scan() {
  if (!root()) return { folder: null, added: 0 };
  ensure(); let added = 0, waiting = 0;
  for (const c of ctx.store.all('clients', (x) => x.status === 'active')) {
    const d = dirOf(c, 'For review'); let files = []; try { files = fs.readdirSync(d).filter((f) => VIDEO.test(f) && !/^[.~]/.test(f)); } catch { continue; }
    for (const f of files) {
      const p = path.join(d, f); let st; try { st = fs.statSync(p); } catch { continue; }
      if (Date.now() - st.mtimeMs < 20000) { if (!ctx.store.find(COL, (r) => r.path === p && !r.gone)) waiting++; continue; } // still being written or synced
      const have = ctx.store.find(COL, (r) => r.path === p && !r.gone);
      if (have) continue;
      ctx.store.insert(COL, { clientId: c.id, path: p, name: f, size: st.size, status: 'review', notes: [], postId: null, gone: false, addedAt: now() });
      added++;
      try { require('./clientlog').add(c.id, { kind: 'clip', text: `New video for review: ${f}` }); } catch { /* fine */ }
    }
  }
  // A video taken out of its For review folder (moved or deleted in Drive) leaves the board.
  for (const r of ctx.store.all(COL, (x) => !x.gone && (x.status === 'review' || x.status === 'changes'))) if (!fs.existsSync(r.path)) ctx.store.update(COL, r.id, { gone: true });
  // Posted once its post went out.
  for (const r of ctx.store.all(COL, (x) => x.postId && x.status === 'scheduled')) { const p = ctx.store.get('posts', r.postId); if (p?.status === 'published') ctx.store.update(COL, r.id, { status: 'posted', postedAt: p.publishedAt }); if (!p || p.status === 'canceled') ctx.store.update(COL, r.id, { status: 'approved', postId: null }); }
  if (added) { events.publish('reviews', {}); events.publish('notify', { title: `${added} new video${added > 1 ? 's' : ''} to review`, body: 'From your Drive "For review" folders.', kind: 'videos', route: '/approvals' }); }
  return { folder: root(), added, waiting };
}
let last = 0;
function tick() { if (Date.now() - last < 60000) return; last = Date.now(); try { scan(); } catch (e) { audit.log('system', 'review.error', { error: e.message }, 'warn'); } }

function moveTo(r, sub) {
  const c = ctx.store.get('clients', r.clientId); const d = c && dirOf(c, sub); if (!d || !fs.existsSync(r.path)) return r.path;
  fs.mkdirSync(d, { recursive: true }); let name = path.basename(r.path); let i = 2; const ext = path.extname(name); const base = path.basename(name, ext).replace(/ \(\d+\)$/, '');
  while (fs.existsSync(path.join(d, name))) name = `${base} (${i++})${ext}`;
  const to = path.join(d, name); try { fs.renameSync(r.path, to); return to; } catch { try { fs.copyFileSync(r.path, to); fs.unlinkSync(r.path); return to; } catch { return r.path; } }
}

function decide(id, { action, note = '', handoff = false }, actor) {
  const r = ctx.store.get(COL, id); if (!r) throw new HttpError(404, 'That video is gone from the board.');
  const c = ctx.store.get('clients', r.clientId); const notes = [...(r.notes || [])];
  if (action === 'note' && !String(note || '').trim()) throw new HttpError(400, 'Write the note first.');
  if (note) notes.push({ by: actor, text: String(note).slice(0, 2000), at: now() });
  let patch = { notes };
  if (action === 'approve') patch = { ...patch, status: 'approved', path: moveTo(r, 'Approved'), decidedBy: actor, decidedAt: now() };
  else if (action === 'changes') patch = { ...patch, status: 'changes', decidedBy: actor, decidedAt: now() };
  else if (action === 'reject') patch = { ...patch, status: 'rejected', path: moveTo(r, 'Rejected'), decidedBy: actor, decidedAt: now() };
  else if (action === 'reopen') patch = { ...patch, status: 'review', path: r.status === 'review' ? r.path : moveTo(r, 'For review') };
  else if (action !== 'note') throw new HttpError(400, 'Unknown action');
  const u = ctx.store.update(COL, id, patch);
  const verb = { approve: 'approved', changes: 'asked for changes on', reject: 'rejected', reopen: 'put back for review', note: 'left a note on' }[action];
  const who = String(ctx.store.get('users', actor)?.name || actor).split(' ')[0];
  try { require('./clientlog').add(r.clientId, { kind: 'clip', text: `${who} ${verb} "${r.name}"${note ? `: "${note}"` : ''}`, by: actor }); } catch { /* fine */ }
  if (action === 'changes' && handoff) { try { Promise.resolve(require('./team').post({ from: actor, text: `Changes on ${c?.name ? `${c.name}'s ` : ''}"${r.name}": ${note || 'see the review board'}`, kind: 'handoff' })).catch(() => { /* the review still counts */ }); } catch { /* fine */ } }
  audit.log(actor, `review.${action}`, { clientId: r.clientId, name: r.name });
  events.publish('reviews', { id });
  return u;
}

function list({ status = null } = {}) {
  return ctx.store.all(COL, (r) => !r.gone || r.status !== 'review').filter((r) => !status || r.status === status).slice(-300).reverse().map((r) => { const post = r.postId ? ctx.store.get('posts', r.postId) : null; return { ...r, client: ctx.store.get('clients', r.clientId)?.name || '', exists: fs.existsSync(r.path), postAt: post?.scheduledAt || null, postStatus: post?.status || null }; });
}

function routes(r) {
  r.get('/api/review', (req) => { if (req.query.scan === '1') scan(); return { folder: root(), items: list({ status: req.query.status || null }), clients: ctx.store.all('clients', (c) => c.status === 'active').map((c) => ({ id: c.id, name: c.name, folder: dirOf(c, 'For review') })) }; }, { roles: STAFF });
  r.post('/api/review/scan', () => scan(), { roles: STAFF });
  // Pick the synced Drive folder for the board (registered before /:id, or "folder" would be read as a card's id).
  r.post('/api/review/folder', (req, b) => {
    const f = String(b.folder || '').trim().replace(/^["']|["']$/g, '');
    if (f && !fs.existsSync(f)) throw new HttpError(400, `Euclidean can't find the folder "${f}". Check that Google Drive for desktop is running and the folder is synced to this computer.`);
    if (f && !fs.statSync(f).isDirectory()) throw new HttpError(400, 'That is a file, not a folder. Pick the folder Google Drive syncs.');
    ctx.store.setSettings({ review: { folder: f } }); events.publish('reviews', {});
    return { folder: root(), made: ensure() };
  }, { roles: ['owner'] });
  // The video, to play on the board.
  r.get('/api/review/:id/media', (req, res, p) => {
    const x = ctx.store.get(COL, p.id); if (!x || !fs.existsSync(x.path)) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(x.path).size; const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ''); const type = /\.webm$/i.test(x.path) ? 'video/webm' : /\.mov$/i.test(x.path) ? 'video/quicktime' : 'video/mp4';
    if (range) {
      const a = Number(range[1] || 0); const z = Math.min(size - 1, range[2] ? Number(range[2]) : a + 8e6);
      if (a >= size || z < a) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${z}/${size}`, 'accept-ranges': 'bytes', 'content-length': z - a + 1 }); return fs.createReadStream(x.path, { start: a, end: z }).pipe(res);
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' }); return fs.createReadStream(x.path).pipe(res);
  }, { roles: STAFF, stream: true });
  // Link a review card to the post made from it (Schedule).
  r.post('/api/review/:id/posted', (req, b, p) => { const x = ctx.store.get(COL, p.id); if (!x) throw new HttpError(404, 'That video is gone from the board.'); const u = ctx.store.update(COL, x.id, { status: 'scheduled', postId: b.postId || null }); events.publish('reviews', { id: x.id }); return u; }, { roles: STAFF });
  r.post('/api/review/:id/reveal', (req, b, p) => {
    const x = ctx.store.get(COL, p.id); if (!x) throw new HttpError(404, 'That video is gone from the board.');
    if (!fs.existsSync(x.path)) throw new HttpError(404, 'The file is no longer in that folder. It may have been moved or deleted in Drive.');
    if (!ctx.revealFile) throw new HttpError(400, `Showing a file in its folder works in the desktop app. It is in: ${path.dirname(x.path)}`);
    ctx.revealFile(x.path); return { ok: true };
  }, { roles: STAFF });
  // Approve / changes / reject / reopen / note: { action, note, handoff }.
  r.post('/api/review/:id', (req, b, p) => decide(p.id, b, req.user.id), { roles: STAFF });
}

module.exports = { routes, scan, tick, decide, list, root };
