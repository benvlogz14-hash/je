// Demo app for the "Home screen" take: Home, Inbox and the kit gallery, plus small pages for the other areas.
import { html, render, useState, useEffect } from '/js/lib/html.js';
import { AppShell, toast } from '/js/ui/index.js';
import { AREAS, EXTRA, PHONE_TABS, CAMPAIGN, ME, ONLINE } from './data.js';
import { Home } from './home.js';
import { Inbox } from './inbox.js';
import { Gallery } from './gallery.js';
import { Fundraising, Finance, Automations, Schedule, Team, Settings } from './areas.js';

const parse = () => {
  const [area = 'home', sub] = location.hash.replace(/^#\/?/, '').split('/');
  return { area: area || 'home', sub };
};

function App() {
  const [route, setRoute] = useState(parse());
  const [theme, setThemeState] = useState(localStorage.getItem('hq-theme') || 'light');
  const [simple, setSimple] = useState(false);
  const [notes, setNotes] = useState([
    { label: 'Darnell W. gave $100', hint: 'email_dec12, 18 min ago', icon: 'hand-coins', unread: true },
    { label: "Thursday's broadcast needs you", hint: 'Waiting for approval', icon: 'megaphone', unread: true },
    { label: 'Sofia asked about the forum', hint: 'Instagram, 9:20 AM', icon: 'message-circle', unread: true },
  ]);

  useEffect(() => {
    const on = () => { setRoute(parse()); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('hq-theme', theme); }, [theme]);
  useEffect(() => { document.documentElement.classList.toggle('demo-simple', simple); }, [simple]);

  const go = (path) => { location.hash = '#/' + path; };
  const markRead = (n, i) => () => {
    setNotes((list) => list.map((x, j) => (j === i ? { ...x, unread: false } : x)));
    if (n.icon === 'message-circle') go('inbox/c2');
    else if (n.icon === 'hand-coins') go('fundraising');
    else go('home');
  };

  const areas = AREAS.map((a) => (a.id === 'inbox' && route.area === 'inbox' ? { ...a, badge: 2 } : a));
  const page = {
    home: () => html`<${Home} go=${go} />`,
    inbox: () => html`<${Inbox} id=${route.sub} go=${go} />`,
    kit: () => html`<${Gallery} />`,
    fundraising: () => html`<${Fundraising} />`,
    finance: () => html`<${Finance} />`,
    automations: () => html`<${Automations} />`,
    schedule: () => html`<${Schedule} />`,
    team: () => html`<${Team} />`,
    settings: () => html`<${Settings} theme=${theme} setTheme=${setThemeState} simple=${simple} setSimple=${setSimple} />`,
  }[route.area] || (() => html`<${Home} go=${go} />`);

  return html`<${AppShell} areas=${areas} extra=${EXTRA} current=${route.area} onNavigate=${go} phoneTabs=${PHONE_TABS}
    campaign=${CAMPAIGN} user=${ME} online=${ONLINE}
    notifications=${notes.map((n, i) => ({ ...n, onClick: markRead(n, i) }))}
    userMenu=${[
      { heading: 'Jane Doe' },
      { label: 'Dark mode', icon: 'moon', checked: theme === 'dark', onClick: () => setThemeState(theme === 'dark' ? 'light' : 'dark') },
      { label: 'Simple view', icon: 'a-large-small', checked: simple, onClick: () => setSimple(!simple) },
      { label: 'Settings', icon: 'settings', onClick: () => go('settings') },
      'divider',
      { label: 'Sign out', icon: 'log-out', danger: true, onClick: () => toast('Signed out (demo)', { tone: 'info' }) },
    ]}>
    ${page()}
  </${AppShell}>`;
}

render(html`<${App} />`, document.getElementById('app'));
