// Analytics: the whole campaign's numbers on one tight page, for this week, month, quarter or year so far.
// One reply from /api/home/analytics (counts only, never names). A part whose area is not running comes as null and is
// left out. Every tile opens the page behind it, when this person may see that page.

import { html, useState } from '/js/lib/html.js';
import { useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { Link } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { money, moneyExact, moneyCompact, num, pct, date, plural } from '/js/lib/format.js';
import { Page, Stat, Button, EmptyState, Skeleton, Icon } from '/js/ui/index.js';
import { usePeriod, PeriodSwitch, comparedWith, carryPeriod } from '../home/period.js';
import { tagGuess } from '../fundraising/shared.js';

const LIVE = ['actblue.*', 'finance.*', 'fundraising.*', 'inbox.*', 'field.*', 'outreach.*', 'people.*'];

export default function AnalyticsPage() {
  useCss('/css/pages/analytics.css');
  const session = useSession();
  const [period, setPeriod] = usePeriod();
  const { data: d, error, reload } = useApi('/api/home/analytics', { params: { period }, live: LIVE });
  const go = (perm, href) => (session.can(perm) ? href : undefined);
  return html`<${Page} title="Analytics" subtitle=${d ? comparedWith(d.period) : 'Adding up the numbers.'} wide class="an">
    <div class="an-period"><${PeriodSwitch} value=${period} onChange=${setPeriod} /></div>
    ${d ? html`<${Board} d=${d} go=${go} />`
      : error ? html`<${EmptyState} icon="circle-alert" title="Analytics could not load" action=${html`<${Button} onClick=${reload}>Try again<//>`}>${error.message || 'Something went wrong on our side.'}<//>`
      : html`<div class="an-board" aria-busy="true" aria-label="Loading"><${Skeleton} h=${88} round /><${Skeleton} h=${250} round /><${Skeleton} h=${230} round /></div>`}
  <//>`;
}

