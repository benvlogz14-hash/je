// The app shell: the floating glass sidebar (an icon rail on tablets), the glass top bar the large title slides under,
// the phone tab bar with a More sheet, search, the bell, the "Sample data" pill, the person menu (simple view,
// appearance, sign out; in the simple view only choices that cannot strand the person) and the room: the page wall takes the tone of the area you are in.
//
// Hooks for the Home builder (or any page) to fill the bell and search:
//
//   import { setShellBell, setShellSearch } from '/js/ui/index.js';
//   setShellBell({ count: 3, render: ({ close }) => html`...the list...` });   // null puts the default back
//   setShellCounts({ inbox: 3 });                                            // counts beside areas in the navigation
//   setShellSearch({ placeholder: 'Search people, gifts and pages', search: async (q) => [
//     { title: 'Maria Lopez', subtitle: 'Donor, gave $50', href: '/fundraising/donors/don_1', icon: 'user', tone: 'mint' },
//   ] });
//
// Without hooks the bell says there is nothing new, and search finds pages of the app.

import { html, useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect } from '/js/lib/html.js';
import { Link, navigate } from '/js/lib/router.js';
import { initials } from '/js/lib/format.js';
import { api, useApi } from '/js/lib/api.js';
import { createStore, useStore } from '/js/lib/store.js';
import { phoneTabs, visibleAreas, resolve } from '/js/pages/registry.js';
import { cx, Icon, ShellCtx, usePhone, useMedia, toneOf, nextIndex } from './base.js';
import { IconButton, Menu, Popover, SearchInput, Toggle, Button } from './controls.js';
import { Avatar, AvatarStack, List, ListRow } from './data.js';
import { Sheet, confirm, toast } from './overlays.js';
import { EmptyState, Callout } from './surfaces.js';
import { Page } from './layout.js';
import { useHeld } from '/js/pages/team/answer.js';

// ---------------------------------------------------------------- Hooks for other builders

const hooks = createStore({ bell: null, search: null, chat: null, counts: {} });

/** Put a chat button in the top bar: a component (or null). */
export function setShellChat(chat) { hooks.set({ chat: chat || null }); }

/** Fill the bell: { count, render({ close }) }. Pass null for the default. Returns a function that puts the default back. */
export function setShellBell(bell) {
  hooks.set({ bell: bell || null });
  return () => { if (hooks.get().bell === bell) hooks.set({ bell: null }); };
}

/** Small counts beside areas in the navigation, by area id: setShellCounts({ inbox: 3 }); Pass {} or null to clear.
 *  The simple view counts for itself (useWaiting). */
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
  if (simple) return item.areaId === area.id && (!tab || item.tabId === tab.id);
  return item.areaId === area.id;
}

