// Schedule, Requests (/schedule/requests): anyone can ask for the candidate's time; the candidate, owner and admins
// answer Yes, Hold or No. Answers made on the Team page's approvals land here too. The person who asked gets a notice.

import { html, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { relTime, todayKey } from '/js/lib/format.js';
import {
  Page, Button, Segmented, Sheet, Field, Input, Textarea, DateInput, TimeInput, Callout, EmptyState, Skeleton, Badge, Stack, toast, prompt, cx,
} from '/js/ui/index.js';
import { LIVE, whenText, Warnings, StatusBadge, RequestFacts, EventSheet, toneStyle, Meta, movedEnd } from './shared.js';

export default function RequestsPage() {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const mayDecide = session.can('approve');
  const staff = session.can('edit_schedule');
  const [tab, setTab] = useState(staff ? 'waiting' : 'mine');
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(null);
  const r = useApi('/api/schedule/requests', { params: { status: tab }, live: LIVE });
  const items = r.data?.items || [];
  const warnings = r.data?.warnings || [];

  const tabs = staff
    ? [{ value: 'waiting', label: 'Waiting' }, { value: 'decided', label: 'Answered' }, { value: 'mine', label: 'Mine' }]
    : [{ value: 'mine', label: 'My requests' }];

  return html`<${Page} title="Requests" subtitle="Ask for time on the candidate's schedule. Nothing is added until someone says yes."
      actions=${html`<${Button} variant="primary" icon="calendar-plus" onClick=${() => setAsking(true)}>Ask for time<//>`}>
    <div class="sch-requests">
      ${tabs.length > 1 ? html`<${Segmented} label="Which requests" value=${tab} onChange=${setTab} options=${tabs} />` : null}
      ${!r.data ? html`<div class="sch-stack"><${Skeleton} h=${120} /><${Skeleton} h=${120} /></div>`
      : !items.length ? html`<${EmptyState} icon="inbox" title=${tab === 'waiting' ? 'No requests waiting' : tab === 'decided' ? 'Nothing answered yet' : 'You have not asked for anything yet'}
          action=${html`<${Button} icon="calendar-plus" onClick=${() => setAsking(true)}>Ask for time<//>`}>
          ${tab === 'waiting' ? 'When someone asks for the candidate\u2019s time, it shows up here to answer.' : 'Groups, supporters and staff can ask here. You will get a notice when it is answered.'}<//>`
      : html`<ul class="sch-reqlist">${items.map((e) => html`<li>
          <${RequestCard} e=${e} warnings=${warnings.filter((w) => w.event_id === e.id)} mayDecide=${mayDecide && e.status === 'requested'} onOpen=${() => setOpen(e.id)} />
        </li>`)}</ul>`}
    </div>
    <${AskForm} open=${asking} onClose=${() => setAsking(false)} onSent=${() => setTab(staff ? 'waiting' : 'mine')} />
    <${EventSheet} id=${open} onClose=${() => setOpen(null)} onEdit=${() => setOpen(null)} />
  <//>`;
}

function RequestCard({ e, warnings, mayDecide, onOpen }) {
  const [busy, setBusy] = useState('');
  async function decide(decision) {
    let note = null;
    if (decision === 'decline') {
      note = await prompt({ title: 'Say no to this request', body: `${e.requested_by_name || 'The teammate who asked'} gets a notice with your note. Campaign HQ does not contact the group; let them know yourself.`, placeholder: 'She is booked that day. Please thank them for thinking of her.', confirmLabel: 'Say no' });
      if (note === null) return;
    }
    setBusy(decision);
    try {
      await api.post(`/api/schedule/requests/${e.id}/decide`, { decision, note: note || undefined });
      toast(decision === 'confirm' ? 'Added to the schedule' : decision === 'hold' ? 'Held on the schedule' : 'Said no. The teammate who asked was told.', { tone: 'good' });
    } finally { setBusy(''); }
  }
  const req = e.request || {};
  return html`<article class=${cx('sch-req', `sch-req--${e.status}`)} style=${toneStyle(e.tone)}>
    <header class="sch-req__head">
      <div>
        <h3 class="sch-req__title"><button type="button" class="sch-linkbtn" onClick=${onOpen}>${e.title}</button></h3>
        <p class="sch-req__when"><${Meta} parts=${[whenText(e), e.location]} /></p>
      </div>
      ${e.status === 'requested' ? html`<${Badge} tone="info">Waiting<//>` : e.status === 'confirmed' ? html`<${Badge} tone="good">Yes<//>` : html`<${StatusBadge} e=${e} />`}
    </header>
    <${Warnings} items=${warnings} />
    <${RequestFacts} r=${req} by=${e.requested_by_name} />
    ${e.decided_by_name ? html`<p class="sch-muted">Answered by ${e.decided_by_name}${e.decided_at ? ` ${relTime(e.decided_at)}` : ''}${e.decision_note ? `: “${e.decision_note}”` : ''}</p>` : null}
    <footer class="sch-req__foot">
      <span class="sch-muted">Asked ${relTime(e.created_at)}</span>
      ${mayDecide ? html`<${Stack} row gap=${2} wrap>
          <${Button} variant="primary" icon="check" loading=${busy === 'confirm'} disabled=${!!busy} onClick=${() => decide('confirm')}>Yes, add it<//>
          <${Button} icon="pause" loading=${busy === 'hold'} disabled=${!!busy} onClick=${() => decide('hold')}>Hold the time<//>
          <${Button} variant="ghost" icon="x" loading=${busy === 'decline'} disabled=${!!busy} onClick=${() => decide('decline')}>No, decline<//>
        <//>` : null}
    </footer>
  </article>`;
}

function blank() {
  return {
    title: '', date: '', start_time: '18:00', end_time: '19:00', location: '', address: '',
    organization: '', contact_name: '', contact_email: '', contact_phone: '', what: '', her_role: '', crowd: '', others: '', press: '', flexible: '', answer_by: '', notes: '',
  };
}

function AskForm({ open, onClose, onSent }) {
  const [f, setF] = useState(blank);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  async function send() {
    // Said out loud rather than a button that does nothing.
    if (!f.title.trim()) return setErr('Please type what it is.');
    if (!f.date) return setErr('Please pick a date.');
    setBusy(true); setErr(null);
    try {
      await api.post('/api/schedule/requests', { ...f, type_key: 'other' }, { quiet: true });
      toast('Request sent. You will get a notice when it is answered.', { tone: 'good' });
      setF(blank());
      onSent?.();
      onClose();
    } catch (e) {
      setErr(e.message || 'That could not be sent.');
    } finally { setBusy(false); }
  }
  const footer = html`<${Stack} row gap=${2}><${Button} variant="primary" onClick=${send} disabled=${busy}>Send the request<//><${Button} variant="ghost" onClick=${onClose}>Cancel<//><//>`;
  return html`<${Sheet} open=${open} onClose=${onClose} title="Ask for the candidate's time" subtitle="Tell us what it is and who is asking. Staff will answer." size="lg" footer=${footer}>
    <div class="sch-form">
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <${Field} label="What is it?"><${Input} value=${f.title} onInput=${set('title')} placeholder="Spring meeting of the Elm Street block club" maxLength=${200} autofocus onEnter=${send} /><//>
      <div class="sch-grid3">
        <${Field} label="Date"><${DateInput} value=${f.date} onChange=${set('date')} min=${todayKey()} /><//>
        <${Field} label="Starts"><${TimeInput} value=${f.start_time} onChange=${(v) => setF((s) => ({ ...s, start_time: v, end_time: movedEnd(s, v) }))} step=${900} /><//>
        <${Field} label="Ends"><${TimeInput} value=${f.end_time} onChange=${set('end_time')} step=${900} /><//>
      </div>
      <div class="sch-grid2">
        <${Field} label="Place" optional><${Input} value=${f.location} onInput=${set('location')} maxLength=${200} /><//>
        <${Field} label="Address" optional><${Input} value=${f.address} onInput=${set('address')} maxLength=${300} /><//>
      </div>
      <${Field} label="Group or host" optional><${Input} value=${f.organization} onInput=${set('organization')} maxLength=${200} /><//>
      <div class="sch-grid3">
        <${Field} label="Contact name" optional><${Input} value=${f.contact_name} onInput=${set('contact_name')} maxLength=${120} /><//>
        <${Field} label="Contact email" optional><${Input} type="email" value=${f.contact_email} onInput=${set('contact_email')} maxLength=${200} /><//>
        <${Field} label="Contact phone" optional><${Input} type="tel" value=${f.contact_phone} onInput=${set('contact_phone')} maxLength=${40} /><//>
      </div>
      <${Field} label="What happens there?" optional><${Textarea} value=${f.what} onInput=${set('what')} rows=${3} maxLength=${2000} autosize /><//>
      <div class="sch-grid2">
        <${Field} label="What would she do?" optional hint="Speak, take questions, just say hello."><${Input} value=${f.her_role} onInput=${set('her_role')} maxLength=${500} /><//>
        <${Field} label="How many people?" optional><${Input} value=${f.crowd} onInput=${set('crowd')} maxLength=${200} /><//>
      </div>
      <div class="sch-grid2">
        <${Field} label="Who else is coming?" optional><${Input} value=${f.others} onInput=${set('others')} maxLength=${500} /><//>
        <${Field} label="Press?" optional><${Input} value=${f.press} onInput=${set('press')} maxLength=${300} /><//>
      </div>
      <div class="sch-grid2">
        <${Field} label="Is the time flexible?" optional><${Input} value=${f.flexible} onInput=${set('flexible')} placeholder="Any weekday evening that week" maxLength=${300} /><//>
        <${Field} label="We need an answer by" optional><${DateInput} value=${f.answer_by} onChange=${set('answer_by')} min=${todayKey()} /><//>
      </div>
      <${Field} label="Anything else" optional><${Textarea} value=${f.notes} onInput=${set('notes')} rows=${2} maxLength=${2000} autosize /><//>
    </div>
  <//>`;
}
