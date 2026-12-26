// Writing email on the Emails page: the Reply box under a conversation, and the window for a new email or one to pass
// on. Nothing is sent until the person presses Send, always from one of their own addresses. A practice or sample
// address keeps the message here and says so.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import { bytes } from '/js/lib/format.js';
import { Button, Callout, Checkbox, Field, Input, Segmented, Select, Sheet, Textarea, confirm, toast } from '/js/ui/index.js';
import { Attach, PeopleInput, linked, useAttached } from './parts.js';

// What was typed and not sent yet: one per conversation and one for a new email, kept on this computer by the
// program (only for the person who typed it), so it is still there after the app is closed.
const drafts = new Map();
const savers = new Map();
let waiting = 0;

/** Saves a moment after the typing stops; null forgets the draft right away. */
function keepDraft(key, value) {
  clearTimeout(savers.get(key));
  const url = `/api/mail/drafts/${key}`;
  if (!value) {
    drafts.delete(key);
    api.del(url, null, { quiet: true }).catch(() => {});
    return;
  }
  drafts.set(key, value);
  savers.set(key, setTimeout(() => api.put(url, value, { quiet: true }).catch(() => {}), 500));
}

/** Puts back what was kept, once. `fill` gets the draft; typing that started meanwhile wins (it sees to that itself). */
function useKept(key, fill) {
  const done = useRef(false);
  useEffect(() => {
    if (!key || done.current) return;
    done.current = true;
    if (drafts.has(key)) { fill(drafts.get(key)); return; }
    api.get(`/api/mail/drafts/${key}`, null, { quiet: true }).then((v) => { if (v.draft) fill(v.draft); }, () => {});
  }, [key]);
}

const leaving = (e) => { if (waiting) { e.preventDefault(); e.returnValue = ''; } };

/** A short wait after Send, with Undo. Resolves false when the person took it back. */
function holdSend() {
  return new Promise((resolve) => {
    if (!waiting) window.addEventListener('beforeunload', leaving);
    waiting += 1;
    let close = () => {};
    const end = (go) => {
      clearTimeout(timer);
      close();
      waiting -= 1;
      if (!waiting) window.removeEventListener('beforeunload', leaving);
      resolve(go);
    };
    const timer = setTimeout(() => end(true), HOLD_MS);
    close = toast('Sending in a few seconds…', { duration: HOLD_MS + 500, action: { label: 'Undo', onClick: () => { end(false); toast('Not sent. Your message is still here.', { tone: 'info' }); } } });
  });
}
const HOLD_MS = 6000;

const said = (v) => (v.practice
  ? toast('Practice: nothing was really sent. Your message is in the conversation.', { tone: 'info' })
  : toast('Sent', { tone: 'good' }));

export const boxName = (b) => (b.label ? `${b.label} (${b.address})` : b.address);

/** "Answering from Campaign (x@y)", in that address's color. Only with more than one address. */
function From({ t }) {
  return html`<p class="mail-from" data-mailc=${t.mailbox_color}>Answering from <b>${t.mailbox_label ? `${t.mailbox_label} (${t.mailbox_address})` : t.mailbox_address}</b></p>`;
}

/** The files themselves are not kept with an unsent email, only their names: this says which to add again. */
function useGone(files) {
  const [was, setWas] = useState([]);
  const now = files.list.map((f) => f.name);
  const gone = was.filter((n) => !now.includes(n));
  const note = gone.length > 0 && html`<${Callout} tone="warn" icon="paperclip" title="Attach these again before you send">
    ${gone.join(', ')}. Files are not kept with an unsent email. <button type="button" class="mail-linkbtn" onClick=${() => setWas([])}>Send without them</button>
  <//>`;
  return { names: [...gone, ...now].slice(0, 20), found: (names) => setWas(names || []), forget: () => setWas([]), note };
}

function Practice() {
  return html`<p class="mail-muted mail-write__note">Practice address: nothing you write here is really sent.</p>`;
}

function Problem({ text }) {
  return text ? html`<${Callout} tone="bad" icon="circle-alert">${linked(text)}<//>` : null;
}

