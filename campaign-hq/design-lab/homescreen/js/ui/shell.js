// AppShell: a thin glass strip at the top and a floating glass dock of app icons at the bottom.
// The same dock is the tab bar on phones (Home, Money, Inbox, Schedule and More).
import { html, useState } from '/js/lib/html.js';
import { Icon, Avatar, AvatarStack, IconButton, cx, initials } from './base.js';
import { Menu, Sheet, OverlayHost } from './overlay.js';
import { useShell } from './layout.js';

function DockItem({ area, current, onNavigate, cls, onClick }) {
  const on = area.id === current;
  const go = (e) => {
    if (onClick) { e.preventDefault(); onClick(); return; }
    if (onNavigate) { e.preventDefault(); onNavigate(area.id); }
  };
  const badge = area.badge ? (area.badge > 99 ? '99+' : area.badge) : null;
  return html`<a class=${cx('hq-app', on && 'is-current', cls)} href=${area.href || `#/${area.id}`} onClick=${go}
    aria-current=${on ? 'page' : undefined} aria-label=${area.label + (badge ? `, ${badge} new` : '')}>
    <span class=${cx('hq-app__tile', `hq-tone-${area.tone || 'slate'}`)}>
      <${Icon} name=${area.icon} size=${26} stroke=${1.9} />
      ${badge && html`<span class="hq-app__badge" aria-hidden="true">${badge}</span>`}
    </span>
    <span class="hq-app__label" aria-hidden="true">${area.short || area.label}</span>
    <span class="hq-app__dot" aria-hidden="true"></span>
  </a>`;
}

export function AppShell({ areas = [], extra = [], current, onNavigate, phoneTabs, campaign = 'Campaign', user, online = [],
  notifications = [], userMenu = [], children, class: cls, ...rest }) {
  const s = useShell();
  const [more, setMore] = useState(false);
  const tabs = phoneTabs || areas.slice(0, 4).map((a) => a.id);
  const rest2 = [...areas.filter((a) => !tabs.includes(a.id)), ...extra];
  const moreOn = rest2.some((a) => a.id === current);
  const unread = notifications.filter((n) => n.unread).length;
  const moreBadge = rest2.reduce((n, a) => n + (a.badge || 0), 0);
  const go = (id) => { setMore(false); onNavigate && onNavigate(id); };

  return html`<div class=${cx('hq-shell', cls)} ...${rest}>
    <a class="hq-skip" href="#hq-main">Skip to content</a>

    <header class="hq-topbar">
      <div class="hq-topbar__left">
        <span class="hq-brand" aria-hidden="true">${initials(campaign.replace(/ for .*/, ''))}</span>
        <span class="hq-topbar__campaign">${campaign}</span>
      </div>
      <div class=${cx('hq-topbar__title', s.collapsed && 'is-on')} aria-hidden=${s.collapsed ? 'false' : 'true'}>${s.title}</div>
      <div class="hq-topbar__right">
        ${online.length > 0 && html`<span class="hq-topbar__online">
          <${AvatarStack} people=${online} max=${3} size=${28} />
          <span class="hq-topbar__onlinetext">${online.length} online</span>
        </span>`}
        <${Menu} align="end" label="Notifications" items=${notifications.length ? [{ heading: 'Notifications' }, ...notifications] : [{ label: 'Nothing new', disabled: true }]}
          trigger=${html`<${IconButton} icon="bell" label="Notifications" badge=${unread} variant="glass" />`} />
        ${user && html`<${Menu} align="end" label="Your account" items=${userMenu}
          trigger=${html`<button type="button" class="hq-topbar__me" aria-label=${`${user.name}, account`}>
            <${Avatar} name=${user.name} tone=${user.tone} size=${32} presence="online" /></button>`} />`}
      </div>
    </header>

    <main id="hq-main" class="hq-main" tabindex="-1">${children}</main>

    <nav class="hq-dock" aria-label="Main">
      <div class="hq-dock__group">
        ${areas.map((a) => html`<${DockItem} area=${a} current=${current} onNavigate=${go}
          cls=${!tabs.includes(a.id) && 'is-wide-only'} />`)}
      </div>
      ${extra.length > 0 && html`<span class="hq-dock__divider is-wide-only" aria-hidden="true"></span>
        <div class="hq-dock__group is-wide-only">
          ${extra.map((a) => html`<${DockItem} area=${a} current=${current} onNavigate=${go} />`)}
        </div>`}
      <${DockItem} cls="is-phone-only" current=${moreOn ? 'more' : current}
        area=${{ id: 'more', label: 'More', icon: 'layout-grid', tone: 'slate', badge: moreBadge }} onClick=${() => setMore(true)} />
    </nav>

    <${Sheet} open=${more} onClose=${() => setMore(false)} title="More" size="sm">
      <div class="hq-applib">
        ${rest2.map((a) => html`<${DockItem} area=${a} current=${current} onNavigate=${go} />`)}
      </div>
    </${Sheet}>

    <${OverlayHost} />
  </div>`;
}
