// /invite/:token: a teammate's invite. Shows who invited them as what, then they pick their name and a password.

import { html, useState, useEffect } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useRoute, navigate } from '../../lib/router.js';
import { loadSession, useSession } from '../../lib/store.js';
import { dateLong } from '../../lib/format.js';
import { Field, Input, Button, Icon, Skeleton, Badge } from '../../ui/index.js';
import { Brand } from './login.js';
import { ROLES, roleLabel } from '../team/shared.js';

export default function InvitePage() {
  useCss('/css/pages/team.css');
  const route = useRoute();
  const session = useSession();
  const token = route.params.token || '';
  const [info, setInfo] = useState(null);
  const [gone, setGone] = useState('');
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { document.documentElement.setAttribute('data-room', 'sky'); }, []);
  useEffect(() => {
    let live = true;
    api.get(`/api/auth/invite/${encodeURIComponent(token)}`, null, { quiet: true, noRedirect: true })
      .then((d) => { if (live) { setInfo(d); setName(d.name || ''); } })
      .catch((e) => { if (live) setGone(e.message || 'This invite has expired or was already used.'); });
    return () => { live = false; };
  }, [token]);

  const submit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    if (!name.trim()) { setError('Please enter your name.'); return; }
    if (pw.length < 8) { setError('Please use a password with at least 8 characters.'); return; }
    if (pw !== again) { setError('The two passwords are not the same.'); return; }
    setBusy(true);
    try {
      await api.post('/api/auth/accept-invite', { token, name: name.trim(), password: pw }, { quiet: true, noRedirect: true });
      await loadSession({ redirect: false });
      navigate('/', { replace: true });
    } catch (err) { setError(err.message); setBusy(false); }
  };

  const role = info && ROLES.find((r) => r.value === info.role);
  return html`<main class="team-auth">
    <div class="team-auth__card">
      <${Brand} sub="You have been invited to join the team" />
      ${!info && !gone && html`<${Skeleton} lines=${4} />`}
      ${gone && html`<div>
        <h1 class="team-auth__title">This invite does not work any more</h1>
        <p class="team-auth__lede" style=${{ marginTop: 8 }}>${gone}</p>
        ${session.status === 'ready' && html`<div style=${{ marginTop: 20 }}><${Button} variant="primary" href="/">Go to Campaign HQ<//></div>`}
        ${session.status === 'login' && html`<div style=${{ marginTop: 20 }}><${Button} href="/login">Sign in instead<//></div>`}
      </div>`}
      ${info && html`<div>
          <h1 class="team-auth__title">Welcome to the team</h1>
          <p class="team-auth__lede" style=${{ marginTop: 8 }}>You are joining as <${Badge}>${roleLabel(info.role)}<//>. ${role ? role.hint : ''}</p>
        </div>
        <form class="team-auth__form" onSubmit=${submit} noValidate>
          <${Field} label="Your email" hint=${`You will sign in with this. The invite works until ${dateLong(info.expires_at)}.`}>
            <${Input} value=${info.email || ''} disabled /><//>
          <${Field} label="Your name"><${Input} value=${name} onInput=${setName} autocomplete="name" autofocus maxLength="80" /><//>
          <${Field} label="Choose a password" hint="At least 8 characters. A short sentence is easy to remember."><${Input} type="password" value=${pw} onInput=${setPw} autocomplete="new-password" /><//>
          <${Field} label="The password again"><${Input} type="password" value=${again} onInput=${setAgain} autocomplete="new-password" /><//>
          ${error && html`<p class="team-auth__error" role="alert"><${Icon} name="circle-alert" size=${18} />${error}</p>`}
          <${Button} type="submit" variant="primary" size="lg" full loading=${busy}>Join the team<//>
        </form>`}
    </div>
  </main>`;
}
