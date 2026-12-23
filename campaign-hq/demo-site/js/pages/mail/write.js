// Writing email on the Emails page: the Reply box under a conversation and the New email window. Nothing is sent until
// the person presses Send, always from one of their own addresses. A practice or sample address keeps the message here
// and says so.

import { html, useState } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { Button, Callout, Field, Input, Segmented, Select, Sheet, Textarea, toast } from '../../ui/index.js';

// What was typed and not sent yet, per conversation, so looking at another one does not lose it.
const drafts = new Map();

const said = (v) => (v.practice
  ? toast('Practice: nothing was really sent. Your message is in the conversation.', { tone: 'info' })
  : toast('Sent', { tone: 'good' }));

function Practice() {
  return html`<p class="mail-muted mail-write__note">Practice address: nothing you write here is really sent.</p>`;
}

/** The Reply box at the bottom of an open conversation. `t` is the reply from /api/mail/threads/<key>. */
export function ReplyBox({ t, onSent }) {
  const [body, setBody] = useState(drafts.get(t.key) || '');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const type = (v) => { setBody(v); if (v) drafts.set(t.key, v); else drafts.delete(t.key); };
  if (!t.can_send) {
    return html`<section class="mail-write" aria-label="Reply"><${Callout} tone="info" icon="mail">${t.why_not_send}<//></section>`;
  }
  const r = t.reply || { to: [], all_to: [], all_cc: [] };
  const more = r.all_to.length + r.all_cc.length > r.to.length;
  const to = all ? r.all_to : r.to;
  if (!r.to.length) return html`<section class="mail-write" aria-label="Reply"><p class="mail-muted">This email has no address to answer.</p></section>`;
  const send = async () => {
    setErr('');
    setBusy(true);
    try {
      const v = await api.post(`/api/mail/threads/${t.key}/reply`, { body, all: all && more }, { quiet: true });
      type('');
      said(v);
      onSent();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return html`<section class="mail-write" aria-label="Reply">
    ${more && html`<${Segmented} size="sm" value=${all ? 'all' : 'one'} onChange=${(v) => setAll(v === 'all')}
      options=${[{ value: 'one', label: 'Reply' }, { value: 'all', label: 'Reply all' }]} />`}
    <dl class="mail-write__who">
      <dt>From</dt><dd>${t.mailbox_address}</dd>
      <dt>To</dt><dd>${to.join(', ')}</dd>
      ${all && more && r.all_cc.length > 0 && html`<dt>Copy to</dt><dd>${r.all_cc.join(', ')}</dd>`}
    </dl>
    <${Textarea} value=${body} onInput=${type} rows=${4} autosize placeholder="Write your answer" aria-label="Your answer" />
    ${t.practice && html`<${Practice} />`}
    ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
    <div><${Button} variant="primary" icon="send" loading=${busy} disabled=${!body.trim()} onClick=${send}>Send<//></div>
  </section>`;
}

/** The New email window. `boxes` are the person's addresses; `from` is the one to start with. */
export function NewEmail({ boxes, from, onClose, onSent }) {
  const can = boxes.filter((b) => b.can_send);
  const cannot = boxes.filter((b) => !b.can_send);
  const [box, setBox] = useState((can.find((b) => b.id === from) || can[0]).id);
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const mine = can.find((b) => b.id === box) || can[0];
  const send = async () => {
    setErr('');
    setBusy(true);
    try {
      const v = await api.post('/api/mail/send', { mailbox_id: mine.id, to, subject, body }, { quiet: true });
      said(v);
      onSent(v);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title="New email"
    footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="send" loading=${busy} disabled=${!to.trim() || !body.trim()} onClick=${send}>Send<//>`}>
    <div class="mail-sheet">
      <${Field} label="From" hint=${cannot.length ? `${cannot.map((b) => b.address).join(', ')} can only be read here. Connect with an app password to send from it.` : undefined}>
        <${Select} value=${box} onChange=${setBox} options=${can.map((b) => ({ value: b.id, label: b.address }))} />
      <//>
      <${Field} label="To" hint="Put commas between addresses. Up to 50 people."><${Input} value=${to} onInput=${setTo} placeholder="name@example.com" autocomplete="off" inputmode="email" /><//>
      <${Field} label="Subject"><${Input} value=${subject} onInput=${setSubject} maxLength=${300} /><//>
      <${Field} label="Message"><${Textarea} value=${body} onInput=${setBody} rows=${8} autosize /><//>
      ${mine.practice && html`<${Practice} />`}
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
    </div>
  <//>`;
}
