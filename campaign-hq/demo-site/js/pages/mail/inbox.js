// Inbox, Email (/inbox/email): your own email, read only and private to you. A list on the left (search, All /
// Unread / Needs a reply / Shared by me / Shared with me), the conversation on the right (on a phone, one at a time).
// From a conversation: mark it "needs a reply", share it with the team or chosen people (and stop sharing), make a
// to-do from it, or put it on the schedule. "Shared with me" shows the conversations teammates chose to share.
// Email bodies are plain text made on the server; links are only made clickable for http, https and mailto.
// Query: ?thread=<key> opens one of yours, ?shared=<id> one shared with you, ?connected=1 / ?error=<text> after Google.

import { html, useState, useEffect } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useRoute, setQuery } from '../../lib/router.js';
import { useSession } from '../../lib/store.js';
import { relTime, dateTime, todayKey, plural } from '../../lib/format.js';
import {
  Page, Card, Button, IconButton, Segmented, SearchInput, Badge, Avatar, Callout, EmptyState, Skeleton, Sheet, Field, Input, Textarea,
  DateInput, TimeInput, Radio, Checkbox, Select, toast, confirm, usePhone,
} from '../../ui/index.js';
import { ConnectEmail, ConnectedEmail } from './connect.js';

const LIVE = ['mail.inbox.changed', 'mail.shared.changed'];

// Plain text with http(s) and mailto links made clickable; everything else stays text.
const LINK = /\b(https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]|mailto:[^\s<>()"']+)/g;
export function LinkedText({ text }) {
  const s = String(text || '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(LINK)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(html`<a href=${m[0]} target="_blank" rel="noopener noreferrer nofollow">${m[0].replace(/^mailto:/, '')}</a>`);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return html`<div class="mail-body">${out}</div>`;
}

function who(m) { return m.from_name || m.from_addr || 'Unknown sender'; }

function Row({ t, open, onOpen }) {
  const name = t.owner_name ? `${t.owner_name} shared` : (t.people && t.people.length ? t.people.join(', ') : who(t));
  return html`<button type="button" class=${`mail-row${open ? ' is-open' : ''}${t.unread ? ' is-unread' : ''}`} onClick=${onOpen}
      aria-current=${open ? 'true' : undefined}>
    <${Avatar} name=${t.from_name || t.from_addr || '?'} size=${36} />
    <span class="mail-row__main">
      <span class="mail-row__top">
        <span class="mail-row__who">${name}</span>
        <time class="mail-row__at" datetime=${t.last_at} title=${dateTime(t.last_at)}>${relTime(t.last_at)}</time>
      </span>
      <span class="mail-row__subj">${t.subject || '(no subject)'}${t.count > 1 ? html` <span class="mail-row__n">${t.count}</span>` : ''}</span>
      <span class="mail-row__snip">${t.snippet}</span>
      <span class="mail-row__tags">
        ${t.needs_reply && html`<${Badge} tone="warn">Needs a reply<//>`}
        ${t.shared && !t.owner_name && html`<${Badge} tone="info">Shared<//>`}
        ${t.note && html`<span class="mail-row__note">"${t.note}"</span>`}
      </span>
    </span>
  </button>`;
}

function ShareSheet({ open, onClose, thread, onDone }) {
  const people = useApi(open ? '/api/mail/people' : null, { skip: !open });
  const [aud, setAud] = useState('team');
  const [picked, setPicked] = useState([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/api/mail/threads/${thread.key}/share`, { audience: aud, people: picked, note });
      toast('Shared. They can read this conversation now.', { tone: 'good' });
      onDone();
      onClose();
    } finally { setBusy(false); }
  };
  const list = (people.data && people.data.items) || [];
  return html`<${Sheet} open=${open} onClose=${onClose} title="Share this conversation" subtitle="Only this one conversation. The rest of your email stays private."
    footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="share-2" loading=${busy} disabled=${aud === 'people' && !picked.length} onClick=${go}>Share<//>`}>
    <div class="mail-sheet">
      <${Radio} value=${aud} onChange=${setAud} options=${[
        { value: 'team', label: 'Everyone on the team', hint: 'Anyone who uses the team tools can read it.' },
        { value: 'people', label: 'Only people I choose' },
      ]} />
      ${aud === 'people' && html`<div class="mail-pick">
        ${!people.data ? html`<${Skeleton} lines=${3} />` : !list.length ? html`<p class="mail-muted">Nobody else on the team yet.</p>`
          : list.map((p) => html`<${Checkbox} key=${p.id} label=${p.name} hint=${p.title || p.role} checked=${picked.includes(p.id)}
              onChange=${(on) => setPicked(on ? [...picked, p.id] : picked.filter((x) => x !== p.id))} />`)}
      </div>`}
      <${Field} label="A note for them" optional><${Textarea} value=${note} onInput=${setNote} rows=${2} maxLength=${500} placeholder="Can someone take this one?" /><//>
    </div>
  <//>`;
}

