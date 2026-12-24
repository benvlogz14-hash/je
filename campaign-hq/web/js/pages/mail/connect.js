// Connecting your own email addresses (used on the Emails page and on Settings, Connections, Email). Two ways in: an app
// password (reads over IMAP and can answer; Gmail, Outlook, iCloud, Yahoo or another provider) or Google sign-in
// (Gmail's reading permission only, so it cannot send). A person can connect up to ten. Whatever is connected is yours
// alone: nobody else on the team, the owner included, can read it unless you share one conversation.

import { html, useState } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { plural, relTime } from '/js/lib/format.js';
import { Card, Button, Field, Icon, Input, Segmented, Callout, Badge, Sheet, Stack, confirm, prompt, toast } from '/js/ui/index.js';
import { COLORS, linked, shortName, useRefresh } from './parts.js';

const OTHER = { id: 'other', label: 'Another provider', host: '', port: 993, help: 'Your provider lists its "IMAP server" in its help pages. Use an app password if it offers one.', link: null };

const APP_PASSWORDS = 'https://myaccount.google.com/apppasswords';

/** The provider an address belongs to, by its ending. Another ending is usually a Google Workspace address. */
function guess(address, presets) {
  const end = (address.split('@')[1] || '').trim().toLowerCase();
  const id = /^practice(\.two|\.three)?@example\.org$/i.test(address.trim()) ? 'practice'
    : /^(gmail|googlemail)\.com$/.test(end) ? 'gmail'
    : /^(outlook|hotmail|live|msn)\./.test(end) ? 'outlook'
    : /^(icloud|me|mac)\.com$/.test(end) ? 'icloud'
    : /^(yahoo|ymail|rocketmail)\./.test(end) ? 'yahoo' : null;
  return presets.some((p) => p.id === id) ? id : null;
}

function Steps({ preset }) {
  if (preset.id === 'gmail') {
    return html`<ol class="mail-steps">
      <li>Make sure 2-Step Verification is on in your Google account (Security, How you sign in to Google).</li>
      <li>Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">App passwords</a> in your Google account.</li>
      <li>Type the name "Campaign HQ" and press Create. Google shows a password of 16 letters.</li>
      <li>Copy it and paste it below with your Gmail address. You will not need it again.</li>
    </ol>`;
  }
  return html`<p class="mail-muted">${preset.help}${preset.link && html` <a href=${preset.link} target="_blank" rel="noopener noreferrer">Open your account settings</a>.`}</p>`;
}

/** The connect form. `acct` is the reply from /api/mail/account; `onDone` reloads it. `plain`: two boxes and a button,
 *  with everything else behind "Another way to connect". `again`: the address to sign in to once more. */
