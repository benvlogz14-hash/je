// Demo app for the Cupertino take: Home, Inbox and the kit gallery inside the AppShell.
import { html, render, useState, useEffect } from '/js/lib/html.js';
import { AppShell, Page, EmptyState, Button, IconButton, AvatarStack, Menu, toast, usePhone } from '/js/ui/index.js';
import { AREAS, SIMPLE_AREAS, EXTRA, PHONE_TABS, TEAM } from './data.js';
import { Home } from './home.js';
import { Inbox } from './inbox.js';
import { Gallery } from './gallery.js';

function parse() {
  const [id = 'home', sub] = location.hash.replace(/^#\/?/, '').split('/');
  return { id: id || 'home', sub };
}

const NEXT = {
  fundraising: ['Fundraising', 'hand-coins', 'mint', 'The ActBlue mirror, ref codes and donors will live here.'],
  finance: ['Finance', 'wallet', 'sage', 'Spending, cash on hand and filing reports will live here.'],
  automations: ['Automations', 'workflow', 'lavender', 'Comment triggers, flows and broadcasts will live here.'],
  schedule: ['Schedule', 'calendar-days', 'rose', 'Jane\u2019s calendar, synced with Google Calendar, will live here.'],
  team: ['Team', 'users', 'butter', 'Team chat and approvals will live here.'],
  settings: ['Settings', 'settings', 'slate', 'Connections, people and notifications will live here.'],
  approvals: ['Approvals', 'list-checks', 'lavender', 'Everything waiting for Jane\u2019s OK will live here.'],
  calltime: ['Call time', 'phone', 'mint', 'The call list with one-tap dialing will live here.'],
};

function NotBuilt({ id }) {
  const [title, icon, tone, body] = NEXT[id] || ['Not found', 'circle-help', 'slate', 'There is no page here.'];
  return html`<${Page} title=${title} subtitle="Part of the full app.">
    <div class="hq-notbuilt">
      <${EmptyState} icon=${icon} tone=${tone} title=${`${title} is built in the next step`}
        action=${html`<${Button} variant="primary" href="/home">Back to Home</${Button}><${Button} href="/gallery">See the kit</${Button}>`}>
        ${body} This design take draws Home, Inbox and the kit gallery.
      </${EmptyState}>
    </div>
  </${Page}>`;
}

const NOTICES = [
  { label: 'Maria G. gave $50 a month', hint: '4 minutes ago, from ig_bio', icon: 'hand-coins' },
  { label: 'Brianna asked about parking', hint: '9:24 AM, in the Inbox', icon: 'messages-square', href: '#/inbox/brianna' },
  { label: 'Maya wrote Thursday\u2019s broadcast', hint: 'Waiting for your OK on Home', icon: 'megaphone' },
];

function App() {
  const [route, setRoute] = useState(parse());
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const [simple, setSimple] = useState(false);
  const phone = usePhone();
  useEffect(() => {
    const on = () => {
      setRoute(parse());
      window.scrollTo(0, 0);
      requestAnimationFrame(() => window.dispatchEvent(new Event('hq-route')));
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => { document.documentElement.toggleAttribute('data-simple', simple); }, [simple]);
  useEffect(() => {
    const names = { home: 'Home', inbox: 'Inbox', gallery: 'Kit gallery' };
    document.title = `${names[route.id] || (NEXT[route.id] || ['Campaign HQ'])[0]} \u2013 Campaign HQ`;
  }, [route.id]);

  const userMenu = [
    { label: 'Simple view', hint: 'Fewer pages, larger text', icon: 'eye', checked: simple, onClick: () => { setSimple(!simple); toast(simple ? 'Full view is on' : 'Simple view is on', { tone: 'info', icon: 'eye' }); } },
    { label: 'Dark appearance', icon: theme === 'dark' ? 'moon' : 'sun', checked: theme === 'dark', onClick: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
    'divider',
    { label: 'Sign out', icon: 'log-out', danger: true, onClick: () => toast('Signed out of this demo. Nothing changed.', { tone: 'info' }) },
  ];

  const page = route.id === 'home' ? html`<${Home} />`
    : route.id === 'inbox' ? html`<${Inbox} id=${route.sub} />`
    : route.id === 'gallery' ? html`<${Gallery} />`
    : html`<${NotBuilt} id=${route.id} />`;

  return html`<${AppShell}
    areas=${simple ? SIMPLE_AREAS : AREAS} extra=${EXTRA} current=${route.id}
    brand=${{ name: 'Jane Doe', sub: 'for State Senate', icon: 'landmark' }}
    user=${{ name: 'Ryan Brooks', role: 'Campaign manager' }} userMenu=${userMenu}
    phoneTabs=${simple ? SIMPLE_AREAS.slice(0, 4).map((a) => ({ id: a.id, label: a.label === 'Team chat' ? 'Chat' : a.label, icon: a.icon })) : PHONE_TABS}
    topRight=${html`
      ${!phone && html`<${AvatarStack} class="hq-online" people=${TEAM.filter((t) => t.presence === 'online')} size=${30} max=${3} />`}
      <${Menu} align="end" width=${320} label="Notifications" header="Notifications"
        items=${NOTICES.map((n) => ({ label: n.label, hint: n.hint, icon: n.icon, href: n.href, onClick: n.href ? undefined : () => toast(n.label, { tone: 'info', icon: n.icon }) }))}
        trigger=${html`<${IconButton} icon="bell" label="Notifications, 3 new" badge=${3} />`} />`}>
    <div key=${route.id + (route.sub || '')} class="hq-route">${page}</div>
  </${AppShell}>`;
}

render(html`<${App} />`, document.getElementById('app'));