function TodoSheet({ open, onClose, thread }) {
  const first = thread.messages[thread.messages.length - 1];
  const [title, setTitle] = useState(`Reply to ${who(first)}: ${thread.subject || 'email'}`.slice(0, 200));
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/api/mail/threads/${thread.key}/todo`, { title, due_date: due || null });
      toast('Added to your to-dos', { tone: 'good', action: { label: 'Open', onClick: () => { location.hash = '#/team/tasks'; } } });
      onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Make a to-do from this" size="sm"
    footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="list-checks" loading=${busy} disabled=${!title.trim()} onClick=${go}>Add to-do<//>`}>
    <div class="mail-sheet">
      <${Field} label="To-do"><${Input} value=${title} onInput=${setTitle} /><//>
      <${Field} label="Due" optional><${DateInput} value=${due} onChange=${setDue} /><//>
      <p class="mail-muted">The to-do links back to this conversation. Only you can open it.</p>
    </div>
  <//>`;
}

function ScheduleSheet({ open, onClose, thread }) {
  const [title, setTitle] = useState((thread.subject || 'From an email').replace(/^(re|fw|fwd):\s*/i, '').slice(0, 200));
  const [date, setDate] = useState(todayKey());
  const [start, setStart] = useState('');
  const [mins, setMins] = useState('60');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/api/mail/threads/${thread.key}/schedule`, { title, date, start_time: start || null, minutes: start ? Number(mins) : null });
      toast('On the schedule', { tone: 'good', action: { label: 'Open', onClick: () => { location.hash = `#/schedule?date=${date}`; } } });
      onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add to the schedule" size="sm"
    footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" icon="calendar-plus" loading=${busy} disabled=${!title.trim() || !date} onClick=${go}>Add<//>`}>
    <div class="mail-sheet">
      <${Field} label="What"><${Input} value=${title} onInput=${setTitle} /><//>
      <${Field} label="Day"><${DateInput} value=${date} onChange=${setDate} /><//>
      <div class="mail-two">
        <${Field} label="Starts" optional hint="Leave empty for all day."><${TimeInput} value=${start} onChange=${setStart} /><//>
        ${start && html`<${Field} label="How long"><${Select} value=${mins} onChange=${setMins} options=${[
          { value: '15', label: '15 minutes' }, { value: '30', label: '30 minutes' }, { value: '60', label: '1 hour' }, { value: '90', label: '1 and a half hours' }, { value: '120', label: '2 hours' },
        ]} /><//>`}
      </div>
    </div>
  <//>`;
}

function Messages({ messages }) {
  return html`<div class="mail-msgs">
    ${messages.map((m) => html`<article class="mail-msg" key=${m.id}>
      <header class="mail-msg__head">
        <${Avatar} name=${who(m)} size=${32} />
        <div class="mail-msg__who">
          <strong>${who(m)}</strong>${m.from_name && m.from_addr ? html` <span class="mail-muted">${m.from_addr}</span>` : ''}
          ${m.to && html`<div class="mail-muted">To ${m.to}${m.cc ? `, copy to ${m.cc}` : ''}</div>`}
        </div>
        <time class="mail-muted" datetime=${m.received_at}>${dateTime(m.received_at)}</time>
      </header>
      <${LinkedText} text=${m.body} />
      ${(m.truncated || m.attachments > 0) && html`<p class="mail-muted mail-msg__foot">
        ${m.attachments > 0 ? `${plural(m.attachments, 'attachment')} (open your mailbox to see ${m.attachments === 1 ? 'it' : 'them'}). ` : ''}
        ${m.truncated ? 'This email is long; the rest is in your mailbox.' : ''}
      </p>`}
    </article>`)}
  </div>`;
}

