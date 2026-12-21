// /login: email and password. Wrong details show a plain message on the page. People without a password sign in
// with a link a teammate makes for them on Settings, People.

import { html, useState, useEffect } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useRoute, navigate } from '../../lib/router.js';
import { loadSession, useSession } from '../../lib/store.js';
import { Field, Input, Button, Tile, Icon } from '../../ui/index.js';

export function Brand({ sub }) {
  return html`<div class="team-auth__brand">
    <${Tile} icon="landmark" size=${44} tone="sky" />
    <div><div class="team-auth__brand-name">Campaign HQ</div>${sub && html`<div class="team-auth__brand-sub">${sub}</div>`}</div>
  </div>`;
}

export function safeNext(n) {
  return n && n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/login') && !n.startsWith('/setup') ? n : '/';
}

export default function LoginPage() {
  useCss('/css/pages/team.css');
  const route = useRoute();
  const session = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const next = safeNext(route.query.next);

  useEffect(() => { document.documentElement.setAttribute('data-room', 'sky'); }, []);
  useEffect(() => { if (session.status === 'setup') navigate('/setup', { replace: true }); }, [session.status]);

  const submit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    if (!email.trim() || !password) { setError('Please enter your email and password.'); return; }
    setBusy(true);
    try {
      await api.post('/api/auth/login', { email: email.trim(), password }, { quiet: true });
      await loadSession({ redirect: false });
      navigate(next, { replace: true });
    } catch (err) {
      setError(err.message || 'That did not work. Please try again.');
      setBusy(false);
    }
  };

  return html`<main class="team-auth">
    <div class="team-auth__card">
      <${Brand} sub=${session.campaign && session.campaign.name ? session.campaign.name : 'Your campaign, in one place'} />
      <div>
        <h1 class="team-auth__title">Sign in</h1>
        <p class="team-auth__lede">Welcome back. Use the email your team invited.</p>
      </div>
      <form class="team-auth__form" onSubmit=${submit} noValidate>
        ${error && html`<p class="team-auth__error" role="alert"><${Icon} name="circle-alert" size=${18} />${error}</p>`}
        <${Field} label="Email"><${Input} type="email" value=${email} onInput=${setEmail} autocomplete="username" autofocus placeholder="you@example.org" /><//>
        <${Field} label="Password"><${Input} type="password" value=${password} onInput=${setPassword} autocomplete="current-password" /><//>
        <${Button} type="submit" variant="primary" size="lg" full loading=${busy}>Sign in<//>
      </form>
      <p class="team-auth__foot">Forgot your password, or never set one? Ask an owner or admin for a sign-in link. They make it on Settings, People.</p>
    </div>
  </main>`;
}
