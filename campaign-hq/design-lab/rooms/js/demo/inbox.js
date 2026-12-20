// Inbox: the peach room. Instagram and Messenger in one team inbox.
import { html, cx, useState, useEffect, useRef, useMemo } from '/js/lib/html.js';
import {
  Page, Card, Button, IconButton, Segmented, SearchInput, Avatar, Badge, Tag, Toggle, ChatBubble, Icon, Menu, Sheet,
  KeyValue, Textarea, Banner, EmptyState, toast,
} from '/js/ui/index.js';
import { money, relTime } from '/js/lib/format.js';
import { CONVERSATIONS, THREAD, PERSON } from './data.js';

function useMedia(q) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [q]);
  return m;
}

const AppMark = ({ app }) => html`<span class=${'app-mark is-' + app} title=${app === 'instagram' ? 'Instagram' : 'Messenger'}>
  <${Icon} name=${app === 'instagram' ? 'instagram' : 'messenger'} size=${12} stroke=${2.4} /><span class="hq-sr">${app === 'instagram' ? 'Instagram' : 'Messenger'}</span></span>`;

const SAVED = [
  { label: 'Door knock details', text: 'We meet Saturday at 10 AM at the library on Main Street. Wear comfy shoes!' },
  { label: 'Parking', text: 'Free parking is behind the library on Elm Street.' },
  { label: 'Thank you', text: 'Thank you so much. Jane is grateful you are with us.' },
];

