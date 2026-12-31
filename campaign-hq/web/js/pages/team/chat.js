// Team, Chat: rooms on the left (Everyone, a direct message with each teammate, discussions on things), the
// conversation on the right. On a phone the list and the conversation take turns (?room= picks one).

import { html, useMemo, useState } from '/js/lib/html.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { relTime } from '/js/lib/format.js';
import { Page, Avatar, Tile, Skeleton, EmptyState, SearchInput, usePhone, cx } from '/js/ui/index.js';
import { Conversation } from './conversation.js';
import { refIcon } from './shared.js';
import { useRooms, SlackMark } from './slack.js';

function RoomRow({ r, selected, onPick }) {
  let lead;
  if (r.kind === 'general') lead = html`<${Tile} icon="users" size=${40} />`;
  else if (r.kind === 'dm') lead = html`<${Avatar} name=${r.title} tone=${r.user && r.user.tone} size=${40} presence=${r.user && r.user.online ? 'online' : undefined} />`;
  else if (r.kind === 'slack') lead = html`<${Tile} icon="hash" size=${40} tone="lavender" />`;
  else lead = html`<${Tile} icon=${refIcon(r.ref_type)} size=${40} tone="slate" />`;
  const preview = r.last ? `${r.last.by}: ${r.last.text}` : r.kind === 'dm' ? (r.user && r.user.title) || 'Say hello' : 'No messages yet';
  return html`<li>
    <button type="button" class=${cx('team-room', selected && 'is-selected', r.unread > 0 && 'is-unread')}
      aria-current=${selected ? 'true' : undefined} onClick=${() => onPick(r.room)}>
      <span class="team-room__lead">${lead}</span>
      <span class="team-room__main">
        <span class="team-room__top">
          <span class="team-room__title">${r.title}</span>

          ${r.last && html`<time class="team-room__time" datetime=${r.last.at}>${relTime(r.last.at)}</time>`}
        </span>
        <span class="team-room__bottom">
          <span class="team-room__preview">${r.kind === 'slack' && html`<${SlackMark} />`} ${preview}</span>
          ${r.unread > 0 && html`<span class="team-room__count" aria-label=${`${r.unread} unread`}>${r.unread > 99 ? '99+' : r.unread}</span>`}
        </span>
      </span>
    </button>
  </li>`;
}

export default function ChatPage() {
  useCss('/css/pages/team.css');
  const route = useRoute();
  const phone = usePhone();
  const simple = !!useSession().simple;
  const rooms = useRooms();
  const [q, setQ] = useState('');
  const items = rooms.items;
  const wanted = route.query.room;
  // The simple view with nobody else to write to yet is one chat, without a list beside it.
  const only = simple && rooms.loaded && items.length <= 1;
  const selected = wanted || (phone && !only ? null : 'general');
  const pick = (room) => setQuery({ room }, { replace: !phone });
  const current = items.find((r) => r.room === selected);

  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const match = (r) => !ql || String(r.title).toLowerCase().includes(ql);
    return [
      { id: 'general', label: null, rows: items.filter((r) => r.kind === 'general' && match(r)) },
      { id: 'slack', label: 'Slack channels', rows: items.filter((r) => r.kind === 'slack' && match(r)) },
      { id: 'dm', label: simple ? 'One person' : 'Direct messages', rows: items.filter((r) => r.kind === 'dm' && match(r)) },
      { id: 'thread', label: 'Discussions', rows: items.filter((r) => r.kind === 'thread' && match(r)) },
    ].filter((g) => g.rows.length);
  }, [items, q, simple]);

  const unread = items.reduce((n, r) => n + (r.unread || 0), 0);
  const showList = !only && (!phone || !selected);
  const showConvo = !phone || !!selected;
  const roomOk = selected === 'general' || !!current || (selected && selected.startsWith('thread:')) || (selected && selected.startsWith('dm:'));

  return html`<${Page} title=${simple ? 'Team chat' : 'Team'} subtitle=${unread ? `${unread} unread ${unread === 1 ? 'message' : 'messages'}` : 'Talk with everyone on the campaign'} wide>
    <div class=${cx('team-chat', phone && selected && 'is-convo', only && 'is-only')}>
      ${showList && html`<aside class="team-chat__rooms" aria-label="Conversations">
        ${(!simple || items.length > 9) && html`<div class="team-chat__search"><${SearchInput} value=${q} onInput=${setQ} placeholder="Find a person or discussion" /></div>`}
        ${rooms.loading ? html`<div class="team-chat__skel">${[0, 1, 2, 3, 4].map((i) => html`<${Skeleton} key=${i} h=${52} />`)}</div>`
          : groups.length === 0 ? html`<p class="team-chat__none">Nobody matches "${q}".</p>`
            : groups.map((g) => html`<div key=${g.id} class="team-chat__group">
                ${g.label && html`<h3 class="team-chat__group-title">${g.label}</h3>`}
                <ul class="team-chat__list" role="list">${g.rows.map((r) => html`<${RoomRow} key=${r.room} r=${r} selected=${r.room === selected} onPick=${pick} />`)}</ul>
              </div>`)}
        ${!simple && !rooms.loading && items.filter((r) => r.kind === 'dm').length === 0 && html`<p class="team-chat__none">Invite teammates on Settings, Team members to message them here.</p>`}
      </aside>`}
      ${showConvo && html`<div class="team-chat__main">
        ${selected && roomOk
          ? html`<${Conversation} room=${selected} onRead=${() => rooms.reload()} onBack=${phone && !only ? () => setQuery({ room: null }, { replace: false }) : null} />`
          : html`<${EmptyState} icon="message-circle" title="Pick a conversation">Choose Everyone or a teammate on the left.<//>`}
      </div>`}
    </div>
  <//>`;
}
