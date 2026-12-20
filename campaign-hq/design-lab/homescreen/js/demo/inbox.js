// Inbox: conversation list, the open thread and the person panel, as a split view.
import { html, useState, useEffect, useRef, useMemo } from '/js/lib/html.js';
import {
  Page, Segmented, SearchInput, List, ListRow, Avatar, Tag, Badge, Toggle, IconButton, Button, ChatBubble, Textarea,
  KeyValue, Menu, Sheet, Chip, Icon, EmptyState, toast, prompt, cx,
} from '/js/ui/index.js';
import { CONVOS, THREAD } from './data.js';

const TEAM = ['Ryan Rosario', 'Ben Gingold', 'Maya Torres', 'Jane Doe'];

function ChannelMark({ channel }) {
  return html`<span class=${cx('demo-channel', `is-${channel}`)} title=${channel === 'instagram' ? 'Instagram' : 'Messenger'}>
    <${Icon} name=${channel === 'instagram' ? 'instagram' : 'message-circle'} size=${11} stroke=${2.6} /></span>`;
}

function ConvoList({ list, current, onPick, filter, setFilter, q, setQ, counts }) {
  return html`<div class="hq-split__pane demo-list">
    <div class="demo-list__head">
      <${Segmented} full value=${filter} onChange=${setFilter}
        options=${[{ value: 'open', label: 'Open', count: counts.open }, { value: 'mine', label: 'Mine', count: counts.mine }, { value: 'all', label: 'All', count: counts.all }]} />
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search people and messages" />
    </div>
    <div class="demo-list__scroll">
      ${list.length === 0 ? html`<${EmptyState} icon="search" title="No conversations match">Try another name or switch to All.</${EmptyState}>`
        : html`<${List} inset=${false} class="demo-convos">
          ${list.map((c) => html`<${ListRow} key=${c.id} selected=${c.id === current} unread=${c.unread} onClick=${() => onPick(c.id)}
            leading=${html`<span class="demo-avatar-wrap"><${Avatar} name=${c.name} size=${44} /><${ChannelMark} channel=${c.channel} /></span>`}
            title=${c.name}
            subtitle=${c.last}
            trailing=${html`<span class="demo-convo__meta"><span class="demo-convo__time">${c.time}</span><${Tag} tone=${c.tagTone}>${c.tag}</${Tag}></span>`} />`)}
        </${List}>`}
    </div>
  </div>`;
}

