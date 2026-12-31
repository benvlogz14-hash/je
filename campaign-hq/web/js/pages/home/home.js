// Home: where the campaign stands today, in plain words. One reply from /api/home/overview feeds everything here,
// and it reloads by itself as gifts, messages, approvals and events change. The candidate's simple view shows
// fewer, larger things: calls, today, what waits for their yes, email, to-dos and news, and leaves out what is empty.
// The board (to-dos, announcements, Send to the candidate) is in board.js.

import { html, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useLive } from '/js/lib/live.js';
import { useCss } from '/js/lib/css.js';
import { navigate, Link, setQuery, useRoute } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { money, moneyExact, moneyCompact, num, pct, relTime, time as fmtTime, dateLong, plural } from '/js/lib/format.js';
import { LineChart, BarChart, BarList, Donut } from '/js/lib/charts.js';
import {
  Page, Card, Stat, Button, IconButton, List, ListRow, Table, Badge, Progress, ProgressRing, Sheet, KeyValue,
  EmptyState, Skeleton, Timeline, Callout, Icon, Textarea, Field, toast, usePhone, useMedia,
} from '/js/ui/index.js';
import { installShellHooks } from './shell-hooks.js';
import { usePeriod, PeriodSwitch, comparedWith, carryPeriod, showSameOnFundraising } from './period.js';
import { useBoard, TodoCard, AnnouncementsCard, BigBanners, SendButton } from './board.js';
import { tagGuess } from '../fundraising/shared.js';
import { BriefCard, BriefText } from '/js/pages/brief/card.js';
import { MyCalls, TeamCalls } from '/js/pages/schedule/calls.js';
import { FollowupsCard } from '/js/pages/followups/followups.js';
import { answerSoon, useHeld } from '/js/pages/team/answer.js';
import { TeamChat } from '/js/pages/team/chat-dock.js';
import { FieldCard } from '/js/pages/imports/field.js';
import { ConnectionsHealth } from '/js/pages/settings/connections-health.js';

installShellHooks();

const LIVE = ['actblue.*', 'fundraising.*', 'finance.*', 'inbox.*', 'team.*', 'schedule.*', 'flows.*', 'notify.new', 'settings.changed'];
const CHANNEL_TONE = { instagram: 'series-1', facebook: 'series-2', email: 'series-3', sms: 'series-4', door: 'series-5', event: 'series-6', ads: 'series-7', mail: 'series-8', web: 'series-8', other: 'other', none: 'other' };
const APPROVAL_ICON = { broadcast: 'megaphone', flow_publish: 'workflow', schedule_request: 'calendar-days', expense: 'receipt', answer: 'message-square-text', custom: 'message-circle' };

const greetingOf = (d) => `Good ${d.part_of_day || 'day'}${d.person && d.person.first_name ? `, ${d.person.first_name}` : ''}`;

function subtitleOf(d, simple) {
  const n = d.campaign && d.campaign.days_to_election;
  if (simple) return n > 0 ? `${plural(n, 'day')} to election day.` : n === 0 ? 'It is election day.' : undefined;
  if (n === null || n === undefined || n < 0) return 'Here is where the campaign stands today.';
  if (n === 0) return 'It is election day. Here is where things stand.';
  return `Here is where the campaign stands today. ${plural(n, 'day')} to election day.`;
}

export default function HomePage() {
  useCss('/css/pages/home.css');
  const session = useSession();
  // The simple view stays on this month. Switching keeps the old numbers up until the new ones arrive.
  const [period, setPeriod] = usePeriod();
  const { data, error, reload } = useApi('/api/home/overview', { live: LIVE, params: session.simple ? undefined : { period } });
  const board = useBoard(session);
  useLive(['actblue.contribution.new'], () => toast('A new gift just came in', { tone: 'good', icon: 'hand-coins' }));

  if (!data) {
    if (error) {
      return html`<${Page} title="Home">
        <${EmptyState} icon="circle-alert" title="Home could not load" action=${html`<${Button} onClick=${reload}>Try again<//>`}>
          ${error.message || 'Something went wrong on our side.'}
        <//>
      <//>`;
    }
    return html`<${Page} title="Home" subtitle="Getting today's numbers."><${HomeSkeleton} /><//>`;
  }
  const simple = !!session.simple;
  return html`<${Page} title=${greetingOf(data)} subtitle=${subtitleOf(data, simple)} wide class=${simple ? 'home home--simple' : 'home'}
      actions=${html`<${SendButton} board=${board} />${!simple && html`<${Button} icon="flag" href="/welcome" class="home-tour-btn">Take the tour<//>`}`}>
    <${BigBanners} board=${board} />
    ${!simple && html`<${ConnectionsHealth} />`}
    ${simple ? html`<${SimpleHome} d=${data} reload=${reload} board=${board} />` : html`<${FullHome} d=${data} session=${session} reload=${reload} board=${board} period=${period} setPeriod=${setPeriod} />`}
  <//>`;
}

