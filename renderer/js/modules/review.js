// Review: videos from your Google Drive "For review" folders as cards (To review → Changes asked → Approved →
// Scheduled → Posted), each playable with notes and buttons; the drafts and machine clips are on the second tab.
import { html, useState, useApi, Button, Seg, act, toast, promptDialog, confirmDialog, navigate } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago } from '../lib/format.js';
import { Approvals } from './approvals.js';
import { PostVideo } from './postvideo.js';

const COLS = [['review', 'To review', 'sky'], ['changes', 'Changes asked', 'gold'], ['approved', 'Approved', 'moss'], ['scheduled', 'Scheduled', 'teal'], ['posted', 'Posted', 'slate']];

export function Review() {
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('eu.reviewTab') || 'board'; } catch { return 'board'; } });
  const pick = (v) => { setTab(v); try { localStorage.setItem('eu.reviewTab', v); } catch { /* fine */ } };
  return html`<div class="rv-page">
    <div class="rv-tabs"><${Seg} value=${tab} onChange=${pick} options=${[{ value: 'board', label: 'Videos (Google Drive)' }, { value: 'drafts', label: 'Drafts & machine clips' }]} /></div>
    ${tab === 'board' ? html`<${Board} />` : html`<div class="rv-old"><${Approvals} /></div>`}
  </div>`;
}

function Board() {
  const { data, reload } = useApi('/api/review?scan=1', ['reviews', 'posts']);
  const [client, setClient] = useState(''); const [open, setOpen] = useState(null); const [post, setPost] = useState(null);
  if (!data) return html`<div class="page faint">Loading…</div>`;
  if (!data.folder) return html`<div class="page"><div class="panel pad col" style="gap:10px;max-width:720px"><h2>Review videos from your Google Drive</h2>
    <p class="muted">Install Google Drive for desktop, then pick its folder in Settings → Connections → Footage inbox (the same folder works for both). Euclidean makes a <b>For review</b> folder inside each client's folder; drop a finished video there from anywhere (Studio, your editor, your phone) and it shows up here to play, approve, ask for changes or schedule.</p>
    <div><${Button} kind="primary" onClick=${() => navigate('/settings')}>Open Settings</${Button}></div></div></div>`;
  const items = data.items.filter((x) => !client || x.clientId === client);
  const decide = async (x, action) => {
    let note = '';
    if (action === 'changes') { note = await promptDialog({ title: `What should change in "${x.name}"?`, label: 'It goes on the card and in the client log', confirm: 'Ask for changes', multiline: true }); if (note == null) return; }
    if (action === 'reject' && !(await confirmDialog({ title: `Reject "${x.name}"?`, text: 'It moves to the client\'s Rejected folder in Drive.', confirm: 'Reject' }))) return;
    act(() => api.post(`/api/review/${x.id}`, { action, note, handoff: action === 'changes' }), { ok: { approve: 'Approved: moved to Approved in Drive', changes: 'Changes asked (a hand-off in the Team chat)', reject: 'Rejected', reopen: 'Back to review' }[action] }).then((u) => { reload(); if (action === 'approve' && u) setPost(u); });
  };
  const addNote = async (x) => { const v = await promptDialog({ title: 'Note', confirm: 'Add', multiline: true }); if (v) act(() => api.post(`/api/review/${x.id}`, { action: 'note', note: v })).then(reload); };
  return html`<div class="page rv">
    <div class="rv-head"><div class="grow"><h1>Review</h1><div class="sub">Videos in your Drive's <b>For review</b> folders. Drive syncs every move, so the folders show where each video stands.</div></div>
      <select class="select" style="width:auto" value=${client} onChange=${(e) => setClient(e.target.value)}><option value="">All clients</option>${data.clients.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select>
      <${Button} kind="ghost" icon="refresh" onClick=${() => act(() => api.post('/api/review/scan'), { ok: (r) => (r.added ? `${r.added} new` : 'Up to date') }).then(reload)}>Check Drive</${Button}></div>
    <div class="rv-board">${COLS.map(([st, label, tone]) => { const list = items.filter((x) => x.status === st); return html`<div class="rv-col"><div class="rv-colh"><span class=${'badge ' + tone}>${label}</span><span class="faint">${list.length}</span></div>
      ${list.map((x) => html`<div class=${'rv-card' + (open === x.id ? ' open' : '')} key=${x.id}>
        <div class="rv-vid" onClick=${() => setOpen(open === x.id ? null : x.id)}>${open === x.id && x.exists ? html`<video src=${api.url(`/api/review/${x.id}/media`)} controls autoplay playsinline />` : html`<span><${Icon} name="play" size=${22} /></span>`}</div>
        <div class="rv-meta"><b class="ellipsis" title=${x.name}>${x.name.replace(/\.\w+$/, '')}</b><span class="faint">${x.client} · ${ago(x.addedAt)}</span></div>
        ${(x.notes || []).slice(-2).map((n) => html`<div class="rv-note"><b>${n.by}</b> ${n.text}</div>`)}
        <div class="rv-acts">
          ${st === 'review' || st === 'changes' ? html`<${Button} size="sm" kind="moss" onClick=${() => decide(x, 'approve')}>Approve</${Button}><${Button} size="sm" kind="ghost" onClick=${() => decide(x, 'changes')}>Changes</${Button}><${Button} size="sm" kind="ghost" icon="x" title="Reject" onClick=${() => decide(x, 'reject')} />` : null}
          ${st === 'approved' ? html`<${Button} size="sm" kind="primary" icon="send" onClick=${() => setPost(x)}>Schedule</${Button}><${Button} size="sm" kind="ghost" onClick=${() => decide(x, 'reopen')}>Back</${Button}>` : null}
          ${st === 'scheduled' || st === 'posted' ? html`<${Button} size="sm" kind="ghost" icon="calendar" onClick=${() => navigate('/calendar')}>Calendar</${Button}>` : null}
          <span class="grow" /><${Button} size="sm" kind="ghost" icon="edit" title="Add a note" onClick=${() => addNote(x)} /><${Button} size="sm" kind="ghost" icon="folder" title="Show in its folder" onClick=${() => api.post(`/api/review/${x.id}/reveal`)} />
        </div></div>`)}
      ${!list.length ? html`<div class="rv-empty">${st === 'review' ? 'Drop videos in a client\'s For review folder in Drive.' : 'Nothing here.'}</div>` : null}</div>`; })}</div>
    ${post ? html`<${PostVideo} clientId=${post.clientId} file=${post.path} reviewId=${post.id} title=${post.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')} onClose=${() => { setPost(null); reload(); }} />` : null}
  </div>`;
}
