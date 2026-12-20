// The thread panel: a team discussion about any one thing (a flow, a broadcast, an event, a donor...), for other
// pages to show. Room name: thread:<type>:<id>. See crates/team/README.md, "Thread panel".
//
//   import { ThreadButton, ThreadDrawer, ThreadPanel } from '/js/pages/team/thread-panel.js';
//
//   // A button that opens the discussion in a side panel (the simplest way):
//   html`<${ThreadButton} type="flow" id=${flow.id} title=${flow.name} href=${`/automations/flows/${flow.id}`} />`
//
//   // Or control the side panel yourself:
//   html`<${ThreadDrawer} open=${open} onClose=${() => setOpen(false)} type="event" id=${ev.id} title=${ev.title} href=${...} />`
//
//   // Or put the discussion straight into your page (520 px tall, a card):
//   html`<${ThreadPanel} type="broadcast" id=${b.id} title=${b.name} href=${...} inline />`
//
// `type` is lower-case letters and underscores (flow, broadcast, sequence, event, donor, contact, transaction, goal,
// task, approval...). `id` is the thing's id. `title` and `href` are saved with the first message so the Team page can
// list the discussion and link back. Viewers have no team chat, so these render nothing for them. Donor and contact
// threads also need permission to see donors.

import { html, useEffect, useState } from '/js/lib/html.js';
import { useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { Button, Drawer, cx } from '/js/ui/index.js';
import { Conversation } from './conversation.js';

const TYPE_RE = /^[a-z_]{1,24}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,80}$/;

/** The room name for a thing, or null when the type or id would be refused. */
export function threadRoom(type, id) {
  return TYPE_RE.test(String(type || '')) && ID_RE.test(String(id || '')) ? `thread:${type}:${id}` : null;
}

function allowed(session, type) {
  if (!session.can('use_team')) return false;
  if (['donor', 'contact', 'person'].includes(type) && !session.can('view_donors')) return false;
  return true;
}

/** The discussion itself. `inline` draws it as a card in the page. */
export function ThreadPanel({ type, id, title, href, inline = false, class: klass }) {
  useCss('/css/pages/team.css');
  const session = useSession();
  const room = threadRoom(type, id);
  if (!room || !allowed(session, type)) return null;
  return html`<div class=${cx('team-thread', inline && 'team-thread--inline', klass)}>
    ${!inline && html`<p class="team-thread__note">Only your team sees this discussion. Type @ to bring someone in.</p>`}
    <${Conversation} room=${room} title=${title} href=${href} compact=${!inline} />
  </div>`;
}

/** The discussion in a side panel. */
export function ThreadDrawer({ open, onClose, type, id, title, href }) {
  useCss('/css/pages/team.css');
  const session = useSession();
  if (!threadRoom(type, id) || !allowed(session, type)) return null;
  return html`<${Drawer} open=${open} onClose=${onClose} title=${title ? `Discuss: ${title}` : 'Team discussion'} width=${460}>
    ${open && html`<${ThreadPanel} type=${type} id=${id} title=${title} href=${href} />`}
  <//>`;
}

/** A "Discuss" button (with the unread count for this thread) that opens the side panel. */
export function ThreadButton({ type, id, title, href, label = 'Discuss', size = 'md', variant = 'secondary' }) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const room = threadRoom(type, id);
  const ok = !!room && allowed(session, type);
  const unread = useApi(ok ? '/api/team/chat/unread' : null, { live: ['team.chat.*'], quiet: true });
  useEffect(() => { if (!open && ok) unread.reload(); }, [open]);
  if (!ok) return null;
  const n = (unread.data && unread.data.rooms && unread.data.rooms[room]) || 0;
  return html`
    <${Button} icon="message-circle" size=${size} variant=${variant} onClick=${() => setOpen(true)}>
      ${label}${n > 0 ? ` (${n} new)` : ''}
    <//>
    <${ThreadDrawer} open=${open} onClose=${() => setOpen(false)} type=${type} id=${id} title=${title} href=${href} />`;
}