function HomeSkeleton() {
  return html`<div class="home-skel" aria-busy="true" aria-label="Loading">
    <div class="home-stats">${[1, 2, 3, 4, 5].map((i) => html`<${Skeleton} key=${i} h=${104} round />`)}</div>
    <div class="home-desk"><${Skeleton} h=${520} round /><${Skeleton} h=${520} round /></div>
  </div>`;
}

// ------------------------------------------------------------------------------------------- The full view

function FullHome({ d, session, reload, board, period, setPeriod }) {
  const m = d.money;
  const when = d.period.label.toLowerCase(); // the words follow the numbers on screen, not the switch
  const canDonors = session.can('view_donors');
  // On a phone the chat is a page of its own: the first shortcut opens it.
  const phone = usePhone();
  const canChat = !phone && session.can('use_team');
  return html`
    ${d.campaign.sample ? null : !m.has_data && html`<${NoGifts} session=${session} />`}
    <div class=${canChat ? 'home-desk' : 'home-desk is-solo'}>
      <div class="home-main" onClickCapture=${carryPeriod(d.period)}>
        <div class="home-period">
          <p class="home-muted">${comparedWith(d.period)}</p>
          <${PeriodSwitch} value=${period} onChange=${setPeriod} />
        </div>
        <div class="home-stats">
          <${Stat} filled tone="sky" icon="hand-coins" label=${`Raised ${when}`} class="home-hero"
            value=${money(m.month_cents)} delta=${m.month_delta}
            sub=${m.today_cents ? `${money(m.today_cents)} today` : 'No gifts yet today'} href="/fundraising" />
          <${Stat} icon="users" tone="mint" label="Donors" value=${num(m.donors)} delta=${m.donors_delta}
            href="/fundraising" />
          <${Stat} icon="gift" tone="mint" label="Average gift" value=${m.avg_cents ? moneyExact(m.avg_cents) : '$0'} delta=${m.avg_delta} href="/fundraising" />
          <${Stat} icon="repeat" tone="mint" label="Monthly gifts" value=${money(m.recurring_monthly_cents)}
            sub=${m.recurring_count ? plural(m.recurring_count, 'person', 'people') : 'None yet'} href=${canDonors ? '/fundraising/recurring' : '/fundraising'} />
          <${BankStat} bank=${d.bank} />
        </div>
        <${Shortcuts} session=${session} />
        <${FollowupsCard} />
        <${BriefCard} />
        <div class="home-grid">
          <div class="home-stack">
            <${TodoCard} board=${board} />
            ${session.can('use_team') && html`<${TeamCalls} />`}
            <${Today} s=${d.schedule} />
            <${GoalCard} goal=${d.goal} canEdit=${session.can('edit_fundraising')} />
          </div>
          <div class="home-stack">
            <${Needs} needs=${d.needs} reload=${reload} />
            <${AnnouncementsCard} board=${board} />
            ${d.inbox && html`<${InboxCard} inbox=${d.inbox} />`}
          </div>
        </div>
        <${RaisedChart} chart=${d.chart} period=${d.period} goal=${d.goal} />
        <${Sources} refcodes=${d.refcodes} channels=${d.channels} total=${m.month_cents} period=${d.period} />
        <div class="home-grid">
          ${session.user && ['owner', 'admin', 'staff'].includes(session.user.role) && html`<${FieldCard} compact />`}
          ${d.activity && html`<${Activity} items=${d.activity} />`}
        </div>
        <${Latest} items=${d.latest} canDonors=${canDonors} />
      </div>
      ${canChat && html`<div class="home-chat"><${TeamChat} card /></div>`}
    </div>`;
}

