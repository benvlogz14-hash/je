// The Slack side of Team chat: which channels are rooms, the unread numbers of both chats together, and how a Slack
// message is drawn. Slack's words arrive as small pieces (`parts`) and are only ever drawn as text.

import { html } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';

export const isSlack = (room) => String(room || '').startsWith('slack:');
const slackId = (room) => encodeURIComponent(String(room).slice(6));

export const roomPath = (room) => (isSlack(room) ? `/api/slack/rooms/${slackId(room)}` : `/api/team/chat/rooms/${encodeURIComponent(room)}`);
export const messagePath = (room, id) => `/api/${isSlack(room) ? 'slack' : 'team/chat'}/messages/${encodeURIComponent(id)}`;

const LIVE = ['team.chat.*', 'team.people.*', 'presence.changed', 'connections.changed'];

/** Every conversation: the team chat's rooms with the Slack channels after Everyone. */
export function useRooms({ quiet = false } = {}) {
  const team = useApi('/api/team/chat/rooms', { live: LIVE, quiet });
  const slack = useApi('/api/slack/rooms', { live: LIVE, quiet: true });
  const own = (team.data && team.data.items) || [];
  const extra = (slack.data && slack.data.items) || [];
  return {
    items: [...own.filter((r) => r.kind === 'general'), ...extra, ...own.filter((r) => r.kind !== 'general')],
    loaded: !!team.data && (!!slack.data || !!slack.error),
    loading: team.loading && !team.data,
    reload: () => { team.reload(); slack.reload(); },
  };
}

/** `{ total, rooms, reload }` over both chats. */
export function useChatUnread(ok) {
  const opts = { live: ['team.chat.*', 'connections.changed'], quiet: true, skip: !ok };
  const team = useApi(ok ? '/api/team/chat/unread' : null, opts);
  const slack = useApi(ok ? '/api/slack/unread' : null, opts);
  const a = team.data || {};
  const b = slack.data || {};
  return {
    total: (a.total || 0) + (b.total || 0),
    rooms: { ...(a.rooms || {}), ...(b.rooms || {}) },
    reload: () => { team.reload(); slack.reload(); },
  };
}

export function SlackMark() {
  return html`<span class="team-slack-mark">Slack</span>`;
}

function piece(p, key) {
  let out = p.t;
  if (p.k === 'link') out = html`<a href=${p.href} target="_blank" rel="noopener noreferrer">${p.t}</a>`;
  else if (p.k === 'mention' || p.k === 'channel') out = html`<span class="team-mention">${p.t}</span>`;
  else if (p.k === 'code') out = html`<code class="team-slack-code">${p.t}</code>`;
  else if (p.k === 'pre') return html`<code key=${key} class="team-slack-pre">${p.t}</code>`;
  if (p.b) out = html`<strong>${out}</strong>`;
  if (p.i) out = html`<em>${out}</em>`;
  if (p.s) out = html`<s>${out}</s>`;
  return html`<span key=${key}>${out}</span>`;
}

export const slackText = (parts) => (parts || []).map(piece);

/** The reactions offered in the menu. */
export const REACTIONS = [['+1', '👍', 'Thumbs up'], ['heart', '❤️', 'Heart'], ['tada', '🎉', 'Celebrate'], ['eyes', '👀', 'Looking'], ['white_check_mark', '✅', 'Done'], ['joy', '😂', 'Laugh']];

export const react = (id, name, on) => api.post(`/api/slack/messages/${encodeURIComponent(id)}/reactions`, { name, on });

export function Reactions({ m, onChange }) {
  if (!m.reactions || !m.reactions.length) return null;
  return html`<div class="team-reactions">${m.reactions.map((r) => html`<button type="button" key=${r.name}
    class=${r.mine ? 'team-reaction is-mine' : 'team-reaction'} aria-pressed=${r.mine ? 'true' : 'false'}
    aria-label=${`${r.name.replace(/_/g, ' ')}, ${r.count}. ${r.mine ? 'Take yours back' : 'Add yours'}`}
    onClick=${() => react(m.id, r.name, !r.mine).then(onChange, () => {})}><span aria-hidden="true">${r.emoji}</span> ${r.count}</button>`)}</div>`;
}
