// Inbox: everyone who messaged the campaign. Wide screens show three columns (the list, the conversation, the person);
// a tablet shows the list and the conversation with the person in a drawer; a phone shows the list, then the
// conversation, with the person in a sheet. Filters: open, mine, unassigned, snoozed, closed, all, channel, tag, unread.

import { html, useEffect, useMemo, useState } from '../../lib/html.js';
import { appLoc } from '../../lib/demo.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { navigate, useRoute, setQuery } from '../../lib/router.js';
import { relTime, num } from '../../lib/format.js';
import {
  Page, Avatar, Button, Chip, Drawer, EmptyState, Icon, LoadMore, Menu, SearchInput, Sheet, Skeleton, useMedia, usePhone, cx,
} from '../../ui/index.js';
import { Thread, safeUrl, channelName, left } from './conversation.js';
import { PersonDetails } from '../automations/person.js';

const VIEWS = [
  { id: 'open', label: 'Open' },
  { id: 'mine', label: 'Mine' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'snoozed', label: 'Snoozed' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
];
/** Shown as buttons; the rest sit under More. */
const MAIN_VIEWS = ['open', 'mine', 'unassigned'];
const EMPTY = {
  open: ['inbox', 'All caught up', 'New messages land here as people write to the campaign.'],
  mine: ['user-check', 'Nothing is yours right now', 'Conversations you reply to or are given show up here.'],
  unassigned: ['users', 'Everything has an owner', 'Open conversations nobody has taken show up here.'],
  snoozed: ['alarm-clock', 'Nothing is snoozed', 'Snooze a conversation to hide it until later.'],
  closed: ['archive', 'Nothing closed yet', 'Close a conversation when it is done.'],
  all: ['messages-square', 'No conversations yet', 'When people message the campaign on Instagram or Facebook, they show up here.'],
};

function Row({ c, selected, onPick }) {
  const tags = c.tags || [];
  // About two pills fit on one line: what matters about the conversation first, then tags.
  // The reply window: a pill when it closes within a day, or when a person can no longer reply.
  const closesIn = c.window_open && c.window_closes_at ? Date.parse(c.window_closes_at) - Date.now() : null;
  const closing = closesIn != null && closesIn > 0 && closesIn < 86400000;
  const shut = c.status === 'open' && !c.opted_out && c.last_message_at && c.reply_open === false;
  const statusPills = [c.automation_paused, c.opted_out, c.status === 'snoozed', !!c.assigned_name, closing || shut].filter(Boolean).length;
  const tagRoom = Math.max(1, 2 - statusPills);
  const preview = c.last_message_text ? `${c.last_message_dir === 'out' ? 'You: ' : c.last_message_dir === 'note' ? 'Note: ' : ''}${c.last_message_text}` : 'No messages yet';
  return html`<li>
    <button type="button" class=${cx('inb-row', selected && 'is-selected', c.unread > 0 && 'is-unread')}
      aria-current=${selected ? 'true' : undefined} onClick=${() => onPick(c.id)}>
      <span class="inb-row__lead"><${Avatar} name=${c.display_name} src=${safeUrl(c.avatar_url)} size=${40} />
        <span class=${cx('inb-row__ch', `is-${c.channel_kind || 'none'}`)} title=${channelName(c.channel_kind)}><${Icon} name=${c.channel_kind === 'instagram' ? 'instagram' : c.channel_kind === 'simulator' ? 'message-circle' : 'facebook'} size=${11} /></span>
      </span>
      <span class="inb-row__main">
        <span class="inb-row__top">
          <span class="inb-row__name">${c.display_name}</span>
          ${c.last_message_at && html`<time class="inb-row__time" datetime=${c.last_message_at}>${relTime(c.last_message_at)}</time>`}
        </span>
        <span class="inb-row__preview">${preview}</span>
        ${(tags.length > 0 || c.automation_paused || c.assigned_name || c.opted_out || c.status === 'snoozed' || closing || shut) && html`<span class="inb-row__meta">
          ${closing && html`<span class="inb-pill is-paused is-more" title=${`${left(closesIn)} left to reply`} aria-label=${`${left(closesIn)} left to reply`}><${Icon} name="clock" size=${11} />${closesIn >= 3600000 ? `${Math.floor(closesIn / 3600000)}h` : `${Math.max(1, Math.round(closesIn / 60000))}m`}</span>`}
          ${shut && html`<span class="inb-pill is-more" title="Meta only allows a reply within a set time after their last message">Can't reply now</span>`}
          ${c.automation_paused && html`<span class="inb-pill is-paused"><${Icon} name="pause" size=${11} />Paused</span>`}
          ${c.opted_out && html`<span class="inb-pill is-bad">Opted out</span>`}
          ${c.status === 'snoozed' && html`<span class="inb-pill"><${Icon} name="alarm-clock" size=${11} />Snoozed</span>`}
          ${c.assigned_name && html`<span class="inb-pill"><${Icon} name="user" size=${11} />${c.assigned_name.split(' ')[0]}</span>`}
          ${tags.slice(0, tagRoom).map((t) => html`<span key=${t.id} class="inb-pill" data-tone=${t.tone}>${t.name}</span>`)}
          ${tags.length > tagRoom && html`<span class="inb-pill is-more" aria-label=${`${tags.length - tagRoom} more tags`}>+${tags.length - tagRoom}</span>`}
        </span>`}
      </span>
      ${c.unread > 0 && html`<span class="inb-row__count" aria-label=${`${c.unread} unread`}>${c.unread > 99 ? '99+' : c.unread}</span>`}
    </button>
  </li>`;
}

export function InboxView({ selected }) {
  useCss('/css/pages/inbox.css');
  const route = useRoute();
  const phone = usePhone();
  const wide = useMedia('(min-width: 1200px)');
  const view = VIEWS.some((v) => v.id === route.query.view) ? route.query.view : 'open';
  const channel = route.query.channel || '';
  const tag = route.query.tag || '';
  const unread = route.query.unread === '1';
  const [q, setQ] = useState(route.query.q || '');
  const [qLive, setQLive] = useState(q);
  useEffect(() => { const t = setTimeout(() => setQLive(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const params = { view, q: qLive || undefined, channel: channel || undefined, tag: tag || undefined, unread: unread ? '1' : undefined, limit: 40 };
  const list = useApi('/api/inbox/conversations', { params, live: ['inbox.message.new', 'inbox.conversation.changed'] });
  const tags = useApi('/api/inbox/tags', { quiet: true, live: ['inbox.conversation.changed'] });
  const channels = useApi('/api/inbox/channels', { quiet: true });
  const [more, setMore] = useState({ items: [], next: undefined, busy: false });
  const [personOpen, setPersonOpen] = useState(false);
  const key = JSON.stringify(params);
  useEffect(() => setMore({ items: [], next: undefined, busy: false }), [key]);
  useEffect(() => setPersonOpen(false), [selected]);

  const first = (list.data && list.data.items) || [];
  const items = useMemo(() => {
    const seen = new Set(first.map((c) => c.id));
    return [...first, ...more.items.filter((c) => !seen.has(c.id))];
  }, [first, more.items]);
  const next = more.next !== undefined ? more.next : list.data && list.data.next;
  const counts = (list.data && list.data.counts) || {};

  const loadMore = async () => {
    if (!next || more.busy) return;
    setMore({ ...more, busy: true });
    try {
      const r = await api.get('/api/inbox/conversations', { ...params, cursor: next });
      setMore({ items: [...more.items, ...(r.items || [])], next: r.next || null, busy: false });
    } catch (_) { setMore({ ...more, busy: false }); }
  };
  const go = (id) => navigate(`/inbox/${id}${appLoc().search}`);
  const setFilter = (patch) => setQuery(patch, { replace: true });

  const tagList = (tags.data && tags.data.items) || [];
  const chList = (channels.data && channels.data.items) || [];
  const tagName = tag && (tagList.find((t) => t.id === tag || t.name === tag) || {}).name;
  const filtersOn = !!(channel || tag || unread || qLive);

  const showList = !phone || !selected;
  const showThread = !!selected && (!phone || true);
  const [ei, et, eb] = EMPTY[view];

  const listCol = html`<aside class="inb-list" aria-label="Conversations">
    <div class="inb-list__tools">
      <${SearchInput} value=${q} onInput=${(v) => setQ(v)} placeholder="Search names, handles and messages" />
      <div class="inb-views" role="group" aria-label="Which conversations">
        ${VIEWS.filter((v) => MAIN_VIEWS.includes(v.id)).map((v) => html`<button key=${v.id} type="button" aria-pressed=${view === v.id ? 'true' : 'false'}
          class=${cx('inb-view', view === v.id && 'is-on')} onClick=${() => setFilter({ view: v.id === 'open' ? null : v.id })}>
          ${v.label}${counts[v.id] > 0 ? html` <span class="inb-view__n">${num(counts[v.id])}</span>` : ''}
        </button>`)}
        <${Menu} label="More conversations" align="end" width=${220}
          trigger=${html`<button type="button" class=${cx('inb-view', !MAIN_VIEWS.includes(view) && 'is-on')}>
            ${MAIN_VIEWS.includes(view) ? 'More' : VIEWS.find((v) => v.id === view).label}
            ${!MAIN_VIEWS.includes(view) && counts[view] > 0 && view === 'snoozed' ? html` <span class="inb-view__n">${num(counts[view])}</span>` : ''}
            <${Icon} name="chevron-down" size=${14} /></button>`}
          items=${VIEWS.filter((v) => !MAIN_VIEWS.includes(v.id)).map((v) => ({
            label: v.label, hint: v.id === 'snoozed' && counts.snoozed ? num(counts.snoozed) : '', checked: view === v.id,
            onClick: () => setFilter({ view: v.id }),
          }))} />
      </div>
      <div class="inb-filters">
        <${Chip} selected=${unread} icon="mail" count=${counts.unread || undefined} onClick=${() => setFilter({ unread: unread ? null : '1' })}>Unread<//>
        <${Menu} label="Channel" width=${220} trigger=${html`<${Chip} selected=${!!channel} icon="radio">${channel ? channelName((chList.find((c) => c.id === channel) || {}).kind) : 'Channel'}<//>`}
          items=${[{ label: 'Every channel', checked: !channel, onClick: () => setFilter({ channel: null }) },
            ...chList.map((c) => ({ label: channelName(c.kind), hint: c.name || '', checked: channel === c.id, onClick: () => setFilter({ channel: c.id }) }))]} />
        <${Menu} label="Tag" width=${240} trigger=${html`<${Chip} selected=${!!tag} icon="tag">${tagName || 'Tag'}<//>`}
          items=${[{ label: 'Any tag', checked: !tag, onClick: () => setFilter({ tag: null }) },
            ...tagList.map((t) => ({ label: t.name, hint: `${num(t.count)}`, checked: tag === t.id, onClick: () => setFilter({ tag: t.id }) }))]} />
        ${filtersOn && html`<button type="button" class="inb-link" onClick=${() => { setQ(''); setFilter({ channel: null, tag: null, unread: null }); }}>Clear</button>`}
      </div>
    </div>
    <div class="inb-list__scroll">
      ${list.loading && !list.data
        ? html`<div class="inb-list__skel">${[0, 1, 2, 3, 4, 5].map((i) => html`<${Skeleton} key=${i} h=${60} />`)}</div>`
        : items.length === 0
          ? (filtersOn
            ? html`<${EmptyState} icon="search" title="Nobody matches">Try other words or clear the filters.<//>`
            : html`<${EmptyState} icon=${ei} title=${et}>${eb}<//>`)
          : html`<ul class="inb-list__ul" role="list">${items.map((c) => html`<${Row} key=${c.id} c=${c} selected=${c.id === selected} onPick=${go} />`)}</ul>
            ${next && html`<${LoadMore} onClick=${loadMore} loading=${more.busy} />`}`}
    </div>
  </aside>`;

  const person = selected && html`<${PersonDetails} id=${selected} compact />`;
  const sub = counts.unread ? `${num(counts.unread)} unread, ${num(counts.open || 0)} open` : counts.open ? `${num(counts.open)} open, nothing unread` : 'Messages from Instagram and Facebook';

  return html`<${Page} title="Inbox" subtitle=${sub} wide
    actions=${!phone && html`<${Button} size="sm" icon="contact" href="/automations/people">People<//>`}>
    <div class=${cx('inb', selected && 'has-thread', wide && 'is-wide', phone && 'is-phone')}>
      ${showList && listCol}
      ${!phone && !selected && html`<div class="inb-pick"><${EmptyState} icon="message-square" title="Pick a conversation">Choose someone on the left to read and reply.<//></div>`}
      ${showThread && html`<${Thread} key=${selected} id=${selected}
        onBack=${phone ? () => navigate(`/inbox${appLoc().search}`) : null}
        onPerson=${wide ? null : () => setPersonOpen(true)} personOpen=${wide} />`}
      ${wide && selected && html`<aside class="inb-person" aria-label="About this person">${person}</aside>`}
    </div>
    ${!wide && !phone && html`<${Drawer} open=${personOpen && !!selected} onClose=${() => setPersonOpen(false)} title="About this person" width=${400}>${personOpen && person}<//>`}
    ${phone && html`<${Sheet} open=${personOpen && !!selected} onClose=${() => setPersonOpen(false)} title="About this person" size="lg">${personOpen && person}<//>`}
  <//>`;
}

export default function InboxPage() {
  return html`<${InboxView} selected=${null} />`;
}
