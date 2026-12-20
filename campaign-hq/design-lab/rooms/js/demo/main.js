// The demo app: the kit's AppShell with a tiny hash router.
import { html, render, useState, useEffect } from '/js/lib/html.js';
import { AppShell, IconButton, AvatarStack, Menu, toast } from '/js/ui/index.js';
import { Home } from './home.js';
import { Inbox } from './inbox.js';
import { Gallery } from './gallery.js';
import { Fundraising, Finance, Automations, Schedule, Team, Settings } from './areas.js';
import { TEAM } from './data.js';

const AREAS = [
  { id: 'home', label: 'Home', icon: 'house', tone: 'sky' },
  { id: 'fundraising', label: 'Fundraising', short: 'Money', icon: 'hand-coins', tone: 'mint' },
  { id: 'finance', label: 'Finance', icon: 'wallet', tone: 'sage' },
  { id: 'inbox', label: 'Inbox', icon: 'messages-square', tone: 'peach', count: 3 },
  { id: 'automations', label: 'Automations', icon: 'workflow', tone: 'lavender' },
  { id: 'schedule', label: 'Schedule', icon: 'calendar-days', tone: 'rose' },
  { id: 'team', label: 'Team', icon: 'users', tone: 'butter' },
];
const EXTRA = [
  { id: 'settings', label: 'Settings', icon: 'settings', tone: 'slate' },
  { id: 'kit', label: 'Kit gallery', icon: 'swatch-book', tone: 'sand' },
];
const ids = [...AREAS, ...EXTRA].map((a) => a.id);
const route = () => { const r = location.hash.replace(/^#\/?/, '').split('?')[0]; return ids.includes(r) ? r : 'home'; };

function App() {
  const [cur, setCur] = useState(route());
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const [simple, setSimple] = useState(false);
  useEffect(() => {
    const f = () => { setCur(route()); window.scrollTo(0, 0); };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { document.documentElement.classList.toggle('hq-simple', simple); }, [simple]);
  useEffect(() => { document.title = [...AREAS, ...EXTRA].find((a) => a.id === cur).label + ' - Campaign HQ'; }, [cur]);

  const chrome = html`
    <${Menu} align="end" items=${[
      { label: 'Elena R. gave $100 from email_dec12', icon: 'hand-coins', onClick: () => (location.hash = '/fundraising') },
      { label: 'Maria Lopez replied on Instagram', icon: 'messages-square', onClick: () => (location.hash = '/inbox') },
      { label: 'Ryan asked you to approve a broadcast', icon: 'megaphone', onClick: () => (location.hash = '/team') },
      'divider',
      { label: 'Mark all as read', icon: 'check-check', onClick: () => toast('All caught up') },
    ]} trigger=${html`<${IconButton} icon="bell" label="Notifications, 3 new" badge=${3} />`} />
    <${AvatarStack} people=${TEAM} max=${3} size=${30} class="demo-online" />`;

  const page = {
    home: html`<${Home} />`, inbox: html`<${Inbox} />`, kit: html`<${Gallery} />`,
    fundraising: html`<${Fundraising} />`, finance: html`<${Finance} />`, automations: html`<${Automations} />`,
    schedule: html`<${Schedule} />`, team: html`<${Team} />`,
    settings: html`<${Settings} theme=${theme} setTheme=${setTheme} simple=${simple} setSimple=${setSimple} />`,
  }[cur];

  return html`<${AppShell} areas=${AREAS} extra=${EXTRA} current=${cur}
    tabs=${['home', 'fundraising', 'inbox', 'schedule']}
    brand=${{ name: 'Jane Doe', sub: 'for State Senate', mark: 'JD' }}
    user=${{ name: 'Ryan Rosario', role: 'Campaign manager' }}
    userMenu=${[
      { label: theme === 'dark' ? 'Light mode' : 'Dark mode', icon: theme === 'dark' ? 'sun' : 'moon', onClick: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
      { label: 'Simple view', icon: 'type', checked: simple, onClick: () => setSimple(!simple) },
      { label: 'Settings', icon: 'settings', onClick: () => (location.hash = '/settings') },
      'divider',
      { label: 'Sign out', icon: 'log-out', danger: true, onClick: () => toast('Signed out (demo)') },
    ]}
    chrome=${chrome}>
    <div key=${cur}>${page}</div>
  </${AppShell}>`;
}

render(html`<${App} />`, document.getElementById('app'));