/** One press to the things a team does all day. Only what this person may do. */
function Shortcuts({ session }) {
  const phone = usePhone();
  const items = [
    ...(phone ? [['use_team', 'Team chat', 'message-circle', '/team', 'butter']] : []),
    ['edit_schedule', 'Add an event', 'calendar-plus', '/schedule?new=1', 'rose'],
    ['edit_finance', 'Log an expense', 'receipt', '/finance/ledger?add=out', 'sage'],
    ['use_call_time', 'Make calls', 'phone', '/fundraising/calltime', 'mint'],
    ['edit_fundraising', 'Send out walkers', 'door-open', '/field/lists', 'sand'],
    ['view_inbox', 'Message supporters', 'megaphone', '/automations/broadcasts', 'lavender'],
    ['use_team', 'Write a note', 'sticky-note', '/team/notes', 'butter'],
    ['view_money', 'Check compliance', 'shield-check', '/finance/compliance', 'sage'],
  ].filter(([perm]) => session.can(perm));
  if (!items.length) return null;
  return html`<nav class="home-quick" aria-label="Shortcuts">
    ${items.map(([, label, icon, href, tone]) => html`<${Link} key=${href} href=${href} class="home-quick__item" data-tone=${tone}><${Icon} name=${icon} size=${17} />${label}<//>`)}
  </nav>`;
}

function NoGifts({ session }) {
  const can = session.can('manage_connections');
  return html`<${Callout} tone="info" icon="hand-coins" title="No gifts here yet" class="home-callout">
    ${can ? 'Connect ActBlue and every gift will show up here within a few minutes.' : 'Once an owner connects ActBlue, every gift will show up here within a few minutes.'}
    ${can && html`<div class="home-callout__act"><${Button} size="sm" variant="primary" href="/settings/connections/actblue">Connect ActBlue<//></div>`}
  <//>`;
}

function GoalCard({ goal, canEdit, big }) {
  if (!goal) {
    return html`<${Card} title="Goal" icon="target" iconTone="mint" class="home-goal">
      <${EmptyState} icon="target" title="No goal yet"
        action=${canEdit && html`<${Button} variant="primary" href="/fundraising" icon="plus">Set a goal<//>`}>
        A goal shows how much is left and how much a day it takes to get there.
      <//>
    <//>`;
  }
  const isMoney = goal.kind === 'amount' || goal.kind === 'recurring';
  const f = (v) => (isMoney ? money(v) : num(v));
  const left = Math.max(0, goal.target - goal.progress);
  const share = goal.target > 0 ? goal.progress / goal.target : 0;
  const sub = goal.days_left === null || goal.days_left === undefined ? 'Keep going'
    : goal.days_left <= 1 ? 'Last day' : `${goal.days_left} days left`;
  return html`<${Card} title=${goal.name} subtitle=${sub} icon="target" iconTone="mint" class="home-goal"
      action=${!big && html`<${IconButton} icon="chevron-right" label="Open fundraising" href="/fundraising" size="sm" />`}>
    <div class="home-goal__wrap">
      <${ProgressRing} value=${Math.min(goal.progress, goal.target)} max=${goal.target || 1} size=${big ? 150 : 104} tone="mint"
        label=${`${pct(share)} of the goal`}>
        <strong class="home-goal__pct">${pct(share)}</strong>
        <span class="home-goal__of">of ${f(goal.target)}</span>
      <//>
      <dl class="home-goal__facts">
        <div><dt>${isMoney ? 'Raised' : 'So far'}</dt><dd>${f(goal.progress)}</dd></div>
        <div><dt>Still to go</dt><dd>${f(left)}</dd></div>
        ${goal.pace_needed_per_day !== null && goal.pace_needed_per_day !== undefined && left > 0
          && html`<div><dt>Needed each day</dt><dd>${f(goal.pace_needed_per_day)}</dd></div>`}
      </dl>
    </div>
    ${goal.on_track !== null && goal.on_track !== undefined && html`<p class=${goal.on_track ? 'home-goal__note is-good' : 'home-goal__note'}>
      <${Icon} name=${goal.on_track ? 'trending-up' : 'clock'} size=${16} />
      ${left === 0 ? 'Goal reached. Well done.' : goal.on_track ? 'On track for the end date.' : 'Behind the pace. A push this week would help.'}
    </p>`}
  <//>`;
}

