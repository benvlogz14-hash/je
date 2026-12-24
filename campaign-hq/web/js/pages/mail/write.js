// Writing email on the Emails page: the Reply box under a conversation, and the window for a new email or one to pass
// on. Nothing is sent until the person presses Send, always from one of their own addresses. A practice or sample
// address keeps the message here and says so.

import { html, useState } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import { bytes } from '/js/lib/format.js';
import { Button, Callout, Checkbox, Field, Input, Segmented, Select, Sheet, Textarea, confirm, toast } from '/js/ui/index.js';
import { Attach, PeopleInput, linked, useAttached } from './parts.js';

// What was typed and not sent yet, per conversation, so looking at another one does not lose it.
const drafts = new Map();

const said = (v) => (v.practice
  ? toast('Practice: nothing was really sent. Your message is in the conversation.', { tone: 'info' })
  : toast('Sent', { tone: 'good' }));

export const boxName = (b) => (b.label ? `${b.label} (${b.address})` : b.address);

/** "Answering from Campaign (x@y)", in that address's color. Only with more than one address. */
function From({ t }) {
  return html`<p class="mail-from" data-mailc=${t.mailbox_color}>Answering from <b>${t.mailbox_label ? `${t.mailbox_label} (${t.mailbox_address})` : t.mailbox_address}</b></p>`;
}

function Practice() {
  return html`<p class="mail-muted mail-write__note">Practice address: nothing you write here is really sent.</p>`;
}

function Problem({ text }) {
  return text ? html`<${Callout} tone="bad" icon="circle-alert">${linked(text)}<//>` : null;
}

