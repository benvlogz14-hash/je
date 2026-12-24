// Settings, Connections, ActBlue (/settings/connections/actblue): connect ActBlue's CSV API (client id and secret,
// with a Test button), switch webhooks on (the address plus a username and password to paste into ActBlue), and the
// big-gift alert. Owners and admins only (manage_connections). Data comes from /api/actblue/connection.
//
// The default export is the whole page. The Settings page that lists connections can also render it inside its own
// page with `embedded` (no Page wrapper).

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Section, Stack, Card, Button, Badge, Callout, Banner, Skeleton, Field, Input, Toggle, MoneyInput, KeyValue,
  CopyButton, Stepper, EmptyState, toast, confirm,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { Link } from '/js/lib/router.js';
import { money, relTime, dateTime } from '/js/lib/format.js';

function Ago({ at, empty = 'Never' }) {
  if (!at) return html`<span class="ab-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

export function ActBlueConnection({ embedded }) {
  useCss('/css/pages/actblue.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const conn = useApi(allowed ? '/api/actblue/connection' : null, { live: ['actblue.connection.*', 'actblue.status.*', 'actblue.webhook.*'], skip: !allowed });
  const c = conn.data;

  const body = !allowed
    ? html`<${EmptyState} icon="lock" title="Only an owner or admin can change this">Ask one of them to connect ActBlue.<//>`
    : !c ? html`<div class="ab-page"><${Skeleton} h=${200} /><${Skeleton} h=${260} /></div>`
    : html`<div class="ab-page ab-conn">
        <${Intro} c=${c} />
        <${ApiCard} c=${c} reload=${conn.reload} />
        ${(c.webhook.https_ok || c.webhook.configured) && html`<${WebhookCard} c=${c} reload=${conn.reload} />`}
        <${AlertCard} c=${c} reload=${conn.reload} />
        <p class="ab-muted ab-center">See every gift and import on <${Link} href="/fundraising/data" class="ab-link">Fundraising, ActBlue data<//>.</p>
      </div>`;
  if (embedded) return body;
  return html`<${Page} title="ActBlue" subtitle="Bring every gift into Campaign HQ and keep it current."
    back=${{ label: 'Connections', href: '/settings/connections' }}>${body}<//>`;
}

export default function ActBlueConnectionPage({ route, embedded }) {
  return html`<${ActBlueConnection} route=${route} embedded=${embedded} />`;
}