function BankStat({ bank }) {
  // The bank number is Finance's own figure (GET /api/finance/summary, cash_on_hand_cents), so Home and Finance always
  // agree. Home's own sum is only the fallback while Finance has not answered or this person may not see money.
  const session = useSession();
  const canMoney = session.can('view_money');
  const fin = useApi(canMoney ? '/api/finance/summary' : null, { skip: !canMoney, quiet: true, live: ['finance.*', 'actblue.*'] });
  const cash = fin.data && typeof fin.data.cash_on_hand_cents === 'number' ? fin.data.cash_on_hand_cents : null;
  if (!cash && (!bank || !bank.updated_at)) { // no money in or out yet
    return html`<${Stat} icon="landmark" tone="sage" label="In the bank" value="Not set up" sub="Add the starting balance on Finance" href="/finance" />`;
  }
  const sub = cash !== null
    ? (fin.data.runway_days != null ? `${plural(Math.round(fin.data.runway_days / 7), 'week')} left` : 'From Finance')
    : (bank.updated_at ? `Updated ${relTime(bank.updated_at)}` : 'From the ledger');
  return html`<${Stat} icon="landmark" tone="sage" label="In the bank" value=${money(cash !== null ? cash : bank.cash_on_hand_cents)}
    sub=${sub} href="/finance" />`;
}

function RaisedChart({ chart, period, goal }) {
  const { bucket, points } = chart;
  const when = period.label.toLowerCase();
  const daily = bucket === 'day';
  // The pace is a figure per day, so it is only drawn over days.
  const pace = daily && goal && goal.kind === 'amount' && goal.pace_needed_per_day > 0 && goal.progress < goal.target ? goal.pace_needed_per_day : null;
  const line = period.key === 'month';
  const total = points.reduce((s, p) => s + p.y, 0);
  const best = Math.max(0, ...points.map((p) => p.y));
  const above = pace ? points.filter((p) => p.y >= pace).length : null;
  const title = `Raised per ${bucket}`;
  return html`<${Card} title=${title} class="home-chart"
      subtitle=${pace && line ? 'The dotted line is how much a day reaches the goal.' : `Every gift ${when}, added up by the ${bucket} it came in.`}>
    ${total > 0 ? html`
      <div class="home-facts">
        <div><span>Raised ${when}, after refunds</span><strong>${money(total)}</strong></div>
        <div><span>Best ${bucket}</span><strong>${money(best)}</strong></div>
        ${above !== null && html`<div><span>Days at or above the pace</span><strong>${above} of ${points.length}</strong></div>`}
      </div>
      ${line ? html`<${LineChart} label=${title} height=${250} yFormat=${moneyCompact}
        series=${[{ name: 'Raised', tone: 'sky', points: points.map(({ x, y }) => ({ x, y })) }]}
        goal=${pace ? { value: pace, label: `Pace needed ${money(pace)} a day` } : undefined} />`
      : html`<${BarChart} label=${title} height=${250} yFormat=${moneyCompact} data=${points.map((p) => ({ label: p.label, value: p.y, tone: 'sky' }))} />`}`
    : html`<${EmptyState} icon="chart-line" title=${`No gifts ${when} yet`}>The chart fills in as gifts arrive.<//>`}
  <//>`;
}

function Sources({ refcodes, channels, total, period }) {
  const when = period.label.toLowerCase();
  // The name the campaign gave a code on Fundraising, Ref codes, else the code itself.
  const bars = (refcodes || []).map((r) => ({ label: r.code ? (r.label && r.label !== r.code ? r.label : tagGuess(r.code)) : r.label, value: r.cents, other: !!r.other, code: r.code }));
  const donut = (channels || []).map((c) => ({ label: c.label, value: c.cents, tone: CHANNEL_TONE[c.channel] || 'other' }));
  const pick = (label) => {
    showSameOnFundraising(period);
    const r = bars.find((b) => b.label === label);
    if (r && r.code) navigate(`/fundraising/refcodes?code=${encodeURIComponent(r.code)}`);
    else navigate('/fundraising/refcodes');
  };
  return html`<${Card} title="Where the money came from" icon="link" iconTone="mint"
      subtitle=${`${period.label}: checks and cash, and each ActBlue link by its tag. Pick one to see its gifts.`}>
    ${bars.length ? html`<div class="home-split">
      <${BarList} data=${bars} onSelect=${(l) => l && pick(l)} format=${money} label="Money by link tag" />
      <div class="home-donut">
        <h4 class="home-mini">By channel</h4>
        <${Donut} data=${donut} centerValue=${money(total)} centerLabel=${when} format=${money} label="Money by channel" />
      </div>
    </div>` : html`<${EmptyState} icon="link" title=${`No gifts ${when} yet`}>Link tags on your ActBlue links show which posts and emails bring in money.<//>`}
  <//>`;
}

