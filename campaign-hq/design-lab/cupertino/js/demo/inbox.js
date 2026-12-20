// Inbox: the team inbox for Instagram and Facebook messages.
import { html, useState, useRef, useEffect, useLayoutEffect } from '/js/lib/html.js';
import {
  Page, Segmented, SearchInput, Avatar, Tag, Icon, IconButton, Button, Toggle, ChatBubble, Textarea, Menu, Sheet,
  List, ListRow, Badge, Banner, EmptyState, toast, confirm, usePhone, useMedia,
} from '/js/ui/index.js';
import { CONVERSATIONS, THREAD_ALEX, PERSON_ALEX, TEAM } from './data.js';
import { money } from '/js/lib/format.js';

const PLATFORM = { instagram: { icon: 'instagram', label: 'Instagram' }, messenger: { icon: 'messenger', label: 'Messenger' } };

function threadFor(c) {
  if (c.id === 'alex') return THREAD_ALEX;
  return [
    { side: 'in', text: c.last.replace(/^You: /, ''), time: c.time },
  ];
}

function ConvRow({ c, selected, onOpen }) {
  const p = PLATFORM[c.platform];
  return html`<button type="button" class=${'hq-conv' + (selected ? ' is-selected' : '') + (c.unread ? ' is-unread' : '')} onClick=${() => onOpen(c.id)}
    aria-current=${selected ? 'true' : undefined} aria-label=${`${c.name}, ${p.label}${c.unread ? ', unread' : ''}: ${c.last}`}>
    <span class="hq-conv-dot" aria-hidden="true"></span>
    <span class="hq-conv-av">
      <${Avatar} name=${c.name} size=${44} />
      <span class=${'hq-conv-plat is-' + c.platform} title=${p.label}><${Icon} name=${p.icon} size=${11} stroke=${2.4} /></span>
    </span>
    <span class="hq-conv-main">
      <span class="hq-conv-top"><strong>${c.name}</strong><time>${c.time}</time></span>
      <span class="hq-conv-handle">${c.handle}</span>
      <span class="hq-conv-last">${c.last}</span>
      <span class="hq-conv-tags"><${Tag} tone=${c.tag.tone}>${c.tag.label}</${Tag}></span>
    </span>
  </button>`;
}

function PersonPanel({ person, assigned, setAssigned }) {
  const [tags, setTags] = useState(person.tags);
  const [note, setNote] = useState(person.note);
  const [saved, setSaved] = useState(true);
  const addTag = () => {
    const opts = [{ label: 'Event', tone: 'rose' }, { label: 'Host a house party', tone: 'butter' }];
    const next = opts.find((o) => !tags.some((t) => t.label === o.label));
    if (next) { setTags([...tags, next]); toast(`Tagged ${person.name} as ${next.label}`); }
  };
  return html`<div class="hq-person">
    <div class="hq-person-head">
      <${Avatar} name=${person.name} size=${72} />
      <h2>${person.name}</h2>
      <span class="hq-person-handle"><${Icon} name="instagram" size=${14} />${person.handle}</span>
      ${person.follows && html`<${Badge} tone="mint" dot>Follows the campaign</${Badge}>`}
    </div>
    <div class="hq-person-block">
      <div class="hq-person-label">Tags</div>
      <div class="hq-person-tags">
        ${tags.map((t) => html`<${Tag} key=${t.label} tone=${t.tone} onRemove=${() => { setTags(tags.filter((x) => x !== t)); toast(`Removed the ${t.label} tag`, { tone: 'info', action: { label: 'Undo', onClick: () => setTags((xs) => [...xs, t]) } }); }}>${t.label}</${Tag}>`)}
        <button type="button" class="hq-tag-add" onClick=${addTag}><${Icon} name="plus" size=${14} stroke=${2.4} />Add tag</button>
      </div>
    </div>
    <${List}>
      <${ListRow} icon="mail" tone="sky" title=${person.email} subtitle="Email" onClick=${() => { navigator.clipboard?.writeText(person.email).catch(() => {}); toast('Email address copied'); }} trailing=${html`<${Icon} name="copy" size=${16} class="hq-row-chev" />`} />
      <${ListRow} icon="map-pin" tone="rose" title=${person.zip} subtitle="ZIP code" />
      <${ListRow} icon="hand-coins" tone="mint" title=${`${person.gifts} gifts, ${money(person.total)} in all`} subtitle="Last gift December 14" chevron onClick=${() => toast('Alex gave $35 on December 14 and $25 on November 2.', { tone: 'info', icon: 'receipt' })} />
      <${Menu} align="end" label="Assign to" width=${250} class="hq-person-assign"
        items=${TEAM.map((t) => ({ label: t.name, hint: t.role, checked: t.name === assigned, onClick: () => { setAssigned(t.name); toast(`Assigned to ${t.name}`); } }))}
        trigger=${html`<${ListRow} leading=${html`<${Avatar} name=${assigned} size=${30} />`} title=${assigned.split(' ')[0]} subtitle="Assigned to" chevron onClick=${() => {}} />`} />
    </${List}>
    <div class="hq-person-block">
      <label class="hq-person-label" for="hq-note">Note for the team</label>
      <${Textarea} id="hq-note" value=${note} onInput=${(v) => { setNote(v); setSaved(false); }} rows=${3} autosize />
      <div class="hq-person-note-foot">
        <span>${saved ? 'Saved' : 'Not saved yet'}</span>
        <${Button} size="sm" variant="secondary" disabled=${saved} onClick=${() => { setSaved(true); toast('Note saved'); }}>Save note</${Button}>
      </div>
    </div>
  </div>`;
}