function Board({ d, go }) {
  const { money: m, donors, monthly, audience: a } = d;
  const when = d.period.label.toLowerCase();
  // Fundraising's overview counts givers over the same dates; its Donors page is everyone ever.
  const donorsPage = '/fundraising';
  const recurring = go('view_donors', '/fundraising/recurring') || '/fundraising';
  const areas = [
    d.doors && { title: 'Doors', icon: 'door-open', tone: 'sand', href: '/field', empty: `No doors knocked ${when}.`,
      rows: [['Knocked', d.doors.knocked], ['Talked', d.doors.talked]] },
    d.calls && { title: 'Calls', icon: 'phone', tone: 'mint', href: go('use_call_time', '/fundraising/calltime'), empty: `No calls logged ${when}.`,
      rows: [['Made', d.calls.made], ['Reached', d.calls.reached]] },
    d.messages && { title: 'DMs', icon: 'messages-square', tone: 'peach', href: go('view_inbox', '/inbox'), empty: `No messages ${when}.`,
      rows: [['Came in', d.messages.in], ['Sent', d.messages.out]], apart: true },
    d.texts && { title: 'Texts', icon: 'message-circle', tone: 'lavender', href: go('view_inbox', '/outreach'), empty: `No texts sent ${when}.`, wide: true,
      rows: [['Sent', d.texts.sent], ['Delivered', d.texts.delivered], ['Replies', d.texts.replied], ['Failed', d.texts.failed]] },
    d.emails && { title: 'Emails', icon: 'mail', tone: 'butter', href: go('view_inbox', '/outreach'), empty: `No emails sent ${when}.`, wide: true, failed: d.emails.failed.now,
      rows: [['Sent', d.emails.sent], ['Delivered', d.emails.delivered], ['Opened', d.emails.opened], ['Replies', d.emails.replied]] },
  ].filter(Boolean);

  return html`<div class="an-board" onClickCapture=${carryPeriod(d.period)}>
    <div class="an-stats">
      <${Stat} filled tone="sky" label=${`Raised ${when}`} value=${money(m.raised_cents.now)} delta=${m.raised_cents.delta} href="/fundraising" />
      <${Stat} label="Gifts" value=${num(m.gifts.now)} delta=${m.gifts.delta} href="/fundraising" />
      <${Stat} label="Average gift" value=${m.avg_cents.now ? moneyExact(m.avg_cents.now) : '$0'} delta=${m.avg_cents.delta} href="/fundraising" />
      <${Stat} label="Donors" value=${num(donors.all.now)} delta=${donors.all.delta} href=${donorsPage} />
      <${Stat} label="New donors" value=${num(donors.new.now)} delta=${donors.new.delta} href=${donorsPage} />
    </div>

    <div class="an-row an-row--money">
      <${Raised} chart=${d.chart} when=${when} />
      <${Tile} title="Money by channel" icon="share-2" tone="mint" href="/fundraising/refcodes">
        <${Bars} tone="mint" format=${money} empty=${`No gifts ${when} yet.`} rows=${share(d.channels.slice(0, 6).map((c) => ({ label: plainTag(c.label), value: c.cents, href: '/fundraising/refcodes' })))} />
      <//>
      <${Tile} title="Top link tags" icon="link" tone="sky" href="/fundraising/refcodes">
        <${Bars} tone="sky" format=${money} empty="Link tags show which posts and emails bring in money."
          rows=${share(d.tags.filter((t) => t.code && t.cents > 0).slice(0, 6).map((t) => ({ label: t.label && t.label !== t.code ? t.label : tagGuess(t.code), value: t.cents, note: plural(t.gifts, 'gift'),
            href: `/fundraising/refcodes?code=${encodeURIComponent(t.code)}` })), d.money.raised_cents.now)} />
      <//>
    </div>

    <div class=${a ? 'an-row an-row--people' : 'an-row an-row--three'}>
      <div class="an-stack">
        <${Tile} title="New and returning donors" icon="users" tone="mint" href=${donorsPage}>
          <${Split} empty=${`Nobody has given ${when} yet.`} parts=${[
            { label: 'New', value: donors.new.now, note: money(donors.new_cents.now), tone: 'mint' },
            { label: 'Returning', value: donors.returning.now, note: money(donors.returning_cents.now), tone: 'sky' }]} />
        <//>
        <${Tile} title="Monthly gifts" icon="repeat" tone="lavender" href=${recurring}>
          <${Split} empty=${`None started or cancelled ${when}.`} parts=${[
            { label: 'Started', value: monthly.started.now, note: `${money(monthly.started_cents.now)} a month`, tone: 'lavender' },
            { label: 'Cancelled', value: monthly.cancelled.now, note: `${money(monthly.cancelled_cents.now)} a month`, tone: 'rose' }]} />
        <//>
      </div>
      <${Tile} title="Gift sizes" icon="gift" tone="butter" href="/fundraising">
        <${Bars} tone="butter" format=${num} empty=${`No gifts ${when} yet.`}
          rows=${m.gifts.now ? d.sizes.map((s) => ({ label: s.label, value: s.gifts, note: `${money(s.cents)} in all` })) : []} />
      <//>
      ${a && html`<${Audience} a=${a} href=${go('view_donors', '/people')} />`}
    </div>

    ${areas.length > 0 && html`<div class="an-row an-row--areas">
      ${areas.map((x) => {
        const any = x.rows.some(([, v]) => v.now > 0) || x.failed > 0;
        const first = x.rows[0][1].now;
        return html`<${Tile} key=${x.title} title=${x.title} icon=${x.icon} tone=${x.tone} href=${x.href} class=${x.wide ? 'is-wide' : ''}
            aside=${x.failed > 0 && html`<p class="an-read">${num(x.failed)} did not go through</p>`}>
          <${Bars} tone=${x.tone} format=${num} empty=${x.empty}
            rows=${any ? x.rows.map(([label, v], i) => ({ label, value: v.now, note: [i && !x.apart && first ? `${pct(v.now / first)} of ${x.rows[0][0].toLowerCase()}` : '', `${num(v.before)} ${d.period.compare_label}`].filter(Boolean).join(', ') })) : []} />
        <//>`;
      })}
    </div>`}
  </div>`;
}

const plainTag = (label) => String(label || '').replace('ref code', 'link tag');
/** Adds each row's share of the total to what it says when pointed at. */
function share(rows, total = rows.reduce((s, r) => s + r.value, 0)) {
  return rows.map((r) => ({ ...r, note: [r.note, total > 0 && `${pct(r.value / total)} of the money`].filter(Boolean).join(', ') }));
}