function Latest({ items, canDonors }) {
  const rows = items || [];
  return html`<${Card} title="Latest gifts" icon="receipt" iconTone="mint" flush class="home-latest"
      action=${html`<${Button} variant="ghost" size="sm" iconRight="chevron-right" href=${canDonors ? '/fundraising/donors' : '/fundraising'}>All gifts<//>`}>
    <div class="home-table">
      <${Table} rowKey="lineitem_id" dense
        onRowClick=${canDonors ? (r) => r.donor_id && navigate(`/fundraising/donors/${r.donor_id}`) : undefined}
        empty="No gifts yet. They show up here the moment ActBlue sends them."
        columns=${[
          { key: 'name', label: 'Donor', render: (r) => (r.name ? r.name : html`<span class="home-muted">A donor</span>`) },
          { key: 'amount_cents', label: 'Amount', num: true, render: (r) => money(r.amount_cents) },
          { key: 'recurring', label: 'Type', render: (r) => html`<${Badge} tone=${r.recurring ? 'lavender' : 'slate'}>${r.recurring ? 'Monthly' : 'One time'}<//>` },
          { key: 'refcode', label: 'Link tag', render: (r) => html`<span class="home-code" title=${r.refcode || ''}>${r.refcode ? (r.refcode_label || tagGuess(r.refcode)) : 'No link tag'}</span>` },
          { key: 'paid_at', label: 'When', align: 'right', render: (r) => html`<span class="home-muted">${relTime(r.paid_at)}</span>` },
        ]}
        rows=${rows} />
    </div>
    ${!canDonors && rows.length > 0 && html`<p class="home-foot">Donor names are hidden for your role.</p>`}
  <//>`;
}

// ------------------------------------------------------------------------------------------- Needs you

function useDecide(reload) {
  const [busy, setBusy] = useState(null);
  const decide = async (a, decision, note) => {
    setBusy(a.id + decision);
    try {
      await api.post(`/api/home/approvals/${a.id}/decide`, { decision, note: note || undefined });
      toast(decision === 'approve' ? `Approved: ${a.title}` : `Declined: ${a.title}`, { tone: decision === 'approve' ? 'good' : undefined });
      reload();
      return true;
    } catch { return false; } finally { setBusy(null); }
  };
  return [busy, decide];
}

function Needs({ needs, reload }) {
  const [busy, decide] = useDecide(reload);
  const [look, setLook] = useState(null);
  const [note, setNote] = useState('');
  const list = needs.approvals || [];
  const tasks = needs.tasks || [];
  const count = needs.approvals_total + (needs.unassigned || 0 ? 1 : 0) + needs.tasks_total;
  const sub = count === 0 ? 'All caught up' : needs.approvals_total
    ? `${plural(needs.approvals_total, 'thing')} waiting on a yes` : 'A few things for you';
  const close = () => { setLook(null); setNote(''); };
  return html`<${Card} title="Needs you" subtitle=${sub} icon="list-checks" iconTone="butter" class="home-needs"
      action=${needs.approvals_total > list.length && html`<${Button} variant="ghost" size="sm" tone="butter" href="/team/approvals">See all<//>`}>
    ${count === 0 ? html`<p class="home-muted">Nothing needs you right now. New approvals and tasks show up here.</p>` : html`
    <div class="home-needlist">
      ${list.map((a) => html`<div class="home-need" key=${a.id}>
        <span class="hq-tile" data-tone="butter"><${Icon} name=${APPROVAL_ICON[a.kind] || 'square-check'} size=${18} /></span>
        <div class="home-need__text">
          <strong>${a.title}</strong>
          ${a.summary && html`<span>${a.summary}</span>`}
          <span class="home-need__meta">${a.requested_by_name ? `Asked by ${a.requested_by_name.split(' ')[0]} ` : 'Asked '}${relTime(a.requested_at)}</span>
          <div class="home-need__acts">
            <${Button} variant="primary" tone="butter" size="sm" icon="check" loading=${busy === a.id + 'approve'}
              onClick=${() => decide(a, 'approve')}>Approve<//>
            <${Button} variant="secondary" tone="butter" size="sm" onClick=${() => setLook(a)}>Look closer<//>
          </div>
        </div>
      </div>`)}
      ${needs.unassigned > 0 && html`<${ListRow} href="/inbox" chevron
        leading=${html`<span class="hq-tile" data-tone="peach"><${Icon} name="messages-square" size=${18} /></span>`}
        title=${`${plural(needs.unassigned, 'conversation')} nobody has picked up`} subtitle="Open the inbox to answer or assign them" />`}
      ${tasks.map((t) => html`<${ListRow} key=${t.id} href=${`/team/tasks?task=${t.id}`} chevron
        leading=${html`<span class="hq-tile" data-tone="butter"><${Icon} name="list-checks" size=${18} /></span>`}
        title=${t.title} subtitle=${t.overdue ? 'Your task, overdue' : t.due_today ? 'Your task, due today' : 'Your task, due tomorrow'}
        trailing=${t.overdue && html`<${Badge} tone="bad">Overdue<//>`} />`)}
    </div>`}
    <${Sheet} open=${!!look} onClose=${close} title=${look && look.title} subtitle=${look && look.summary}
      footer=${look && html`<${Button} variant="secondary" loading=${busy === look.id + 'decline'}
          onClick=${async () => { if (await decide(look, 'decline', note)) close(); }}>Decline<//>
        <${Button} variant="primary" tone="butter" icon="check" loading=${busy === look.id + 'approve'}
          onClick=${async () => { if (await decide(look, 'approve', note)) close(); }}>Approve<//>`}>
      ${look && html`
        ${look.preview && look.preview.text && html`<div class="home-quote" data-tone="butter">${look.preview.text}</div>`}
        <${KeyValue} cols=${2} items=${[
          { label: 'Asked by', value: look.requested_by_name || 'The team' },
          { label: 'Asked', value: relTime(look.requested_at) },
        ]} />
        <${Field} label="Note" optional hint="Goes back to the person who asked.">
          <${Textarea} value=${note} onInput=${setNote} rows=${2} maxLength=${1000} placeholder="Looks good, thanks" />
        <//>`}
    <//>
  <//>`;
}