function Thread({ c, onBack, compact, onInfo, assigned, setAssigned }) {
  const [msgs, setMsgs] = useState(() => threadFor(c));
  const [text, setText] = useState('');
  const [paused, setPaused] = useState(false);
  const scroller = useRef(null);
  useEffect(() => { setMsgs(threadFor(c)); setText(''); setPaused(false); }, [c.id]);
  useLayoutEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [msgs.length, c.id]);
  const send = (t = text) => {
    const v = t.trim();
    if (!v) return;
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    setMsgs((m) => [...m, { side: 'out', by: 'agent', author: 'you', text: v, time, status: 'Sent' }]);
    setText('');
  };
  const p = PLATFORM[c.platform];
  return html`<section class="hq-thread" aria-label=${`Conversation with ${c.name}`}>
    <header class="hq-thread-head">
      ${compact && html`<${IconButton} icon="chevron-left" label="Back to conversations" variant="ghost" onClick=${onBack} />`}
      <${Avatar} name=${c.name} size=${36} />
      <div class="hq-thread-who"><strong>${c.name}</strong><span><${Icon} name=${p.icon} size=${13} />${p.label}, ${c.handle}</span></div>
      <${IconButton} icon="user" label="About this person" variant="plain" class="hq-thread-info" onClick=${onInfo} />
      <${Menu} align="end" label="Conversation" items=${[
        { label: 'Mark as done', icon: 'circle-check', onClick: () => toast(`Marked ${c.name} as done. It moved out of Open.`) },
        { label: 'Assign to me', icon: 'user-check', onClick: () => { setAssigned('Ryan Brooks'); toast('Assigned to you'); } },
        'divider',
        { label: 'Block this person', icon: 'ban', danger: true, onClick: async () => { if (await confirm({ title: `Block ${c.name}?`, body: 'They will not be able to message the campaign. You can unblock them later in Settings.', confirmLabel: 'Block', danger: true })) toast(`${c.name} is blocked`, { tone: 'warn' }); } },
      ]} trigger=${html`<${IconButton} icon="ellipsis" label="More actions" variant="plain" />`} />
    </header>
    <div class="hq-thread-scroll" ref=${scroller}>
      <div class="hq-thread-day">Today</div>
      ${msgs.map((m, i) => m.kind === 'event'
        ? html`<div key=${i} class="hq-thread-event"><${Icon} name="message-circle" size=${14} />${m.text}<span>${m.time}</span></div>`
        : html`<${ChatBubble} key=${i} ...${m} author=${m.author === 'you' ? 'you' : m.author}
            onQuickReply=${(q) => toast(`Quick reply "${q}" is what Alex saw. Their answer is below.`, { tone: 'info' })}
            onButton=${(b) => toast(`"${b}" opens ActBlue for Alex with the ref code dm_donate.`, { tone: 'info', icon: 'link' })} />`)}
      ${paused && html`<div class="hq-thread-event is-paused"><${Icon} name="circle-pause" size=${14} />Automation paused for ${c.name.split(' ')[0]}. Only your team will reply.</div>`}
    </div>
    <footer class="hq-composer">
      <div class="hq-composer-meta">
        <span class="hq-window"><${Icon} name="clock" size=${14} />You can reply for 21 more hours</span>
        <${Toggle} checked=${paused} label="Pause automation for this person" onChange=${(v) => { setPaused(v); toast(v ? `Automation paused for ${c.name.split(' ')[0]}` : `Automation is back on for ${c.name.split(' ')[0]}`, { tone: v ? 'warn' : 'good', icon: v ? 'circle-pause' : 'zap' }); }} />
      </div>
      <div class="hq-composer-row">
        <${Textarea} value=${text} onInput=${setText} rows=${1} autosize placeholder=${`Reply to ${c.name.split(' ')[0]}`} aria-label="Write a reply"
          onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <${IconButton} icon="send" label="Send reply" class="hq-send" active=${!!text.trim()} disabled=${!text.trim()} onClick=${() => send()} />
      </div>
    </footer>
  </section>`;
}

