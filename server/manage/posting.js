'use strict';
/**
 * Post a video (Dec 20, Ryan: "automatically upload videos to YouTube through Euclidean ... schedule videos to post by
 * linking a YouTube channel directly ... cross post any platform"). Any video file, not only clips the machine made:
 * pick the client, the platforms, the time, title, description and tags; it goes on the calendar and is uploaded at
 * that time by the usual publish job: YouTube straight from Euclidean when the client's channel is connected, every
 * other platform through Ayrshare when it's connected, otherwise a ready-to-post pack. The publishing hold still
 * applies (on by default: nothing goes out until it's switched off) and Test mode only packs files.
 * Also: what each client has connected, so the page can say exactly where a post will go.
 */
const fs = require('fs');
const path = require('path');
const ctx = require('../core/ctx');
const paths = require('../core/paths');
const audit = require('../core/audit');
const events = require('../core/events');
const secrets = require('../core/secrets');
const { HttpError, now } = require('../core/util');
const OWNER = ['owner'];

const PLATFORMS = ['youtube', 'tiktok', 'instagram', 'facebook', 'twitter', 'threads', 'linkedin'];
const yp = () => require('../automation/youtube-posts');

/** Where a post for this client can go and how. */
function connections(clientId) {
  const c = ctx.store.get('clients', clientId); if (!c) throw new HttpError(404, 'No such client');
  const pub = require('../integrations/publishing');
  const yt = secrets.has(`client.${c.id}.youtube.token`); const ayr = pub.ayrConfigured(); const prof = secrets.has(`client.${c.id}.ayrshare.profileKey`);
  const env = ctx.setting('environment', 'test'); const provider = ctx.setting('publishing.provider', 'manual');
  const how = (p) => {
    if (env !== 'production') return { way: 'pack', note: 'Test mode: packed as files, nothing posted' };
    if (p === 'youtube' && yt) return { way: 'youtube', note: `Straight to ${c.accounts?.youtube?.name || 'their channel'}` };
    if (ayr && provider === 'ayrshare') return { way: 'ayrshare', note: prof ? 'Through Ayrshare (their linked accounts)' : 'Through Ayrshare (the agency profile: link their accounts on the client page)' };
    return { way: 'pack', note: 'Packed as files to post by hand (connect YouTube or Ayrshare to post automatically)' };
  };
  return { clientId: c.id, youtubeConnected: yt, youtubeName: c.accounts?.youtube?.name || null, ayrshare: ayr, ayrshareProfile: prof, provider, environment: env, hold: yp().onHold(), googleReady: pub.ytConfigured(),
    platforms: PLATFORMS.map((p) => ({ id: p, label: pub.PLATFORMS[p]?.label || p, ...how(p) })), defaultPlatforms: (c.schedule?.platforms || []).filter((p) => PLATFORMS.includes(p)) };
}

