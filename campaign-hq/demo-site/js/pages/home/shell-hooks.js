// The bell and search for the whole app, wired into the shell through the kit's hooks (setShellBell and
// setShellSearch in /js/ui/index.js). installShellHooks() is safe to call many times; the hooks stay in place after
// Home is left, so the bell and search keep working on every page once Home has loaded.

import { html, useState, useEffect } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { onLive, onReconnect } from '../../lib/live.js';
import { navigate } from '../../lib/router.js';
import { sessionView } from '../../lib/store.js';
import { relTime } from '../../lib/format.js';
import { loadCss } from '../../lib/css.js';
import { setShellBell, setShellSearch, setShellChat, Button, Icon, EmptyState, Skeleton, cx } from '../../ui/index.js';
import { ChatButton } from '../team/chat-dock.js';
import { visibleAreas } from '../registry.js';

const KIND = {
  money: { icon: 'hand-coins', tone: 'mint' },
  inbox: { icon: 'messages-square', tone: 'peach' },
  automation: { icon: 'workflow', tone: 'lavender' },
  schedule: { icon: 'calendar-days', tone: 'rose' },
  team: { icon: 'users', tone: 'butter' },
  announcement: { icon: 'megaphone', tone: 'sky' },
  approval: { icon: 'square-check', tone: 'butter' },
  problem: { icon: 'circle-alert', tone: 'bad' },
  system: { icon: 'info', tone: 'slate' },
};
export const kindOf = (k) => KIND[k] || KIND.system;

let installed = false;
let state = { items: null, unread: 0, loading: false };
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
  publishBell();
}

/** Reads the bell again (after a new notice, on reconnect, or when Home loads). */
export function refreshBell() {
  if (sessionView().status !== 'ready') return Promise.resolve();
  set({ loading: true });
  return api.get('/api/home/bell', { limit: 30 }, { quiet: true }).then(
    (d) => set({ items: d.items || [], unread: d.unread || 0, loading: false }),
    () => set({ loading: false }),
  );
}

function markRead(ids) {
  const list = ids.filter(Boolean);
  if (!list.length) return Promise.resolve();
  set({
    items: (state.items || []).map((n) => (list.includes(n.id) ? { ...n, read: 1 } : n)),
    unread: Math.max(0, state.unread - (state.items || []).filter((n) => list.includes(n.id) && !n.read).length),
  });
  return api.post('/api/home/bell/read', { ids: list }, { quiet: true }).then((d) => set({ unread: d.unread }), () => refreshBell());
}

function markAll() {
  set({ items: (state.items || []).map((n) => ({ ...n, read: 1 })), unread: 0 });
  return api.post('/api/home/bell/read-all', {}, { quiet: true }).catch(() => refreshBell());
}

function useBell() {
  const [s, setS] = useState(state);
  useEffect(() => { listeners.add(setS); return () => listeners.delete(setS); }, []);
  return s;
}

function BellPanel({ close }) {
  const s = useBell();
  useEffect(() => { refreshBell(); }, []);
  const open = (n) => {
    if (!n.read) markRead([n.id]);
    if (n.route) { close(); navigate(n.route); }
  };
  if (s.items === null) return html`<div class="home-bell"><${Skeleton} lines=${4} /></div>`;
  if (!s.items.length) {
    return html`<${EmptyState} icon="bell" title="Nothing new">Gifts, replies and things waiting for you will show up here.<//>`;
  }
  return html`<div class="home-bell">
    <div class="home-bell__bar">
      <span class="home-bell__count">${s.unread ? `${s.unread} new` : 'All read'}</span>
      ${s.unread > 0 && html`<${Button} size="sm" variant="ghost" icon="check-check" onClick=${markAll}>Mark all as read<//>`}
    </div>
    <ul class="home-bell__list" aria-label="Alerts">
      ${s.items.map((n) => {
        const k = kindOf(n.kind);
        return html`<li key=${n.id}>
          <button type="button" class=${cx('home-bell__row', !n.read && 'is-unread')} onClick=${() => open(n)}
            aria-label=${`${n.title}${n.read ? '' : ', new'}`}>
            <span class="hq-tile home-bell__tile" data-tone=${k.tone}><${Icon} name=${k.icon} size=${16} /></span>
            <span class="home-bell__main">
              <span class="home-bell__title">${n.title}</span>
              ${n.body && html`<span class="home-bell__body">${n.body}</span>`}
              <time class="home-bell__at" datetime=${n.at}>${relTime(n.at)}</time>
            </span>
            ${!n.read && html`<span class="home-bell__dot" aria-hidden="true"></span>`}
          </button>
        </li>`;
      })}
    </ul>
  </div>`;
}

const renderBell = ({ close }) => html`<${BellPanel} close=${close} />`;
let bellHook = null;
function publishBell() {
  if (!installed) return;
  bellHook = { count: state.unread, render: renderBell };
  setShellBell(bellHook);
}

/** Search across the app. The shell lists its own pages, so only pages it does not have are kept. */
async function search(q) {
  const d = await api.get('/api/home/search', { q }, { quiet: true });
  const s = sessionView();
  const shellPages = new Set();
  try { for (const a of visibleAreas(s.can, false)) for (const t of a.tabs) shellPages.add(t.path); } catch { /* none */ }
  const out = [];
  for (const g of d.groups || []) {
    for (const it of g.items || []) {
      if (g.key === 'pages' && shellPages.has(it.href)) continue;
      out.push({ title: it.title, subtitle: it.subtitle, href: it.href, icon: it.icon, tone: it.tone });
    }
  }
  return out;
}

export function installShellHooks() {
  if (installed) { refreshBell(); return; }
  installed = true;
  // The bell panel's look, on every page (not only Home).
  loadCss('/css/pages/bell.css').catch(() => {});
  setShellSearch({ placeholder: 'Search people, donors, events and pages', search });
  publishBell();
  setShellChat(ChatButton);
  onLive(['notify.new'], () => refreshBell());
  onReconnect(() => refreshBell());
  refreshBell();
}
