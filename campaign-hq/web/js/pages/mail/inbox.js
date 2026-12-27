// Emails (/inbox/email). The candidate in the simple view gets a much plainer screen (simple.js). Everyone else, and the
// candidate in the full view: all of your own email addresses in one list, private to you. A list on the left (search, which
// address, All / Unread / Needs a reply / Shared by me / Shared with me), the conversation on the right (on a phone, one
// at a time) with a Reply box under it that answers from the address that got the email. "New email" writes one from
// the address you pick. Nothing is sent until you press Send.
// From a conversation: open and download attachments, answer with files, forward, Archive, Delete (to the mailbox's own
// Trash, with Undo), mark it unread or "needs a reply", share it with the team or chosen people (and stop sharing), make a
// to-do from it, or put it on the schedule. "Shared with me" shows the conversations teammates chose to share.
// Email bodies are plain text made on the server; links are only made clickable for http, https and mailto.
// Query: ?thread=<key> opens one of yours, ?shared=<id> one shared with you, ?connected=1 / ?error=<text> after Google.

import { html, useState, useEffect } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { relTime, dateTime, todayKey } from '/js/lib/format.js';
import {
  Page, Card, Button, IconButton, Segmented, SearchInput, Badge, Avatar, Callout, EmptyState, Skeleton, Sheet, Field, Input, Textarea,
  DateInput, TimeInput, Radio, Checkbox, Select, Icon, Menu, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { AddAddress, ConnectEmail, ConnectedEmail } from './connect.js';
import { BoxTag, Boxes, Files, LinkedText, Refresh, linked, markNew, putAway, shortName, troubled, useCheckNow, useDeepSearch, useRefresh } from './parts.js';
import { Deep, SimpleEmail } from './simple.js';
import { NewEmail, ReplyBox, boxName, toPass } from './write.js';

const LIVE = ['mail.inbox.changed', 'mail.shared.changed'];

export { LinkedText };

function who(m) { return m.from_name || m.from_addr || 'Unknown sender'; }

// `label`: say which of your addresses it came to (only useful with more than one).
function Row({ t, open, onOpen, label }) {
  const name = t.owner_name ? `${t.owner_name} shared` : (t.people && t.people.length ? t.people.join(', ') : who(t));
  return html`<button type="button" class=${`mail-row${open ? ' is-open' : ''}${t.unread ? ' is-unread' : ''}`} data-mailc=${label ? t.mailbox_color : undefined} onClick=${onOpen}
      aria-current=${open ? 'true' : undefined}>
    <${Avatar} name=${t.from_name || t.from_addr || '?'} size=${36} />
    <span class="mail-row__main">
      <span class="mail-row__top">
        <span class="mail-row__who">${name}</span>
        <time class="mail-row__at" datetime=${t.last_at} title=${dateTime(t.last_at)}>${relTime(t.last_at)}</time>
      </span>
      <span class="mail-row__subj">${t.subject || '(no subject)'}${t.count > 1 ? html` <span class="mail-row__n">${t.count}</span>` : ''}${t.files ? html` <${Icon} name="paperclip" size=${14} label="Has an attachment" />` : ''}</span>
      <span class="mail-row__snip">${t.snippet}</span>
      <span class="mail-row__tags">
        ${t.needs_reply && html`<${Badge} tone="warn">Needs a reply<//>`}
        ${t.shared && !t.owner_name && html`<${Badge} tone="info">Shared<//>`}
        ${t.note && html`<span class="mail-row__note">"${t.note}"</span>`}
        ${label && t.mailbox_address && html`<${BoxTag} color=${t.mailbox_color} name=${t.mailbox_label || t.mailbox_address} title=${t.mailbox_address} />`}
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
  const first = [...thread.messages].reverse().find((m) => !m.sent) || { from_name: thread.messages[0].to };
  const [title, setTitle] = useState(`Reply to ${who(first)}: ${thread.subject || 'email'}`.slice(0, 200));
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/api/mail/threads/${thread.key}/todo`, { title, due_date: due || null });
      toast('Added to your to-dos', { tone: 'good', action: { label: 'Open', onClick: () => { location.href = '/team/tasks'; } } });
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
      toast('On the schedule', { tone: 'good', action: { label: 'Open', onClick: () => { location.href = `/schedule?date=${date}`; } } });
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

function Messages({ messages, own }) {
  return html`<div class="mail-msgs">
    ${messages.map((m) => html`<article class="mail-msg" key=${m.id}>
      <header class="mail-msg__head">
        <${Avatar} name=${who(m)} size=${32} />
        <div class="mail-msg__who">
          <strong>${who(m)}</strong>${m.sent ? html` <${Badge} tone="info">Sent<//>` : ''}${m.from_name && m.from_addr ? html` <span class="mail-muted">${m.from_addr}</span>` : ''}
          ${m.to && html`<div class="mail-muted">To ${m.to}${m.cc ? `, copy to ${m.cc}` : ''}</div>`}
        </div>
        <time class="mail-muted" datetime=${m.received_at}>${dateTime(m.received_at)}</time>
      </header>
      <${LinkedText} text=${m.body} />
      <${Files} m=${m} own=${own} />
      ${m.truncated && html`<p class="mail-muted mail-msg__foot">This email is very long; the rest is in your mailbox.</p>`}
    </article>`)}
  </div>`;
}

function Reader({ k, boxes, onBack, onLeave, onChanged, onSent }) {
  const r = useApi(`/api/mail/threads/${k}`, { live: LIVE, quiet: true });
  const [sheet, setSheet] = useState(null);
  const [pass, setPass] = useState(null);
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
  const act = (what) => putAway(what, k, { leave: onLeave, changed: onChanged });
  const forward = async () => { try { setPass(await toPass(t)); } catch { /* already said why */ } };
  const s = t.share;
  const many = boxes.length > 1;
  return html`<div class="mail-reader" data-mailb=${many ? t.mailbox_color : undefined}>
    ${many && html`<p class="mail-from" data-mailc=${t.mailbox_color}>Came to <b>${t.mailbox_label ? `${t.mailbox_label} (${t.mailbox_address})` : t.mailbox_address}</b></p>`}
    <div class="mail-reader__bar">
      ${onBack && html`<${IconButton} icon="arrow-left" label="Back to the list" onClick=${onBack} />`}
      <h2 class="mail-reader__subj">${t.subject || '(no subject)'}</h2>
    </div>
    <div class="mail-acts">
      ${t.can_change && html`<${Button} size="sm" icon="trash-2" onClick=${() => act('delete')}>Delete<//>`}
      ${t.can_change && t.in_inbox && html`<${Button} size="sm" icon="archive" onClick=${() => act('archive')}>Archive<//>`}
      ${t.can_send && html`<${Button} size="sm" icon="forward" onClick=${forward}>Forward<//>`}
      <${Button} size="sm" icon="flag" variant=${t.needs_reply ? 'primary' : 'secondary'} aria-pressed=${t.needs_reply} onClick=${toggleNeeds}>${t.needs_reply ? 'Needs a reply' : 'Mark needs a reply'}<//>
      ${s ? html`<${Button} size="sm" icon="share-2" onClick=${unshare}>Stop sharing<//>` : html`<${Button} size="sm" icon="share-2" onClick=${() => setSheet('share')}>Share this conversation<//>`}
      <${Menu} align="end" label="More" trigger=${html`<${Button} size="sm" icon="ellipsis">More<//>`} items=${[
        t.can_change && { label: 'Mark unread', icon: 'mail', onClick: () => markNew(k, { leave: onLeave, changed: onChanged }) },
        { label: 'Make a to-do from this', icon: 'list-checks', onClick: () => setSheet('todo') },
        { label: 'Add to schedule', icon: 'calendar-plus', onClick: () => setSheet('schedule') },
      ].filter(Boolean)} />
    </div>
    ${!t.can_change && html`<p class="mail-muted">${t.why_not_change}</p>`}
    ${s && html`<${Callout} tone="info" icon="users">
      Shared with ${s.audience === 'team' ? 'the team' : (s.people || []).map((p) => p.name).join(', ')} ${relTime(s.created_at)}.${s.note ? ` Your note: "${s.note}"` : ''}
    <//>`}
    <${Messages} messages=${t.messages} own />
    <${ReplyBox} key=${k} t=${t} many=${many} onSent=${() => { r.reload(); onChanged(); }} />
    ${pass && html`<${NewEmail} boxes=${boxes} from=${t.mailbox_id} pass=${pass} onClose=${() => setPass(null)} onSent=${(v) => { onChanged(); onSent(v); }} />`}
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

const SHEETS = { share: ShareSheet, todo: TodoSheet, schedule: ScheduleSheet };

export default function EmailPage() {
  const session = useSession();
  return session.user?.role === 'candidate' && session.simple ? html`<${SimpleEmail} sheets=${SHEETS} />` : html`<${FullEmail} />`;
}

function FullEmail() {
  useCss('/css/pages/mail.css');
  const session = useSession();
  useCheckNow();
  const route = useRoute();
  const q0 = route.query || {};
  const phone = usePhone();
  const acct = useApi('/api/mail/account', { live: LIVE });
  const [show, setShow] = useState(q0.shared ? 'with_me' : 'all');
  const [box, setBox] = useState('');
  const [win, setWin] = useState(null); // 'new' | 'add' | 'manage' | { again: address }
  const [q, setQ] = useState('');
  const [qd, setQd] = useState('');
  useEffect(() => { const id = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  useEffect(() => {
    if (q0.connected) { toast('Your Gmail is connected for reading. Reading the last 30 days now.', { tone: 'good' }); setQuery({ connected: null }); }
  }, [q0.connected]);
  const refresh = useRefresh(() => { list.reload(); acct.reload(); });
  const a = acct.data;
  const mine = show !== 'with_me';
  const boxes = (a && a.mailboxes) || [];
  const inBox = boxes.some((b) => b.id === box) ? box : ''; // '' = all of them, also after that one is disconnected
  const many = boxes.length > 1;
  const list = useApi(mine ? (a && a.connected ? '/api/mail/threads' : null) : '/api/mail/shared', {
    params: mine ? { q: qd || undefined, show: show === 'all' ? undefined : show, mailbox: inBox || undefined } : undefined, live: LIVE, skip: mine && !(a && a.connected),
  });
  const deep = useDeepSearch(mine ? qd : '', inBox);
  const openKey = q0.thread || null;
  const openShared = q0.shared || null;
  const open = (t) => (t.owner_name ? setQuery({ shared: t.id, thread: null }, { replace: false }) : setQuery({ thread: t.key, shared: null }, { replace: false }));
  const close = () => setQuery({ thread: null, shared: null });

  if (!a) return html`<${Page} title="Emails"><${Skeleton} h=${300} /><//>`;
  const items = (list.data && list.data.items) || [];
  const older = mine && qd ? (deep.items || []).filter((t) => !items.some((x) => x.key === t.key)) : [];
  const shown = mine ? [...items, ...older] : items.filter((t) => !qd || `${t.subject} ${t.snippet} ${t.owner_name}`.toLowerCase().includes(qd.toLowerCase()));
  const reading = openKey || openShared;
  // Real addresses still on their very first read (it can take a few minutes for a full inbox).
  const looking = boxes.filter((b) => (!inBox || b.id === inBox) && b.getting);
  const checked = boxes.find((b) => b.id === inBox) || boxes[0];

  const views = [
    ...(a.connected ? [{ value: 'all', label: 'All' }, { value: 'unread', label: 'Unread', count: a.unread || undefined }, { value: 'needs_reply', label: 'Needs a reply', count: a.needs_reply || undefined }, { value: 'sent', label: 'Sent' }, { value: 'shared', label: 'Shared by me' }] : []),
    { value: 'with_me', label: 'Shared with me' },
  ];
  const changed = () => { list.reload(); acct.reload(); };
  // What was just sent opens as its own conversation.
  const sent = (v) => { changed(); setShow('all'); setQuery({ thread: v.key, shared: null }, { replace: false }); };
  const pickBox = (id) => { setBox(id); close(); };
  const bad = troubled(boxes, refresh);
  const actions = boxes.some((b) => b.can_send) && html`<${Button} variant="primary" icon="square-pen" onClick=${() => setWin('new')}>New email<//>`;
  const addButton = boxes.length < a.max_mailboxes && html`<${Button} size="sm" icon="plus" onClick=${() => setWin('add')}>Add another email<//>`;
  const boxRow = a.connected && mine && html`
    <${Boxes} boxes=${boxes} value=${inBox} unread=${a.unread} onChange=${pickBox} />
    <div class="mail-boxes">
      ${!many && html`<strong class="mail-boxes__one">${boxName(boxes[0])}</strong>`}
      <${Refresh} r=${refresh} />
      ${addButton}
      <${Button} size="sm" variant="ghost" icon="settings" onClick=${() => setWin('manage')}>Your addresses<//>
    </div>`;
  const header = html`<div class="mail-tools">
    <${SearchInput} value=${q} onInput=${setQ} placeholder="Search your email" />
    ${phone ? html`<${Select} value=${show} onChange=${(v) => { setShow(v); close(); }} aria-label="Which email to show"
        options=${views.map((o) => ({ value: o.value, label: o.count ? `${o.label} (${o.count})` : o.label }))} />`
      : html`<${Segmented} size="sm" value=${show} onChange=${(v) => { setShow(v); close(); }} options=${views} />`}
  </div>`;

  const listPane = html`<div class="mail-list">
    ${!list.data ? html`<${Skeleton} lines=${8} />`
      : !shown.length ? html`<${EmptyState} icon=${show === 'with_me' ? 'share-2' : 'inbox'} title=${show === 'with_me' ? 'Nothing shared with you yet' : qd ? 'No email matches' : show === 'all' && looking.length ? 'Getting your email' : 'Nothing here'}>
          ${show === 'with_me' ? 'When a teammate shares a conversation with you, it shows here.' : qd ? 'It may be older than 30 days.' : show !== 'all' ? 'New email shows up by itself.' : looking.length ? 'The newest shows up first. The first time can take a few minutes.'
            : `No email yet. Press Refresh to look again.${checked && checked.last_sync_at ? ` Last checked ${relTime(checked.last_sync_at)}.` : ''}`}
        <//>`
      : html`${mine && show === 'all' && looking.length > 0 && html`<p class="mail-muted mail-looking" role="status">Still getting your email. More is on the way.</p>`}${shown.map((t) => html`<${Row} key=${t.key || t.id} t=${t} open=${(t.key && t.key === openKey) || (t.id && t.id === openShared)} onOpen=${() => open(t)} label=${many && mine} />`)}`}
    ${mine && qd.length > 1 && list.data && html`<${Deep} deep=${deep} size="md" />`}
  </div>`;
  const readerPane = openShared ? html`<${SharedReader} id=${openShared} onBack=${phone ? close : null} />`
    : openKey ? html`<${Reader} key=${openKey} k=${openKey} boxes=${boxes} onLeave=${close} onBack=${phone ? close : null} onChanged=${changed} onSent=${sent} />`
    : html`<div class="mail-reader mail-reader--empty"><${EmptyState} icon="mail-open" title="Pick a conversation">It opens here. Only you can see your email.<//></div>`;

  return html`<${Page} title="Emails" subtitle="All your addresses in one list. Private to you unless you share a conversation." actions=${phone ? null : actions}>
    ${phone && actions && html`<div class="smail-top mail-gapb">${actions}</div>`}
    ${q0.error && html`<${Callout} tone="warn" icon="circle-alert" title="Google sign-in did not finish">${q0.error}<//>`}
    ${!a.connected && show !== 'with_me'
      ? html`<${Card} title="Connect your email" icon="mail" class="mail-connect-card">
          ${session.sampleData && session.user?.role !== 'candidate' && html`<${Callout} tone="info" icon="info" title="Looking for the sample email?">
            It is in the candidate's inbox. Email is private, so only its owner sees it.<//>`}
          <${ConnectEmail} acct=${a} onDone=${() => { acct.reload(); list.reload(); }} />
          <p class="mail-muted mail-gap">Teammates may have shared conversations with you: <button type="button" class="mail-linkbtn" onClick=${() => setShow('with_me')}>see Shared with me</button>.</p>
        <//>`
      : html`
        ${boxRow}
        ${mine && bad.map((b) => html`<${Callout} key=${b.id} tone="warn" icon="circle-alert" title=${`${shortName(b)} is not updating`}>${linked(b.why)}${b.sign_in && html` <button type="button" class="mail-linkbtn" onClick=${() => setWin({ again: b.address })}>Sign in to it again</button>`}<//>`)}
        ${header}
        <div class=${`mail-split${reading ? ' is-reading' : ''}`}>
          ${(!phone || !reading) && listPane}
          ${(!phone || reading) && readerPane}
        </div>`}
    ${win === 'new' && html`<${NewEmail} boxes=${boxes} from=${inBox} onClose=${() => setWin(null)}
      onSent=${sent} />`}
    ${(win === 'add' || win?.again) && html`<${AddAddress} again=${win.again} acct=${a} onClose=${() => setWin(null)} onDone=${changed} />`}
    ${win === 'manage' && html`<${Sheet} open onClose=${() => setWin(null)} title="Your addresses" subtitle="Only you can see their email here.">
      <${ConnectedEmail} acct=${a} onGone=${async () => { await close(); await new Promise((r) => setTimeout(r, 60)); }}
        onDone=${() => { changed(); if (boxes.length < 2) setWin(null); }} onAgain=${(again) => setWin({ again })} />
      ${addButton}
    <//>`}
  <//>`;
}
