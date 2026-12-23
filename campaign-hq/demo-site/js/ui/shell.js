// The app shell: the floating glass sidebar (an icon rail on tablets), the glass top bar the large title slides under,
// the phone tab bar with a More sheet, search, the bell, the "Sample data" pill, the person menu (simple view,
// appearance, sign out) and the room: the page wall takes the tone of the area you are in.
//
// Hooks for the Home builder (or any page) to fill the bell and search:
//
//   import { setShellBell, setShellSearch } from './index.js';
//   setShellBell({ count: 3, render: ({ close }) => html`...the list...` });   // null puts the default back
//   setShellCounts({ inbox: 3 });                                            // counts beside areas in the navigation
//   setShellSearch({ placeholder: 'Search people, gifts and pages', search: async (q) => [
//     { title: 'Maria Lopez', subtitle: 'Donor, gave $50', href: '/fundraising/donors/don_1', icon: 'user', tone: 'mint' },
//   ] });
//
// Without hooks the bell says there is nothing new, and search finds pages of the app.

import { demoView, setDemoView } from '../lib/demo.js';
import { html, useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect } from '../lib/html.js';
import { Link, navigate } from '../lib/router.js';
import { initials } from '../lib/format.js';
import { api } from '../lib/api.js';
import { createStore, useStore } from '../lib/store.js';
import { phoneTabs, visibleAreas } from '../pages/registry.js';
import { cx, Icon, ShellCtx, usePhone, useMedia, toneOf, nextIndex } from './base.js';
import { IconButton, Menu, Popover, SearchInput, Toggle, Button } from './controls.js';
import { Avatar, AvatarStack, List, ListRow } from './data.js';
import { Sheet } from './overlays.js';
import { EmptyState } from './surfaces.js';
import { Page } from './layout.js';

// ---------------------------------------------------------------- Hooks for other builders

const hooks = createStore({ bell: null, search: null, chat: null, counts: {} });

/** Put a chat button in the top bar: a component (or null). */
export function setShellChat(chat) { hooks.set({ chat: chat || null }); }

/** Fill the bell: { count, render({ close }) }. Pass null for the default. Returns a function that puts the default back. */
export function setShellBell(bell) {
  hooks.set({ bell: bell || null });
  return () => { if (hooks.get().bell === bell) hooks.set({ bell: null }); };
}

/** Small counts beside areas in the navigation, by area id: setShellCounts({ inbox: 3 }). Pass {} or null to clear. */
export function setShellCounts(counts) {
  hooks.set({ counts: counts || {} });
  return () => { if (hooks.get().counts === counts) hooks.set({ counts: {} }); };
}

/** Add results to search: { placeholder, search(q) -> Promise<[{ title, subtitle, href, icon, tone }]> }. */
export function setShellSearch(search) {
  hooks.set({ search: search || null });
  return () => { if (hooks.get().search === search) hooks.set({ search: null }); };
}

// ---------------------------------------------------------------- Navigation items

const SIMPLE_NAMES = { calendar: 'Calendar', email: 'Emails', chat: 'Team chat', calltime: 'Call time', approvals: 'Approvals', day: 'Day sheet', notes: 'Notes', home: 'Home' };
const SIMPLE_ICONS = { home: 'house', calendar: 'calendar-days', day: 'list-checks', chat: 'message-circle', approvals: 'square-check', calltime: 'phone', notes: 'sticky-note' };
const SIMPLE_ORDER = ['home', 'calendar', 'approvals', 'chat', 'day'];
// The Call time button right under Home, for the candidate: straight to ActBlue (pages/schedule/calls.js listens).
const CALLS = { key: 'calls-go', label: 'Call time', short: 'Call time', icon: 'phone', tone: 'mint', go: () => window.dispatchEvent(new CustomEvent('hq:calls-start')) };

function navItems(areas, simple) {
  if (!simple) return areas.map((a) => ({ key: a.id, label: a.label, short: a.short || a.label, href: a.href, icon: a.icon, tone: a.tone, areaId: a.id }));
  const out = [];
  for (const a of areas) for (const t of a.tabs) {
    out.push({ key: `${a.id}:${t.id}`, tabId: t.id, label: SIMPLE_NAMES[t.id] || t.label, short: SIMPLE_NAMES[t.id] || t.label, href: t.path, icon: SIMPLE_ICONS[t.id] || a.icon, tone: a.tone, areaId: a.id });
  }
  return out.sort((x, y) => (SIMPLE_ORDER.indexOf(x.tabId) + 99) % 99 - (SIMPLE_ORDER.indexOf(y.tabId) + 99) % 99);
}

