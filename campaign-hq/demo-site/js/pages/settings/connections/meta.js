// Settings, Connections, Instagram and Facebook (/settings/connections/meta): the Meta app's details (the app secret
// is saved as a secret and never shown again), the webhook address and verify token to paste into Meta, connecting a
// Facebook Page with its Instagram account (or Instagram Login), a Test button per account, starter questions and the
// conversation menu, then "Getting approved by Meta" and "Data requests" (meta-review.js). Owners and admins only
// (manage_connections). Data comes from /api/channels/meta/setup.
//
// The default export is the whole page. The Settings page that lists connections can also render it inside its own
// page with `embedded` (no Page wrapper).

import { html, useState, useEffect } from '../../../lib/html.js';
import { appLoc, demoNote } from '../../../lib/demo.js';
import {
  Page, Stack, Card, Button, Badge, Callout, Banner, Skeleton, Field, Input, CopyButton, EmptyState, Sheet, Icon, toast, confirm,
} from '../../../ui/index.js';
import { api, useApi } from '../../../lib/api.js';
import { useSession } from '../../../lib/store.js';
import { useCss } from '../../../lib/css.js';
import { Link } from '../../../lib/router.js';
import { relTime, dateTime, date } from '../../../lib/format.js';
import { GettingApproved, DataRequests } from './meta-review.js';

const KIND = { instagram: 'Instagram', messenger: 'Messenger', simulator: 'Simulator' };
const STATUS = {
  connected: { tone: 'good', label: 'Connected' },
  needs_attention: { tone: 'warn', label: 'Needs attention' },
  disconnected: { tone: 'bad', label: 'Disconnected' },
};

function Ago({ at, empty = 'Never' }) {
  if (!at) return html`<span class="chn-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

/** What Meta's sign-in sent back in the address (?meta_error= or ?connected=N). */
function useReturnNotice() {
  const [note, setNote] = useState(null);
  useEffect(() => {
    const q = new URLSearchParams(appLoc().search);
    const err = q.get('meta_error');
    const n = Number(q.get('connected') || 0);
    const ok = q.has('connected') ? (n > 0 ? `Connected ${n === 1 ? 'one account' : `${n} accounts`}. Press Test on each to check it.` : 'Signed in, but Meta gave us no Pages or Instagram accounts. Make sure you ticked them during sign-in.') : null;
    if (err || ok) {
      setNote(err ? { tone: 'bad', text: err } : { tone: 'good', text: ok });
      const clean = appLoc().pathname;
      history.replaceState(history.state, '', clean);
    }
  }, []);
  return [note, () => setNote(null)];
}

export function MetaConnection({ embedded }) {
  useCss('/css/pages/channels.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const setup = useApi(allowed ? '/api/channels/meta/setup' : null, { live: ['settings.changed'], skip: !allowed });
  const [note, clearNote] = useReturnNotice();
  const s = setup.data;

  const body = !allowed
    ? html`<${EmptyState} icon="lock" title="Only an owner or admin can change this">Ask one of them to connect Instagram and Facebook. You can still try everything in the <${Link} href="/simulator" class="chn-link">phone simulator<//>.<//>`
    : setup.error && !s ? html`<${EmptyState} icon="cloud-off" title="We could not load this" action=${html`<${Button} onClick=${setup.reload}>Try again<//>`}>${setup.error.message}<//>`
    : !s ? html`<div class="chn-page" aria-busy="true"><${Skeleton} h=${150} /><${Skeleton} h=${240} /><${Skeleton} h=${200} /></div>`
    : html`<div class="chn-page">
        ${note && html`<${Banner} tone=${note.tone} icon=${note.tone === 'good' ? 'circle-check' : 'alert-triangle'} onClose=${clearNote}>${note.text}<//>`}
        <${Intro} s=${s} />
        <${AppCard} s=${s} reload=${setup.reload} />
        <${WebhookCard} s=${s} reload=${setup.reload} />
        <${AccountsCard} s=${s} reload=${setup.reload} />
        <${GettingApproved} />
        <${DataRequests} />
        <${SimulatorCard} />
      </div>`;
  if (embedded) return body;
  return html`<${Page} title="Instagram and Facebook" subtitle="Answer comments and messages on Instagram and Messenger from Campaign HQ."
    back=${{ label: 'Connections', href: '/settings/connections' }}>${body}<//>`;
}