function Person({ convo, tags, setTags, assignee, setAssignee }) {
  const [note, setNote] = useState('Met Jane at the Ward 3 coffee. Wants to help with the high school vote.');
  const [saved, setSaved] = useState(true);
  const addTag = async () => {
    const t = await prompt({ title: 'Add a tag', label: 'Tag name', placeholder: 'Yard sign', confirmLabel: 'Add tag' });
    if (t && t.trim()) { setTags([...tags, t.trim()]); toast(`Tagged ${convo.name.split(' ')[0]} as ${t.trim()}`); }
  };
  return html`<div class="demo-person">
    <div class="demo-person__id">
      <${Avatar} name=${convo.name} size=${72} />
      <div class="demo-person__name">${convo.name}</div>
      <div class="demo-muted">${convo.handle}</div>
      <${Badge} tone="good"><${Icon} name="check" size=${12} stroke=${3} /> Follows the campaign</${Badge}>
    </div>
    <div class="demo-person__group">
      <div class="demo-person__label">Tags</div>
      <div class="demo-person__tags">
        ${tags.map((t) => html`<${Tag} tone=${t === 'Donor' ? 'mint' : t === 'Volunteer' ? 'sky' : 'sand'}
          onRemove=${() => { setTags(tags.filter((x) => x !== t)); toast(`Removed the ${t} tag`, { tone: 'info' }); }}>${t}</${Tag}>`)}
        <button type="button" class="demo-addtag" onClick=${addTag}><${Icon} name="plus" size=${14} stroke=${2.4} />Add</button>
      </div>
    </div>
    <div class="demo-person__group">
      <div class="demo-person__label">Contact</div>
      <${KeyValue} items=${[{ label: 'Email', value: 'marcus.bell@example.com' }, { label: 'ZIP', value: '06511' }]} />
    </div>
    <div class="demo-person__group">
      <div class="demo-person__label">Gifts</div>
      <div class="demo-gifts">
        <div class="demo-gifts__total"><strong>$60</strong><span class="demo-muted">from 2 gifts</span></div>
        <div class="demo-gift"><span>Nov 30, one-time</span><span class="demo-ref">dm_donate</span><strong>$35</strong></div>
        <div class="demo-gift"><span>Dec 12, one-time</span><span class="demo-ref">email_dec12</span><strong>$25</strong></div>
      </div>
    </div>
    <div class="demo-person__group">
      <div class="demo-person__label">Assigned to</div>
      <${Menu} label="Assign to" items=${TEAM.map((n) => ({ label: n, checked: n === assignee, onClick: () => { setAssignee(n); toast(`Assigned to ${n.split(' ')[0]}`); } }))}
        trigger=${html`<button type="button" class="demo-assign"><${Avatar} name=${assignee} size=${28} /><span>${assignee.split(' ')[0]}</span><${Icon} name="chevron-down" size=${16} /></button>`} />
    </div>
    <div class="demo-person__group">
      <div class="demo-person__label">Note</div>
      <${Textarea} value=${note} rows=${3} autosize onInput=${(v) => { setNote(v); setSaved(false); }} aria-label="Note about this person" />
      <div class="demo-person__save">
        <span class="demo-muted">${saved ? 'Only your team can see notes.' : 'Not saved yet'}</span>
        <${Button} size="sm" variant="secondary" disabled=${saved} onClick=${() => { setSaved(true); toast('Note saved'); }}>Save note</${Button}>
      </div>
    </div>
  </div>`;
}

function Thread({ convo, onBack, onInfo }) {
  const [msgs, setMsgs] = useState(THREAD);
  const [text, setText] = useState('');
  const [paused, setPaused] = useState(false);
  const scroller = useRef();
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [msgs.length, convo.id]);
  const send = () => {
    const t = text.trim();
    if (!t) return;
    const now = new Date();
    setMsgs([...msgs, { id: 'x' + Date.now(), side: 'out', by: 'agent', byName: 'you', text: t, time: now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }]);
    setText('');
  };
  const isMarcus = convo.id === 'c1';
  const list = isMarcus ? msgs : [{ id: 'q', side: 'in', text: convo.last, time: convo.time }, ...msgs.filter((m) => m.id.startsWith('x'))];
  return html`<div class="hq-split__pane demo-thread">
    <div class="demo-thread__head">
      <${IconButton} icon="chevron-left" label="All conversations" class="demo-phone-only" onClick=${onBack} />
      <${Avatar} name=${convo.name} size=${40} />
      <div class="demo-thread__who">
        <div class="demo-thread__name">${convo.name}</div>
        <div class="demo-muted"><${ChannelMark} channel=${convo.channel} /> ${convo.channel === 'instagram' ? 'Instagram' : 'Messenger'}, ${convo.handle}</div>
      </div>
      <${Toggle} class="demo-pause" label="Pause automation for this person" checked=${paused}
        onChange=${(v) => { setPaused(v); toast(v ? `Automation paused for ${convo.name.split(' ')[0]}` : `Automation is back on for ${convo.name.split(' ')[0]}`, { tone: v ? 'warn' : 'good' }); }} />
      <${IconButton} icon="user-round" label="About this person" class="demo-person-btn" onClick=${onInfo} />
    </div>
    ${paused && html`<div class="demo-paused"><${Icon} name="circle-pause" size=${16} />Automatic replies are paused. Only your team will answer ${convo.name.split(' ')[0]}.</div>`}
    <div class="demo-thread__scroll" ref=${scroller}>
      <div class="demo-day">Today</div>
      ${list.map((m) => m.kind === 'event'
        ? html`<div class="demo-event"><${Icon} name="message-circle" size=${14} />${m.text}<span>${m.time}</span></div>`
        : html`<${ChatBubble} key=${m.id} side=${m.side} by=${m.by} byName=${m.byName} time=${m.time} text=${m.text}
            quickReplies=${m.quick && m.quick.map((q) => ({ ...q, onClick: () => toast(q.picked ? 'Marcus picked this reply at 9:14 AM' : 'Marcus did not pick this reply', { tone: 'info' }) }))}
            buttons=${m.buttons && m.buttons.map((b) => ({ label: b, onClick: () => toast('Opens the Saturday sign-up form', { tone: 'info' }) }))}
            card=${m.card && { ...m.card, button: { label: m.card.button, onClick: () => toast('Opens ActBlue with the dm_donate ref code', { tone: 'info' }) } }} />`)}
    </div>
    <div class="demo-composer">
      <div class="demo-window"><${Icon} name="clock" size=${14} />You can reply for 21 more hours</div>
      <div class="demo-composer__row">
        <${Textarea} value=${text} rows=${1} autosize aria-label=${`Reply to ${convo.name}`} placeholder=${`Reply to ${convo.name.split(' ')[0]}`}
          onInput=${setText} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <${IconButton} icon="send" label="Send" variant="primary" onClick=${send} disabled=${!text.trim()} />
      </div>
    </div>
  </div>`;
}