export function ConnectEmail({ acct, onDone, plain, again }) {
  useCss('/css/pages/mail.css');
  const presets = [...(acct.presets || []), OTHER];
  if (acct.practice) presets.unshift({ id: 'practice', label: 'Practice mailbox', host: acct.practice.host, port: acct.practice.port, help: 'A made-up mailbox for trying this out. The address is practice@example.org with the password practice-password, practice.two@example.org with practice-password-two, or practice.three@example.org with practice-password-three. Nothing is really sent from it.', link: null });
  const [way, setWay] = useState('password');
  const [simple, setSimple] = useState(!!plain);
  const [chosen, setPid] = useState(null);
  const [address, setAddress] = useState(again || '');
  const [password, setPassword] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('993');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('465');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // What they picked, else what the address says, else Gmail (or the first one).
  const pid = chosen || guess(address, presets) || (simple ? 'gmail' : presets[0].id);
  const preset = presets.find((p) => p.id === pid) || presets[0];

  const connect = async () => {
    setErr('');
    setBusy(true);
    try {
      await api.post('/api/mail/account/imap', { provider: pid, address, password, host: pid === 'other' ? host : undefined, port: pid === 'other' ? Number(port) || 993 : undefined,
        smtp_host: pid === 'other' && smtpHost.trim() ? smtpHost.trim() : undefined, smtp_port: pid === 'other' ? Number(smtpPort) || 465 : undefined }, { quiet: true });
      setPassword('');
      toast('Your email is connected. Reading the last 30 days now.', { tone: 'good' });
      onDone();
    } catch (e) {
      setErr(e.message);
    } finally { setBusy(false); }
  };
  const google = async () => {
    setBusy(true);
    try {
      const v = await api.post('/api/mail/account/gmail', {});
      location.href = v.url;
    } catch { setBusy(false); }
  };

  if (simple) {
    const google = pid === 'gmail';
    return html`<div class="mail-connect mail-connect--plain">
      <p class="smail-lead">Connect your email once, and you can read and answer it here.</p>
      <ol class="mail-do">
        <li><p>Type your email address.</p>
          <${Input} value=${address} onInput=${setAddress} type="email" placeholder="name@gmail.com" autocomplete="username" aria-label="Your email address" /></li>
        <li><p>${google ? 'Get an app password from Google. It is a special password only for this app.' : preset.help}</p>
          ${google && html`<p class="mail-muted">On Google's page, type "Campaign HQ" and press Create. Google shows 16 letters. Copy them.</p>`}
          ${(google || preset.link) && html`<${Button} size="lg" icon="external-link" href=${google ? APP_PASSWORDS : preset.link} target="_blank" rel="noopener noreferrer">${google ? "Open Google's page" : 'Open your account page'}<//>`}
          ${google && html`<p class="mail-muted">If the page says it is not available, turn on <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noopener noreferrer">2-Step Verification</a> first, then open it again.</p>`}</li>
        <li><p>Paste it here.</p>
          <${Input} value=${password} onInput=${setPassword} type="password" autocomplete="off" placeholder=${google ? '16 letters' : ''} aria-label="App password" onEnter=${connect} /></li>
      </ol>
      ${err && html`<${Callout} tone="bad" icon="circle-alert" title=${/^(Type|Paste) /.test(err) ? 'One thing is missing' : 'That did not work'}>${linked(err)}<//>`}
      <${Button} size="lg" variant="primary" icon="plug" loading=${busy} onClick=${() => {
        if (!address.trim()) setErr('Type your email address first (step 1).');
        else if (!password) setErr(google ? 'Paste the 16 letters from Google first (step 3).' : 'Paste the app password first (step 3).');
        else connect();
      }}>Connect my email<//>
      <p class="mail-muted">Your email is private. Nobody else on the team can read it.</p>
      <button type="button" class="mail-linkbtn mail-other" onClick=${() => setSimple(false)}>Another way to connect</button>
    </div>`;
  }
  return html`<div class="mail-connect">
    <${Callout} tone="info" icon="lock" title="Private to you">
      Campaign HQ copies your email from the last 30 days and keeps it locked with a key of your own. Nobody else on the team can read it, the owner included,
      unless you share one conversation. Nothing is sent unless you press Send. Your mailbox itself only changes when you do something here: opening an
      email marks it read, and Delete moves it to the Trash.
    <//>
    <${Segmented} options=${[{ value: 'password', label: 'App password' }, { value: 'google', label: 'Google sign-in' }]} value=${way} onChange=${setWay} />
    ${way === 'password' ? html`<div class="mail-form">
      <${Field} label="Your email provider">
        <select class="mail-select" value=${pid} onChange=${(e) => setPid(e.currentTarget.value)} aria-label="Your email provider">
          ${presets.map((p) => html`<option value=${p.id} key=${p.id}>${p.label}</option>`)}
        </select>
      <//>
      <${Steps} preset=${preset} />
      <${Field} label="Email address"><${Input} value=${address} onInput=${setAddress} type="email" placeholder=${pid === 'practice' ? 'practice@example.org' : 'name@gmail.com'} autocomplete="username" /><//>
      <${Field} label=${pid === 'gmail' ? 'App password (16 letters)' : 'App password'} hint="Not your normal password. It is kept locked, and used to read your inbox and to send what you write here.">
        <${Input} value=${password} onInput=${setPassword} type="password" autocomplete="off" onEnter=${connect} />
      <//>
      ${pid === 'other' && html`<${Stack} row gap=${3} wrap>
        <${Field} label="IMAP server" style=${{ flex: 2, minWidth: 180 }}><${Input} value=${host} onInput=${setHost} placeholder="imap.example.com" /><//>
        <${Field} label="Port" style=${{ flex: 1, minWidth: 90 }}><${Input} value=${port} onInput=${setPort} /><//>
      <//>
      <${Stack} row gap=${3} wrap>
        <${Field} label="Sending server (SMTP)" optional hint="Leave empty to use the usual name." style=${{ flex: 2, minWidth: 180 }}><${Input} value=${smtpHost} onInput=${setSmtpHost} placeholder=${/^imap\./i.test(host) ? host.replace(/^imap\./i, 'smtp.') : 'smtp.example.com'} /><//>
        <${Field} label="Sending port" style=${{ flex: 1, minWidth: 90 }}><${Input} value=${smtpPort} onInput=${setSmtpPort} /><//>
      <//>`}
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${linked(err)}<//>`}
      <div><${Button} variant="primary" icon="plug" loading=${busy} disabled=${!address || !password} onClick=${connect}>Connect my email<//></div>
    </div>` : html`<div class="mail-form">
      <${Callout} tone="info" icon="mail">An address connected this way can be read here, but not answered from here. To answer and send, use an app password.<//>
      <p class="mail-muted">Sign in with Google and allow Campaign HQ to read your Gmail. This uses the campaign's own Google project
        (the same one as Google Calendar), so Google treats it as the campaign's app, not ours.</p>
      <ul class="mail-steps">
        <li>Best for a campaign Google Workspace: the project set to "Internal" works for everyone with a campaign address.</li>
        <li>A project still in "Testing" works for up to 100 people you list, but Google ends the sign-in every 7 days, so you would sign in again each week.</li>
        <li>Reading Gmail is a "restricted" permission: a project open to the public needs Google's review and a yearly security check. The app password way above needs none of this.</li>
      </ul>
      ${!acct.gmail.client_ready && html`<${Callout} tone="warn" icon="circle-alert" title="Not set up yet">
        ${acct.can_manage_google ? html`Set up the campaign's Google sign-in first on <a href="/settings/connections/google">Settings, Connections, Google Calendar</a>, turn on the Gmail API in that project, and add this address to its redirect addresses: ${acct.gmail.redirect_uri}`
          : 'An owner or admin sets up the campaign\'s Google sign-in once. Until then, use an app password.'}
      <//>`}
      <div><${Button} variant="primary" icon="log-in" loading=${busy} disabled=${!acct.gmail.client_ready} onClick=${google}>Sign in with Google<//></div>
    </div>`}
  </div>`;
}

/** One connected address: its color, how it is doing, Check now and Disconnect. */
function Mailbox({ m, others, onDone, onGone, onAgain }) {
  const r = useRefresh(onDone, m.id);
  const paint = async (color) => { await api.patch(`/api/mail/account?mailbox=${encodeURIComponent(m.id)}`, { color }); onDone(); };
  const disconnect = async () => {
    const ok = await confirm({ title: `Disconnect ${m.address}?`, body: 'The copy of its email in Campaign HQ is deleted, and so are the conversations you shared from it. The mailbox itself is not touched.', confirmLabel: 'Disconnect and delete', danger: true });
    if (!ok) return;
    if (onGone) await onGone(m); // close any open conversation first: it is about to be deleted
    await api.del(`/api/mail/account?mailbox=${encodeURIComponent(m.id)}`);
    toast('Disconnected. The copy here was deleted.', { tone: 'good' });
    onDone();
  };
  const rename = async () => {
    const v = await prompt({ title: 'Name this address', label: m.address, value: m.label || '', placeholder: 'Campaign, Home', body: 'A short name for you. Nobody you write to sees it.' });
    if (v === null) return;
    await api.patch(`/api/mail/account?mailbox=${encodeURIComponent(m.id)}`, { label: v });
    onDone();
  };
  const why = r.errors?.[0]?.error || m.last_error;
  return html`<div class="mail-conn" data-mailc=${others.length ? m.color : undefined}>
    <div class="mail-conn__who">
      <strong>${m.label || m.address}</strong>${m.label && html`<span class="mail-muted">${m.address}</span>`}
      ${m.sample ? html`<${Badge} tone="info">Sample mailbox<//>` : m.status === 'error' ? html`<${Badge} tone="warn" dot>Stopped updating<//>` : html`<${Badge} tone="good" dot>Connected<//>`}
      <span class="mail-muted">${m.kind === 'gmail' ? 'Google sign-in, reading only' : 'App password'}${m.last_sync_at ? ` · checked ${relTime(m.last_sync_at)} · ${plural(m.kept, 'email')} here` : m.getting ? ' · reading your email now' : ''}</span>
    </div>
    <div class="mail-conn__acts">
      <${Button} size="sm" variant="ghost" icon="pencil" onClick=${rename}>Name it<//>
      ${!m.sample && html`<${Button} size="sm" icon="refresh-cw" loading=${r.busy} onClick=${r.go}>Check now<//>`}
      <${Button} size="sm" variant="ghost" icon="log-out" onClick=${disconnect}>Disconnect<//>
    </div>
    ${others.length > 0 && html`<div class="mail-swatches" role="group" aria-label=${`Color for ${shortName(m)}`}>
      ${COLORS.map((c) => { const by = others.find((o) => o.color === c); const on = m.color === c;
        return html`<button type="button" key=${c} class="mail-swatch" data-mailc=${c} aria-pressed=${on} disabled=${!!by} aria-label=${by ? `${c}, used for ${shortName(by)}` : c} title=${by ? `Used for ${shortName(by)}` : c} onClick=${() => !on && paint(c)}>${on && html`<${Icon} name="check" size=${18} />`}</button>`; })}
    </div>`}
    ${r.text && !r.busy && html`<p class="mail-muted mail-conn__err" role="status">${r.text}</p>`}
    ${why && !r.busy && html`<div class="mail-conn__err"><${Callout} tone="warn" icon="circle-alert">${linked(why)}
      ${m.sign_in && onAgain && html`<div class="smail-fix"><${Button} onClick=${() => onAgain(m.address)}>Sign in to it again<//></div>`}<//></div>`}
  </div>`;
}

/** The connected addresses, one under the other. */
export function ConnectedEmail({ acct, onDone, onGone, onAgain }) {
  useCss('/css/pages/mail.css');
  return html`<div class="mail-conns">${acct.mailboxes.map((m) => html`<${Mailbox} key=${m.id} m=${m} others=${acct.mailboxes.filter((o) => o.id !== m.id)} onDone=${onDone} onGone=${onGone} onAgain=${onAgain} />`)}</div>`;
}

/** Adding one more address, or signing in to one again (`again`: which). */
export function AddAddress({ acct, onClose, onDone, plain, again }) {
  return html`<${Sheet} open onClose=${onClose} title=${again ? 'Sign in again' : 'Add another email'} subtitle=${again ? undefined : 'Its email joins the same list in its own color, and you answer from the address that got it.'} size="lg">
    <${ConnectEmail} plain=${plain} again=${again} acct=${acct} onDone=${() => { onDone(); onClose(); }} />
  <//>`;
}

/** Settings, Connections, Email: your own addresses (each person connects their own). */
export function EmailConnectionCard({ acct, onDone }) {
  const [adding, setAdding] = useState(null); // '' or the address to sign in to again
  return html`<${Card} title="Your email" subtitle="Private to you" icon="mail">
    ${acct.connected ? html`
      <${ConnectedEmail} acct=${acct} onDone=${onDone} onAgain=${setAdding} />
      ${acct.mailboxes.length < acct.max_mailboxes && html`<${Button} icon="plus" onClick=${() => setAdding('')}>Add another email<//>`}
      ${adding !== null && html`<${AddAddress} acct=${acct} again=${adding} onClose=${() => setAdding(null)} onDone=${onDone} />`}`
      : html`<${ConnectEmail} acct=${acct} onDone=${onDone} />`}
  <//>`;
}