export default function MetaConnectionPage({ route, embedded }) {
  return html`<${MetaConnection} route=${route} embedded=${embedded} />`;
}

function Intro({ s }) {
  const live = s.channels.filter((c) => c.status === 'connected').length;
  const appOk = !!s.app_id && s.has_app_secret;
  const hookOk = !!s.verified_at;
  const title = live > 0 ? `${live === 1 ? 'One account is' : `${live} accounts are`} connected`
    : appOk ? 'Almost there: connect an account' : 'Connect Instagram and Facebook';
  return html`<${Card} tone="peach" icon="instagram" title=${title}>
    <p class="chn-lead">${live > 0
      ? 'Comments and messages arrive within seconds. Every message we send follows Meta\'s rules: no messages after 24 hours unless a teammate writes it, nothing after someone says STOP, and one private reply per comment.'
      : 'Three steps, all inside your own Meta developer account: make an app, point its webhook here, then sign in with the Facebook Page (and the Instagram account linked to it) you want to answer from.'}</p>
    <${Stack} row gap=${2} wrap>
      <${Badge} tone=${appOk ? 'good' : 'warn'} dot>${appOk ? 'App details saved' : 'App details missing'}<//>
      <${Badge} tone=${hookOk ? 'good' : 'warn'} dot>${hookOk ? 'Webhook checked by Meta' : 'Webhook not checked yet'}<//>
      <${Badge} tone=${live ? 'good' : 'warn'} dot>${live ? `${live} connected` : 'No accounts yet'}<//>
    <//>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function AppCard({ s, reload }) {
  const [appId, setAppId] = useState(s.app_id || '');
  const [secret, setSecret] = useState('');
  const [igId, setIgId] = useState(s.instagram_app_id || '');
  const [igSecret, setIgSecret] = useState('');
  const [more, setMore] = useState(!!s.instagram_app_id);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { setAppId(s.app_id || ''); setIgId(s.instagram_app_id || ''); }, [s.app_id, s.instagram_app_id]);

  const save = async () => {
    setBusy(true); setErr('');
    try {
      await api.post('/api/channels/meta/setup', { app_id: appId, app_secret: secret, instagram_app_id: igId, instagram_app_secret: igSecret }, { quiet: true });
      setSecret(''); setIgSecret('');
      toast('Saved the Meta app details', { tone: 'good' });
      reload();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const clear = async () => {
    if (!(await confirm({ title: 'Remove the Meta app details?', body: 'Connected accounts keep working until their sign-in runs out, but new sign-ins and the webhook stop working until you add them again.', confirmLabel: 'Remove', tone: 'bad' }))) return;
    await api.post('/api/channels/meta/setup', { clear: true });
    reload();
  };

  return html`<${Card} title="1. Your Meta app" subtitle="From developers.facebook.com, under My apps." icon="key-round" iconTone="lavender">
    <div class="chn-stack">
      <p class="chn-small">Make an app of the Business type, add the Messenger and Instagram products, then open App settings, Basic. Copy the App ID and the App secret here. The secret is kept locked away and never shown again.</p>
      <div class="chn-two">
        <${Field} label="Meta app ID"><${Input} value=${appId} onInput=${setAppId} inputMode="numeric" placeholder="Numbers only" /><//>
        <${Field} label="Meta app secret" hint=${s.has_app_secret ? 'Saved. Type a new one only to replace it.' : 'Press Show next to App secret in Meta and copy all of it.'}>
          <${Input} type="password" value=${secret} onInput=${setSecret} placeholder=${s.has_app_secret ? 'Saved' : 'Paste the app secret'} autocomplete="off" />
        <//>
      </div>
      ${more ? html`<div class="chn-two">
          <${Field} label="Instagram app ID" optional hint="Only for Instagram Login, from Instagram, API setup with Instagram login."><${Input} value=${igId} onInput=${setIgId} inputMode="numeric" /><//>
          <${Field} label="Instagram app secret" optional hint=${s.has_instagram_secret ? 'Saved.' : ''}>
            <${Input} type="password" value=${igSecret} onInput=${setIgSecret} placeholder=${s.has_instagram_secret ? 'Saved' : ''} autocomplete="off" />
          <//>
        </div>`
        : html`<button type="button" class="chn-textbtn" onClick=${() => setMore(true)}>Using Instagram Login instead of a Facebook Page? Add its app ID</button>`}
      ${err && html`<p class="chn-err" role="alert">${err}</p>`}
      <${Stack} row gap=${2} wrap>
        <${Button} variant="primary" onClick=${save} loading=${busy}>Save<//>
        <${Button} variant="ghost" href="https://developers.facebook.com/apps" icon="external-link">Open Meta for developers<//>
        ${(s.app_id || s.has_app_secret) && html`<${Button} variant="ghost" tone="bad" onClick=${clear}>Remove<//>`}
      <//>
    </div>
  <//>`;
}

