// The app's starting point: load the session, resolve the route, and draw the page inside the shell (or alone for
// standalone pages like /login). Pages are loaded on demand with a skeleton meanwhile, and each page sits inside an
// error boundary so one broken page never blanks the app.

import { html, render, Component, useEffect, useLayoutEffect, useState } from '/js/lib/html.js';
import * as UI from '/js/ui/index.js';
import { setErrorNotifier, setUnauthorizedHandler } from '/js/lib/api.js';
import { navigate, useRoute, setParamsResolver, restoreScroll, Link } from '/js/lib/router.js';
import { loadSession, useSession } from '/js/lib/store.js';
import { useConnection } from '/js/lib/live.js';
import { resolve, allowed, visibleAreas } from '/js/pages/registry.js';
import { installShellHooks } from '/js/pages/home/shell-hooks.js';
import { CallTakeover } from '/js/pages/schedule/calls.js';

const AppShell = UI.AppShell;
const Toaster = UI.Toaster;
const toast = UI.toast;

setParamsResolver((path) => (resolve(path) || {}).params || {});
if (typeof toast === 'function') setErrorNotifier((message, opts) => toast(message, opts));
setUnauthorizedHandler(() => {
  const here = location.pathname + location.search + location.hash;
  if (location.pathname !== '/login') navigate('/login?next=' + encodeURIComponent(here), { replace: true });
  loadSession({ redirect: false });
});

function Skeleton() {
  if (UI.Skeleton) {
    return html`<div class="hq-page-loading" aria-busy="true" aria-label="Loading" style="padding:var(--page-pad, 24px)"><${UI.Skeleton} h=${36} w="40%" /><div style="height:16px"></div><${UI.Skeleton} lines=${6} /></div>`;
  }
  return html`<div class="hq-page-loading" aria-busy="true" aria-label="Loading"></div>`;
}

function Problem({ title, body, onRetry, home = true, icon = 'circle-alert' }) {
  const btn = (label, onClick, primary) => (UI.Button
    ? html`<${UI.Button} variant=${primary ? 'primary' : 'secondary'} onClick=${onClick}>${label}<//>`
    : html`<button type="button" onClick=${onClick}>${label}</button>`);
  return html`<div class="hq-problem" role="alert" style="max-width:520px;margin:64px auto;padding:0 var(--s-5, 20px);text-align:center;font-family:var(--font, system-ui, sans-serif);color:var(--ink, #111)">
    ${UI.Icon && html`<div class="hq-building__icon" style="margin:0 auto 16px" aria-hidden="true"><${UI.Icon} name=${icon} size=${30} /></div>`}
    <h2 style="font-size:var(--fs-title2, 22px);margin:0 0 8px">${title}</h2>
    ${body && html`<p style="color:var(--ink-2, #555);margin:0 0 20px">${body}</p>`}
    <div class="hq-problem-actions" style="display:flex;gap:12px;justify-content:center;align-items:center;flex-wrap:wrap">
      ${onRetry && btn('Try again', onRetry, true)}
      ${home && (UI.Button ? html`<${UI.Button} variant=${onRetry ? 'secondary' : 'primary'} icon="house" href="/">Go to Home<//>` : html`<${Link} href="/">Go to Home<//>`)}
    </div>
  </div>`;
}

/** Catches errors while drawing a page (and pages that fail to load) and offers Try again. */
class PageBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error('A page hit a problem', error); }
  componentDidUpdate(prev) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) {
      const e = this.state.error;
      if (navigator.onLine === false || (e && (e.code === 'network' || /dynamically imported module|Failed to fetch|Load failed/i.test(e.message || '')))) {
        return html`<${Problem} title="This page could not open" icon="wifi-off"
          body="Campaign HQ is not answering right now. Wait a moment and try again. If that does not help, close Campaign HQ and open it again."
          onRetry=${() => { this.setState({ error: null }); this.props.onRetry && this.props.onRetry(); }} />`;
      }
      return html`<${Problem} title="This page hit a problem"
        body="Something on this page did not work. Your other pages are fine."
        onRetry=${() => { this.setState({ error: null }); this.props.onRetry && this.props.onRetry(); }} />`;
    }
    return this.props.children;
  }
}

/** Loads the page module for a resolved route, then draws its default export. */
function PageHost({ resolved, route, attempt }) {
  const [state, setState] = useState({ mod: null, error: null, file: null, missing: false });
  useEffect(() => {
    let live = true;
    setState((s) => (s.file === resolved.file && s.mod && !attempt ? s : { mod: null, error: null, file: resolved.file, missing: false }));
    resolved.load(attempt > 0).then(
      (mod) => { if (live) setState({ mod, error: null, file: resolved.file, missing: false }); },
      (error) => {
        // A page whose file is not there yet gets the calm "being built" panel, not an error.
        fetch(resolved.file, { method: 'HEAD', cache: 'no-store' }).then(
          (r) => { if (live) setState({ mod: null, error: r.status === 404 ? null : error, file: resolved.file, missing: r.status === 404 }); },
          () => { if (live) setState({ mod: null, error, file: resolved.file, missing: false }); },
        );
      },
    );
    return () => { live = false; };
  }, [resolved.file, attempt]);
  const ready = state.mod && state.file === resolved.file;
  useLayoutEffect(() => { if (ready || state.missing) restoreScroll(); }, [ready, state.missing, route.path]);
  if (state.missing && state.file === resolved.file && UI.BeingBuilt) return html`<${UI.BeingBuilt} area=${resolved.area} tab=${resolved.tab} />`;
  if (state.error && state.file === resolved.file) throw state.error;
  if (!ready) return html`<${Skeleton} />`;
  const Page = state.mod.default;
  if (typeof Page !== 'function') throw new Error(`${resolved.file} has no default export`);
  return html`<${Page} route=${route} />`;
}

function Guarded({ resolved, route }) {
  const [attempt, setAttempt] = useState(0);
  return html`<${PageBoundary} resetKey=${route.path} onRetry=${() => setAttempt((n) => n + 1)}>
    <${PageHost} resolved=${resolved} route=${route} attempt=${attempt} />
  <//>`;
}

