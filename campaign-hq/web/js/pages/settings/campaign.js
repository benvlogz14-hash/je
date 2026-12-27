// Settings, Campaign: the campaign's basics (name, candidate, office, election day, time zone), the money details
// (committee, donate page, paid for by line, goal) and the line automated messages start with.

import { html, useState, useEffect, useMemo } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useLeaveGuard } from '/js/lib/router.js';
import { loadSession, useSession } from '/js/lib/store.js';
import { dateLong, plural } from '/js/lib/format.js';
import {
  Page, Card, Field, Input, Select, DateInput, MoneyInput, Textarea, Toggle, Button, Skeleton, Callout, toast,
} from '/js/ui/index.js';

export const STATES = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'],
  ['CT', 'Connecticut'], ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'],
  ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'],
  ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'],
  ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'],
  ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'], ['SD', 'South Dakota'],
  ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
  ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'], ['PR', 'Puerto Rico'], ['GU', 'Guam'], ['VI', 'U.S. Virgin Islands'],
  ['AS', 'American Samoa'], ['MP', 'Northern Mariana Islands'],
];
export const ZONES = [
  ['America/New_York', 'Eastern time'], ['America/Chicago', 'Central time'], ['America/Denver', 'Mountain time'],
  ['America/Phoenix', 'Arizona (no daylight saving)'], ['America/Los_Angeles', 'Pacific time'], ['America/Anchorage', 'Alaska time'],
  ['Pacific/Honolulu', 'Hawaii time'], ['America/Puerto_Rico', 'Atlantic time (Puerto Rico, Virgin Islands)'],
  ['Pacific/Guam', 'Chamorro time (Guam, Northern Marianas)'], ['Pacific/Pago_Pago', 'Samoa time'],
];
export const DEFAULT_DISCLOSURE = "Hi! You are chatting with the campaign's automated assistant. Reply HUMAN anytime to reach a person.";

const FIELDS = ['name', 'candidate_name', 'office', 'state', 'district', 'election_date', 'timezone', 'committee_name', 'donate_url',
  'paid_for_by', 'disclosure_line', 'disclosure_enabled', 'goal_cents'];

function pick(c) {
  const out = {};
  for (const k of FIELDS) out[k] = c[k] ?? (k === 'goal_cents' ? 0 : k === 'disclosure_enabled' ? true : '');
  if (out.disclosure_line === DEFAULT_DISCLOSURE) out.disclosure_line = '';
  return out;
}