/** The simple view's numbers beside its pages, by tab: what waits for a yes, new chat messages, new emails. */
function useWaiting(on) {
  const get = (path, live, params) => useApi(on ? path : null, { live, params, quiet: true, skip: !on }).data;
  const yes = get('/api/team/approvals', ['team.approval.*'], { status: 'pending' });
  const chat = get('/api/team/chat/unread', ['team.chat.*']);
  const slack = get('/api/slack/unread', ['team.chat.*', 'connections.changed']);
  const mail = get('/api/mail/account', ['mail.*']);
  const held = useHeld();
  return on ? {
    approvals: yes && yes.items ? yes.items.filter((a) => a.can_decide && !held[a.id]).length : 0,
    chat: ((chat && chat.total) || 0) + ((slack && slack.total) || 0),
    email: (mail && mail.unread) || 0,
  } : {};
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
      // The bar holds five. Emails must be on it; what does not fit is under More.
      const all = items.filter((i) => i.areaId !== 'settings');
      const as = (i) => ({ id: i.key, go: i.go, label: i.short, href: i.href, icon: i.icon, tone: i.tone, item: i });
      if (all.length <= 5) return all.map(as);
      const bar = ['home', undefined, 'calendar', 'email'].map((t) => all.find((i) => i.tabId === t)).filter(Boolean);
      for (const i of all) if (bar.length < 4 && !bar.includes(i)) bar.push(i);
      return [...bar.map(as), { id: 'more', label: 'More', icon: 'ellipsis', areas: all.filter((i) => !bar.includes(i)).map((i) => ({ ...i, id: i.key })) }];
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
  const waiting = useWaiting(simple && can('use_team'));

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
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !simple && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [simple]);

  // In the simple view the sidebar already has every page, so a page does not repeat its area's tabs under the title.
  const ctx = useMemo(() => ({ inShell: true, area: simple && area && tab ? { ...area, tabs: [tab] } : area, tab, route, actionsEl, setPageInfo }), [area, tab, route, actionsEl, simple]);
  const campaign = session.campaign || {};
  const user = session.user || {};
  const title = (pageInfo && pageInfo.title) || (tab && area && area.tabs.length > 1 ? tab.label : area && area.label) || '';
  // A page the simple view does not list (opened from a link) always has a way back to Home at the top.
  const away = simple && route.path !== '/' && !items.some((i) => i.href === route.path);
  const back = (pageInfo && pageInfo.back) || (away ? { href: '/', label: 'Home' } : null);
  const candidate = user.role === 'candidate';
  const others = (session.peopleOnline || []).filter((p) => p.id !== user.id).map((p) => ({ ...p, presence: 'online' }));
  const reconnecting = connection === 'reconnecting' || connection === 'offline';

  // The campaign's official name, as typed in Settings; the candidate's name only underneath.
  const brandName = campaign.name || campaign.candidate_name || 'Campaign HQ';
  const brandSub = campaign.candidate_name && !brandName.includes(campaign.candidate_name) ? campaign.candidate_name : 'Campaign HQ';
  const brand = html`<${Link} href="/" class="hq-nav__brand" aria-label=${`${brandName}, go to Home`}>
    <span class="hq-nav__mark" aria-hidden="true">${initials(brandName) || 'HQ'}</span>
    <span class="hq-nav__brandtext"><strong>${brandName}</strong><span>${brandSub}</span></span>
  <//>`;

  // The candidate's Emails button stands out: larger and red, so it is easy to find.
  const isMail = (it) => simple && it.tabId === 'email' && (session.user || {}).role === 'candidate';
  const navLink = (it) => {
    if (it.go) {
      return html`<li key=${it.key}><button type="button" class="hq-nav__item hq-nav__item--go" data-tone=${it.tone} onClick=${it.go}>
        <span class="hq-nav__tile"><${Icon} name=${it.icon} size=${18} /></span><span class="hq-nav__label">${it.label}</span></button></li>`;
    }
    const on = isCurrent(it, area, tab, simple);
    const n = simple ? waiting[it.tabId] : counts[it.areaId];
    return html`<li key=${it.key}><${Link} href=${it.href} class=${cx('hq-nav__item', on && 'is-current', isMail(it) && 'hq-nav__item--mail')} data-tone=${it.tone}
      aria-current=${on ? 'page' : undefined} data-tip=${rail ? it.label : undefined}>
      <span class="hq-nav__tile"><${Icon} name=${it.icon} size=${isMail(it) ? 23 : 18} /></span>
      <span class="hq-nav__label">${rail ? it.short : it.label}</span>
      ${n > 0 && html`<span class="hq-nav__count" aria-label=${`${n} new`}>${n > 99 ? '99+' : n}</span>`}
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
            ${candidate && !simple && html`<${Button} size="sm" variant="primary" icon="arrow-left" class="hq-seeas" onClick=${() => toggleSimple(session)}>Simple view<//>`}
            ${SEE_AS && HERE.includes(user.email) && !phone && !(candidate && simple) && html`<${SeeAs} user=${user} />`}
            ${session.sampleData && html`<${SampleDataPill} can=${can('manage_settings')} />`}
            ${reconnecting && html`<span class="hq-pill hq-pill--warn" role="status"><span class="hq-pill__dot"></span>${simple ? 'Not connected. Trying again.' : phone ? 'Offline' : 'Reconnecting'}</span>`}
            ${!phone && !simple && others.length > 0 && html`<${AvatarStack} people=${others} max=${3} size=${30} class="hq-topbar__online" title=${`Online now: ${others.map((p) => p.name).join(', ')}`} />`}
            <${IconButton} icon="search" label="Search" onClick=${() => setSearchOpen(true)} class="hq-topbar__btn" />
            ${h.chat && !phone && !simple && html`<${h.chat} />`}
            <${Bell} hook=${h.bell} />
          </div>
        </header>
        <main id="hq-main" class=${cx('hq-main', route.full && 'is-full')} tabindex="-1">
          ${!simple && can('manage_settings') && session.campaign && (session.campaign.stand_in_name || session.campaign.stand_in_your_name) && !String(route.path || '').startsWith('/settings') && html`<${Callout} tone="info" icon="pencil" style=${{ marginBottom: 16 }} title="Who is this campaign for?">
            ${session.campaign.stand_in_your_name ? 'Your name and the campaign\u2019s names are only stand-ins. ' : 'The name at the top is only a stand-in. '}<${Link} href="/settings">${session.campaign.stand_in_your_name ? 'Put in your own name, your candidate and the campaign name' : 'Put in your candidate and campaign name'}<//>.<//>`}
          ${children}</main>
      </div>

      ${tabsForPhone.length > 0 && html`<nav class="hq-tabbar" aria-label="Main">
        ${tabsForPhone.map((t) => {
          if (t.go) {
            return html`<button key=${t.id} type="button" class="hq-tabbar__item hq-tabbar__item--go" data-tone=${t.tone} onClick=${t.go}>
              <${Icon} name=${t.icon} size=${24} /><span class="hq-tabbar__label">${t.label}</span></button>`;
          }
          if (t.id === 'more') {
            const on = simple ? t.areas.some((x) => isCurrent(x, area, tab, true)) : area && !tabsForPhone.some((x) => x.area === area.id);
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
            leading=${a.icon} tone=${a.tone} href=${a.href} selected=${simple ? isCurrent(a, area, tab, true) : area && area.id === a.id}
            trailing=${simple && waiting[a.tabId] > 0 ? html`<span class="hq-nav__count">${waiting[a.tabId]}</span>` : undefined} onClick=${() => setMoreOpen(false)} />`)}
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
  location.assign('/login');
}