function Reader({ k, onBack, onChanged }) {
  const r = useApi(`/api/mail/threads/${k}`, { live: LIVE, quiet: true });
  const [sheet, setSheet] = useState(null);
  const t = r.data;
  if (r.error) return html`<${EmptyState} icon="mail" title="This conversation is gone">It may have left your inbox.<//>`;
  if (!t) return html`<div class="mail-reader"><${Skeleton} lines=${8} /></div>`;
  const toggleNeeds = async () => {
    await api.patch(`/api/mail/threads/${k}`, { needs_reply: !t.needs_reply });
    r.set({ ...t, needs_reply: !t.needs_reply });
    onChanged();
  };
  const unshare = async () => {
    if (!(await confirm({ title: 'Stop sharing this conversation?', body: 'The people you shared it with will not be able to read it any more.', confirmLabel: 'Stop sharing' }))) return;
    await api.del(`/api/mail/threads/${k}/share`);
    toast('Not shared any more', { tone: 'good' });
    r.reload();
    onChanged();
  };
  const s = t.share;
  return html`<div class="mail-reader">
    <div class="mail-reader__bar">
      ${onBack && html`<${IconButton} icon="arrow-left" label="Back to the list" onClick=${onBack} />`}
      <h2 class="mail-reader__subj">${t.subject || '(no subject)'}</h2>
    </div>
    <div class="mail-acts">
      <${Button} size="sm" icon="flag" variant=${t.needs_reply ? 'primary' : 'secondary'} aria-pressed=${t.needs_reply} onClick=${toggleNeeds}>${t.needs_reply ? 'Needs a reply' : 'Mark needs a reply'}<//>
      ${s ? html`<${Button} size="sm" icon="share-2" onClick=${unshare}>Stop sharing<//>` : html`<${Button} size="sm" icon="share-2" onClick=${() => setSheet('share')}>Share this conversation<//>`}
      <${Button} size="sm" icon="list-checks" onClick=${() => setSheet('todo')}>Make a to-do from this<//>
      <${Button} size="sm" icon="calendar-plus" onClick=${() => setSheet('schedule')}>Add to schedule<//>
    </div>
    ${s && html`<${Callout} tone="info" icon="users">
      Shared with ${s.audience === 'team' ? 'the team' : (s.people || []).map((p) => p.name).join(', ')} ${relTime(s.created_at)}.${s.note ? ` Your note: "${s.note}"` : ''}
    <//>`}
    <p class="mail-muted mail-reply-note">To reply, use your own email app. Campaign HQ only reads your email.</p>
    <${Messages} messages=${t.messages} />
    ${sheet === 'share' && html`<${ShareSheet} open onClose=${() => setSheet(null)} thread=${t} onDone=${() => { r.reload(); onChanged(); }} />`}
    ${sheet === 'todo' && html`<${TodoSheet} open onClose=${() => setSheet(null)} thread=${t} />`}
    ${sheet === 'schedule' && html`<${ScheduleSheet} open onClose=${() => setSheet(null)} thread=${t} />`}
  </div>`;
}

function SharedReader({ id, onBack }) {
  const r = useApi(`/api/mail/shared/${id}`, { live: LIVE, quiet: true });
  const t = r.data;
  if (r.error) return html`<${EmptyState} icon="lock" title="This conversation is not shared with you">It may no longer be shared.<//>`;
  if (!t) return html`<div class="mail-reader"><${Skeleton} lines=${8} /></div>`;
  return html`<div class="mail-reader">
    <div class="mail-reader__bar">
      ${onBack && html`<${IconButton} icon="arrow-left" label="Back to the list" onClick=${onBack} />`}
      <h2 class="mail-reader__subj">${t.subject || '(no subject)'}</h2>
    </div>
    <${Callout} tone="info" icon="share-2">${t.owner_name || 'A teammate'} shared this conversation ${relTime(t.shared_at)}.${t.note ? ` "${t.note}"` : ''}<//>
    <${Messages} messages=${t.messages} />
  </div>`;
}