/** Answering a conversation: what both Reply boxes need. `t` is the reply from /api/mail/threads/<key>. */
function useReply(t, onSent) {
  const [body, setBody] = useState(drafts.get(t.key) || '');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const files = useAttached();
  const type = (v) => { setBody(v); if (v) drafts.set(t.key, v); else drafts.delete(t.key); };
  const r = t.reply || { to: [], all_to: [], all_cc: [] };
  const more = r.all_to.length + r.all_cc.length > r.to.length;
  const ready = !!body.trim() || files.list.length > 0;
  const send = async () => {
    if (!ready || busy) return;
    setErr('');
    setBusy(true);
    try {
      const v = await api.post(`/api/mail/threads/${t.key}/reply`, { body, all: all && more, files: await files.pack() }, { quiet: true });
      type('');
      files.clear();
      said(v);
      onSent(v);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return { body, type, all: all && more, setAll, busy, err, files, more, ready, send, to: all && more ? r.all_to : r.to, cc: all && more ? r.all_cc : [], none: !r.to.length };
}

/** The Reply box at the bottom of an open conversation. */
export function ReplyBox({ t, many, onSent }) {
  const w = useReply(t, onSent);
  if (!t.can_send) {
    return html`<section class="mail-write" aria-label="Reply"><${Callout} tone="info" icon="mail">${t.why_not_send}<//></section>`;
  }
  if (w.none) return html`<section class="mail-write" aria-label="Reply"><p class="mail-muted">This email has no address to answer.</p></section>`;
  return html`<section class="mail-write" aria-label="Reply">
    ${w.more && html`<${Segmented} size="sm" value=${w.all ? 'all' : 'one'} onChange=${(v) => w.setAll(v === 'all')}
      options=${[{ value: 'one', label: 'Reply' }, { value: 'all', label: 'Reply all' }]} />`}
    ${many && html`<${From} t=${t} />`}
    <dl class="mail-write__who">
      ${!many && html`<dt>From</dt><dd>${t.mailbox_address}</dd>`}
      <dt>To</dt><dd>${w.to.join(', ')}</dd>
      ${w.cc.length > 0 && html`<dt>Copy to</dt><dd>${w.cc.join(', ')}</dd>`}
    </dl>
    <${Textarea} value=${w.body} onInput=${w.type} rows=${4} autosize placeholder="Write your answer" aria-label="Your answer" />
    ${t.practice && html`<${Practice} />`}
    <${Problem} text=${w.err} />
    <${Attach} files=${w.files}><${Button} variant="primary" icon="send" loading=${w.busy} disabled=${!w.ready} onClick=${w.send}>Send<//><//>
  </section>`;
}

/** The plain Reply window: who it goes to, the message, Attach, Send. */
export function SimpleReply({ t, many, onClose, onSent }) {
  const w = useReply(t, (v) => { onSent(v); onClose(); });
  return html`<${Sheet} open onClose=${onClose} title="Reply" dismissible=${!w.busy} class="smail-write"
    footer=${html`<${Button} size="lg" variant="primary" icon="send" loading=${w.busy} disabled=${!w.ready} onClick=${w.send}>Send<//><${Button} size="lg" variant="ghost" disabled=${w.busy} onClick=${onClose}>Cancel<//>`}>
    <div class="mail-sheet">
      ${many && html`<${From} t=${t} />`}
      <p class="smail-to">To <b>${[...w.to, ...w.cc].join(', ')}</b></p>
      ${w.more && html`<${Checkbox} label="Send to everyone on this email" checked=${w.all} onChange=${w.setAll} />`}
      <${Textarea} value=${w.body} onInput=${w.type} rows=${7} autosize placeholder="Write your answer here" aria-label="Your answer" data-autofocus="" />
      <${Attach} files=${w.files} size="lg" />
      ${t.practice && html`<${Practice} />`}
      <${Problem} text=${w.err} />
    </div>
  <//>`;
}

/** The New email window. `boxes` are the person's addresses; `from` is the one to start with. `pass`: an email to
 *  forward (`{ m, subject }`). `simple`: only To, Subject, message, Attach and Send. */
export function NewEmail({ boxes, from, pass, simple, onClose, onSent }) {
  const can = boxes.filter((b) => b.can_send);
  const cannot = boxes.filter((b) => !b.can_send);
  const [box, setBox] = useState((can.find((b) => b.id === from) || can[0]).id);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [copy, setCopy] = useState(false);
  const [subject, setSubject] = useState(pass ? `Fwd: ${(pass.subject || '').replace(/^(fwd?|fw):\s*/i, '')}`.slice(0, 300) : '');
  const [body, setBody] = useState('');
  const theirs = pass && pass.m.can_open ? pass.files : [];
  const [keep, setKeep] = useState(theirs.map((f) => f.index));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const files = useAttached();
  const mine = can.find((b) => b.id === box) || can[0];
  const ready = !!to.trim() && (!!body.trim() || !!pass || files.list.length > 0);
  const close = async () => {
    if (busy) return;
    if ((body.trim() || files.list.length) && !(await confirm({ title: 'Throw this email away?', body: 'It has not been sent.', confirmLabel: 'Throw it away', cancelLabel: 'Keep writing', danger: true }))) return;
    onClose();
  };
  const send = async () => {
    setErr('');
    setBusy(true);
    try {
      const v = await api.post('/api/mail/send', { mailbox_id: mine.id, to, cc, subject, body, files: await files.pack(),
        ...(pass ? { forward_of: pass.m.id, keep } : {}) }, { quiet: true });
      said(v);
      onSent(v);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const size = simple ? 'lg' : undefined;
  const sendButton = html`<${Button} size=${size} variant="primary" icon="send" loading=${busy} disabled=${!ready} onClick=${send}>Send<//>`;
  const cancel = html`<${Button} size=${size} variant="ghost" disabled=${busy} onClick=${close}>Cancel<//>`;
  return html`<${Sheet} open onClose=${close} title=${pass ? 'Forward this email' : 'New email'} class=${simple ? 'smail-write' : undefined}
    footer=${simple ? html`${sendButton}${cancel}` : html`${cancel}${sendButton}`}>
    <div class="mail-sheet">
      ${(can.length > 1 || (!simple && cannot.length > 0)) && html`<${Field} label="From" hint=${!simple && cannot.length ? `${cannot.map((b) => b.address).join(', ')} can only be read here. Connect with an app password to send from it.` : undefined}>
        <div class="mail-fromsel" data-mailc=${boxes.length > 1 ? mine.color : undefined}><${Select} value=${box} onChange=${setBox} aria-label="From" options=${can.map((b) => ({ value: b.id, label: boxName(b) }))} /></div>
      <//>`}
      <${Field} label="To" hint=${simple ? undefined : 'Start typing a name you write with, or an address. Put commas between several.'}><${PeopleInput} value=${to} onInput=${setTo} autofocus /><//>
      ${!simple && (copy ? html`<${Field} label="Copy to" optional><${PeopleInput} value=${cc} onInput=${setCc} /><//>`
        : html`<button type="button" class="mail-linkbtn mail-addcc" onClick=${() => setCopy(true)}>Add people to copy</button>`)}
      <${Field} label="Subject"><${Input} value=${subject} onInput=${setSubject} maxLength=${300} /><//>
      <${Field} label=${pass ? 'Your message (you can leave it empty)' : 'Message'}><${Textarea} value=${body} onInput=${setBody} rows=${pass ? 4 : 8} autosize /><//>
      ${pass && html`<div class="mail-pass"><p class="mail-muted">The email from ${pass.m.from_name || pass.m.from_addr} goes along under your message.</p>
        ${theirs.map((f) => html`<${Checkbox} key=${f.index} label=${f.name} hint=${bytes(f.size)} checked=${keep.includes(f.index)}
          onChange=${(on) => setKeep(on ? [...keep, f.index] : keep.filter((x) => x !== f.index))} />`)}</div>`}
      <${Attach} files=${files} size=${size} />
      ${mine.practice && html`<${Practice} />`}
      <${Problem} text=${err} />
    </div>
  <//>`;
}

/** What Forward needs from an open conversation: the newest email someone else wrote, and its files. */
export async function toPass(t) {
  const m = [...t.messages].reverse().find((x) => !x.sent) || t.messages[t.messages.length - 1];
  const files = m.files_known ? m.files : (await api.get(`/api/mail/messages/${m.id}/files`)).items;
  return { m, files: files.filter((f) => !f.program), subject: m.subject || t.subject };
}
