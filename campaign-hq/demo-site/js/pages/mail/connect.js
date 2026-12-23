// Connecting your own email addresses (used on the Emails page and on Settings, Connections, Email). Two ways in: an app
// password (reads over IMAP and can answer; Gmail, Outlook, iCloud, Yahoo or another provider) or Google sign-in
// (Gmail's reading permission only, so it cannot send). A person can connect up to ten. Whatever is connected is yours
// alone: nobody else on the team, the owner included, can read it unless you share one conversation.

import { html, useState } from '../../lib/html.js';
import { api } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { relTime } from '../../lib/format.js';
import { Card, Button, Field, Input, Segmented, Callout, Badge, Sheet, Stack, confirm, toast } from '../../ui/index.js';

const OTHER = { id: 'other', label: 'Another provider', host: '', port: 993, help: 'Your provider lists its "IMAP server" in its help pages. Use an app password if it offers one.', link: null };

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

/** The connect form. `acct` is the reply from /api/mail/account; `onDone` reloads it. */
export function ConnectEmail({ acct, onDone }) {
  useCss('/css/pages/mail.css');
  const presets = [...(acct.presets || []), OTHER];
  if (acct.practice) presets.unshift({ id: 'practice', label: 'Practice mailbox', host: acct.practice.host, port: acct.practice.port, help: 'A made-up mailbox for trying this out. The address is practice@example.org with the password practice-password, or practice.two@example.org with practice-password-two. Nothing is really sent from it.', link: null });
  const [way, setWay] = useState('password');
  const [pid, setPid] = useState(presets[0].id);
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('993');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('465');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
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
      if (v.url) window.open(v.url, '_blank', 'noopener'); // demo
    } catch { setBusy(false); }
  };

  return html`<div class="mail-connect">
    <${Callout} tone="info" icon="lock" title="Private to you">
      Campaign HQ copies your inbox from the last 30 days and keeps it locked with a key of your own. Nobody else on the team can read it, the owner included,
      unless you share one conversation. Nothing is sent unless you press Send, and nothing in your mailbox is deleted or marked read.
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
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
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

/** One connected address: how it is doing, Check now and Disconnect. */
function Mailbox({ m, onDone, onGone }) {
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try { await api.post(`/api/mail/account/sync?mailbox=${encodeURIComponent(m.id)}`, {}); toast('Checking for new email', { tone: 'good' }); onDone(); } finally { setBusy(false); }
  };
  const disconnect = async () => {
    const ok = await confirm({ title: `Disconnect ${m.address}?`, body: 'The copy of its email in Campaign HQ is deleted, and so are the conversations you shared from it. The mailbox itself is not touched.', confirmLabel: 'Disconnect and delete', danger: true });
    if (!ok) return;
    if (onGone) await onGone(m); // close any open conversation first: it is about to be deleted
    await api.del(`/api/mail/account?mailbox=${encodeURIComponent(m.id)}`);
    toast('Disconnected. The copy here was deleted.', { tone: 'good' });
    onDone();
  };
  return html`<div class="mail-conn">
    <div class="mail-conn__who">
      <strong>${m.address}</strong>
      ${m.sample ? html`<${Badge} tone="info">Sample mailbox<//>` : m.status === 'error' ? html`<${Badge} tone="warn" dot>Stopped updating<//>` : html`<${Badge} tone="good" dot>Connected<//>`}
      <span class="mail-muted">${m.kind === 'gmail' ? 'Google sign-in, reading only' : 'App password'}${m.last_sync_at ? ` · checked ${relTime(m.last_sync_at)}` : ' · reading your inbox now'}</span>
    </div>
    <div class="mail-conn__acts">
      ${!m.sample && html`<${Button} size="sm" icon="refresh-cw" loading=${busy} onClick=${check}>Check now<//>`}
      <${Button} size="sm" variant="ghost" icon="log-out" onClick=${disconnect}>Disconnect<//>
    </div>
    ${m.status === 'error' && m.last_error && html`<div class="mail-conn__err"><${Callout} tone="warn" icon="circle-alert">${m.last_error} To sign in again, add this address once more.<//></div>`}
  </div>`;
}

/** The connected addresses, one under the other. */
export function ConnectedEmail({ acct, onDone, onGone }) {
  useCss('/css/pages/mail.css');
  return html`<div class="mail-conns">${acct.mailboxes.map((m) => html`<${Mailbox} key=${m.id} m=${m} onDone=${onDone} onGone=${onGone} />`)}</div>`;
}

/** Adding one more address. */
export function AddAddress({ acct, onClose, onDone }) {
  return html`<${Sheet} open onClose=${onClose} title="Add another address" subtitle="Its email joins the same list, and you answer from the address that got it." size="lg">
    <${ConnectEmail} acct=${acct} onDone=${() => { onDone(); onClose(); }} />
  <//>`;
}

/** Settings, Connections, Email: your own addresses (each person connects their own). */
export function EmailConnectionCard({ acct, onDone }) {
  const [adding, setAdding] = useState(false);
  return html`<${Card} title="Your email" subtitle="Private to you" icon="mail">
    ${acct.connected ? html`
      <${ConnectedEmail} acct=${acct} onDone=${onDone} />
      ${acct.mailboxes.length < acct.max_mailboxes && html`<${Button} icon="plus" onClick=${() => setAdding(true)}>Add another address<//>`}
      ${adding && html`<${AddAddress} acct=${acct} onClose=${() => setAdding(false)} onDone=${onDone} />`}`
      : html`<${ConnectEmail} acct=${acct} onDone=${onDone} />`}
  <//>`;
}
