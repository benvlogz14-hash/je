// Team chat wherever you are: the chat card that stays open on Home, and the chat button in the top bar that opens
// the same chat in a side panel on every page. The room picker lists Everyone, each teammate and the discussions.
// People without team chat (viewers) get neither.

import { html, useState } from '../../lib/html.js';
import { useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { Button, Drawer, Icon, IconButton, Menu } from '../../ui/index.js';
import { Conversation } from './conversation.js';
import { refIcon } from './shared.js';

const LIVE = ['team.chat.*', 'team.people.*', 'presence.changed'];

/** The room picker and one conversation. `card` draws it as a card (Home). */
export function TeamChat({ card = false }) {
  useCss('/css/pages/team.css');
  const [room, setRoom] = useState('general');
  const rooms = useApi('/api/team/chat/rooms', { live: LIVE, quiet: true });
  const items = (rooms.data && rooms.data.items) || [];
  const now = items.find((r) => r.room === room);
  const title = (now && now.title) || 'Everyone';
  const elsewhere = items.reduce((n, r) => n + (r.room === room ? 0 : r.unread || 0), 0);
  return html`<section class=${card ? 'team-dock is-card' : 'team-dock'} aria-label="Team chat">
    <header class="team-dock__head">
      <${Menu} label="Pick a conversation" width=${280} trigger=${html`<button type="button" class="team-dock__room">
          <span class="team-dock__title">${card ? 'Team chat' : 'Talking with'}</span>
          <span class="team-dock__with">${title}<${Icon} name="chevron-down" size=${15} />
            ${elsewhere > 0 && html`<span class="team-dock__n" aria-label=${`${elsewhere} unread in other conversations`}>${elsewhere}</span>`}</span>
        </button>`}
        items=${items.map((r) => ({
          label: r.title, icon: r.kind === 'general' ? 'users' : r.kind === 'dm' ? 'user' : refIcon(r.ref_type),
          hint: r.unread ? `${r.unread} new` : undefined, checked: r.room === room, onClick: () => setRoom(r.room),
        }))} />
      <${IconButton} icon="maximize-2" label="Open the chat page" size="sm" href=${`/team?room=${encodeURIComponent(room)}`} />
    </header>
    <${Conversation} key=${room} room=${room} compact onRead=${rooms.reload} />
  </section>`;
}

/** The chat button in the top bar, with how many messages are waiting. */
export function ChatButton() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const ok = session.can('use_team');
  const unread = useApi(ok ? '/api/team/chat/unread' : null, { live: ['team.chat.*'], quiet: true, skip: !ok });
  if (!ok) return null;
  const n = (unread.data && unread.data.total) || 0;
  const close = () => { setOpen(false); unread.reload(); };
  return html`<${IconButton} icon="message-circle" label=${n ? `Team chat, ${n} new` : 'Team chat'} badge=${n || undefined}
      class="hq-topbar__btn hq-topbar__chat" aria-haspopup="dialog" onClick=${() => setOpen(true)} />
    <${Drawer} open=${open} onClose=${close} title="Team chat" width=${440} class="team-dock-drawer">${open && html`<${TeamChat} />`}<//>`;
}