export function Inbox({ id, go }) {
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [read, setRead] = useState({});
  const [tags, setTags] = useState(['Volunteer', 'Donor']);
  const [assignee, setAssignee] = useState('Ryan Rosario');
  const [personOpen, setPersonOpen] = useState(false);
  const wide = useWide();
  const current = id || (wide ? 'c1' : null);
  const convos = CONVOS.map((c) => ({ ...c, unread: c.unread && !read[c.id] && c.id !== current }));
  const counts = { open: convos.filter((c) => c.open).length, mine: convos.filter((c) => c.mine).length, all: convos.length };
  const list = useMemo(() => convos.filter((c) => (filter === 'open' ? c.open : filter === 'mine' ? c.mine : true))
    .filter((c) => !q || (c.name + ' ' + c.last + ' ' + c.handle).toLowerCase().includes(q.toLowerCase())), [filter, q, current, read]);
  const convo = CONVOS.find((c) => c.id === current);
  const pick = (cid) => { setRead({ ...read, [cid]: true }); go('inbox/' + cid); };

  return html`<${Page} title="Inbox" subtitle=${wide || !convo ? 'Instagram and Facebook messages, answered by the team and by your flows.' : null}
    class=${cx('demo-inbox', convo ? 'has-thread' : 'no-thread')}>
    <div class="hq-split demo-split">
      <${ConvoList} list=${list} current=${current} onPick=${pick} filter=${filter} setFilter=${setFilter} q=${q} setQ=${setQ} counts=${counts} />
      ${convo ? html`<${Thread} key=${convo.id} convo=${convo} onBack=${() => go('inbox')} onInfo=${() => setPersonOpen(true)} />`
        : html`<div class="hq-split__pane demo-thread is-empty"><${EmptyState} icon="messages-square" tone="peach" title="Pick a conversation">Choose someone on the left to read and reply.</${EmptyState}></div>`}
      <div class="hq-split__pane demo-person-pane">${convo && html`<${Person} convo=${convo} tags=${tags} setTags=${setTags} assignee=${assignee} setAssignee=${setAssignee} />`}</div>
    </div>
    <${Sheet} open=${personOpen} onClose=${() => setPersonOpen(false)} title="About this person" size="sm">
      ${convo && html`<${Person} convo=${convo} tags=${tags} setTags=${setTags} assignee=${assignee} setAssignee=${setAssignee} />`}
    </${Sheet}>
  </${Page}>`;
}

function useWide() {
  const mq = '(min-width: 760px)';
  const [w, setW] = useState(matchMedia(mq).matches);
  useEffect(() => {
    const m = matchMedia(mq);
    const f = () => setW(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return w;
}