// ------------------------------------------------------------------------------------------- Today, inbox, activity

function eventTime(e) {
  if (e.all_day) return 'All day';
  return fmtTime(e.start_at);
}

function Today({ s }) {
  const items = s.items || [];
  const now = Date.now();
  const left = items.filter((e) => e.all_day || Date.parse(e.end_at) > now);
  return html`<${Card} title="Today" subtitle=${dateLong(s.date + 'T12:00:00Z')} icon="calendar-days" iconTone="rose" class="home-today"
      action=${html`<${Button} variant="ghost" size="sm" tone="rose" href="/schedule">Calendar<//>`}>
    ${items.length ? html`<${List}>
      ${items.map((e) => {
        const done = !e.all_day && Date.parse(e.end_at) < now;
        return html`<${ListRow} key=${e.id} href=${`/schedule?date=${s.date}&event=${e.id}`} chevron class=${done ? 'home-done' : ''}
          leading=${html`<span class="home-time" data-tone="rose">${eventTime(e)}</span>`}
          title=${e.title} subtitle=${e.location || e.type_label || ''} />`;
      })}
    <//>
    ${left.length === 0 && html`<p class="home-muted home-pad">That is everything for today.</p>`}`
    : html`<p class="home-muted">Nothing on the calendar today.</p>`}
    ${s.next && !items.some((e) => e.id === s.next.id) && html`<p class="home-next"><${Icon} name="calendar-clock" size=${16} />
      Next: ${s.next.title}, ${relTime(s.next.start_at).replace(/^in /, 'in ')}</p>`}
    ${s.requests > 0 && html`<p class="home-next"><${Icon} name="inbox" size=${16} />${plural(s.requests, 'request')} for time waiting on the schedule.</p>`}
  <//>`;
}

function InboxCard({ inbox }) {
  const share = inbox.automation_share_7d;
  return html`<${Card} title="Inbox" subtitle="Instagram and Facebook messages" icon="messages-square" iconTone="peach" href="/inbox" class="home-inbox">
    <div class="home-inbox__sum">
      <div><strong class="home-inbox__n">${num(inbox.open)}</strong><span>open ${inbox.open === 1 ? 'conversation' : 'conversations'}</span></div>
      ${inbox.unread > 0 && html`<${Badge} tone="peach" dot>${num(inbox.unread)} unread<//>`}
    </div>
    ${share !== null && share !== undefined
      ? html`<${Progress} tone="peach" value=${share} max=${1} label="Answered by automation this week" />`
      : html`<p class="home-muted">No replies sent this week yet.</p>`}
  <//>`;
}

