// Approval Center: one focused queue for clips and AI-drafted messages. Keyboard-first.
import { html, useState, useEffect, useRef, useApi, Button, HoldButton, Empty, Seg, StatusBadge, act, navigate, promptDialog, confirmDialog, toast, store } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { dur, ago, providerLabel } from '../lib/format.js';
import { ClipPlayer } from './clip.js';

// "comms:footage_request" → "Client message: footage request"; "prospecting" → "First contact"; plain words everywhere.
const CATS = { routine: 'Routine update', prospecting: 'First contact', unknown_contact: 'New contact', pricing: 'Pricing', commitment: 'A promise or date', complaint: 'Complaint', contract: 'Contract', sensitive: 'Sensitive', report: 'Weekly report', bot_draft: 'Bot draft', followup: 'Follow-up', outreach: 'Outreach' };
export function catLabel(c) { const k = String(c || ''); if (k.startsWith('comms:')) return `Client message: ${k.slice(6).replace(/_/g, ' ')}`; return CATS[k] || k.replace(/[_:]/g, ' ') || 'Message'; }
const needsHold = (a) => a.category === 'prospecting' || a.contactRole === 'prospect';
function whyHeld(a) {
  const s = store.get().boot?.settings || {};
  if (needsHold(a)) return 'This is a first message to a prospect, so a founder always sends it. Hold the button to send.';
  if (s.outreach?.draftsOnly !== false && (a.ref?.aiGenerated || ['autopilot', 'system', 'hal', 'agent', 'scheduler'].includes(a.ref?.createdBy))) return 'Drafts only is on (Outreach → Autopilot settings), so nothing Euclidean writes by itself goes out until you approve it.';
  if (a.contactRole === 'unknown' || (!a.client && a.contactRole !== 'founder')) return "This person isn't linked to a client yet, so a founder checks it first.";
  return `Held because it's marked "${catLabel(a.category)}", which always waits for a founder.`;
}