export default function CampaignSettings() {
  useCss('/css/pages/settings.css');
  const camp = useApi('/api/settings/campaign', { live: ['settings.changed'] });
  const [form, setForm] = useState(null);
  const [base, setBase] = useState(null);
  const [busy, setBusy] = useState(false);
  // A new copy signs its first person in under a made-up name: ask for theirs here, with the campaign's.
  const session = useSession();
  const askMine = !!(session.campaign && session.campaign.stand_in_your_name);
  const [mine, setMine] = useState('');
  const typed = askMine ? mine.trim() : '';

  useEffect(() => {
    if (!camp.data) return;
    const p = pick(camp.data);
    // Do not throw away what the person is typing when someone else saves.
    setBase((b) => {
      if (!b || !form || JSON.stringify(form) === JSON.stringify(b)) setForm(p);
      return p;
    });
  }, [camp.data]);

  const changed = useMemo(() => (form && base ? FIELDS.filter((k) => JSON.stringify(form[k]) !== JSON.stringify(base[k])) : []), [form, base]);
  const count = changed.length + (typed ? 1 : 0);
  useLeaveGuard(count > 0);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    const patch = {};
    for (const k of changed) patch[k] = form[k];
    if ('goal_cents' in patch && (patch.goal_cents === null || patch.goal_cents === undefined)) patch.goal_cents = 0;
    setBusy(true);
    try {
      if (typed) await api.patch('/api/team/me', { name: typed });
      if (changed.length) {
        const p = pick(await api.patch('/api/settings/campaign', patch));
        setBase(p); setForm(p);
      }
      setMine('');
      toast('Saved', { tone: 'good' });
      loadSession({ redirect: false });
    } catch { /* the toast explained */ } finally { setBusy(false); }
  };

  if (!form) {
    return html`<${Page} title="Settings" subtitle="The campaign's details"><div class="set-page">
      ${[0, 1, 2].map((i) => html`<${Card} key=${i}><${Skeleton} lines=${4} /><//>`)}</div><//>`;
  }

  const zones = ZONES.some(([z]) => z === form.timezone) ? ZONES : [[form.timezone, form.timezone], ...ZONES];
  const days = form.election_date ? Math.round((Date.parse(form.election_date) - Date.parse(new Date().toISOString().slice(0, 10))) / 86400000) : null;
  const lineShown = form.disclosure_line.trim() || DEFAULT_DISCLOSURE;
  // Examples in the hints use the candidate's own name (a made-up one until it is filled in).
  const exName = String(form.candidate_name || '').trim() || 'Alex Rivera';

  return html`<${Page} title="Settings" subtitle="The campaign's details. Everyone on the team sees these.">
    <div class="set-page">
      <${Card} title="The campaign" icon="flag" subtitle="Shown at the top of every page and used in messages.">
        <div class="set-form">
          ${askMine && html`<${Field} label="Your name" class="is-wide" hint="You, the person using this computer. The team sees it on messages and to-dos.">
            <${Input} value=${mine} onInput=${setMine} maxLength="80" /><//>`}
          <${Field} label="Campaign name" class="is-wide" hint=${`Like ${exName} Campaign`}>
            <${Input} value=${form.name} onInput=${set('name')} maxLength="200" /><//>
          <${Field} label="Candidate's full name"><${Input} value=${form.candidate_name} onInput=${set('candidate_name')} maxLength="200" /><//>
          <${Field} label="Office" hint="Like City Council or U.S. House"><${Input} value=${form.office} onInput=${set('office')} maxLength="200" /><//>
          <${Field} label="State"><${Select} value=${form.state} onChange=${set('state')} placeholder="Pick a state"
            options=${STATES.map(([v, l]) => ({ value: v, label: l }))} /><//>
          <${Field} label="District" optional hint="Like District 12"><${Input} value=${form.district} onInput=${set('district')} maxLength="200" /><//>
          <${Field} label="Election day" optional hint=${days === null ? null : days > 0 ? `${dateLong(form.election_date)}, ${plural(days, 'day')} away` : days === 0 ? 'That is today' : 'That date has passed'}>
            <${DateInput} value=${form.election_date || ''} onChange=${set('election_date')} /><//>
          <${Field} label="Time zone" hint="Days, schedules and reports follow this.">
            <${Select} value=${form.timezone} onChange=${set('timezone')} options=${zones.map(([v, l]) => ({ value: v, label: l }))} /><//>
        </div>
      <//>
      <${Card} title="Money" icon="hand-coins" subtitle="Used on Fundraising, Finance and in donate links.">
        <div class="set-form">
          <${Field} label="Committee name" hint="The name on your filings"><${Input} value=${form.committee_name} onInput=${set('committee_name')} maxLength="200" /><//>
          <${Field} label="Fundraising goal" optional hint="For this election">
            <${MoneyInput} cents=${form.goal_cents} onChange=${set('goal_cents')} /><//>
          <${Field} label="Default donate page" optional class="is-wide" hint="Your main ActBlue form, starting with https://. Donate buttons use it unless they pick another.">
            <${Input} value=${form.donate_url} onInput=${set('donate_url')} type="url" placeholder="https://secure.actblue.com/donate/..." maxLength="200" /><//>
          <${Field} label="Paid for by line" class="is-wide" hint=${`Printed where the law asks for it, like Paid for by Friends of ${exName}`}>
            <${Input} value=${form.paid_for_by} onInput=${set('paid_for_by')} maxLength="200" /><//>
        </div>
      <//>
      <${ComplianceRules} />
      <${Card} title="Automated messages" icon="bot" subtitle="The first automated message anyone gets on Instagram or Facebook starts with this line.">
        <div class="set-disclosure">
          <${Toggle} checked=${form.disclosure_enabled} onChange=${set('disclosure_enabled')} label="Tell people when replies are automated"
            hint="We strongly suggest leaving this on. It is honest, and people can always reach a person." />
          ${!form.disclosure_enabled && html`<${Callout} tone="warn" icon="circle-alert" title="People will not be told">
            Automated replies will look like they came from a person. Meta's rules and some states expect a clear notice.<//>`}
          <${Field} label="The line" hint=${form.disclosure_line.trim() ? null : 'Using the standard line.'}>
            <${Textarea} value=${form.disclosure_line} onInput=${set('disclosure_line')} rows=${3} maxLength=${300} placeholder=${DEFAULT_DISCLOSURE} />
          <//>
          ${form.disclosure_line.trim() && html`<div><${Button} size="sm" variant="ghost" icon="undo-2" onClick=${() => set('disclosure_line')('')}>Use the standard line<//></div>`}
          <p class="set-help">What people see:</p>
          <p class="set-disclosure__preview">${lineShown}</p>
        </div>
      <//>
      ${count > 0 && html`<div class="set-savebar" role="region" aria-label="Unsaved changes">
        <span class="set-savebar__text">${count === 1 ? 'You changed 1 detail' : `You changed ${count} details`}</span>
        <${Button} variant="ghost" onClick=${() => { setForm(base); setMine(''); }}>Undo<//>
        <${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>
      </div>`}
    </div>
  <//>`;
}