function Intro({ c }) {
  const here = !c.webhook.https_ok && !c.webhook.configured; // on this computer only: ActBlue cannot call it, the sync does it all
  const done = (c.api.connected ? 1 : 0) + (c.webhook.configured ? 1 : 0);
  return html`<${Card} tone="mint" icon="hand-coins" title=${here && c.api.connected ? 'ActBlue is connected' : done === 2 ? 'ActBlue is connected both ways' : done === 1 ? 'ActBlue is half connected' : 'Connect ActBlue'}>
    <p class="ab-lead">${done === 2
      ? 'New gifts arrive within seconds, and every 15 minutes ActBlue\'s own record is checked against ours.'
      : here ? (c.api.connected ? 'New gifts come in by themselves every 15 minutes while Campaign HQ is open.' : 'Paste the two keys from ActBlue below. New gifts then come in by themselves every 15 minutes while Campaign HQ is open.')
      : 'Two parts, both free and both inside your ActBlue account. The sync is the record you can trust; webhooks make gifts show up within seconds. Doing both is best.'}</p>
    <${Stack} row gap=${2} wrap>
      <${Badge} tone=${c.api.connected ? 'good' : 'warn'} dot>${c.api.connected ? 'Sync connected' : 'Sync not connected'}<//>
      ${!here && html`<${Badge} tone=${c.webhook.configured ? 'good' : 'warn'} dot>${c.webhook.configured ? 'Webhooks on' : 'Webhooks off'}<//>`}
    <//>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function ApiCard({ c, reload }) {
  const a = c.api;
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  const connect = async () => {
    setBusy('connect'); setErr('');
    try {
      const r = await api.post('/api/actblue/connection/api', { client_id: id, client_secret: secret }, { quiet: true });
      setId(''); setSecret('');
      toast(r.message || 'Connected', { tone: 'good' });
      reload();
    } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const test = async () => {
    setBusy('test');
    try {
      const r = await api.post('/api/actblue/connection/api/test');
      toast(r.message, { tone: r.ok ? 'good' : 'bad' });
      reload();
    } catch { /* toast */ }
    setBusy('');
  };
  const disconnect = async () => {
    const ok = await confirm({ title: 'Disconnect the sync?', body: 'Gifts already here stay. New gifts only arrive by webhook or file until you connect again.', confirmLabel: 'Disconnect', danger: true });
    if (!ok) return;
    setBusy('off');
    try { await api.del('/api/actblue/connection/api'); toast('Disconnected'); reload(); } catch { /* toast */ }
    setBusy('');
  };
  const setAuto = async (on) => {
    try { await api.patch('/api/actblue/settings', { auto_sync: on }); toast(on ? 'The sync runs every 15 minutes' : 'The sync is paused'); reload(); } catch { /* toast */ }
  };

  return html`<${Section} title="1. The sync" subtitle="Every 15 minutes we ask ActBlue for its record of new gifts, refunds and cancelled monthly gifts.">
    <${Card} icon="refresh-cw" title="ActBlue's CSV API"
      action=${html`<${Badge} tone=${a.connected ? (a.last_error ? 'warn' : 'good') : 'slate'} dot>${a.connected ? (a.last_error ? 'Needs a look' : 'Connected') : 'Not connected'}<//>`}>
      ${a.connected ? html`<div class="ab-stack">
          <${KeyValue} cols=${2} items=${[
            { label: 'Client id', value: a.client_id_hint || 'Saved' },
            { label: 'Connected', value: html`<${Ago} at=${a.connected_at} />` },
            { label: 'Last check', value: a.last_test_at ? html`${a.last_test_ok ? 'Worked' : 'Did not work'}, <${Ago} at=${a.last_test_at} />` : 'Not yet' },
            { label: 'Last sync', value: html`<${Ago} at=${a.last_ok_at} empty="Not yet" />` },
          ]} />
          ${a.last_error && html`<${Callout} tone="warn" icon="circle-alert">${a.last_error}<//>`}
          ${a.last_test_ok === false && a.last_test_message && !a.last_error && html`<${Callout} tone="warn" icon="circle-alert">${a.last_test_message}<//>`}
          <${Toggle} checked=${a.auto_sync} onChange=${setAuto} label="Sync every 15 minutes" hint="Turn off to pause. Sync now and Load history on the ActBlue data page still work." />
          <${Stack} row gap=${2} wrap>
            <${Button} icon="shield-check" loading=${busy === 'test'} onClick=${test}>Test the connection<//>
            <${Button} variant="ghost" href="/fundraising/data">Open ActBlue data<//>
            <${Button} variant="danger" loading=${busy === 'off'} onClick=${disconnect}>Disconnect<//>
          <//>
        </div>`
      : html`<div class="ab-stack">
          <${Stepper} steps=${['Open ActBlue', 'Make a credential', 'Paste both parts']} current=${id && secret ? 2 : id ? 1 : 0} />
          <ol class="ab-steps">
            <li>Sign in to your campaign's ActBlue dashboard.</li>
            <li>Under <strong>Admin</strong>, open <strong>API Credentials</strong> and make a new credential. ActBlue shows a client id and a client secret.</li>
            <li>Copy both here. The secret is kept locked away and never shown again, not even to you.</li>
          </ol>
          <${Field} label="Client id" hint="Looks like 4b8f6c1e-2a37-4f0e-9d55-7c1a0e9b2d41">
            <${Input} value=${id} onInput=${setId} placeholder="Paste the client id" autocomplete="off" spellcheck=${false} />
          <//>
          <${Field} label="Client secret" error=${err}>
            <${Input} type="password" value=${secret} onInput=${setSecret} placeholder="Paste the client secret" autocomplete="new-password" onEnter=${() => id && secret && connect()} />
          <//>
          <div><${Button} variant="primary" icon="link" loading=${busy === 'connect'} disabled=${!id.trim() || !secret.trim()} onClick=${connect}>Connect<//></div>
          <p class="ab-muted">We check the credential with ActBlue before saving it. These credentials only read reports; they cannot sign in to ActBlue or move money.</p>
        </div>`}
    <//>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function WebhookCard({ c, reload }) {
  const w = c.webhook;
  const [made, setMade] = useState(null); // { username, password } shown once
  const [busy, setBusy] = useState('');
  useEffect(() => { if (!w.configured) setMade(null); }, [w.configured]);

  const make = async () => {
    if (w.configured) {
      const ok = await confirm({ title: 'Make a new password?', body: 'The old one stops working at once. You will need to paste the new one into ActBlue for all three webhooks.', confirmLabel: 'Make a new one' });
      if (!ok) return;
    }
    setBusy('make');
    try { const r = await api.post('/api/actblue/connection/webhook'); setMade(r); reload(); } catch { /* toast */ }
    setBusy('');
  };
  const off = async () => {
    const ok = await confirm({ title: 'Turn off webhooks?', body: 'Anything ActBlue sends after this is refused. The sync still brings gifts in every 15 minutes.', confirmLabel: 'Turn off', danger: true });
    if (!ok) return;
    setBusy('off');
    try { await api.del('/api/actblue/connection/webhook'); setMade(null); toast('Webhooks are off'); reload(); } catch { /* toast */ }
    setBusy('');
  };

  const addr = w.addresses || {};
  return html`<${Section} title="2. Webhooks" subtitle="ActBlue sends each gift, refund and cancelled monthly gift to us as it happens.">
    <${Card} icon="zap" title="Instant notifications"
      action=${html`<${Badge} tone=${w.configured ? 'good' : 'slate'} dot>${w.configured ? 'On' : 'Off'}<//>`}>
      <div class="ab-stack">
        ${!w.https_ok && html`<${Banner} tone="warn" icon="circle-alert" title="ActBlue needs an address that starts with https://">
          This copy of Campaign HQ is not on a public https address yet, so ActBlue cannot reach it. Whoever set up the app can
          give it one; until then, use the sync above.<//>`}
        ${made && html`<${Callout} tone="good" icon="shield-check" title="Copy the password now">
          It is shown only this once. If it gets lost, make a new one here.
          <div class="ab-secret">
            <code class="ab-code">${made.password}</code>
            <${CopyButton} text=${made.password} label="Copy password" />
          </div>
        <//>`}
        ${w.configured || made ? html`
          <${KeyValue} cols=${1} items=${[
            { label: 'Username', value: html`<span class="ab-copyrow"><code class="ab-code">${(made && made.username) || w.username}</code><${CopyButton} text=${(made && made.username) || w.username} /></span>` },
            { label: 'Password', value: made ? 'Shown above' : html`<span class="ab-muted">Hidden. It was shown once when it was made.</span>` },
            { label: 'Last delivery', value: html`<${Ago} at=${w.last_received_at} empty="None yet" />` },
          ]} />
          <h3 class="ab-h3">Paste these into ActBlue</h3>
          <ol class="ab-steps">
            <li>In your ActBlue dashboard, open the <strong>Integrations</strong> tab and request a new webhook.</li>
            <li>Pick the kind from ActBlue's list, then paste its address below with the username and password. Do this three times, once for each kind.</li>
            <li>Leave the backfill date empty: the sync above loads your history better. ActBlue may take a few days to switch new webhooks on.</li>
          </ol>
          <div class="ab-hooks">
            <${HookRow} kind="ActBlue Default" what="New gifts" url=${addr.contributions || w.url} />
            <${HookRow} kind="ActBlue Default Refunds" what="Refunds" url=${addr.refunds || w.url} />
            <${HookRow} kind="ActBlue Default Cancellations" what="Cancelled monthly gifts" url=${addr.cancellations || w.url} />
          </div>
          <${Stack} row gap=${2} wrap>
            <${Button} icon="lock" loading=${busy === 'make'} onClick=${make}>Make a new password<//>
            <${Button} variant="danger" loading=${busy === 'off'} onClick=${off}>Turn off webhooks<//>
          <//>`
        : html`
          <p>We make a username and a long password that only ActBlue will know. You paste them into ActBlue with our address.
            Anything sent without them is refused.</p>
          <${KeyValue} cols=${1} items=${[{ label: 'Our address', value: html`<${AddressRow} url=${w.url} />` }]} />
          <div><${Button} variant="primary" icon="zap" loading=${busy === 'make'} onClick=${make}>Make a username and password<//></div>`}
      </div>
    <//>
  <//>`;
}

function HookRow({ kind, what, url }) {
  return html`<div class="ab-hook">
    <div class="ab-hook__kind"><strong>${kind}</strong><span class="ab-muted">${what}</span></div>
    <${AddressRow} url=${url} />
  </div>`;
}

function AddressRow({ url }) {
  return html`<span class="ab-copyrow"><code class="ab-code ab-code--wrap">${url}</code><${CopyButton} text=${url} /></span>`;
}

// ---------------------------------------------------------------------------------------------------------------

function AlertCard({ c, reload }) {
  const [cents, setCents] = useState(c.big_gift_cents);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setCents(c.big_gift_cents); }, [c.big_gift_cents]);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch('/api/actblue/settings', { big_gift_cents: Math.max(0, cents || 0) });
      toast(cents > 0 ? `The bell rings for gifts of ${money(cents)} or more` : 'Big-gift alerts are off', { tone: 'good' });
      reload();
    } catch { /* toast */ }
    setBusy(false);
  };
  return html`<${Section} title="3. Big gifts" subtitle="Ring the bell for the team when a big gift comes in.">
    <${Card} icon="bell" title="Big-gift alert">
      <div class="ab-stack">
        <${Field} label="Ring the bell for gifts of at least" hint="Set it to 0 to turn the alert off. Viewers never get these.">
          <${MoneyInput} cents=${cents} onChange=${setCents} class="ab-money" />
        <//>
        <div><${Button} variant="primary" loading=${busy} disabled=${cents === c.big_gift_cents} onClick=${save}>Save<//></div>
      </div>
    <//>
  <//>`;
}