/** The color themes, in the order they are offered. */
export const THEMES = [['light', 'Pastel'], ['ocean', 'Ocean'], ['sunset', 'Sunset'], ['flag', 'Red, white and blue'], ['gray', 'Grayscale']];
export const themeOf = (session) => { const t = (session.appearance || {}).theme; return THEMES.some(([id]) => id === t) ? t : 'light'; };
export function setTheme(session, theme) {
  if (session.setAppearance) session.setAppearance({ theme });
  api.patch('/api/settings/appearance', { theme }, { quiet: true }).catch(() => {});
}
/** One press, the next set of colors (the simple view's menu). */
function nextTheme(session) {
  const all = THEMES.filter(([id]) => id !== 'gray');
  const [id, label] = all[(all.findIndex(([x]) => x === themeOf(session)) + 1) % all.length];
  setTheme(session, id);
  toast(`Colors: ${label}`);
}

/** Grayscale: the same app in blacks, grays and whites. Saved for this person. */
export const isGray = (session) => !!(session.appearance && session.appearance.theme === 'gray');
export function setGray(session, on) {
  setTheme(session, on ? 'gray' : 'light');
}

async function toggleSimple(session) {
  if (!session.setSimple) return;
  const role = (session.user || {}).role;
  if (session.simple && !await confirm({
    title: 'Show every page?',
    body: `You will see all the pages the team uses, in smaller letters. To come back, press Simple view ${role === 'candidate' ? 'at the top of the screen' : 'in this menu'}.`,
    confirmLabel: 'Show every page', cancelLabel: 'Stay here',
  })) return;
  try { await session.setSimple(!session.simple); } catch { return; /* the api layer already said why */ }
  navigate('/');
}

// Bigger or smaller letters, one press at a time (Settings, Appearance has the same sizes).
const SIZES = [['small', -1], ['default', 0], ['large', 1], ['larger', 2], ['largest', 3]];
const sizeStep = (session) => Number((session.appearance || {}).textSize) || 0;
function resize(session, by) {
  const next = SIZES.find(([, n]) => n === sizeStep(session) + by);
  if (!next || !session.setAppearance) return;
  session.setAppearance({ textSize: next[1] });
  api.patch('/api/settings/appearance', { text_size: next[0] }, { quiet: true }).catch(() => {});
}

/** The simple view's few choices, for the menu and for the phone. Nothing here can strand the person. */
function simpleChoices(session) {
  const user = session.user || {};
  const here = SEE_AS && HERE.includes(user.email); // the program on this computer signs them in by itself
  const team = async () => {
    if (await confirm({ title: "Open the team's screen?", body: 'It has every page the team works in. To come back, press Candidate view at the top of the screen.', confirmLabel: 'Open it', cancelLabel: 'Stay here' })) {
      location.assign('/auth/see-as/owner');
    }
  };
  const leave = async () => {
    if (await confirm({ title: 'Sign out?', body: 'To get back in you need your email and password, or a new sign-in link. An owner or admin on your team can make one.', confirmLabel: 'Sign out', cancelLabel: 'Stay signed in', danger: true })) signOut();
  };
  return [
    { label: 'Bigger letters', icon: 'zoom-in', disabled: sizeStep(session) >= 3, onClick: () => resize(session, 1) },
    { label: 'Smaller letters', icon: 'zoom-out', disabled: sizeStep(session) <= -1, onClick: () => resize(session, -1) },
    !isGray(session) && { label: 'Change the colors', icon: 'palette', onClick: () => nextTheme(session) },
    isGray(session) && { label: 'Turn the colors back on', icon: 'contrast', onClick: () => setGray(session, false) },
    'divider',
    here && user.role === 'candidate' ? { label: "Open the team's screen", icon: 'users', onClick: team }
      : { label: 'Show every page', icon: 'eye', onClick: () => toggleSimple(session) },
    !here && { label: 'Sign out', icon: 'log-out', onClick: leave },
  ].filter(Boolean);
}