function isCurrent(item, area, tab, simple) {
  if (!area) return false;
  if (simple) return item.areaId === area.id && (!tab || item.tabId === tab.id || (area.tabs.length === 1));
  return item.areaId === area.id;
}

// ---------------------------------------------------------------- The shell

export function AppShell({ areas = [], area, tab, route = {}, session = {}, connection, children }) {
  const phone = usePhone();
  const rail = useMedia('(min-width: 640px) and (max-width: 1099px)');
  const simple = !!session.simple;
  const can = session.can || (() => true);
  const callsBtn = can('use_call_time') && (simple || (session.user || {}).role === 'candidate');
  const items = useMemo(() => {
    const v = navItems(areas, simple);
    if (callsBtn) v.splice(1, 0, CALLS);
    return v;
  }, [areas, simple, callsBtn]);
  const main = items.filter((i) => i.areaId !== 'settings');
  const extra = items.filter((i) => i.areaId === 'settings');
  const tabsForPhone = useMemo(() => {
    if (simple) {
      const first = items.slice(0, 5);
      return first.map((i) => ({ id: i.key, go: i.go, label: i.short, href: i.href, icon: i.icon, tone: i.tone, item: i }));
    }
    try {
      const v = phoneTabs(can, false);
      if (!callsBtn) return v;
      // The bar holds five: Inbox gives way (it is still in More).
      const more = v.find((t) => t.id === 'more') || { id: 'more', label: 'More', icon: 'ellipsis', areas: [] };
      const pages = v.filter((t) => t.id !== 'more');
      const kept = pages.filter((t) => t.id !== 'inbox').slice(0, 3);
      const moved = areas.filter((a) => pages.some((t) => t.area === a.id && !kept.includes(t)));
      return [kept[0], { ...CALLS, id: CALLS.key }, ...kept.slice(1), { ...more, areas: [...moved, ...more.areas] }];
    } catch { return []; }
  }, [items, simple, session.perms, callsBtn]);

  const [pageInfo, setPageInfo] = useState(null);
  const [actionsEl, setActionsEl] = useState(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const shellRef = useRef(null);
  const h = useStore(hooks);
  const counts = h.counts || {};

  // The room.
  useEffect(() => {
    const tone = (area && area.tone) || 'sky';
    document.documentElement.setAttribute('data-room', tone);
  }, [area && area.id]);

  // The large title slides under the glass: glass and the small title fade in with the scroll position.
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const el = shellRef.current;
      if (!el) return;
      const titleEl = el.querySelector('[data-page-title]');
      const th = titleEl ? titleEl.offsetHeight : 40;
      el.style.setProperty('--glass-p', String(Math.max(0, Math.min(1, y / 18))));
      el.style.setProperty('--title-p', String(Math.max(0, Math.min(1, (y - th * 0.55) / (th * 0.6)))));
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('resize', on); cancelAnimationFrame(raf); };
  }, []);
  useLayoutEffect(() => {
    const el = shellRef.current;
    if (el) { el.style.setProperty('--glass-p', '0'); el.style.setProperty('--title-p', '0'); }
    const t = setTimeout(() => window.dispatchEvent(new Event('scroll')), 60);
    return () => clearTimeout(t);
  }, [route.path]);

  // After moving with the navigation, put focus at the top of the new page (for keyboards and screen readers).
  const lastPath = useRef(route.path);
  useEffect(() => {
    if (lastPath.current === route.path) return;
    lastPath.current = route.path;
    setMoreOpen(false);
    const a = document.activeElement;
    if (a && a.closest && a.closest('.hq-nav, .hq-tabbar')) {
      const m = document.getElementById('hq-main');
      if (m) m.focus({ preventScroll: true });
    }
  }, [route.path]);

  // "/" or Ctrl+K opens search.
  useEffect(() => {
    const onKey = (e) => {
      const typing = e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ctx = useMemo(() => ({ inShell: true, area, tab, route, actionsEl, setPageInfo }), [area, tab, route, actionsEl]);
  const campaign = session.campaign || {};
  const user = session.user || {};
  const title = (pageInfo && pageInfo.title) || (tab && area && area.tabs.length > 1 ? tab.label : area && area.label) || '';
  const back = pageInfo && pageInfo.back;
  const others = (session.peopleOnline || []).filter((p) => p.id !== user.id).map((p) => ({ ...p, presence: 'online' }));
  const reconnecting = connection === 'reconnecting' || connection === 'offline';

  // The campaign's official name, as typed in Settings; the candidate's name only underneath.
  const brandName = campaign.name || campaign.candidate_name || 'Campaign HQ';
  const brandSub = campaign.candidate_name && !brandName.includes(campaign.candidate_name) ? campaign.candidate_name : 'Campaign HQ';
  const brand = html`<${Link} href="/" class="hq-nav__brand" aria-label=${`${brandName}, go to Home`}>
    <span class="hq-nav__mark" aria-hidden="true">${initials(brandName) || 'HQ'}</span>
    <span class="hq-nav__brandtext"><strong>${brandName}</strong><span>${brandSub}</span></span>
  <//>`;

  const navLink = (it) => {
    if (it.go) {
      return html`<li key=${it.key}><button type="button" class="hq-nav__item hq-nav__item--go" data-tone=${it.tone} onClick=${it.go}>
        <span class="hq-nav__tile"><${Icon} name=${it.icon} size=${18} /></span><span class="hq-nav__label">${it.label}</span></button></li>`;
    }
    const on = isCurrent(it, area, tab, simple);
    return html`<li key=${it.key}><${Link} href=${it.href} class=${cx('hq-nav__item', on && 'is-current')} data-tone=${it.tone}
      aria-current=${on ? 'page' : undefined} data-tip=${rail ? it.label : undefined}>
      <span class="hq-nav__tile"><${Icon} name=${it.icon} size=${18} /></span>
      <span class="hq-nav__label">${rail ? it.short : it.label}</span>
      ${counts[it.areaId] > 0 && html`<span class="hq-nav__count" aria-label=${`${counts[it.areaId]} new`}>${counts[it.areaId] > 99 ? '99+' : counts[it.areaId]}</span>`}
    <//></li>`;
  };

  return html`<${ShellCtx.Provider} value=${ctx}>
    <div class=${cx('hq-shell', simple && 'is-simple')} ref=${shellRef}>
      <a class="hq-skip" href="#hq-main" onClick=${(e) => { e.preventDefault(); const m = document.getElementById('hq-main'); if (m) m.focus(); }}>Skip to the page</a>

      <nav class="hq-nav" aria-label="Main">
        ${brand}
        <ul class="hq-nav__list" role="list">${main.map(navLink)}</ul>
        <div class="hq-nav__bottom">
          ${extra.length > 0 && html`<ul class="hq-nav__list hq-nav__list--extra" role="list">${extra.map(navLink)}</ul>`}
          <${PersonMenu} session=${session} rail=${rail} />
        </div>
      </nav>

      <div class="hq-col">
        <header class="hq-topbar">
          <div class="hq-topbar__glass" aria-hidden="true"></div>
          <div class="hq-topbar__lead">
            ${back
              ? html`<${Link} class="hq-topbar__back" href=${back.href}><${Icon} name="chevron-left" size=${22} /><span>${back.label || 'Back'}</span><//>`
              : phone && html`<button type="button" class="hq-topbar__me" aria-label=${`You: ${user.name || 'your account'}`} onClick=${() => setMeOpen(true)}>
                  <${Avatar} name=${user.name || 'You'} tone=${user.tone} size=${32} /></button>`}
          </div>
          <p class="hq-topbar__title" aria-hidden="true">${title}</p>
          <div class="hq-topbar__tools">
            <div class="hq-topbar__actions" ref=${setActionsEl}></div>
            ${SEE_AS && session.sampleData && !phone && html`<${SeeAs} user=${user} />`}
            ${session.sampleData && html`<${SampleDataPill} />`}
            ${reconnecting && html`<span class="hq-pill hq-pill--warn" role="status"><span class="hq-pill__dot"></span>${phone ? 'Offline' : 'Reconnecting'}</span>`}
            ${!phone && others.length > 0 && html`<${AvatarStack} people=${others} max=${3} size=${30} class="hq-topbar__online" title=${`Online now: ${others.map((p) => p.name).join(', ')}`} />`}
            <${IconButton} icon="search" label="Search" onClick=${() => setSearchOpen(true)} class="hq-topbar__btn" />
            ${h.chat && !phone && html`<${h.chat} />`}
            <${Bell} hook=${h.bell} />
          </div>
        </header>
        <main id="hq-main" class=${cx('hq-main', route.full && 'is-full')} tabindex="-1">${children}</main>
      </div>

      ${tabsForPhone.length > 0 && html`<nav class="hq-tabbar" aria-label="Main">
        ${tabsForPhone.map((t) => {
          if (t.go) {
            return html`<button key=${t.id} type="button" class="hq-tabbar__item hq-tabbar__item--go" data-tone=${t.tone} onClick=${t.go}>
              <${Icon} name=${t.icon} size=${24} /><span class="hq-tabbar__label">${t.label}</span></button>`;
          }
          if (t.id === 'more') {
            const on = area && !tabsForPhone.some((x) => x.area === area.id);
            return html`<button key="more" type="button" class=${cx('hq-tabbar__item', on && 'is-current')} aria-haspopup="dialog" aria-expanded=${moreOpen}
              onClick=${() => setMoreOpen(true)}><${Icon} name="ellipsis" size=${24} /><span class="hq-tabbar__label">More</span></button>`;
          }
          const on = simple ? isCurrent(t.item, area, tab, true) : !!(area && t.area === area.id);
          return html`<${Link} key=${t.id} href=${t.href} class=${cx('hq-tabbar__item', on && 'is-current')} aria-current=${on ? 'page' : undefined}>
            <${Icon} name=${t.icon} size=${24} /><span class="hq-tabbar__label">${t.label}</span><//>`;
        })}
      </nav>`}

      <${Sheet} open=${moreOpen} onClose=${() => setMoreOpen(false)} title="More" size="sm">
        <${List}>
          ${(tabsForPhone.find((t) => t.id === 'more') || { areas: [] }).areas.map((a) => html`<${ListRow} key=${a.id} title=${a.label}
            leading=${a.icon} tone=${a.tone} href=${a.href} selected=${area && area.id === a.id} onClick=${() => setMoreOpen(false)} />`)}
        <//>
        <${YouList} session=${session} />
      <//>
      <${Sheet} open=${meOpen} onClose=${() => setMeOpen(false)} title=${user.name || 'You'} subtitle=${user.title || roleName(user.role)} size="sm">
        <${YouList} session=${session} />
      <//>
      <${SearchSheet} open=${searchOpen} onClose=${() => setSearchOpen(false)} hook=${h.search} session=${session} />
    </div>
  <//>`;
}