export function Inbox() {
  const phone = useMedia('(max-width: 639px)');
  const roomy = useMedia('(min-width: 1180px)');
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [convs, setConvs] = useState(CONVERSATIONS);
  const [sel, setSel] = useState(phone ? null : 'c1');
  const [threads, setThreads] = useState(() => Object.fromEntries(CONVERSATIONS.map((c) => [c.id, c.id === 'c1' ? THREAD : [{ side: 'in', text: c.last, time: new Date(c.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }]])));
  const [draft, setDraft] = useState('');
  const [personOpen, setPersonOpen] = useState(false);
  const [people, setPeople] = useState(() => Object.fromEntries(CONVERSATIONS.map((c) => [c.id, c.id === 'c1' ? PERSON
    : { name: c.name, handle: c.handle, follows: c.app === 'instagram', tags: [c.tag], email: null, zip: null, gifts: [], assigned: c.mine ? 'Ryan Rosario' : 'Nobody yet', note: '' }])));
  const [pausedFor, setPausedFor] = useState({});
  const end = useRef(null);

  const list = useMemo(() => convs.filter((c) =>
    (filter === 'all' || (filter === 'open' ? c.open : c.mine)) &&
    (!q || (c.name + ' ' + c.handle + ' ' + c.last).toLowerCase().includes(q.toLowerCase()))), [convs, filter, q]);
  const conv = convs.find((c) => c.id === sel);
  const msgs = (sel && threads[sel]) || [];
  const person = (sel && people[sel]) || PERSON;
  const first = person.name.split(' ')[0];
  const setPerson = (f) => setPeople((all) => ({ ...all, [sel]: f(all[sel]) }));
  const paused = !!pausedFor[sel];
  const setPaused = (v) => setPausedFor((m) => ({ ...m, [sel]: v }));

  useEffect(() => { end.current && end.current.scrollIntoView({ block: 'end' }); }, [msgs.length, sel]);

  const open = (c) => {
    setSel(c.id);
    setConvs((l) => l.map((x) => (x.id === c.id ? { ...x, unread: false } : x)));
  };
  const send = (text) => {
    const t = (text ?? draft).trim();
    if (!t) return;
    const time = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    setThreads((all) => ({ ...all, [sel]: [...all[sel], { side: 'out', by: 'agent', author: 'You', text: t, time }] }));
    setConvs((l) => l.map((x) => (x.id === sel ? { ...x, last: 'You: ' + t, at: new Date().toISOString() } : x)));
    setDraft('');
  };
  const counts = { open: convs.filter((c) => c.open).length, mine: convs.filter((c) => c.mine).length, all: convs.length };

  const listPane = html`<section class="inbox-pane inbox-list" aria-label="Conversations">
    <div class="inbox-list__top">
      <${Segmented} full size="sm" label="Which conversations" value=${filter} onChange=${setFilter}
        options=${[{ value: 'open', label: 'Open', count: counts.open }, { value: 'mine', label: 'Mine', count: counts.mine }, { value: 'all', label: 'All' }]} />
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search messages" />
    </div>
    <div class="inbox-list__rows" role="list">
      ${list.length ? list.map((c) => html`<button type="button" role="listitem" key=${c.id} onClick=${() => open(c)}
          class=${cx('conv', c.id === sel && !phone && 'is-selected', c.unread && 'is-unread')} aria-current=${c.id === sel ? 'true' : undefined}>
          <span class="conv__av"><${Avatar} name=${c.name} size=${44} tone=${c.tone} /><${AppMark} app=${c.app} /></span>
          <span class="conv__main">
            <span class="conv__top"><strong>${c.name}</strong><span class="conv__time hq-num">${relTime(c.at).replace(' ago', '')}</span></span>
            <span class="conv__last">${c.last}</span>
            <span class="conv__foot"><span class="conv__handle">${c.handle}</span><${Tag} tone=${c.tone}>${c.tag}</${Tag}></span>
          </span>
          ${c.unread ? html`<span class="conv__dot" aria-label="Unread"></span>` : null}
        </button>`)
        : html`<${EmptyState} icon="search" title="No conversations match">Try another name or clear the search.</${EmptyState}>`}
    </div>
  </section>`;

  const personPanel = html`<div class="person">
    <div class="person__head">
      <${Avatar} name=${person.name} size=${72} tone="mint" />
      <h3>${person.name}</h3>
      <span class="muted">${person.handle}</span>
      ${person.follows ? html`<${Badge} tone="peach"><${Icon} name="check" size=${12} stroke=${3} /> Follows the campaign</${Badge}>` : null}
    </div>
    <div class="person__block">
      <h4 class="mini-title">Tags</h4>
      <div class="person__tags">
        ${person.tags.map((t) => html`<${Tag} key=${t} tone=${t === 'Donor' ? 'mint' : 'peach'} onRemove=${() => { setPerson((p) => ({ ...p, tags: p.tags.filter((x) => x !== t) })); toast(`Removed the ${t} tag`); }}>${t}</${Tag}>`)}
        <${Menu} items=${['Event', 'Yard sign', 'Spanish speaker', 'Host'].filter((t) => !person.tags.includes(t)).map((t) => ({ label: t, icon: 'tag', onClick: () => setPerson((p) => ({ ...p, tags: [...p.tags, t] })) }))}
          trigger=${html`<button type="button" class="add-tag"><${Icon} name="plus" size=${14} stroke=${2.6} />Add tag</button>`} />
      </div>
    </div>
    <div class="person__block">
      <${KeyValue} items=${[{ label: 'Email', value: person.email || 'Not shared yet' }, { label: 'ZIP code', value: person.zip || 'Not shared yet' }]} cols=${2} />
    </div>
    <div class="person__block">
      <h4 class="mini-title">Gifts <span class="muted">${person.gifts.length ? `${person.gifts.length} gifts, ${money(person.gifts.reduce((s, g) => s + g.amount, 0))} in all` : 'No gifts yet'}</span></h4>
      ${person.gifts.map((g) => html`<div class="gift" key=${g.date}><span>${g.date}</span><span class="refcode">${g.ref}</span><strong class="hq-num">${money(g.amount)}</strong></div>`)}
    </div>
    <div class="person__block">
      <h4 class="mini-title">Assigned to</h4>
      <${Menu} items=${['Ryan Rosario', 'Ben Gingold', 'Maya Chen'].map((n) => ({ label: n, checked: person.assigned === n, onClick: () => { setPerson((p) => ({ ...p, assigned: n })); toast(`Assigned to ${n}`); } }))}
        trigger=${html`<button type="button" class="assign"><${Avatar} name=${person.assigned} size=${28} /><span>${person.assigned}</span><${Icon} name="chevron-down" size=${16} /></button>`} />
    </div>
    <div class="person__block">
      <h4 class="mini-title">Note</h4>
      <${Textarea} value=${person.note} rows=${3} onInput=${(v) => setPerson((p) => ({ ...p, note: v }))} aria-label=${'Note about ' + first} />
      <${Button} size="sm" variant="secondary" class="note-save" onClick=${() => toast('Note saved')}>Save note</${Button}>
    </div>
  </div>`;

  const thread = conv && html`<section class="inbox-pane inbox-thread" aria-label=${'Conversation with ' + conv.name}>
    <header class="thread__head">
      ${phone ? html`<${IconButton} icon="chevron-left" label="Back to conversations" onClick=${() => setSel(null)} />` : null}
      <${Avatar} name=${conv.name} size=${40} tone=${conv.tone} />
      <div class="thread__who"><strong>${conv.name}</strong><span class="muted"><${AppMark} app=${conv.app} /> ${conv.handle}</span></div>
      ${!roomy ? html`<${Button} size="sm" variant="secondary" icon="user" onClick=${() => setPersonOpen(true)}>Details</${Button}>` : null}
      <${Menu} align="end" items=${[
        { label: 'Mark as done', icon: 'check', onClick: () => { setConvs((l) => l.map((x) => (x.id === sel ? { ...x, open: false } : x))); toast(`Marked ${conv.name} as done`, { action: { label: 'Undo', onClick: () => setConvs((l) => l.map((x) => (x.id === conv.id ? { ...x, open: true } : x))) } }); } },
        { label: 'Mark as unread', icon: 'mail', onClick: () => { setConvs((l) => l.map((x) => (x.id === sel ? { ...x, unread: true } : x))); toast('Marked as unread'); } },
        'divider',
        { label: 'Block this person', icon: 'circle-x', danger: true, onClick: () => toast('Blocking needs a second person to agree. Ben has been asked.', { icon: 'shield-check' }) },
      ]} trigger=${html`<${IconButton} icon="ellipsis" label="More actions" />`} />
    </header>
    <div class="thread__body">
      ${msgs.map((m, i) => m.kind === 'event'
        ? html`<div class="thread__event" key=${i}><${Icon} name="message-circle" size=${14} />${m.text}</div>`
        : html`<${ChatBubble} key=${i} side=${m.side} text=${m.text} by=${m.by} author=${m.author} time=${m.time}
            quickReplies=${m.quick} onQuickReply=${(qr) => toast(`${first} sees "${qr}" as a button`, { icon: 'mouse-pointer-click' })}
            card=${m.card && { ...m.card, button: { label: m.card.button, onClick: () => toast('Opens ActBlue with the ref code dm_donate', { icon: 'external-link' }) } }} />`)}
      <div ref=${end}></div>
    </div>
    <footer class="thread__foot">
      ${paused ? html`<${Banner} tone="warn" icon="pause" title="${'Automation is paused for ' + first}">Only people on the team will answer until you turn it back on.</${Banner}>` : null}
      <div class="thread__bar">
        <${Toggle} checked=${paused} label="Pause automation for this person" onChange=${(v) => { setPaused(v); toast(v ? `Automation paused for ${first}` : `Automation is back on for ${first}`, { icon: v ? 'pause' : 'play' }); }} />
        <span class="window-note"><${Icon} name="clock" size=${15} />You can reply for 21 more hours</span>
      </div>
      <div class="composer">
        <${Menu} items=${SAVED.map((s) => ({ label: s.label, icon: 'message-square-text', onClick: () => setDraft(s.text) }))}
          trigger=${html`<${IconButton} icon="message-square-text" label="Saved replies" variant="secondary" />`} />
        <${Textarea} value=${draft} rows=${1} autosize placeholder=${'Reply to ' + conv.name.split(' ')[0]} aria-label="Your reply"
          onInput=${setDraft} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <${IconButton} icon="send" label="Send" variant="primary" onClick=${() => send()} disabled=${!draft.trim()} />
      </div>
    </footer>
  </section>`;

  const showThread = phone && conv;
  return html`<${Page} title="Inbox" subtitle=${showThread ? null : 'Instagram and Facebook messages, in one place.'} wide class=${cx('inbox-page', showThread && 'is-thread')}
    actions=${html`<${Button} variant="primary" icon="pencil" class="demo-act" aria-label="New message"
      onClick=${() => toast('Meta only lets you message people who wrote to you first. Pick a conversation to reply.', { icon: 'info', duration: 5200 })}>New message</${Button}>`}>
    <div class=${cx('inbox', roomy && 'is-roomy')}>
      ${!showThread ? listPane : null}
      ${!phone ? (thread || html`<section class="inbox-pane inbox-thread"><${EmptyState} icon="messages-square" title="Pick a conversation">Messages from Instagram and Messenger show up on the left.</${EmptyState}></section>`) : showThread ? thread : null}
      ${roomy && conv ? html`<aside class="inbox-pane inbox-person" aria-label="About this person">${personPanel}</aside>` : null}
    </div>
    <${Sheet} open=${personOpen && !roomy} onClose=${() => setPersonOpen(false)} title="About this person" size="sm">${personPanel}</${Sheet}>
  </${Page}>`;
}
