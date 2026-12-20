// Post a video: any video file, any client, any platforms, at a time. YouTube goes straight to their connected
// channel; the rest through Ayrshare when it's connected, else a ready-to-post pack. The publishing hold still applies.
import { html, useState, useEffect, useApi, Button, Modal, Field, act, toast, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';

const pad = (n) => String(n).padStart(2, '0');
const localInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const WAY = { youtube: ['moss', 'Direct'], ayrshare: ['teal', 'Ayrshare'], pack: ['', 'Pack'] };

/** post: an existing upload post to change (kind 'upload'), else a new one. */
export function PostVideo({ clientId: initial = '', post = null, file = '', reviewId = null, title = '', onClose }) {
  const { data: clients } = useApi('/api/clients', []);
  const [clientId, setClientId] = useState(post?.clientId || initial || '');
  const { data: conn } = useApi(clientId ? `/api/clients/${clientId}/connections` : null, ['clients', 'settings']);
  const t0 = new Date(Date.now() + 60 * 60000); t0.setMinutes(0, 0, 0);
  const [f, setF] = useState(() => ({ file: post?.videoPath || file || '', fileName: post?.sourceName || (file ? file.split(/[\\/]/).pop() : ''), at: post ? localInput(new Date(post.scheduledAt)) : localInput(t0), platforms: post?.platforms || null, title: post?.yt?.title || post?.title || title || '', description: post?.yt?.description ?? post?.caption ?? '', tags: (post?.yt?.tags || post?.hashtags || []).join(', '), privacy: post?.yt?.privacy || 'public' }));
  const [uploading, setUploading] = useState(0); const [drag, setDrag] = useState(false); const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { if (conn && f.platforms == null) set({ platforms: conn.defaultPlatforms.length ? conn.defaultPlatforms : ['youtube'] }); }, [conn, f.platforms]);
  const desktop = !!window.euclidean;
  const pick = async () => {
    if (desktop) { const r = await act(() => api.post('/api/system/pick', { multi: false, filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }] })); const p = r?.paths?.[0]; if (p) set({ file: p, fileName: p.split(/[\\/]/).pop(), title: f.title || p.split(/[\\/]/).pop().replace(/\.\w+$/, '').replace(/[_-]+/g, ' ') }); return; }
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'video/*'; inp.onchange = () => useFile(inp.files?.[0]); inp.click();
  };
  const useFile = async (file) => {
    if (!file) return; const local = window.euclidean?.pathForFile?.(file);
    const title = f.title || file.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ');
    if (local) return set({ file: local, fileName: file.name, title });
    setUploading(0.01);
    try {
      const r = await new Promise((ok, bad) => { const x = new XMLHttpRequest(); x.open('POST', api.url('/api/posting/upload')); x.setRequestHeader('x-file-name', encodeURIComponent(file.name)); x.setRequestHeader('content-type', file.type || 'video/mp4'); x.upload.onprogress = (e) => e.lengthComputable && setUploading(Math.max(0.01, e.loaded / e.total)); x.onload = () => { let d; try { d = JSON.parse(x.responseText); } catch { d = {}; } x.status < 300 ? ok(d) : bad(new Error(d.error || `Upload failed (${x.status})`)); }; x.onerror = () => bad(new Error('Upload failed: connection lost')); x.send(file); });
      set({ file: r.path, fileName: file.name, title });
    } catch (e) { toast(e.message, { kind: 'error' }); }
    setUploading(0);
  };
  const toggle = (p) => set({ platforms: (f.platforms || []).includes(p) ? f.platforms.filter((x) => x !== p) : [...(f.platforms || []), p] });
  const save = async () => {
    setBusy(true);
    try {
      const body = { clientId, file: f.file, at: new Date(f.at).toISOString(), platforms: f.platforms || [], title: f.title, description: f.description, tags: f.tags, privacy: f.privacy, reviewId };
      const r = post ? await api.patch(`/api/posting/${post.id}`, body) : await api.post('/api/posting', body);
      toast(r.message || 'Saved', { kind: 'ok', ms: 6000 }); onClose(true);
    } catch (e) { toast(e.message, { kind: 'error' }); }
    setBusy(false);
  };
  const cancel = async () => { if (await confirmDialog({ title: 'Take this post off the calendar?', text: 'Nothing is uploaded. The video file stays on your PC.', confirm: 'Take it off' })) act(() => api.del(`/api/posting/${post.id}`), { ok: 'Taken off the calendar' }).then(() => onClose(true)); };
  const ready = clientId && f.file && (f.platforms || []).length && f.at;
  return html`<${Modal} title=${post ? 'Change this post' : 'Post a video'} icon="send" wide onClose=${() => onClose(false)} footer=${html`${post ? html`<${Button} kind="ghost" icon="trash" onClick=${cancel}>Take off the calendar</${Button}><span class="grow" />` : null}<${Button} kind="ghost" onClick=${() => onClose(false)}>Cancel</${Button}><${Button} kind="primary" icon="calendar" busy=${busy} disabled=${!ready} onClick=${save}>${post ? 'Save' : 'Schedule it'}</${Button}>`}>
    <div class="pv-grid">
      <div class="col" style="gap:12px;min-width:0">
        <${Field} label="Client" id="pv-c"><select id="pv-c" class="select" value=${clientId} disabled=${!!post} onChange=${(e) => { setClientId(e.target.value); set({ platforms: null }); }}><option value="">Pick a client</option>${(clients || []).filter((c) => c.status !== 'archived').map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></${Field}>
        ${!post ? html`<div class=${'pv-drop' + (drag ? ' on' : '') + (f.file ? ' has' : '')} onClick=${pick} onDragOver=${(e) => { e.preventDefault(); setDrag(true); }} onDragLeave=${() => setDrag(false)} onDrop=${(e) => { e.preventDefault(); setDrag(false); useFile(e.dataTransfer?.files?.[0]); }}>
          <${Icon} name=${f.file ? 'check' : 'upload'} size=${22} /><div class="grow" style="min-width:0">${uploading ? html`<b>Uploading… ${Math.round(uploading * 100)}%</b>` : f.file ? html`<b class="ellipsis" style="display:block">${f.fileName}</b><span class="faint">Click to choose another</span>` : html`<b>Drop the video here</b><span class="faint">or click to choose a file (MP4, MOV, WebM)</span>`}</div></div>` : html`<div class="faint" style="font-size:var(--fs-sm)">Video: ${f.fileName || f.file.split(/[\\/]/).pop()}</div>`}
        <${Field} label="When" id="pv-at"><input id="pv-at" class="input" type="datetime-local" value=${f.at} onInput=${(e) => set({ at: e.target.value })} /></${Field}>
        <${Field} label="Title" id="pv-t"><input id="pv-t" class="input" maxlength="100" value=${f.title} onInput=${(e) => set({ title: e.target.value })} placeholder="what we found inside this abandoned mall..." /></${Field}>
        <${Field} label="Description / caption" id="pv-d"><textarea id="pv-d" class="textarea" rows="4" value=${f.description} onInput=${(e) => set({ description: e.target.value })} placeholder="Used on every platform (cut to fit X and Threads)." /></${Field}>
        <${Field} label="Tags / hashtags (commas)" id="pv-g"><input id="pv-g" class="input" value=${f.tags} onInput=${(e) => set({ tags: e.target.value })} placeholder="abandoned, urbex, mall" /></${Field}>
      </div>
      <div class="col" style="gap:10px;min-width:0">
        <b>Where it goes</b>
        ${!clientId ? html`<div class="faint">Pick the client first.</div>` : !conn ? html`<div class="faint">Checking their accounts…</div>` : html`
          <div class="pv-plats">${conn.platforms.map((p) => { const on = (f.platforms || []).includes(p.id); const [tone, word] = WAY[p.way] || ['', p.way]; return html`<button class=${'pv-plat' + (on ? ' on' : '')} key=${p.id} onClick=${() => toggle(p.id)}><span class="pv-box">${on ? html`<${Icon} name="check" size=${12} />` : null}</span><span class="grow" style="min-width:0"><b>${p.label}</b><span class="pv-note">${p.note}</span></span><span class=${'badge ' + tone}>${word}</span></button>`; })}</div>
          ${(f.platforms || []).includes('youtube') ? html`<${Field} label="On YouTube it's" id="pv-pr"><select id="pv-pr" class="select" value=${f.privacy} onChange=${(e) => set({ privacy: e.target.value })}><option value="public">Public at that time</option><option value="unlisted">Unlisted</option><option value="private">Private</option></select></${Field}>` : null}
          ${!conn.youtubeConnected ? html`<div class="pv-tip"><${Icon} name="info" size=${14} /> To upload to YouTube by itself, connect their channel: client page → Contract & accounts → Connect YouTube${conn.googleReady ? '' : ' (first add a Google sign-in key in Settings → Connections)'}.</div>` : null}
          ${!conn.ayrshare ? html`<div class="pv-tip"><${Icon} name="info" size=${14} /> To cross-post to TikTok, Instagram, Facebook, X, Threads and LinkedIn by itself, connect Ayrshare in Settings → Connections and link their accounts.</div>` : null}
          ${conn.hold ? html`<div class="pv-tip gold"><${Icon} name="alert" size=${14} /> The publishing hold is on: it goes on the calendar and waits until you switch the hold off.</div>` : null}
          ${conn.environment !== 'production' ? html`<div class="pv-tip"><${Icon} name="info" size=${14} /> Test mode: it will be packed as files, nothing posted.</div>` : null}`}
      </div>
    </div>
  </${Modal}>`;
}