/** The signed-in person at the bottom of the sidebar, with their menu. */
function PersonMenu({ session, rail }) {
  const user = session.user || {};
  const items = session.simple ? simpleChoices(session) : [
    { label: 'Simple view', hint: 'Fewer pages, larger text', icon: 'eye', checked: false, onClick: () => toggleSimple(session) },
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
  if (session.simple) {
    return html`<div class="hq-you">${simpleChoices(session).filter((c) => c !== 'divider').map((c) => html`<${Button} key=${c.label} full icon=${c.icon} disabled=${c.disabled} onClick=${c.onClick}>${c.label}<//>`)}</div>`;
  }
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
const HERE = ['owner@example.org', 'candidate@example.org']; // the two accounts the desktop program makes
const SEE_AS = !!(window.campaignHQ && window.campaignHQ.desktop) && location.hostname === '127.0.0.1';
function SeeAs({ user }) {
  const cand = user.role === 'candidate';
  return html`<${Button} size="sm" class="hq-seeas" icon="arrow-left-right" onClick=${() => location.assign(`/auth/see-as/${cand ? 'owner' : 'candidate'}`)}>
    ${cand ? 'Team view' : 'Candidate view'}<//>`;
}

/** The "Sample data" pill: shown while the campaign runs on made-up sample data. */
export function SampleDataPill({ can }) {
  return html`<${Popover} label="About sample data" align="end"
    trigger=${html`<button type="button" class="hq-pill hq-pill--sample"><${Icon} name="flask-conical" size=${14} />Sample data</button>`}>
    <div class="hq-pop-note">
      <p class="hq-pop-note__title">You are looking at sample data</p>
      <p>The names, gifts and messages here are made up so you can try everything safely. Nothing is sent to anyone.</p>
      ${can
        ? html`<p>Ready for the real campaign? Take it out on Settings, Data. What you added yourself stays.</p>
          <${Button} size="sm" href="/settings/data">Remove the sample data<//>`
        : html`<p>The campaign team can take it out.</p>`}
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

/** True for an address the simple view has a place for. */
export function inSimple(href) { const r = resolve(String(href || '').split(/[?#]/)[0] || '/'); return !!(r && r.simple); }

/** Search: pages of the app, plus whatever a page added with setShellSearch. */
function SearchSheet({ open, onClose, hook, session }) {
  const [q, setQ] = useState('');
  const [extra, setExtra] = useState({ q: '', items: [], busy: false });
  const [active, setActive] = useState(0);
  const listRef = useRef(null);
  useEffect(() => { if (!open) { setQ(''); setExtra({ q: '', items: [], busy: false }); setActive(0); } }, [open]);
  const pages = useMemo(() => {
    let areas = [];
    try { areas = visibleAreas(session.can || (() => true), !!session.simple); } catch { areas = []; }
    const out = [];
    for (const a of areas) for (const t of a.tabs) {
      out.push({ title: session.simple ? SIMPLE_NAMES[t.id] || t.label : a.tabs.length > 1 ? `${a.label}, ${t.label}` : a.label, subtitle: 'Page', href: t.path, icon: a.icon, tone: a.tone });
    }
    return out;
  }, [session.perms, session.simple]);
  const needle = q.trim().toLowerCase();
  const pageHits = needle ? pages.filter((p) => p.title.toLowerCase().includes(needle)).slice(0, 8) : pages.slice(0, 6);
  useEffect(() => {
    if (!hook || !hook.search || !needle) { setExtra({ q: needle, items: [], busy: false }); return undefined; }
    let live = true;
    setExtra((e) => ({ ...e, busy: true }));
    const t = setTimeout(() => {
      Promise.resolve(hook.search(q.trim())).then(
        (all) => {
          // A person's own page stays findable in the simple view: a name typed here must not say nothing matches.
          const items = (Array.isArray(all) ? all : []).filter((r) => !session.simple || !r.href || inSimple(r.href) || r.href.startsWith('/people/'));
          if (live) setExtra({ q: needle, items: items.slice(0, 20), busy: false });
        },
        () => { if (live) setExtra({ q: needle, items: [], busy: false }); },
      );
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [needle, hook, session.simple]);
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
      <${SearchInput} value=${q} onInput=${setQ} autofocus placeholder=${session.simple ? 'Type a name or a word' : (hook && hook.placeholder) || 'Search pages'}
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