function Activity({ items }) {
  if (!items.length) return null;
  return html`<${Card} title="What the team did" icon="users" iconTone="butter"
      action=${html`<${Button} variant="ghost" size="sm" tone="butter" href="/team/activity">All<//>`}>
    <${Timeline} items=${items.slice(0, 5).map((a) => ({ id: a.id, at: a.at, title: a.summary, icon: 'check', tone: 'butter' }))} />
  <//>`;
}

// ------------------------------------------------------------------------------------------- The simple view

// What the candidate needs today, in the order they need it, and nothing that is empty: calls, today's calendar, what
// waits for their yes, their to-dos, news from the team, then the money. Every link goes to a page in the simple view.

function SimpleHome({ d, reload, board }) {
  const m = d.money;
  const wide = useMedia('(min-width: 1100px)'); // beside the list or not at all: Team chat is in the menu
  const session = useSession();
  const canChat = wide && session.can('use_team');
  const showMoney = m.has_data || (d.campaign && d.campaign.sample);
  return html`<div class=${canChat ? 'home-desk' : 'home-desk is-solo'}><div class="home-simple">
    <${MyCalls} />
    <${FollowupsCard} />
    <${SimpleNote} />
    <${SimpleWeek} />
    <${SimpleToday} s=${d.schedule} canAdd=${session.can('edit_schedule')} />
    <${SimpleNeeds} needs=${d.needs} reload=${reload} />
    <${SimpleMail} />
    <${TodoCard} board=${board} big />
    <${AnnouncementsCard} board=${board} big />
    ${showMoney && html`<${Stat} filled size="lg" tone="sky" icon="hand-coins" label="Raised this month" class="home-hero"
      value=${money(m.month_cents)} delta=${m.month_delta} deltaLabel=${m.month_delta === null || m.month_delta === undefined ? undefined : 'on last month'}
      sub=${m.today_cents ? `${money(m.today_cents)} today` : 'No gifts yet today'} />`}
    ${d.goal && html`<${GoalCard} goal=${d.goal} big />`}
  </div>
  ${canChat && html`<div class="home-chat"><${TeamChat} card /></div>`}</div>`;
}

/** The morning brief as one line to open, only when it has something to say. ?brief=1 (from the bell) opens it. */
function SimpleNote() {
  useCss('/css/pages/brief.css');
  const route = useRoute();
  const ok = useSession().can('use_team');
  const { data } = useApi(ok ? '/api/brief' : null, { live: ['brief.changed'], quiet: true, skip: !ok });
  const b = data && data.is_today && data.brief;
  const asked = route.query.brief === '1';
  if (!b) return null;
  const sections = (b.facts && b.facts.sections) || [];
  const something = sections.some((x) => (x.lines || []).some((l) => !/^(No|Nothing)\b/.test(l)));
  const text = String(b.text || '').replace(/^Good morning[^\n]*\n+/, '');
  const show = (on) => setQuery({ brief: on ? '1' : null });
  return html`${something && html`<button type="button" class="home-note" onClick=${() => show(true)}>
      <span class="hq-tile" data-tone="sky"><${Icon} name="sun" size=${18} /></span>
      <span class="home-note__text"><strong>Your day in a few lines</strong><span>A short note, ready each morning</span></span>
      <${Icon} name="chevron-right" size=${18} />
    </button>`}
    <${Sheet} open=${asked} onClose=${() => show(false)} title="Your day in a few lines"
        footer=${html`<${Button} variant="primary" onClick=${() => show(false)}>Done<//>`}>
      <${BriefText} text=${text} big />
    <//>`;
}

/** Monday's summary of last week, for a week after it is written. ?week=1 (from the bell) opens it. */
function SimpleWeek() {
  useCss('/css/pages/brief.css');
  const route = useRoute();
  const ok = useSession().can('use_ai');
  const { data } = useApi(ok ? '/api/ai/summary' : null, { live: ['ai.summary.*'], quiet: true, skip: !ok });
  const w = data && data.summary;
  if (!w || !w.text) return null;
  const fresh = Date.now() - Date.parse(w.at) < 7 * 86400000;
  const show = (on) => setQuery({ week: on ? '1' : null });
  return html`${fresh && html`<button type="button" class="home-note home-note--week" onClick=${() => show(true)}>
      <span class="hq-tile" data-tone="lavender"><${Icon} name="file-text" size=${18} /></span>
      <span class="home-note__text"><strong>Last week in a few lines</strong><span>How the campaign did</span></span>
      <${Icon} name="chevron-right" size=${18} />
    </button>`}
    <${Sheet} open=${route.query.week === '1'} onClose=${() => show(false)} title="Last week in a few lines"
        subtitle=${`${dateLong(w.from + 'T12:00:00Z')} to ${dateLong(w.to + 'T12:00:00Z')}`}
        footer=${html`<${Button} variant="primary" onClick=${() => show(false)}>Done<//>`}>
      <div class="brief-text"><p class="brief-hello brief-hello--big">${w.text}</p></div>
    <//>`;
}