export function Approvals() {
  const { data, reload } = useApi('/api/approvals', ['approval', 'clips', 'message']);
  const [kind, setKind] = useState('all');
  const [sel, setSel] = useState(0);
  const [feedback, setFeedback] = useState('');
  const fbRef = useRef(null);
  const started = useRef(Date.now());
  const items = (data || []).filter((a) => kind === 'all' || a.kind === kind);
  const cur = items[Math.min(sel, items.length - 1)];
  useEffect(() => { if (sel >= items.length && items.length) setSel(items.length - 1); }, [items.length]);
  useEffect(() => setFeedback(''), [cur?.id]);
  // Review time is logged so Finance can show real founder hours per client.
  useEffect(() => () => { const min = Math.round((Date.now() - started.current) / 60000); if (min >= 1) api.post('/api/timelogs', { minutes: min, note: 'Approval session', clientId: null }).catch(() => {}); }, []);

  const decideClip = async (decision, note) => { if (!cur) return; await act(() => api.post(`/api/clips/${cur.refId}/decide`, { decision, note }), { ok: decision === 'approve' ? 'Approved' : decision === 'reject' ? 'Rejected' : 'Revision requested', sound: decision === 'approve' ? 'success' : 'tap' }).catch(() => {}); reload(); };
  const testMode = store.get().boot?.settings?.environment !== 'production';
  const approveMsg = async (body) => { if (!cur) return; await act(() => api.post(`/api/messages/${cur.refId}/approve`, body ? { body } : {}), { ok: testMode ? 'Approved. Test mode: it goes to your sandbox address, not to them.' : 'Approved and sending', sound: 'send' }).catch(() => {}); reload(); };
  const discardMsg = async () => { if (!cur) return; await act(() => api.post(`/api/messages/${cur.refId}/discard`), { ok: 'Discarded. It was not sent.', sound: 'tap' }).catch(() => {}); reload(); };
  // Reject everything in the list you're looking at (All, Videos or Messages): clips are rejected, message drafts discarded (never sent).
  const [busy, setBusy] = useState(null);
  const rejectAll = async () => {
    const list = [...items]; if (!list.length) return;
    const nClips = list.filter((a) => a.kind === 'clip').length, nMsgs = list.length - nClips;
    const what = [nClips ? `${nClips} video${nClips > 1 ? 's' : ''}` : '', nMsgs ? `${nMsgs} message draft${nMsgs > 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ');
    if (!(await confirmDialog({ title: `Reject all ${list.length}?`, text: `This rejects ${what}.${nClips ? ' Rejected videos leave the queue (you can still find them in Production).' : ''}${nMsgs ? ' Message drafts are discarded without sending.' : ''}`, confirm: `Reject all ${list.length}`, kind: 'coral' }))) return;
    let done = 0, failed = 0;
    for (const a of list) {
      setBusy(`Rejecting ${done + failed + 1} of ${list.length}…`);
      try { if (a.kind === 'clip') await api.post(`/api/clips/${a.refId}/decide`, { decision: 'reject' }); else await api.post(`/api/messages/${a.refId}/discard`); done++; } catch { failed++; }
    }
    setBusy(null); play('tap'); toast(failed ? `Rejected ${done}; ${failed} couldn't be rejected` : `Rejected all ${done}`, { kind: failed ? 'warn' : 'success' }); reload();
  };

  useEffect(() => {
    const k = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); play('tap'); setSel((s) => Math.min(items.length - 1, s + 1)); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); play('tap'); setSel((s) => Math.max(0, s - 1)); }
      else if (!cur) return;
      else if (e.key === 'a') { e.preventDefault(); if (cur.kind === 'clip') decideClip('approve'); else if (needsHold(cur)) toast('First messages to prospects need the hold button: press and hold "Hold to approve and send".', { kind: 'info' }); else approveMsg(); }
      else if (e.key === 'r' && cur.kind === 'clip') { e.preventDefault(); fbRef.current?.focus(); }
      else if (e.key === 'x') { e.preventDefault(); cur.kind === 'clip' ? decideClip('reject') : discardMsg(); }
      else if (e.key === ' ' && cur.kind === 'clip') { e.preventDefault(); const v = document.querySelector('.stage video'); if (v) v.paused ? v.play() : v.pause(); }
    };
    const k0 = k; const kk = (e) => { if (document.body.dataset.screen && document.body.dataset.screen !== '/approvals') return; k0(e); }; window.addEventListener('keydown', kk); return () => window.removeEventListener('keydown', kk);
  }, [cur?.id, items.length]);

  if (data && !data.length) return html`<div class="page"><div class="page-head"><div class="grow"><h1>Approvals</h1></div></div><div class="panel"><${Empty} icon="approvals" title="You're all caught up">New clips and AI-drafted messages land here when they need a decision. Political content and first-touch outreach always do.</${Empty}></div></div>`;
  return html`<div class="review">
    <aside class="review-list" data-animate>
      <div style="padding:10px 8px 8px" class="col"><div class="row"><h2 class="grow">Approvals</h2><span class="badge coral">${(data || []).length}</span></div>
        <${Button} size="sm" kind="ghost" icon="x" disabled=${!items.length || !!busy} onClick=${rejectAll} title="Reject every item in this list">${busy || `Reject all ${items.length || ''}`}</${Button}>
        <${Seg} value=${kind} onChange=${(v) => { setKind(v); setSel(0); }} options=${[{ value: 'all', label: 'All' }, { value: 'clip', label: 'Videos' }, { value: 'message', label: 'Messages' }]} /></div>
      ${!items.length ? html`<div class="faint" style="padding:12px;font-size:var(--fs-sm)">Nothing in ${kind === 'clip' ? 'Videos' : 'Messages'} right now.</div>` : null}
      ${items.map((a, i) => html`<div class=${'review-item' + (a === cur ? ' on' : '')} key=${a.id} onClick=${() => { play('tap'); setSel(i); }}>
        ${a.kind === 'clip' ? html`<div class="th" style=${a.ref?.current ? { backgroundImage: `url(${api.url(`/api/clips/${a.refId}/thumb`)})` } : {}} />` : html`<div class="avatar sm" style="background:var(--lav-soft);color:var(--lav-ink)"><${Icon} name=${a.channel === 'email' ? 'mail' : 'messages'} size=${14} /></div>`}
        <div class="grow" style="min-width:0"><div class="ellipsis" style="font-weight:600;font-size:var(--fs-sm)">${a.kind === 'clip' ? `#${a.ref.ref} ${a.title}` : a.title}</div>
          <div class="faint ellipsis" style="font-size:var(--fs-xs)">${a.client || a.contact || ''} · ${a.stage === 'client' ? 'waiting on client' : a.kind === 'clip' ? (a.qc && !a.qc.passed ? 'QC issues' : 'ready') : needsHold(a) ? 'First contact' : catLabel(a.category)} · ${ago(a.createdAt)}</div></div></div>`)}
    </aside>
    <div class="stage">
      ${!cur ? null : cur.kind === 'clip' ? html`<${ClipPlayer} clip=${cur.ref} />` : html`<div class="panel" style="max-width:560px;width:100%;padding:22px">
        <div class="row wrap" style="margin-bottom:12px"><span class="badge lav"><${Icon} name="sparkle" size=${11} />${cur.ref.aiGenerated ? `Drafted by ${providerLabel(cur.ref.agent) || (String(cur.category).startsWith('comms:') ? 'Client messages' : 'Euclidean')}` : 'Written by a founder'}</span><span class="badge outline">${cur.channel === 'email' ? 'Email' : 'SMS'}</span><span class="badge gold">${needsHold(cur) ? 'First contact' : catLabel(cur.category)}</span></div>
        ${cur.note ? html`<div class="notice" style="margin-bottom:10px"><${Icon} name="info" size=${16} /><div class="selectable">${cur.note}</div></div>` : null}
        <div class="faint" style="font-size:var(--fs-sm)">To ${cur.contact || 'someone no longer in your contacts'}</div>${cur.subject ? html`<h3 style="margin:6px 0">${cur.subject}</h3>` : null}
        <div class="bubble selectable" style="max-width:100%;margin-top:10px;background:var(--bubble-ai);border-color:var(--lav-line);white-space:pre-wrap">${cur.body}</div>
        ${cur.ref.attachments?.length ? html`<div class="row wrap" style="margin-top:8px">${cur.ref.attachments.map((f) => html`<span class="badge outline"><${Icon} name="paperclip" size=${11} />${f.name}</span>`)}</div>` : null}</div>`}
      <div class="kbd-hints" style="position:absolute;bottom:12px;left:0;right:0;justify-content:center"><span><kbd>J</kbd>/<kbd>K</kbd> move</span><span><kbd>A</kbd> approve</span>${cur?.kind === 'clip' ? html`<span><kbd>R</kbd> request changes</span><span><kbd>Space</kbd> play</span>` : null}<span><kbd>X</kbd> ${cur?.kind === 'clip' ? 'reject' : 'discard'}</span></div>
    </div>
    <aside class="review-side">
      ${!cur ? null : cur.kind === 'clip' ? html`
        <div><div class="faint" style="font-size:var(--fs-sm)">${cur.client} · #${cur.ref.ref}</div><h2 style="margin-top:3px">${cur.ref.title}</h2></div>
        <div class="row wrap"><${StatusBadge} status=${cur.ref.status} />${cur.stage === 'client' ? html`<span class="badge lav">Waiting on client</span>` : null}<span class="badge outline tnum">${dur(cur.ref.current?.duration)}</span>${cur.ref.method === 'ai' ? html`<span class="badge lav">${providerLabel(cur.ref.agent)}</span>` : html`<span class="badge">Heuristic</span>`}</div>
        ${cur.ref.hook ? html`<div><div class="eyebrow">Hook</div><div style="margin-top:3px">${cur.ref.hook}</div></div>` : null}
        ${cur.ref.caption ? html`<div><div class="eyebrow">Caption</div><div style="margin-top:3px" class="muted selectable">${cur.ref.caption}</div></div>` : null}
        ${cur.qc ? html`<div class="col" style="gap:5px"><div class="eyebrow">Technical QC</div>${cur.qc.issues.length ? cur.qc.issues.map((i) => html`<div class="qc-item"><${Icon} name=${i.level === 'error' ? 'alert' : 'info'} size=${14} style=${{ color: i.level === 'error' ? 'var(--coral)' : 'var(--gold)' }} />${i.text}</div>`) : html`<div class="qc-item"><${Icon} name="check" size=${14} style="color:var(--moss)" />All checks passed</div>`}</div>` : null}
        <div class="divider" />
        ${cur.stage === 'client' ? html`<div class="notice lav"><${Icon} name="info" size=${16} />The client has the review link. You can still approve on their behalf, for example after a phone call.</div>` : null}
        <div class="col" style="gap:8px">
          <${Button} kind="moss" size="lg" icon="check" onClick=${() => decideClip('approve')}>${cur.stage === 'client' ? 'Approve for client' : 'Approve'}</${Button}>
          <textarea ref=${fbRef} class="textarea" id="ap-feedback" rows="3" placeholder="What should change? Plain words work: 'tighten the start, captions smaller, no hook'" value=${feedback} onInput=${(e) => setFeedback(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && feedback.trim()) decideClip('changes', feedback); if (e.key === 'Escape') e.target.blur(); }} />
          <div class="row"><${Button} kind="gold" icon="wand" class="grow" disabled=${!feedback.trim()} onClick=${() => decideClip('changes', feedback)}>Request changes</${Button}><${Button} kind="ghost" icon="x" onClick=${() => decideClip('reject')}>Reject</${Button}></div>
          <${Button} kind="ghost" size="sm" icon="external" onClick=${() => navigate(`/production?clip=${cur.refId}`)}>Open full detail</${Button}>
        </div>` : html`
        <div><div class="faint" style="font-size:var(--fs-sm)">${cur.client || 'No client'}</div><h2 style="margin-top:3px">${cur.title}</h2></div>
        <div class="notice gold"><${Icon} name="hand" size=${16} /><div>${whyHeld(cur)}</div></div>
        <div class="col" style="gap:8px">
          ${needsHold(cur) ? html`<${HoldButton} kind="moss" size="lg" icon="send" onConfirm=${() => approveMsg()}>Hold to approve and send</${HoldButton}>` : html`<${Button} kind="moss" size="lg" icon="send" onClick=${() => approveMsg()}>Approve and send</${Button}>`}
          ${testMode ? html`<div class="faint" style="font-size:var(--fs-xs);text-align:center">Test mode is on: an approved message goes to your sandbox address (Settings → General), never to ${cur.contact || 'them'}.</div>` : null}
          <${Button} kind="ghost" icon="edit" onClick=${async () => { const v = await promptDialog({ title: 'Edit before sending', value: cur.body, multiline: true, confirm: 'Approve and send' }); if (v != null) approveMsg(v); }}>Edit, then send</${Button}>
          <${Button} kind="ghost" icon="trash" onClick=${discardMsg}>Discard</${Button}>
          <${Button} kind="ghost" size="sm" icon="messages" onClick=${() => navigate(`/messages/${cur.ref.conversationId}`)}>Open conversation</${Button}>
        </div>`}
    </aside></div>`;
}
