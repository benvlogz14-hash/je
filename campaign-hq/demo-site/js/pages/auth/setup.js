// /setup: the first run, in three friendly steps: you (the owner account), the campaign, and money and messages.
// Only works while nobody has an account; afterwards it points to the sign-in page.

import { html, useState, useEffect } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { navigate } from '../../lib/router.js';
import { loadSession, useSession } from '../../lib/store.js';
import { Field, Input, Select, DateInput, MoneyInput, Button, Stepper, Icon, Callout } from '../../ui/index.js';
import { Brand } from './login.js';
import { STATES, ZONES } from '../settings/campaign.js';

const STEPS = ['You', 'The campaign', 'Money and messages'];

function guessZone() {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return ZONES.some(([v]) => v === z) ? z : 'America/New_York';
  } catch { return 'America/New_York'; }
}

export default function SetupPage() {
  useCss('/css/pages/team.css');
  const session = useSession();
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [me, setMe] = useState({ name: '', email: '', password: '', again: '', title: '', code: new URLSearchParams(location.search).get('code') || '' });
  const needCode = !!session.setupCodeRequired;
  const [c, setC] = useState({
    name: '', candidate_name: '', office: '', state: '', district: '', election_date: '', timezone: guessZone(),
    committee_name: '', paid_for_by: '', donate_url: '', goal_cents: null,
  });
  useEffect(() => { document.documentElement.setAttribute('data-room', 'sky'); }, []);
  const setM = (k) => (v) => setMe((x) => ({ ...x, [k]: v }));
  const setK = (k) => (v) => setC((x) => ({ ...x, [k]: v }));

  const already = session.status === 'login' || session.status === 'ready';

  const check = () => {
    if (step === 0) {
      if (needCode && !me.code.trim()) return "Please enter the setup code. It is in the server's log, on the line that says to open /setup.";
      if (!me.name.trim()) return 'Please enter your name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(me.email.trim())) return 'Please enter a full email address, like name@example.org.';
      if (me.password.length < 8) return 'Please use a password with at least 8 characters.';
      if (me.password !== me.again) return 'The two passwords are not the same.';
    }
    if (step === 1) {
      if (!c.name.trim()) return 'Please give the campaign a name.';
      if (!c.candidate_name.trim()) return "Please enter the candidate's name.";
    }
    if (step === 2 && c.donate_url.trim() && !/^https:\/\//.test(c.donate_url.trim())) {
      return 'Please paste the full donate page address, starting with https://.';
    }
    return '';
  };

  const nextStep = async (e) => {
    if (e) e.preventDefault();
    const problem = check();
    setError(problem);
    if (problem) return;
    if (step < 2) {
      setStep(step + 1);
      if (step === 1 && !c.paid_for_by && c.committee_name) setK('paid_for_by')(`Paid for by ${c.committee_name}`);
      return;
    }
    setBusy(true);
    const campaign = {};
    for (const [k, v] of Object.entries(c)) if (v !== '' && v !== null && v !== undefined) campaign[k] = typeof v === 'string' ? v.trim() : v;
    try {
      await api.post('/api/auth/setup', { name: me.name.trim(), email: me.email.trim(), password: me.password, title: me.title.trim() || undefined, setup_code: me.code.trim() || undefined, campaign }, { quiet: true });
      setDone(true);
      await loadSession({ redirect: false });
      setTimeout(() => navigate('/', { replace: true }), 900);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  if (already && !done) {
    return html`<main class="team-auth"><div class="team-auth__card">
      <${Brand} />
      <h1 class="team-auth__title">Already set up</h1>
      <p class="team-auth__lede">This campaign already has an owner. Sign in, or ask your team for an invite.</p>
      <${Button} variant="primary" size="lg" full href="/login">Go to sign in<//>
    </div></main>`;
  }

  return html`<main class="team-auth">
    <div class="team-auth__card team-auth__card--wide">
      <${Brand} sub="Let us get your campaign set up. It takes two minutes." />
      <${Stepper} steps=${STEPS} current=${step} onStep=${(i) => { setError(''); setStep(i); }} />
      ${done ? html`<${Callout} tone="good" icon="circle-check" title="All set">Taking you to your campaign now.<//>` : html`
      <form class="team-auth__form" onSubmit=${nextStep} noValidate>
        ${step === 0 && html`
          <div><h1 class="team-auth__title">First, you</h1><p class="team-auth__lede">You will be the owner. You can invite everyone else afterwards.</p></div>
          ${needCode && html`<${Field} label="Setup code" hint="A short code the server printed when it started, next to the address it told you to open. It keeps strangers from setting up your campaign first."><${Input} value=${me.code} onInput=${setM('code')} autocomplete="off" spellcheck=${false} maxLength="40" /><//>`}
          <div class="team-auth__row">
            <${Field} label="Your name"><${Input} value=${me.name} onInput=${setM('name')} autofocus autocomplete="name" maxLength="80" /><//>
            <${Field} label="Your title" optional><${Input} value=${me.title} onInput=${setM('title')} placeholder="Campaign manager" maxLength="60" /><//>
          </div>
          <${Field} label="Your email" hint="You sign in with it."><${Input} type="email" value=${me.email} onInput=${setM('email')} autocomplete="username" /><//>
          <div class="team-auth__row">
            <${Field} label="A password" hint="At least 8 characters"><${Input} type="password" value=${me.password} onInput=${setM('password')} autocomplete="new-password" /><//>
            <${Field} label="The password again"><${Input} type="password" value=${me.again} onInput=${setM('again')} autocomplete="new-password" /><//>
          </div>`}
        ${step === 1 && html`
          <div><h1 class="team-auth__title">The campaign</h1><p class="team-auth__lede">These show at the top of every page. You can change them later in Settings.</p></div>
          <${Field} label="Campaign name" hint="Like Alex Rivera for City Council"><${Input} value=${c.name} onInput=${setK('name')} autofocus maxLength="200" /><//>
          <div class="team-auth__row">
            <${Field} label="Candidate's full name"><${Input} value=${c.candidate_name} onInput=${setK('candidate_name')} maxLength="200" /><//>
            <${Field} label="Office" optional hint="Like City Council or U.S. House"><${Input} value=${c.office} onInput=${setK('office')} maxLength="200" /><//>
          </div>
          <div class="team-auth__row">
            <${Field} label="State" optional><${Select} value=${c.state} onChange=${setK('state')} placeholder="Pick a state" options=${STATES.map(([v, l]) => ({ value: v, label: l }))} /><//>
            <${Field} label="District" optional><${Input} value=${c.district} onInput=${setK('district')} maxLength="200" /><//>
          </div>
          <div class="team-auth__row">
            <${Field} label="Election day" optional><${DateInput} value=${c.election_date} onChange=${setK('election_date')} /><//>
            <${Field} label="Time zone"><${Select} value=${c.timezone} onChange=${setK('timezone')} options=${ZONES.map(([v, l]) => ({ value: v, label: l }))} /><//>
          </div>`}
        ${step === 2 && html`
          <div><h1 class="team-auth__title">Money and messages</h1><p class="team-auth__lede">All of these are optional now. Fill in what you know.</p></div>
          <div class="team-auth__row">
            <${Field} label="Committee name" optional hint="The name on your filings"><${Input} value=${c.committee_name} onInput=${setK('committee_name')} maxLength="200" /><//>
            <${Field} label="Fundraising goal" optional><${MoneyInput} cents=${c.goal_cents} onChange=${setK('goal_cents')} /><//>
          </div>
          <${Field} label="Paid for by line" optional hint="Like Paid for by Friends of Alex Rivera"><${Input} value=${c.paid_for_by} onInput=${setK('paid_for_by')} maxLength="200" /><//>
          <${Field} label="Your main ActBlue donate page" optional hint="Starts with https://secure.actblue.com/donate/"><${Input} type="url" value=${c.donate_url} onInput=${setK('donate_url')} maxLength="200" /><//>`}
        ${error && html`<p class="team-auth__error" role="alert"><${Icon} name="circle-alert" size=${18} />${error}</p>`}
        <div class="team-auth__actions">
          ${step > 0 ? html`<${Button} variant="ghost" icon="chevron-left" onClick=${() => { setError(''); setStep(step - 1); }}>Back<//>` : html`<span></span>`}
          <${Button} type="submit" variant="primary" size="lg" loading=${busy}>${step < 2 ? 'Next' : 'Finish setting up'}<//>
        </div>
      </form>`}
    </div>
  </main>`;
}
