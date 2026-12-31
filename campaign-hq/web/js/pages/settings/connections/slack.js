// Settings, Connections, Slack (/settings/connections/slack): connect the campaign's Slack in three steps, pick which
// channels show in Team chat and who sees them, and choose what Campaign HQ posts there. Owners and admins only.
// The keys are typed once and never sent back; only their last four characters are shown.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Card, Button, Badge, Callout, Skeleton, Field, Input, Select, Toggle, TimeInput, EmptyState, toast, confirm,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { Link } from '/js/lib/router.js';

const BACK = { label: 'Connections', href: '/settings/connections' };

/** Runs a change, says how it went, and reads the page again. */
async function run(what, done, reload) {
  try {
    const r = await what();
    if (done) toast(typeof done === 'function' ? done(r) : done, { tone: r && r.ok === false ? 'bad' : 'good' });
    return true;
  } catch (e) { toast(e.message, { tone: 'bad' }); return false; } finally { reload(); }
}

function Connect({ s, reload }) {
  const [bot, setBot] = useState('');
  const [app, setApp] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(!s.connected);
  useEffect(() => { setOpen(!s.connected); }, [s.connected]);

  const submit = async (e) => {
    if (e) e.preventDefault();
    setBusy(true); setErr('');
    try {
      const r = await api.post('/api/slack/connect', { bot_token: bot, app_token: app }, { quiet: true });
      setBot(''); setApp(''); setOpen(false);
      toast(`Connected to ${r.team}.`, { tone: 'good' });
      reload();
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const test = () => run(() => api.post('/api/slack/test', {}, { quiet: true }), (r) => r.message, reload);
  const disconnect = async () => {
    const ok = await confirm({ title: 'Disconnect Slack?', body: 'Campaign HQ forgets the two keys and hides the Slack channels. Nothing changes in Slack. You can connect again any time.', confirmLabel: 'Disconnect', danger: true });
    if (ok) await run(() => api.post('/api/slack/disconnect', {}, { quiet: true }), 'Slack is disconnected.', reload);
  };

  return html`<${Card} title=${s.connected ? `Connected to ${s.team}` : 'Connect your Slack'} icon="hash"
      action=${s.connected && html`<${Badge} tone=${s.problem ? 'warn' : s.live ? 'good' : 'neutral'} dot>${s.problem ? 'Needs a look' : s.live ? 'Live' : 'Checking every half minute'}<//>`}>
    ${s.sample && html`<${Callout} tone="info" title="You are looking at the sample campaign">
      The two Slack channels in Team chat are made up, and nothing is sent anywhere. To connect your own Slack, first turn the sample data off in <${Link} href="/settings/data">Settings, Data<//>.<//>`}
    ${s.problem && html`<${Callout} tone="warn" title="What went wrong">${s.problem}<//>`}
    ${s.connected && html`<div class="slack-keys">
      <p>Bot token: ${s.bot_mask}</p><p>App token: ${s.app_mask}</p>
    </div>
    <div class="slack-actions">
      <${Button} icon="refresh-cw" onClick=${test}>Test<//>
      <${Button} variant="ghost" onClick=${() => setOpen(!open)} aria-expanded=${open}>Change the keys<//>
      <${Button} variant="ghost" onClick=${disconnect}>Disconnect<//>
    </div>`}
    ${open && !s.sample && html`<ol class="slack-steps">
      <li><h3>Make the Slack app</h3>
        <p>This opens Slack with everything already filled in. Pick your workspace, then press Next and Create.</p>
        <${Button} variant="primary" icon="external-link" href=${s.manifest_url}>Make the Slack app<//></li>
      <li><h3>Install it and copy the Bot token</h3>
        <p>On the app's page choose <b>Install App</b> on the left, press <b>Install to Workspace</b> and Allow. Copy the <b>Bot User OAuth Token</b>. It starts with xoxb-.</p></li>
      <li><h3>Make the app token</h3>
        <p>Choose <b>Basic Information</b> on the left, scroll to <b>App-Level Tokens</b> and press <b>Generate Token and Scopes</b>. Give it any name, press <b>Add Scope</b>, pick <b>connections:write</b>, then Generate. Copy it. It starts with xapp-.</p></li>
      <li><h3>Paste both here</h3>
        <form class="slack-form" onSubmit=${submit}>
          <${Field} label="Bot token" hint=${s.connected ? 'Leave empty to keep the saved one.' : 'Starts with xoxb-'}>
            <${Input} type="password" value=${bot} onInput=${setBot} autocomplete="off" spellcheck=${false} name="slack-bot" /><//>
          <${Field} label="App token" hint=${s.connected ? 'Leave empty to keep the saved one.' : 'Starts with xapp-'}>
            <${Input} type="password" value=${app} onInput=${setApp} autocomplete="off" spellcheck=${false} name="slack-app" onEnter=${submit} /><//>
          ${err && html`<${Callout} tone="bad" title="That did not work">${err}<//>`}
          <${Button} type="submit" variant="primary" loading=${busy}>Connect<//>
        </form></li>
    </ol>`}
  <//>`;
}

const WHO = [{ value: 'off', label: 'Not shown' }, { value: 'team', label: 'Everyone on team chat' }, { value: 'leads', label: 'Owners, admins and staff only' }];

function Channels({ s, reload }) {
  const real = s.connected && !s.sample;
  const all = useApi(real ? '/api/slack/channels' : null, { quiet: true, skip: !real });
  const [busy, setBusy] = useState('');
  if (!s.connected && !s.sample) return null;
  const picked = new Map((s.channels || []).map((c) => [c.id, c]));
  const found = (all.data && all.data.items) || [];
  const rows = s.sample ? s.channels : [...found, ...(s.channels || []).filter((c) => all.data && !found.some((f) => f.id === c.id))];
  const set = async (c, value) => {
    if (value === 'off') {
      const ok = await confirm({ title: `Stop showing #${c.name}?`, body: 'It leaves Team chat and the copy kept in Campaign HQ is removed. Nothing changes in Slack.', confirmLabel: 'Stop showing', danger: true });
      if (!ok) { reload(); return; }
    }
    setBusy(c.id);
    const at = `/api/slack/channels/${encodeURIComponent(c.id)}`;
    await run(() => (value === 'off' ? api.del(at, null, { quiet: true }) : api.put(at, { audience: value }, { quiet: true })),
      value === 'off' ? `#${c.name} is no longer shown.` : `#${c.name} is in Team chat.`, reload);
    setBusy('');
  };
  return html`<${Card} title="Channels in Team chat" subtitle="Pick the Slack channels your team should see here, and who sees each one.">
    ${all.error && html`<${Callout} tone="warn" title="The list could not be read">${all.error.message}<//>`}
    ${real && !all.data && !all.error && html`<${Skeleton} h=${120} />`}
    ${rows && rows.length > 0 && html`<ul class="slack-channels" role="list">${rows.map((c) => {
      const now = picked.get(c.id);
      return html`<li key=${c.id}>
        <span class="slack-channels__name"><b># ${c.name}</b><span>${s.sample ? 'Sample channel' : c.private ? 'Private' : 'Public'}${now && now.error ? `. ${now.error}` : ''}</span></span>
        <${Select} aria-label=${`Who sees ${c.name}`} disabled=${busy === c.id} value=${now ? now.audience : 'off'} options=${s.sample ? WHO.slice(1) : WHO} onChange=${(v) => set(c, v)} />
      </li>`;
    })}</ul>`}
    ${real && all.data && !rows.length && html`<p class="slack-note">No channels yet.</p>`}
    ${real && html`<p class="slack-note">Public channels are joined for you. A private channel appears in this list only after someone in it types <b>/invite @Campaign HQ</b> there.</p>
      <${Button} size="sm" variant="ghost" icon="refresh-cw" onClick=${all.reload}>Read the list again<//>`}
  <//>`;
}

function Posts({ s, reload }) {
  const [v, setV] = useState(null);
  useEffect(() => setV({ channel: s.post_channel || '', posts: s.posts, alerts: s.alerts }), [JSON.stringify([s.post_channel, s.posts, s.alerts])]);
  if (!s.connected || s.sample || !v) return null;
  const save = (next) => { setV(next); return run(() => api.put('/api/slack/posts', next, { quiet: true }), 'Saved.', reload); };
  const toggle = (group, key, label, hint) => html`<${Toggle} label=${label} hint=${hint} disabled=${!v.channel} checked=${!!v[group][key]}
    onChange=${(on) => save({ ...v, [group]: { ...v[group], [key]: on } })} />`;
  const choices = [{ value: '', label: 'Choose a channel' }, ...(s.channels || []).map((c) => ({ value: c.id, label: `# ${c.name}` }))];
  return html`<${Card} title="What Campaign HQ posts" subtitle="Everything starts switched off. Posts never carry a donor's name or contact details.">
    <${Field} label="Post in this channel" hint=${s.channels.length ? 'Everyone in that Slack channel sees these posts.' : 'First show a channel above.'}>
      <${Select} value=${v.channel} options=${choices} onChange=${(c) => save({ ...v, channel: c })} /><//>
    ${toggle('posts', 'morning', 'Morning summary', "Today's schedule. Private events show only as Busy.")}
    ${v.posts.morning && html`<${Field} label="Send the summary at"><${TimeInput} value=${v.posts.morning_time}
      onChange=${(t) => { if (t) save({ ...v, posts: { ...v.posts, morning_time: t } }); }} /><//>`}
    ${toggle('posts', 'call_blocks', 'A call time block is done or missed', 'The number of calls only.')}
    ${toggle('alerts', 'big_gifts', 'A big gift comes in', "The amount only, never the donor's name.")}
    ${toggle('alerts', 'approvals', 'Something waits in Approvals', 'That something is waiting, not what it says.')}
    ${toggle('posts', 'tasks', 'A task is given to someone', 'Who got it, not what it says.')}
    ${toggle('alerts', 'problems', 'A connection needs attention', 'From the daily check.')}
  <//>`;
}

/** Only for those who want alerts and no app: the older web address way. */
function Webhook({ s, reload }) {
  const [url, setUrl] = useState('');
  const [open, setOpen] = useState(false);
  const save = async () => { if (await run(() => api.put('/api/connections/slack', { values: { webhook_url: url } }, { quiet: true }), 'Saved.', reload)) setUrl(''); };
  const test = async () => {
    const ok = await confirm({ title: 'Post a test message in Slack?', body: 'Campaign HQ will post "Campaign HQ is connected" in the channel this webhook belongs to. Everyone in that channel will see it.', confirmLabel: 'Post it' });
    if (ok) await run(() => api.post('/api/connections/slack/test', { confirm: true }, { quiet: true }), (r) => r.message, reload);
  };
  const off = async () => {
    const ok = await confirm({ title: 'Remove the alerts address?', body: 'Campaign HQ forgets it. Nothing changes in Slack.', confirmLabel: 'Remove', danger: true });
    if (ok) await run(() => api.del('/api/connections/slack', null, { quiet: true }), 'Removed.', reload);
  };
  return html`<details class="slack-old" open=${open} onToggle=${(e) => setOpen(e.currentTarget.open)}>
    <summary>Only want alerts, without the app?</summary>
    <p class="slack-note">Paste an "incoming webhook" address from Slack. Campaign HQ can then post alerts in that one channel, and nothing else. Switch the alerts on under Settings, Connections.</p>
    ${s.webhook && html`<p class="slack-note">Saved address: ${s.webhook}</p>`}
    <${Field} label="Webhook address" hint="Starts with https://hooks.slack.com/services/">
      <${Input} type="password" value=${url} onInput=${setUrl} autocomplete="off" spellcheck=${false} onEnter=${save} /><//>
    <div class="slack-actions">
      <${Button} disabled=${!url.trim()} onClick=${save}>Save address<//>
      ${s.webhook && html`<${Button} variant="secondary" onClick=${test}>Send a test post<//><${Button} variant="ghost" onClick=${off}>Remove address<//>`}
    </div>
  </details>`;
}

export default function SlackConnectionPage({ embedded }) {
  useCss('/css/pages/connections.css');
  const allowed = useSession().can('manage_connections');
  const st = useApi(allowed ? '/api/slack/setup' : null, { live: ['connections.changed', 'team.chat.changed'], skip: !allowed });
  const s = st.data;
  const body = !allowed
    ? html`<${EmptyState} icon="lock" title="Only an owner or admin can change this">Ask one of them to connect Slack.<//>`
    : st.error && !s ? html`<${EmptyState} icon="wifi-off" title="This did not load">${st.error.message}<//>`
      : !s ? html`<${Skeleton} h=${320} />`
        : html`<div class="slack-page">
          <${Connect} s=${s} reload=${st.reload} />
          <${Channels} s=${s} reload=${st.reload} />
          <${Posts} s=${s} reload=${st.reload} />
          ${s.connected && html`<${Card} title="Ask Campaign HQ from Slack">
            <p class="slack-note">In any Slack channel, type <b>/hq today</b>, <b>/hq raised</b>, <b>/hq calls</b> or <b>/hq task</b> followed by what needs doing. Only you see the answer, and only people whose Slack email matches their Campaign HQ account get one.</p>
          <//>`}
          <${Webhook} s=${s} reload=${st.reload} />
        </div>`;
  if (embedded) return body;
  return html`<${Page} title="Slack" subtitle="Your team's Slack channels inside Campaign HQ." back=${BACK}>${body}<//>`;
}
