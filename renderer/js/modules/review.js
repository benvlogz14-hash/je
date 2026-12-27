// Review: videos from your Google Drive "For review" folders as cards (To review → Changes asked → Approved →
// Scheduled → Posted), each playable with notes and buttons; the drafts and machine clips are on the second tab.
import { html, useState, useApi, Button, Seg, act, promptDialog, confirmDialog, navigate, store } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { ago, actorName, dateTime } from '../lib/format.js';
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
  const [where, setWhere] = useState(false); const [showRejected, setShowRejected] = useState(false); const [changing, setChanging] = useState(false);
  if (!data) return html`<div class="page faint">Loading…</div>`;
  if (!data.folder || changing) return html`<${FolderSetup} current=${data.folder} onDone=${() => { setChanging(false); reload(); }} onCancel=${data.folder ? () => setChanging(false) : null} />`;
  const items = data.items.filter((x) => !client || x.clientId === client);
  const rejected = items.filter((x) => x.status === 'rejected');
  const decide = async (x, action) => {
    let note = '';
    if (action === 'changes') { note = await promptDialog({ title: `What should change in "${x.name}"?`, label: 'It goes on the card, in the client log and to the other founder in Team chat', confirm: 'Ask for changes', multiline: true }); if (note == null) return; }
    if (action === 'reject' && !(await confirmDialog({ title: `Reject "${x.name}"?`, text: 'It moves to the client\'s Rejected folder in Drive. You can bring it back from "Rejected" under the board.', confirm: 'Reject' }))) return;
    const ok = { approve: 'Approved: moved to Approved in Drive', changes: 'Changes asked (a hand-off in the Team chat)', reject: 'Rejected: moved to Rejected in Drive', reopen: 'Back to review' }[action];
    try { const u = await act(() => api.post(`/api/review/${x.id}`, { action, note, handoff: action === 'changes' }), { ok }); reload(); if (action === 'approve' && u) setPost(u); } catch { /* shown by act */ }
  };
  const addNote = async (x) => { const v = await promptDialog({ title: `Note on "${x.name.replace(/\.\w+$/, '')}"`, label: 'It stays on the card and goes in the client log', confirm: 'Add note', multiline: true }); if (v && v.trim()) { try { await act(() => api.post(`/api/review/${x.id}`, { action: 'note', note: v }), { ok: 'Note added' }); reload(); } catch { /* shown */ } } };
  const desktop = !!(window.euclidean || store.get().boot?.electron);
  const reveal = (x) => act(() => api.post(`/api/review/${x.id}/reveal`)).catch(() => {});
  const check = () => act(() => api.post('/api/review/scan'), { ok: (r) => (r.added ? `${r.added} new video${r.added > 1 ? 's' : ''} on the board` : r.waiting ? `${r.waiting} video${r.waiting > 1 ? 's are' : ' is'} still copying. ${r.waiting > 1 ? 'They show' : 'It shows'} up in about a minute.` : 'Up to date: nothing new in the For review folders') }).then(reload).catch(() => {});
  const card = (x, st) => html`<div class=${'rv-card' + (open === x.id ? ' open' : '')} key=${x.id}>
    <div class="rv-vid" title=${x.exists ? 'Play' : ''} onClick=${() => x.exists && setOpen(open === x.id ? null : x.id)}>${!x.exists ? html`<span class="rv-missing">The file isn't in its Drive folder any more (moved or deleted).</span>` : open === x.id ? html`<video src=${api.url(`/api/review/${x.id}/media`)} controls autoplay playsinline />` : html`<span><${Icon} name="play" size=${22} /></span>`}</div>
    <div class="rv-meta"><b class="ellipsis" title=${x.name}>${x.name.replace(/\.\w+$/, '')}</b><span class="faint">${x.client} · ${ago(x.addedAt)}${x.decidedBy && st !== 'review' ? ` · ${actorName(x.decidedBy)}` : ''}</span></div>
    ${st === 'scheduled' && x.postAt ? html`<div class="rv-more">${x.postStatus === 'held' ? 'On hold. ' : ''}Posts ${dateTime(x.postAt)}</div>` : null}
    ${(x.notes || []).length > 2 && open !== x.id ? html`<div class="rv-more faint">${x.notes.length - 2} earlier note${x.notes.length - 2 > 1 ? 's' : ''} (open the video to see all)</div>` : null}
    ${(open === x.id ? x.notes || [] : (x.notes || []).slice(-2)).map((n) => html`<div class="rv-note"><b>${actorName(n.by)}</b> ${n.text}</div>`)}
    <div class="rv-acts">
      ${st === 'review' || st === 'changes' ? html`<${Button} size="sm" kind="moss" onClick=${() => decide(x, 'approve')}>Approve</${Button}><${Button} size="sm" kind="ghost" onClick=${() => decide(x, 'changes')}>Changes</${Button}><${Button} size="sm" kind="ghost" icon="x" title="Reject" onClick=${() => decide(x, 'reject')} />` : null}
      ${st === 'approved' ? html`<${Button} size="sm" kind="primary" icon="send" onClick=${() => setPost(x)}>Schedule</${Button}><${Button} size="sm" kind="ghost" title="Move it back to For review" onClick=${() => decide(x, 'reopen')}>Back</${Button}>` : null}
      ${st === 'rejected' ? html`<${Button} size="sm" kind="ghost" icon="refresh" title="Move it back to For review" onClick=${() => decide(x, 'reopen')}>Back to review</${Button}>` : null}
      ${st === 'scheduled' || st === 'posted' ? html`<${Button} size="sm" kind="ghost" icon="calendar" onClick=${() => navigate('/calendar')}>Calendar</${Button}>` : null}
      <span class="grow" /><${Button} size="sm" kind="ghost" icon="edit" title="Add a note" onClick=${() => addNote(x)} />${x.exists && desktop ? html`<${Button} size="sm" kind="ghost" icon="folder" title="Show in its folder" onClick=${() => reveal(x)} />` : null}
    </div></div>`;
  return html`<div class="page rv">
    <div class="rv-head"><div class="grow"><h1>Review</h1><div class="sub">Videos in your Drive's <b>For review</b> folders. Drive syncs every move, so the folders show where each video stands.</div></div>
      <select class="select" style="width:auto" value=${client} onChange=${(e) => setClient(e.target.value)} aria-label="Client"><option value="">All clients</option>${data.clients.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select>
      <${Button} kind="ghost" icon="folder" onClick=${() => setWhere(!where)}>${where ? 'Hide folders' : 'Where do videos go?'}</${Button}>
      <${Button} kind="ghost" icon="refresh" onClick=${check}>Check Drive</${Button}></div>
    ${where ? html`<div class="panel pad rv-where"><div class="row wrap" style="gap:8px"><div class="grow"><b>Drop a finished video in the client's For review folder.</b> <span class="faint">It shows up here about a minute after it finishes copying. Approved ones move to <b>Approved</b>, rejected ones to <b>Rejected</b>, next to it.</span></div><${Button} size="sm" kind="ghost" onClick=${() => setChanging(true)}>Change the Drive folder</${Button}></div>
      <div class="faint rv-path">Drive folder: <span class="selectable">${data.folder}</span></div>
      ${data.clients.length ? data.clients.map((c) => html`<div class="rv-path"><b>${c.name}</b> <span class="selectable faint">${c.folder}</span></div>`) : html`<div class="faint">No active clients yet. Add a client (Clients → New client) and its folder appears here.</div>`}</div>` : null}
    ${!data.clients.length ? html`<div class="notice" style="margin-bottom:12px"><${Icon} name="info" size=${16} /><div>No active clients yet, so there are no For review folders. Add a client on the Clients page and Euclidean makes its folder in Drive.</div></div>` : null}
    <div class="rv-board">${COLS.map(([st, label, tone]) => { const list = items.filter((x) => x.status === st); return html`<div class="rv-col"><div class="rv-colh"><span class=${'badge ' + tone}>${label}</span><span class="faint">${list.length}</span></div>
      ${list.map((x) => card(x, st))}
      ${!list.length ? html`<div class="rv-empty">${{ review: 'Drop videos in a client\'s For review folder in Drive.', changes: 'Videos you asked to change wait here.', approved: 'Approved videos wait here to be scheduled.', scheduled: 'Scheduled posts show here until they go out.', posted: 'Posted videos land here.' }[st]}</div>` : null}</div>`; })}</div>
    ${rejected.length ? html`<div class="rv-rejected"><button class="rv-toggle" onClick=${() => setShowRejected(!showRejected)}>${showRejected ? 'Hide' : 'Show'} rejected (${rejected.length})</button>
      ${showRejected ? html`<div class="rv-rejlist">${rejected.map((x) => card(x, 'rejected'))}</div>` : null}</div>` : null}
    ${post ? html`<${PostVideo} clientId=${post.clientId} file=${post.path} reviewId=${post.id} title=${post.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')} onClose=${() => { setPost(null); reload(); }} />` : null}
  </div>`;
}

// Pick the folder Google Drive for desktop syncs (the same one the footage inbox uses works for both).
function FolderSetup({ current, onDone, onCancel }) {
  const boot = store.get().boot || {};
  const [folder, setFolder] = useState(current || '');
  const desktop = !!(window.euclidean?.pickFolder || boot.electron);
  const choose = async () => { try { const r = await act(() => api.post('/api/system/pick-folder', { title: 'Choose the folder Google Drive syncs', defaultPath: folder || undefined })); if (r?.path) setFolder(r.path); } catch { /* shown */ } };
  const save = async () => { try { const r = await act(() => api.post('/api/review/folder', { folder }), { ok: (x) => `Ready: made ${x.made?.length || 0} For review folder${x.made?.length === 1 ? '' : 's'}` }); if (r?.folder) onDone(); } catch { /* shown */ } };
  return html`<div class="page"><div class="panel pad col" style="gap:12px;max-width:720px">
    <h2>${current ? 'Change the Drive folder' : 'Review videos from your Google Drive'}</h2>
    <p class="muted">Install Google Drive for desktop and pick the folder it syncs. Euclidean makes a <b>For review</b> folder inside each client's folder; drop a finished video there from anywhere (Studio, your editor, your phone) and it shows up here to play, approve, ask for changes or schedule. The footage inbox in Settings can use the same folder.</p>
    <label class="col" style="gap:6px"><span class="eyebrow">The folder Google Drive syncs</span>
      <div class="row" style="gap:6px"><input class="input grow" id="rv-folder" value=${folder} onInput=${(e) => setFolder(e.target.value)} placeholder=${navigator.platform?.startsWith('Win') ? 'G:\\My Drive\\Euclidean' : '/Users/you/Google Drive/Euclidean'} />${desktop ? html`<${Button} kind="ghost" icon="folder" onClick=${choose}>Choose…</${Button}>` : null}</div></label>
    <div class="row" style="gap:8px"><${Button} kind="primary" disabled=${!folder.trim()} onClick=${save}>Use this folder</${Button}>${onCancel ? html`<${Button} kind="ghost" onClick=${onCancel}>Cancel</${Button}>` : html`<${Button} kind="ghost" onClick=${() => navigate('/settings')}>Open Settings instead</${Button}>`}</div>
  </div></div>`;
}