const ROLE_NAMES = { owner: 'Owner', admin: 'Admin', staff: 'Staff', candidate: 'Candidate', viewer: 'Viewer' };
function roleName(r) { return ROLE_NAMES[r] || ''; }

async function signOut() {
  try { await api.post('/api/auth/logout', {}, { quiet: true }); } catch { /* signed out anyway */ }
  // Demo: there is no account to sign out of.
}

/** Grayscale: the same app in blacks, grays and whites. Saved for this person. */
export const isGray = (session) => !!(session.appearance && session.appearance.theme === 'gray');
export function setGray(session, on) {
  const theme = on ? 'gray' : 'light';
  if (session.setAppearance) session.setAppearance({ theme });
  api.patch('/api/settings/appearance', { theme }, { quiet: true }).catch(() => {});
}

async function toggleSimple(session) {
  if (!session.setSimple) return;
  try { await session.setSimple(!session.simple); } catch { /* the api layer already said why */ }
}

/** The signed-in person at the bottom of the sidebar, with their menu. */
function PersonMenu({ session, rail }) {
  const user = session.user || {};
  const items = [
    { label: 'Simple view', hint: 'Fewer pages, larger text', icon: 'eye', checked: !!session.simple, onClick: () => toggleSimple(session) },
    { label: 'Grayscale', hint: 'Black, gray and white', icon: 'contrast', checked: isGray(session), onClick: () => setGray(session, !isGray(session)) },
    'divider',
    { label: 'Appearance settings', icon: 'settings', href: '/settings/appearance' },
    { label: 'Sign out', icon: 'log-out', danger: true, onClick: signOut },
  ];
  const trigger = html`<button type="button" class="hq-nav__user" aria-label=${`You: ${user.name || 'your account'}`}>
    <${Avatar} name=${user.name || 'You'} tone=${user.tone} size=${34} presence="online" />
    <span class="hq-nav__usertext"><strong>${user.name || 'You'}</strong><span>${user.title || roleName(user.role)}</span></span>
    <${Icon} name="ellipsis" size=${18} class="hq-nav__userdots" />
  </button>`;
  return html`<${Menu} trigger=${trigger} items=${items} align=${rail ? 'start' : 'start'} width=${248} label="Your account" class="hq-person-menu" />`;
}