/** Schedule a video from a file. b: { clientId, file (path on this PC), at, platforms, title, description, tags, privacy } */
function create(b, actor) {
  const c = ctx.store.get('clients', b.clientId); if (!c) throw new HttpError(400, 'Pick the client this video is for.');
  const file = path.resolve(String(b.file || '')); if (!b.file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(400, 'Choose the video file first.');
  const platforms = [...new Set([].concat(b.platforms || []).filter((p) => PLATFORMS.includes(p)))]; if (!platforms.length) throw new HttpError(400, 'Pick at least one platform.');
  let at = b.at ? new Date(b.at) : null; if (!at || isNaN(at)) throw new HttpError(400, 'Pick when it should go up.');
  if (at < new Date(Date.now() + 60000)) throw new HttpError(400, 'Pick a time at least a minute from now.');
  // A copy in the client's folder, so moving or deleting the original doesn't break the post.
  const dir = paths.clientDir(c.id, 'posts'); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${path.basename(file).replace(/[^\w .()-]/g, '_')}`);
  if (path.dirname(file) !== dir) fs.copyFileSync(file, dest);
  const title = String(b.title || path.basename(file).replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')).slice(0, 100);
  const tags = [].concat(b.tags || []).flatMap((t) => String(t).split(',')).map((t) => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 30);
  const yt = platforms.includes('youtube') ? { channelClientId: secrets.has(`client.${c.id}.youtube.token`) ? c.id : null, title, description: String(b.description || '').slice(0, 5000), tags, privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public' } : null;
  const post = ctx.store.insert('posts', { clientId: c.id, clipId: null, kind: 'upload', title, caption: String(b.description || '').slice(0, 5000), hashtags: tags, platforms, scheduledAt: at.toISOString(), status: yp().onHold() ? 'held' : 'scheduled', videoPath: path.dirname(file) === dir ? file : dest, sourceName: path.basename(file), results: {}, ...(yt ? { yt } : {}), createdBy: actor });
  if (post.status === 'scheduled') yp().schedule(post);
  if (b.reviewId && ctx.store.get('reviews', b.reviewId)) { ctx.store.update('reviews', b.reviewId, { status: 'scheduled', postId: post.id }); events.publish('reviews', { id: b.reviewId }); }
  audit.log(actor, 'post.scheduled', { postId: post.id, clientId: c.id, title, at: post.scheduledAt, platforms, hold: yp().onHold() });
  events.publish('posts', { id: post.id });
  return { post, hold: yp().onHold(), message: yp().onHold() ? `On the calendar for ${at.toLocaleString()}. The publishing hold is on, so it waits there until you switch the hold off.` : `Scheduled for ${at.toLocaleString()}.` };
}

/** Change a scheduled upload: time, title, description, tags, platforms. */
function update(id, b, actor) {
  const p = ctx.store.get('posts', id); if (!p) throw new HttpError(404, 'That post is gone.');
  if (p.status === 'published') throw new HttpError(400, 'Already posted.');
  const patch = {};
  if (b.at) { const at = new Date(b.at); if (isNaN(at) || at < new Date(Date.now() + 60000)) throw new HttpError(400, 'Pick a time at least a minute from now.'); patch.scheduledAt = at.toISOString(); }
  if (b.title !== undefined) { patch.title = String(b.title).slice(0, 100); if (p.yt) patch.yt = { ...p.yt, title: patch.title }; }
  if (b.description !== undefined) { patch.caption = String(b.description).slice(0, 5000); patch.yt = { ...(patch.yt || p.yt || {}), description: patch.caption }; if (!p.platforms.includes('youtube')) delete patch.yt; }
  if (b.platforms) { const pl = [...new Set([].concat(b.platforms).filter((x) => PLATFORMS.includes(x)))]; if (!pl.length) throw new HttpError(400, 'Pick at least one platform.'); patch.platforms = pl; }
  const u = ctx.store.update('posts', id, patch);
  if (u.status === 'scheduled') yp().schedule(u);
  audit.log(actor, 'post.rescheduled', { postId: id, clientId: u.clientId, at: u.scheduledAt });
  events.publish('posts', { id });
  return u;
}

function cancel(id, actor) {
  const p = ctx.store.get('posts', id); if (!p) return { ok: true };
  if (p.status === 'published') throw new HttpError(400, 'Already posted: remove it on the platform itself.');
  for (const j of ctx.store.all('jobs', (x) => x.dedupeKey === `publish:${id}` && x.status === 'queued')) { try { require('../jobs/queue').cancel(j.id); } catch { /* gone */ } }
  ctx.store.update('posts', id, { status: 'canceled' });
  if (p.clipId) { const c = ctx.store.get('clips', p.clipId); if (c && c.status === 'scheduled') ctx.store.update('clips', c.id, { status: 'approved', postId: null }); }
  audit.log(actor, 'post.unscheduled', { postId: id, clientId: p.clientId });
  events.publish('posts', { id });
  return { ok: true };
}

function routes(r) {
  r.get('/api/clients/:id/connections', (req, b, p) => connections(p.id), { roles: OWNER });
  r.post('/api/posting', (req, b) => create(b, req.user.id), { roles: OWNER });
  r.patch('/api/posting/:id', (req, b, p) => update(p.id, b, req.user.id), { roles: OWNER });
  r.del('/api/posting/:id', (req, b, p) => cancel(p.id, req.user.id), { roles: OWNER });
  // A browser (no desktop picker) sends the file here first; the desktop app passes the real path instead.
  r.post('/api/posting/upload', async (req, res) => {
    const dir = path.join(paths.root, 'uploads', 'posts'); fs.mkdirSync(dir, { recursive: true });
    const name = decodeURIComponent(String(req.headers['x-file-name'] || 'video.mp4')).replace(/[^\w .()-]/g, '').slice(-100) || 'video.mp4';
    const file = path.join(dir, `${Date.now()}-${name}`);
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    try { await new Promise((ok, bad) => { const w = fs.createWriteStream(file); let n = 0; req.on('data', (c) => { n += c.length; if (n > 8e9) { req.destroy(); bad(new Error('That file is too big (8 GB max).')); } }); req.pipe(w); w.on('finish', ok); w.on('error', bad); }); }
    catch (e) { return send(400, { error: e.message }); }
    return send(200, { path: file, name });
  }, { stream: true, raw: true, roles: OWNER });
}

module.exports = { routes, connections, create, update, cancel, PLATFORMS };