export function Inbox({ id }) {
  const phone = usePhone();
  const three = useMedia('(min-width: 1260px)');
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [assigned, setAssigned] = useState(PERSON_ALEX.assigned);
  const selectedId = id || (phone ? null : 'alex');
  const list = CONVERSATIONS.filter((c) => (tab === 'open' ? c.open : tab === 'mine' ? c.mine : true))
    .filter((c) => !q || (c.name + ' ' + c.handle + ' ' + c.last).toLowerCase().includes(q.toLowerCase()));
  const current = CONVERSATIONS.find((c) => c.id === selectedId);
  const open = (cid) => { location.hash = '#/inbox/' + cid; };
  const person = current && current.id === 'alex' ? PERSON_ALEX
    : current && { name: current.name, handle: current.handle, follows: current.platform === 'instagram', tags: [current.tag], email: current.name.toLowerCase().replace(' ', '.') + '@example.com', zip: '06511', gifts: 0, total: 0, assigned, note: '' };
  const threadView = phone && current;
  return html`<${Page} title=${threadView ? current.name : 'Inbox'} subtitle=${threadView ? null : '7 open conversations. Automation answered 86% of messages this week.'}
    back=${threadView ? { label: 'Inbox', href: '#/inbox' } : null} fill class=${threadView ? 'hq-inbox-page is-thread' : 'hq-inbox-page'}
    actions=${!phone && html`<${Button} size="sm" variant="secondary" icon="workflow" href="/automations">Automations</${Button}>`}>
    <div class=${'hq-inbox' + (threadView ? ' is-thread' : '') + (three ? ' is-three' : '')}>
      ${!threadView && html`<aside class="hq-inbox-list" aria-label="Conversations">
        <div class="hq-inbox-tools">
          <${Segmented} full label="Which conversations" value=${tab} onChange=${setTab} options=${[
            { value: 'open', label: 'Open', count: CONVERSATIONS.filter((c) => c.open).length },
            { value: 'mine', label: 'Mine', count: CONVERSATIONS.filter((c) => c.mine).length },
            { value: 'all', label: 'All', count: CONVERSATIONS.length },
          ]} />
          <${SearchInput} value=${q} onInput=${setQ} placeholder="Search names and messages" />
        </div>
        <div class="hq-inbox-convs">
          ${list.length ? list.map((c) => html`<${ConvRow} key=${c.id} c=${c} selected=${c.id === selectedId} onOpen=${open} />`)
            : html`<${EmptyState} icon="search" title="No matches">Try a name, a handle or a word from the message.</${EmptyState}>`}
        </div>
      </aside>`}
      ${current ? html`<${Thread} c=${current} compact=${false} onBack=${() => { location.hash = '#/inbox'; }} onInfo=${() => setInfo(true)} assigned=${assigned} setAssigned=${setAssigned} />`
        : !phone && html`<div class="hq-thread"><${EmptyState} icon="messages-square" tone="peach" title="Pick a conversation">Messages from Instagram and Facebook show up here.</${EmptyState}></div>`}
      ${three && person && html`<aside class="hq-inbox-person" aria-label="About this person"><${PersonPanel} key=${current.id} person=${person} assigned=${assigned} setAssigned=${setAssigned} /></aside>`}
    </div>
    <${Sheet} open=${info && !three && !!person} onClose=${() => setInfo(false)} title="About this person" size="sm">
      ${person && html`<${PersonPanel} key=${current.id} person=${person} assigned=${assigned} setAssigned=${setAssigned} />`}
    </${Sheet}>
  </${Page}>`;
}