/** The compliance rule set (Finance, Compliance uses it): saved on its own, straight away. */
function ComplianceRules() {
  const c = useApi('/api/finance/compliance/settings', { quiet: true });
  const [busy, setBusy] = useState(false);
  if (!c.data) return null;
  const s = c.data.settings;
  const offices = s.rule_set === 'federal' ? c.data.offices.federal : s.rule_set === 'colorado' ? c.data.offices.colorado : [];
  const save = async (patch) => {
    setBusy(true);
    try {
      const next = { ...s, ...patch };
      if (patch.rule_set) {
        const list = patch.rule_set === 'federal' ? c.data.offices.federal : patch.rule_set === 'colorado' ? c.data.offices.colorado : [];
        if (list.length && !list.some((o) => o.value === next.office)) next.office = list[0].value;
      }
      await api.put('/api/finance/compliance/settings', next);
      toast('Compliance rules saved.', { tone: 'good' });
      c.reload();
    } finally { setBusy(false); }
  };
  return html`<${Card} title="Compliance rules" icon="scale" subtitle="Which law Finance, Compliance checks gifts against. Ask your treasurer if you are not sure.">
    <div class="set-form">
      <${Field} label="Rules"><${Select} value=${s.rule_set} disabled=${busy} onChange=${(v) => save({ rule_set: v })} placeholder="Pick the rules"
        options=${[{ value: 'federal', label: 'Federal (FEC)' }, { value: 'colorado', label: 'Colorado state office' }, { value: 'custom', label: 'Other state: enter limits yourself' }]} /><//>
      ${offices.length > 0 && html`<${Field} label="Office" hint="Sets how long the cycle is"><${Select} value=${s.office} disabled=${busy} onChange=${(v) => save({ office: v })} options=${offices} /><//>`}
      <p class="set-help is-wide">Limits, deadlines and the rest are on <a href="/finance/compliance">Finance, Compliance</a>. Not legal advice. Your treasurer files and is responsible.</p>
    </div>
  <//>`;
}