/** A small card. With `href` all of it opens that page (the title is the link; bars inside keep their own). */
function Tile({ title, icon, tone, href, aside, children, class: klass = '' }) {
  return html`<section class=${`an-tile ${href ? 'is-link' : ''} ${klass}`} data-tone=${tone}>
    <header class="an-tile__head"><${Icon} name=${icon} size=${16} />
      <h2>${href ? html`<${Link} href=${href} class="an-tile__link">${title}<//>` : title}</h2>
      ${aside}${href && html`<${Icon} name="chevron-right" size=${15} class="an-tile__chev" />`}
    </header>
    ${children}
  </section>`;
}

/** Thick bars with the name written on the bar and the number at its end. rows: [{ label, value, note, href }]. */
function Bars({ rows, tone, format, empty, max }) {
  if (!rows.length) return html`<p class="an-empty">${empty}</p>`;
  const top = max || Math.max(1, ...rows.map((r) => r.value));
  return html`<ul class="an-bars" data-tone=${tone}>
    ${rows.map((r) => {
      const tip = `${r.label}: ${format(r.value)}${r.note ? `, ${r.note}` : ''}`;
      const inner = html`<span class="an-bar__fill" style=${{ width: `${Math.max(0, Math.min(1, r.value / top)) * 100}%` }}></span>
        <span class="an-bar__label">${r.label}</span><b class="an-bar__value">${format(r.value)}</b>`;
      return html`<li key=${r.label}>${r.href ? html`<${Link} class="an-bar" href=${r.href} title=${tip} aria-label=${tip}>${inner}<//>` : html`<span class="an-bar" title=${tip}>${inner}</span>`}</li>`;
    })}
  </ul>`;
}

/** Two filled blocks sharing one bar, each with its number on it. */
function Split({ parts, empty }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return html`<p class="an-empty">${empty}</p>`;
  return html`<div class="an-split">
    ${parts.map((p) => html`<div key=${p.label} class=${p.value ? 'an-split__part' : 'an-split__part is-none'} data-tone=${p.tone} style=${{ flexGrow: Math.max(p.value / total, 0.001) }}
        title=${`${p.label}: ${num(p.value)}, ${pct(p.value / total)}, ${p.note}`}>
      <strong>${num(p.value)}</strong><span>${p.label}</span><small>${p.note}</small>
    </div>`)}
  </div>`;
}

/** Money over time as columns. Point at one, tap it or use the arrow keys to read it; the best one is always labelled. */
function Raised({ chart, when }) {
  const [hi, setHi] = useState(null);
  const { points, bucket } = chart;
  const top = Math.max(0, ...points.map((p) => p.y));
  const best = points.findIndex((p) => p.y === top);
  const at = hi !== null && points[hi] ? hi : best;
  const cur = points[at];
  const few = points.length <= 13;
  const every = few ? 1 : Math.ceil(points.length / 6);
  const nameOf = (p) => (bucket === 'week' ? `Week of ${p.label}` : bucket === 'month' ? p.label : date(`${p.x}T12:00:00Z`));
  const onKey = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = e.currentTarget.children[Math.max(0, Math.min(points.length - 1, at + step))];
    if (next) next.focus();
  };
  return html`<${Tile} title=${`Raised per ${bucket}`} icon="chart-line" tone="sky" href="/fundraising"
      aside=${top > 0 && html`<p class="an-read" aria-live="polite">${hi === null ? 'Best: ' : ''}${nameOf(cur)} <b>${money(cur.y)}</b></p>`}>
    ${top > 0 ? html`<div class=${few ? 'an-cols is-few' : 'an-cols'} role="group" aria-label=${`Raised per ${bucket} ${when}`} onKeyDown=${onKey} onPointerLeave=${() => setHi(null)}>
      ${points.map((p, i) => html`<button type="button" key=${p.x} class=${`an-col ${at === i ? 'is-on' : ''}`} tabindex=${at === i ? 0 : -1}
          aria-label=${`${nameOf(p)}: ${money(p.y)}`} onPointerEnter=${() => setHi(i)} onFocus=${() => setHi(i)} onBlur=${() => setHi(null)} onClick=${() => setHi(i)}>
        <span class="an-col__plot"><span class="an-col__bar" style=${{ height: `${Math.max(0, p.y / top) * 100}%` }}>
          ${(few || i === at) && p.y > 0 && html`<b>${moneyCompact(p.y)}</b>`}</span></span>
        <span class="an-col__x">${i % every === 0 ? p.label : ''}</span>
      </button>`)}
    </div>` : html`<p class="an-empty">No gifts ${when} yet. The chart fills in as gifts arrive.</p>`}
  <//>`;
}

function Audience({ a, href }) {
  return html`<${Tile} title="Audience" icon="users" tone="lavender" href=${href}
      aside=${html`<p class="an-read">Right now, ${plural(a.people, 'person', 'people')}</p>`}>
    ${a.people ? html`<div class="an-two">
      <div><h3 class="an-mini">Who you can reach</h3>
        <${Bars} tone="lavender" format=${num} max=${a.people} rows=${[
        { label: 'Can be texted', value: a.can_text, note: 'has a phone, said yes to texts' },
        { label: 'Can be emailed', value: a.can_email, note: 'has an email, not unsubscribed' },
        { label: 'Opted out of texts', value: a.opted_out_texts },
        { label: 'Unsubscribed from email', value: a.opted_out_emails },
      ]} /></div>
      <div><h3 class="an-mini">Top cities</h3>
        <${Bars} tone="rose" format=${num} empty="No cities on file yet." rows=${a.cities.map((c) => ({ label: c.state ? `${c.city}, ${c.state}` : c.city, value: c.people }))} /></div>
    </div>` : html`<p class="an-empty">Nobody on the list yet. Add people to see who you can text and email.</p>`}
  <//>`;
}