/** The person's own settings as a grouped list (phones: in More and behind the avatar). */
function YouList({ session }) {
  return html`<div class="hq-you">
    <div class="hq-you__group">
      <${Toggle} label="Simple view" hint="Fewer pages and larger text" checked=${!!session.simple} onChange=${() => toggleSimple(session)} />
    </div>
    <div class="hq-you__group">
      <${Toggle} label="Grayscale" hint="Black, gray and white" checked=${isGray(session)} onChange=${(on) => setGray(session, on)} />
    </div>
    <${Button} variant="danger" full icon="log-out" onClick=${signOut}>Sign out<//>
  </div>`;
}

// The sample campaign in the desktop app can be looked at from both sides: the team's screen and the candidate's.
const SEE_AS = !!(window.campaignHQ && window.campaignHQ.desktop) && location.hostname === '127.0.0.1';
function SeeAs({ user }) {
  const cand = user.role === 'candidate';
  return html`<${Button} size="sm" class="hq-seeas" icon="arrow-left-right" onClick=${() => location.assign(`/auth/see-as/${cand ? 'owner' : 'candidate'}`)}>
    ${cand ? 'Team view' : 'Candidate view'}<//>`;
}

// Demo: whose screen this is.
const switchDemo = () => setDemoView(demoView() === 'candidate' ? 'team' : 'candidate');
const switchLabel = () => (demoView() === 'candidate' ? "See the team's screen" : "See Jacque's screen");