export default function EmailPage() {
  useCss('/css/pages/mail.css');
  const route = useRoute();
  const q0 = route.query || {};
  const phone = usePhone();
  const acct = useApi('/api/mail/account', { live: LIVE });
  const [show, setShow] = useState(q0.shared ? 'with_me' : 'all');
  const [q, setQ] = useState('');
  const [qd, setQd] = useState('');
  useEffect(() => { const id = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  useEffect(() => {
    if (q0.connected) { toast('Your Gmail is connected. Reading the last 30 days now.', { tone: 'good' }); setQuery({ connected: null }); }
  }, [q0.connected]);
  const a = acct.data;
  const mine = show !== 'with_me';
  const list = useApi(mine ? (a && a.connected ? '/api/mail/threads' : null) : '/api/mail/shared', {
    params: mine ? { q: qd || undefined, show: show === 'all' ? undefined : show } : undefined, live: LIVE, skip: mine && !(a && a.connected),
  });
  const openKey = q0.thread || null;
  const openShared = q0.shared || null;
  const open = (t) => (t.owner_name ? setQuery({ shared: t.id, thread: null }, { replace: false }) : setQuery({ thread: t.key, shared: null }, { replace: false }));
  const close = () => setQuery({ thread: null, shared: null });

  if (!a) return html`<${Page} title="Email"><${Skeleton} h=${300} /><//>`;
  const items = (list.data && list.data.items) || [];
  const shown = mine ? items : items.filter((t) => !qd || `${t.subject} ${t.snippet} ${t.owner_name}`.toLowerCase().includes(qd.toLowerCase()));
  const reading = openKey || openShared;

  const views = [
    ...(a.connected ? [{ value: 'all', label: 'All' }, { value: 'unread', label: 'Unread', count: a.unread || undefined }, { value: 'needs_reply', label: 'Needs a reply', count: a.needs_reply || undefined }, { value: 'shared', label: 'Shared by me' }] : []),
    { value: 'with_me', label: 'Shared with me' },
  ];
  const header = html`<div class="mail-tools">
    <${SearchInput} value=${q} onInput=${setQ} placeholder="Search your email" />
    ${phone ? html`<${Select} value=${show} onChange=${(v) => { setShow(v); close(); }} aria-label="Which email to show"
        options=${views.map((o) => ({ value: o.value, label: o.count ? `${o.label} (${o.count})` : o.label }))} />`
      : html`<${Segmented} size="sm" value=${show} onChange=${(v) => { setShow(v); close(); }} options=${views} />`}
  </div>`;

  const listPane = html`<div class="mail-list">
    ${!list.data ? html`<${Skeleton} lines=${8} />`
      : !shown.length ? html`<${EmptyState} icon=${show === 'with_me' ? 'share-2' : 'inbox'} title=${show === 'with_me' ? 'Nothing shared with you yet' : qd ? 'No email matches' : 'Nothing here'}>
          ${show === 'with_me' ? 'When a teammate shares a conversation with you, it shows here.' : qd ? 'Try other words.' : 'New email shows up within a few minutes.'}
        <//>`
      : shown.map((t) => html`<${Row} key=${t.key || t.id} t=${t} open=${(t.key && t.key === openKey) || (t.id && t.id === openShared)} onOpen=${() => open(t)} />`)}
  </div>`;
  const readerPane = openShared ? html`<${SharedReader} id=${openShared} onBack=${phone ? close : null} />`
    : openKey ? html`<${Reader} k=${openKey} onBack=${phone ? close : null} onChanged=${() => { list.reload(); acct.reload(); }} />`
    : html`<div class="mail-reader mail-reader--empty"><${EmptyState} icon="mail-open" title="Pick a conversation">It opens here. Only you can see your email.<//></div>`;

  return html`<${Page} title="Email" subtitle="Your own email, read only. Private to you unless you share a conversation.">
    ${q0.error && html`<${Callout} tone="warn" icon="circle-alert" title="Google sign-in did not finish">${q0.error}<//>`}
    ${!a.connected && show !== 'with_me'
      ? html`<${Card} title="Connect your email" icon="mail" class="mail-connect-card">
          <${ConnectEmail} acct=${a} onDone=${() => { acct.reload(); list.reload(); }} />
          <p class="mail-muted mail-gap">Teammates may have shared conversations with you: <button type="button" class="mail-linkbtn" onClick=${() => setShow('with_me')}>see Shared with me</button>.</p>
        <//>`
      : html`
        ${a.connected && html`<${ConnectedEmail} acct=${a} onGone=${async () => { await close(); await new Promise((r) => setTimeout(r, 60)); }} onDone=${() => { acct.reload(); list.reload(); }} />`}
        ${header}
        <div class=${`mail-split${reading ? ' is-reading' : ''}`}>
          ${(!phone || !reading) && listPane}
          ${(!phone || reading) && readerPane}
        </div>`}
  <//>`;
}