function setTitle(resolved, session) {
  const name = (session.campaign && session.campaign.name) || 'Campaign HQ';
  let label = '';
  if (resolved && resolved.tab) label = resolved.tab.id === resolved.area.tabs[0].id ? resolved.area.label : resolved.tab.label;
  else if (resolved && resolved.standalone) label = { login: 'Sign in', setup: 'Set up', invite: 'Join', welcome: 'Welcome', simulator: 'Phone simulator' }[resolved.id] || '';
  document.title = label ? `${label} - ${name}` : name;
}

function Shell({ areas, resolved, route, session, connection, children }) {
  // In the simple view a page outside it can still be opened by address: show its area with every tab the person may see.
  const find = (list) => (resolved && resolved.area ? list.find((a) => a.id === resolved.area.id) : null);
  const area = find(areas) || find(visibleAreas(session.can, false)) || null;
  const tab = area && resolved.tab ? area.tabs.find((t) => t.id === resolved.tab.id) || resolved.tab : null;
  if (typeof AppShell === 'function') {
    return html`<${AppShell} areas=${areas} area=${area} tab=${tab} route=${{ ...route, full: !!(resolved && resolved.full) }} session=${session} connection=${connection}>${children}<//>`;
  }
  return html`<div class="hq-shell-fallback"><main>${children}</main></div>`;
}

// The bell and search work from whichever page someone opens first (installed once, after sign-in).
let shellHooksOn = false;

function App() {
  const route = useRoute();
  const session = useSession();
  const connection = useConnection();
  const [booted, setBooted] = useState(false);

  useEffect(() => { loadSession().finally(() => setBooted(true)); }, []);

  const resolved = resolve(route.path);
  useEffect(() => { setTitle(resolved, session); }, [route.path, session.campaign]);

  if (!booted || session.status === 'loading') return html`<div class="hq-boot" aria-busy="true"></div>`;

  if (session.status === 'error') {
    return html`<div class="hq-boot-problem"><${Problem} home=${false} title="We could not reach Campaign HQ"
      body="Check your connection and try again." onRetry=${() => { setBooted(false); loadSession().finally(() => setBooted(true)); }} /></div>`;
  }

  const routeProps = { ...route, area: resolved && resolved.area ? resolved.area.id : null, tab: resolved && resolved.tab ? resolved.tab.id : null };

  // Standalone pages draw alone. Public ones (sign in, set up, invite) work without an account.
  if (resolved && resolved.standalone) {
    if (!resolved.public && session.status !== 'ready') return html`<div class="hq-boot" aria-busy="true"></div>`;
    return html`<${Guarded} key=${resolved.file} resolved=${resolved} route=${routeProps} />${Toaster ? html`<${Toaster} />` : null}`;
  }
  if (session.status !== 'ready') return html`<div class="hq-boot" aria-busy="true"></div>`;
  if (!shellHooksOn) { shellHooksOn = true; installShellHooks(); }

  const areas = visibleAreas(session.can, session.simple);
  let body;
  if (!resolved) {
    body = html`<${Problem} icon="search" title="We could not find that page" body="The address may be old or mistyped." />`;
  } else if (!allowed(resolved, session.can)) {
    body = html`<${Problem} icon="lock" title="This page is not open to you" body="Ask an owner or admin if you need it." />`;
  } else {
    body = html`<${Guarded} key=${resolved.file} resolved=${resolved} route=${routeProps} />`;
  }
  return html`<${Shell} areas=${areas} resolved=${resolved} route=${routeProps} session=${session} connection=${connection}>${body}<//>
    <${CallTakeover} />
    ${Toaster ? html`<${Toaster} />` : null}`;
}

render(html`<${App} />`, document.getElementById('app'));

// Installing as an app: only on https or this computer (service workers need a secure origin).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Offline support is off:', e.message)); });
}