/** The "Sample data" pill: shown while the campaign runs on made-up sample data. */
export function SampleDataPill() {
  return html`<${Button} size="sm" class="demo-switch" icon="arrow-left-right" onClick=${switchDemo}>${switchLabel()}<//><${Popover} label="About sample data" align="end"
    trigger=${html`<button type="button" class="hq-pill hq-pill--sample"><${Icon} name="flask-conical" size=${14} />Demo<span class="demo-pill-more">with sample data</span></button>`}>
    <div class="hq-pop-note">
      <p class="hq-pop-note__title">This is a clickable demo</p>
      <p>It shows the real Campaign HQ screens with a sample campaign, Jacque Howard Campaign. The names, gifts and messages are made up.</p>
      <p>Nothing is connected and nothing is sent. You can click anything; changes aren't saved.</p>
      <${Button} size="sm" class="demo-switch-phone" icon="arrow-left-right" onClick=${switchDemo}>${switchLabel()}<//>
    </div>
  <//>`;
}

function Bell({ hook }) {
  const count = hook && hook.count ? hook.count : 0;
  const trigger = html`<${IconButton} icon="bell" label=${count ? `Alerts, ${count} new` : 'Alerts'} badge=${count || undefined} class="hq-topbar__btn" />`;
  return html`<${Popover} trigger=${trigger} align="end" label="Alerts" class="hq-bell">
    ${(close) => html`<div class="hq-bell__panel">
      <p class="hq-bell__title">Alerts</p>
      ${hook && hook.render ? hook.render({ close }) : html`<${EmptyState} icon="bell" title="Nothing new">
        Gifts, replies and things waiting for you will show up here.
      <//>`}
    </div>`}
  <//>`;
}