/** Answering a conversation: what both Reply boxes need. `t` is the reply from /api/mail/threads/<key>. */
function useReply(t, onSent) {
  const [body, setBody] = useState('');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const files = useAttached();
  const gone = useGone(files);
  const touched = useRef(false);
  const type = (v) => { touched.current = true; setBody(v); };
  useKept(t.key, (d) => { if (touched.current) return; setBody((now) => now || d.body || ''); gone.found(d.files); });
  const names = gone.names.join('\n');
  useEffect(() => {
    if (files.list.length) touched.current = true;
    if (touched.current) keepDraft(t.key, body || names ? { body, files: gone.names } : null);
  }, [body, names]);
  const r = t.reply || { to: [], all_to: [], all_cc: [] };
  const more = r.all_to.length + r.all_cc.length > r.to.length;
  const ready = !!body.trim() || files.list.length > 0;
  const send = async () => {
    if (!ready || busy) return;
    setErr('');
    setBusy(true);
    try {
      const packed = await files.pack();
      if (!(await holdSend())) return;
      const v = await api.post(`/api/mail/threads/${t.key}/reply`, { body, all: all && more, files: packed }, { quiet: true });
      type('');
      files.clear();
      gone.forget();
      keepDraft(t.key, null);
      said(v);
      onSent(v);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return { gone, body, type, all: all && more, setAll, busy, err, files, more, ready, send, to: all && more ? r.all_to : r.to, cc: all && more ? r.all_cc : [], none: !r.to.length };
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
    ${w.gone.note}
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
      ${w.gone.note}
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
  const gone = useGone(files);
  const mine = can.find((b) => b.id === box) || can[0];
  // A new email (not one being passed on) is kept as it is typed.
  const touched = useRef(false);
  useKept(pass ? null : 'new', (d) => {
    if (touched.current) return;
    setTo(d.to || ''); setCc(d.cc || ''); setSubject(d.subject || ''); setBody(d.body || '');
    if (d.cc) setCopy(true);
    gone.found(d.files);
  });
  const typed = (set) => (v) => { touched.current = true; set(v); };
  const names = gone.names.join('\n');
  useEffect(() => {
    if (files.list.length) touched.current = true;
    if (pass || !touched.current) return;
    keepDraft('new', to.trim() || cc.trim() || subject.trim() || body.trim() || names ? { to, cc, subject, body, files: gone.names } : null);
  }, [to, cc, subject, body, names]);
  const ready = !!to.trim() && (!!body.trim() || !!pass || files.list.length > 0);
  const close = async () => {
    if (busy) return;
    if ((body.trim() || files.list.length) && !(await confirm({ title: 'Throw this email away?', body: 'It has not been sent.', confirmLabel: 'Throw it away', cancelLabel: 'Keep writing', danger: true }))) return;
    if (!pass) keepDraft('new', null);
    onClose();
  };
  const send = async () => {
    setErr('');
    setBusy(true);
    try {
      const packed = await files.pack();
      // A mistyped address is said at once; only an email that can go waits out the Undo.
      const addresses = `${to},${cc}`.split(/[,;]/).map((a) => a.trim()).filter(Boolean);
      if (addresses.every((a) => /[^\s@<]@[^\s@>]+\.[^\s@>]/.test(a)) && !(await holdSend())) return;
      const v = await api.post('/api/mail/send', { mailbox_id: mine.id, to, cc, subject, body, files: packed,
        ...(pass ? { forward_of: pass.m.id, keep } : {}) }, { quiet: true });
      if (!pass) keepDraft('new', null);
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
      <${Field} label="To" hint=${simple ? undefined : 'Start typing a name you write with, or an address. Put commas between several.'}><${PeopleInput} value=${to} onInput=${typed(setTo)} autofocus /><//>
      ${!simple && (copy ? html`<${Field} label="Copy to" optional><${PeopleInput} value=${cc} onInput=${typed(setCc)} /><//>`
        : html`<button type="button" class="mail-linkbtn mail-addcc" onClick=${() => setCopy(true)}>Add people to copy</button>`)}
      <${Field} label="Subject"><${Input} value=${subject} onInput=${typed(setSubject)} maxLength=${300} /><//>
      <${Field} label=${pass ? 'Your message (you can leave it empty)' : 'Message'}><${Textarea} value=${body} onInput=${typed(setBody)} rows=${pass ? 4 : 8} autosize /><//>
      ${pass && html`<div class="mail-pass"><p class="mail-muted">The email from ${pass.m.from_name || pass.m.from_addr} goes along under your message.</p>
        ${theirs.map((f) => html`<${Checkbox} key=${f.index} label=${f.name} hint=${bytes(f.size)} checked=${keep.includes(f.index)}
          onChange=${(on) => setKeep(on ? [...keep, f.index] : keep.filter((x) => x !== f.index))} />`)}</div>`}
      ${gone.note}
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