function SimpleToday({ s, canAdd }) {
  const items = s.items || [];
  const now = Date.now();
  const left = items.filter((e) => e.all_day || Date.parse(e.end_at) > now);
  const next = s.next && !items.some((e) => e.id === s.next.id) ? s.next : null;
  return html`<${Card} title="Today" subtitle=${dateLong(s.date + 'T12:00:00Z')} icon="calendar-days" iconTone="rose" class="home-today"
      action=${html`<${Button} size="sm" href="/schedule">Calendar<//>`}>
    ${left.length ? html`<${List}>
      ${left.map((e) => html`<${ListRow} key=${e.id} href=${`/schedule?event=${encodeURIComponent(e.id)}`} chevron
          leading=${html`<span class="home-time" data-tone="rose">${eventTime(e)}</span>`}
          title=${e.title} subtitle=${e.location || ''} />`)}
    <//>` : html`<p class="home-line">${items.length ? 'That is everything for today.' : 'Nothing on your calendar today.'}
      ${!items.length && canAdd && html`<${Link} href="/schedule?new=1" class="home-line__link">Add something<//>`}</p>`}
    ${next && html`<p class="home-next"><${Icon} name="calendar-clock" size=${16} />Next: ${next.title}, ${relTime(next.start_at)}</p>`}
  <//>`;
}

/** Words or a picture to read before saying yes: those are decided on Approvals, where all of it shows. */
const mustRead = (a) => a.kind === 'answer' || a.kind === 'broadcast' || !!(a.preview && (a.preview.text || a.preview.image_url || a.preview.answer));

function SimpleNeeds({ needs, reload }) {
  const held = useHeld();
  const list = (needs.approvals || []).filter((a) => !held[a.id]);
  const total = Math.max(list.length, (needs.approvals_total || 0) - Object.keys(held).length);
  if (!list.length) return null;
  const answer = (a, decision) => answerSoon(a, decision, reload);
  return html`<${Card} title="Waiting for your yes" subtitle=${total === 1 ? '1 thing to answer' : `${total} things to answer`} icon="square-check" iconTone="butter"
      class="home-needs home-needs--big" action=${html`<${Button} size="sm" href="/team/approvals">See all<//>`}>
    <div class="home-needlist">
      ${list.slice(0, 3).map((a) => html`<div class="home-need" key=${a.id}>
        <div class="home-need__text">
          <strong>${a.title}</strong>
          ${a.summary && !a.summary.startsWith(a.title.replace(/^[^:]*: /, '')) ? html`<span>${a.summary}</span>`
            : a.preview && a.preview.when && html`<span>${a.preview.when}</span>`}
          <span class="home-need__meta">${a.requested_by_name ? `Asked by ${a.requested_by_name.split(' ')[0]} ` : 'Asked '}${relTime(a.requested_at)}</span>
          <div class="home-need__acts">
            ${mustRead(a) ? html`<${Button} variant="primary" tone="butter" iconRight="chevron-right" href="/team/approvals">Read it and answer<//>` : html`
              <${Button} variant="primary" tone="butter" icon="check" onClick=${() => answer(a, 'approve')}>Approve<//>
              <${Button} onClick=${() => answer(a, 'decline')}>Decline<//>`}
          </div>
        </div>
      </div>`)}
    </div>
  <//>`;
}

/** One line when email is waiting. Nothing when there is none (the red Emails button is always beside it). */
function SimpleMail() {
  const ok = useSession().can('use_team');
  const { data } = useApi(ok ? '/api/mail/account' : null, { live: ['mail.*'], quiet: true, skip: !ok });
  if (!data || !data.connected || !data.unread) return null;
  return html`<${Link} href="/inbox/email" class="home-note">
    <span class="hq-tile home-note__mail"><${Icon} name="mail" size=${18} /></span>
    <span class="home-note__text"><strong>${plural(data.unread, 'new email')}</strong><span>Open your emails</span></span>
    <${Icon} name="chevron-right" size=${18} />
  <//>`;
}