function CopyRow({ label, value, hint }) {
  return html`<div class="chn-copy">
    <div class="chn-copy__text">
      <span class="chn-copy__label">${label}</span>
      <code class="chn-code">${value}</code>
      ${hint && html`<span class="chn-small">${hint}</span>`}
    </div>
    <${CopyButton} text=${value} />
  </div>`;
}

function WebhookCard({ s, reload }) {
  const [busy, setBusy] = useState(false);
  const rotate = async () => {
    if (!(await confirm({ title: 'Make a new verify token?', body: 'Meta keeps working with the old one until you paste the new token into the webhook settings and press Verify and save there.', confirmLabel: 'Make a new one' }))) return;
    setBusy(true);
    try { await api.post('/api/channels/meta/verify-token'); reload(); } finally { setBusy(false); }
  };
  const noAddress = !s.public_url;
  return html`<${Card} title="2. Point Meta's webhook here" subtitle="So comments and messages reach Campaign HQ within seconds." icon="webhook" iconTone="sky">
    <div class="chn-stack">
      ${noAddress ? html`<${Callout} tone="warn" icon="globe" title="Campaign HQ has no public web address yet">
          Meta can only send comments and messages to an https address it can reach on the internet, and its review needs one too. Until Campaign HQ is hosted with its own address (the founders' guide in the deploy folder shows how), nothing from Instagram or Facebook can arrive, so the addresses to paste into Meta are hidden for now. You can still try every automation in the <${Link} href="/simulator" class="chn-link">phone simulator<//>, which works the same way.
        <//>`
        : !s.https ? html`<${Callout} tone="warn" icon="lock-open" title="The address is not https">Meta only accepts https addresses. Ask whoever set up Campaign HQ to put it behind https.<//>`
        : null}
      ${s.webhook_url && !noAddress && html`<${CopyRow} label="Webhook address (Meta calls it Callback URL)" value=${s.webhook_url} hint="In your app: Messenger (and Instagram), Webhooks, Callback URL." />`}
      ${!noAddress && html`<div class="chn-copy">
        <div class="chn-copy__text">
          <span class="chn-copy__label">Check word (Meta calls it Verify token)</span>
          <code class="chn-code">${s.verify_token}</code>
          <span class="chn-small">Paste it next to the callback URL, then press Verify and save in Meta.</span>
        </div>
        <${Stack} row gap=${2}>
          <${CopyButton} text=${s.verify_token} />
          <${Button} size="sm" variant="ghost" onClick=${rotate} loading=${busy}>New token<//>
        <//>
      </div>`}
      ${!noAddress && html`<${CopyRow} label="Sign-in return address (Meta calls it Valid OAuth redirect URI)" value=${s.redirect_url} hint="Facebook Login for Business, Settings. Also under Instagram, Business login settings if you use Instagram Login." />`}
      ${s.deletion_url && !noAddress && html`<${CopyRow} label="Data deletion address (Data deletion request URL)" value=${s.deletion_url} hint="App settings, Basic. Meta asks for it before the app can go live." />`}
      ${s.deauthorize_url && !noAddress && html`<${CopyRow} label="Disconnect address (Deauthorize callback URL)" value=${s.deauthorize_url} hint="Facebook Login for Business, Settings." />`}
      <div class="chn-kv">
        <div><span class="chn-copy__label">Checked by Meta</span><${Ago} at=${s.verified_at} empty="Not yet" /></div>
        <div><span class="chn-copy__label">Last message from Meta</span><${Ago} at=${s.last_webhook_at} empty="Nothing yet" /></div>
      </div>
      ${s.recent_webhooks.length > 0 && html`<p class="chn-small">The latest deliveries from Meta, newest first. Each line is one comment, message or change Meta sent: Used means it reached the inbox or an automation, Nothing to do means there was nothing for Campaign HQ in it.</p>
      <ul class="chn-hooks" aria-label="Recent deliveries from Meta">
        ${s.recent_webhooks.map((w, i) => html`<li key=${i} class="chn-hooks__row">
          <${Badge} tone=${w.status === 'failed' ? 'bad' : w.status === 'done' ? 'good' : 'neutral'}>${w.status === 'done' ? 'Used' : w.status === 'ignored' ? 'Nothing to do' : w.status === 'failed' ? 'Problem' : 'Waiting'}<//>
          <span>${w.source === 'instagram' ? 'Instagram' : w.source === 'messenger' ? 'Messenger' : 'Meta'}</span>
          <${Ago} at=${w.received_at} />
          ${w.error && html`<span class="chn-err chn-hooks__err">${w.error}</span>`}
        </li>`)}
      </ul>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function AccountsCard({ s, reload }) {
  const start = () => { demoNote('Demo: connecting Instagram and Facebook works in the real app, not in this demo'); };
  return html`<${Card} title="3. Connect your accounts" subtitle="Sign in to Meta as someone who manages the Page." icon="link" iconTone="mint">
    <div class="chn-stack">
      ${!s.can_connect_facebook && html`<p class="chn-small">Save the app ID and secret in step 1 first.</p>`}
      <${Stack} row gap=${2} wrap>
        <${Button} variant="primary" icon="facebook" disabled=${!s.can_connect_facebook} onClick=${() => start('facebook')}>Connect a Facebook Page and its Instagram<//>
        <${Button} icon="instagram" disabled=${!s.can_connect_instagram} onClick=${() => start('instagram')}>Use Instagram Login<//>
      <//>
      ${s.channels.length === 0
        ? html`<${EmptyState} icon="instagram" title="No accounts connected yet">After you sign in, each Page and Instagram account shows here with a Test button.<//>`
        : html`<ul class="chn-accounts">${s.channels.map((c) => html`<${Account} key=${c.id} c=${c} reload=${reload} />`)}</ul>`}
    </div>
  <//>`;
}

function Account({ c, reload }) {
  const [busy, setBusy] = useState('');
  const [checks, setChecks] = useState(null);
  const [edit, setEdit] = useState(null);
  const st = STATUS[c.status] || STATUS.connected;
  const run = async (what, fn) => { setBusy(what); try { await fn(); } catch (e) { /* the toast says why */ } setBusy(''); };
  const test = () => run('test', async () => { const r = await api.post(`/api/channels/${c.id}/test`); setChecks(r.checks); reload(); });
  const sub = () => run('sub', async () => { await api.post(`/api/channels/${c.id}/subscribe`); toast('Meta will send this account\'s messages here', { tone: 'good' }); reload(); });
  const off = async () => {
    if (!(await confirm({ title: `Disconnect ${c.name}?`, body: 'People and conversations stay in Campaign HQ. Nothing can be sent or received for this account until it is connected again.', confirmLabel: 'Disconnect', tone: 'bad' }))) return;
    run('off', async () => { await api.del(`/api/channels/${c.id}`); reload(); });
  };
  return html`<li class="chn-account">
    <div class="chn-account__head">
      <span class=${`chn-account__icon chn-account__icon--${c.kind}`} aria-hidden="true"><${Icon} name=${c.kind === 'instagram' ? 'instagram' : 'facebook'} size=${20} /></span>
      <div class="chn-account__who">
        <strong>${c.name}</strong>
        <span class="chn-small">${KIND[c.kind] || c.kind}${c.username ? `, @${c.username}` : ''}${c.api === 'instagram' ? ', through Instagram Login' : ''}</span>
      </div>
      <${Badge} tone=${st.tone} dot>${st.label}<//>
    </div>
    ${c.last_error && html`<p class="chn-err">${c.last_error}</p>`}
    <p class="chn-small">Connected <${Ago} at=${c.connected_at} />${c.token_expires_at ? html`. The sign-in renews itself before ${date(c.token_expires_at)}.` : ''}</p>
    ${checks && html`<ul class="chn-checks" aria-label="Test results">
      ${checks.map((k, i) => html`<li key=${i} class=${k.ok ? 'is-ok' : 'is-bad'}>
        <${Icon} name=${k.ok ? 'circle-check' : 'alert-circle'} size=${18} />
        <div><strong>${k.label}</strong><span>${k.detail}</span></div>
      </li>`)}
    </ul>`}
    <${Stack} row gap=${2} wrap>
      <${Button} size="sm" onClick=${test} loading=${busy === 'test'}>Test<//>
      <${Button} size="sm" variant="ghost" onClick=${sub} loading=${busy === 'sub'} disabled=${c.status === 'disconnected'}>Fix the subscription<//>
      <${Button} size="sm" variant="ghost" onClick=${() => setEdit('ice')} disabled=${c.status === 'disconnected'}>Starter questions (${(c.ice_breakers || []).length})<//>
      <${Button} size="sm" variant="ghost" onClick=${() => setEdit('menu')} disabled=${c.status === 'disconnected'}>Menu (${(c.menu || []).length})<//>
      ${c.status !== 'disconnected' && html`<${Button} size="sm" variant="ghost" tone="bad" onClick=${off} loading=${busy === 'off'}>Disconnect<//>`}
    <//>
    <${ProfileSheet} open=${!!edit} which=${edit} c=${c} onClose=${() => setEdit(null)} reload=${reload} />
  </li>`;
}

function ProfileSheet({ open, which, c, onClose, reload }) {
  const ice = which === 'ice';
  const max = ice ? 4 : 20;
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!open) return;
    setErr('');
    setRows((ice ? c.ice_breakers : c.menu || []).map((r) => ({ ...r })));
  }, [open, which]);
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const items = rows.filter((r) => (ice ? r.question : r.title)?.trim());
      await api.post(`/api/channels/${c.id}/${ice ? 'ice-breakers' : 'menu'}`, { items }, { quiet: true });
      toast(ice ? 'Starter questions saved to Meta' : 'Menu saved to Meta', { tone: 'good' });
      reload(); onClose();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title=${ice ? 'Starter questions' : 'Conversation menu'}
    subtitle=${ice ? 'Up to 4 questions people can tap before they write anything.' : 'Links and buttons people can open any time in the conversation.'}
    footer=${html`<${Stack} row gap=${2} justify="end"><${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" onClick=${save} loading=${busy}>Save to Meta<//><//>`}>
    <div class="chn-stack">
      ${rows.length === 0 && html`<p class="chn-small">${ice ? 'No starter questions yet.' : 'No menu yet.'}</p>`}
      ${rows.map((r, i) => html`<div key=${i} class="chn-rowedit">
        ${ice
          ? html`<${Field} label=${`Question ${i + 1}`}><${Input} value=${r.question || ''} onInput=${(v) => set(i, 'question', v)} maxLength=${80} placeholder="When is the next town hall?" /><//>`
          : html`<${Field} label=${`Item ${i + 1}`}><${Input} value=${r.title || ''} onInput=${(v) => set(i, 'title', v)} maxLength=${30} placeholder="Our website" /><//>
             <${Field} label="Link" optional hint="Leave empty to make it a button an automation answers."><${Input} value=${r.url || ''} onInput=${(v) => set(i, 'url', v)} placeholder="https://" /><//>`}
        <button type="button" class="chn-textbtn" onClick=${() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
      </div>`)}
      ${rows.length < max && html`<${Button} size="sm" icon="plus" onClick=${() => setRows([...rows, ice ? { question: '' } : { title: '', url: '' }])}>${ice ? 'Add a question' : 'Add an item'}<//>`}
      ${err && html`<p class="chn-err" role="alert">${err}</p>`}
    </div>
  <//>`;
}

function SimulatorCard() {
  return html`<${Card} tone="lavender" icon="smartphone" title="Try it without Meta">
    <p class="chn-lead">The phone simulator is a pretend Instagram account. Comment on a sample post or message it as a made-up supporter and watch exactly what your automations do. Nothing reaches Instagram or Facebook.</p>
    <${Button} href="/simulator" icon="smartphone">Open the phone simulator<//>
  <//>`;
}