/** Search: pages of the app, plus whatever a page added with setShellSearch. */
function SearchSheet({ open, onClose, hook, session }) {
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState({ q: '', items: [], busy: false });
  const [active, setActive] = useState(0);
  const listRef = useRef(null);
  useEffect(() => { if (!open) { setQ(''); setExtra({ q: '', items: [], busy: false }); setActive(0); } }, [open]);
  const pages = useMemo(() => {
    let areas = [];
    try { areas = visibleAreas(session.can || (() => true), false); } catch { areas = []; }
    const out = [];
    for (const a of areas) for (const t of a.tabs) {
      out.push({ title: a.tabs.length > 1 ? `${a.label}, ${t.label}` : a.label, subtitle: 'Page', href: t.path, icon: a.icon, tone: a.tone });
    }
    return out;
  }, [session.perms]);
  const needle = q.trim().toLowerCase();
  const pageHits = needle ? pages.filter((p) => p.title.toLowerCase().includes(needle)).slice(0, 8) : pages.slice(0, 6);
  useEffect(() => {
    if (!hook || !hook.search || !needle) { setExtra({ q: needle, items: [], busy: false }); return undefined; }
    let live = true;
    setExtra((e) => ({ ...e, busy: true }));
    const t = setTimeout(() => {
      Promise.resolve(hook.search(q.trim())).then(
        (items) => { if (live) setExtra({ q: needle, items: Array.isArray(items) ? items.slice(0, 20) : [], busy: false }); },
        () => { if (live) setExtra({ q: needle, items: [], busy: false }); },
      );
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [needle, hook]);
  const results = [...extra.items, ...pageHits];
  useEffect(() => { setActive(0); }, [needle, extra.items.length]);
  const go = (r) => { if (!r) return; onClose(); if (r.href) navigate(r.href); else if (r.onClick) r.onClick(); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = nextIndex(e.key, active, results.length, { horizontal: false });
      setActive(n);
      const el = listRef.current && listRef.current.children[n];
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); go(results[active]); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Search" size="md" class="hq-search">
    <div onKeyDown=${onKey}>
      <${SearchInput} value=${q} onInput=${setQ} autofocus placeholder=${(hook && hook.placeholder) || 'Search pages'}
        role="combobox" aria-expanded="true" aria-controls="hq-search-results" aria-activedescendant=${results.length ? `hq-sr-${active}` : undefined} />
      <p class="hq-search__hint" aria-live="polite">${extra.busy ? 'Searching' : needle ? (results.length ? `${results.length} found` : 'Nothing matches that yet.') : 'Pages you can open'}</p>
      <ul class="hq-list hq-list--inset hq-search__list" id="hq-search-results" role="listbox" aria-label="Results" ref=${listRef}>
        ${results.map((r, i) => html`<li key=${`${r.href}${i}`} id=${`hq-sr-${i}`} role="option" aria-selected=${i === active}
          class=${cx('hq-list__item', i === active && 'is-active')}>
          <button type="button" tabindex="-1" class="hq-row is-interactive" onClick=${() => go(r)} onMouseMove=${() => setActive(i)}>
            <span class="hq-row__lead"><span class="hq-row__tile" data-tone=${toneOf(r.tone) || 'slate'}><${Icon} name=${r.icon || 'search'} size=${18} /></span></span>
            <span class="hq-row__main"><span class="hq-row__title">${r.title}</span>${r.subtitle && html`<span class="hq-row__sub">${r.subtitle}</span>`}</span>
            <${Icon} name="chevron-right" size=${18} class="hq-row__chev" />
          </button>
        </li>`)}
      </ul>
    </div>
  <//>`;
}

/** The calm panel for a part of the app whose page has not been built yet. */
export function BeingBuilt({ area, tab }) {
  const first = !tab || !area || !area.tabs || !area.tabs.length || area.tabs[0].id === tab.id;
  const label = area ? (first ? area.label : tab.label) : 'This page';
  return html`<${Page} title=${label}>
    <div class="hq-building" data-tone=${(area && area.tone) || 'slate'}>
      <span class="hq-building__icon"><${Icon} name=${(area && area.icon) || 'sparkles'} size=${28} /></span>
      <h2 class="hq-building__title">This part is being built</h2>
      <p class="hq-building__body">${label} will show up here as soon as it is ready. Everything else in Campaign HQ keeps working.</p>
      <${Button} href="/" icon="house">Go to Home<//>
    </div>
  <//>`;
}
