// Fundraising, Ref codes (/fundraising/refcodes): what each link tag raised, what it cost and what came back for each
// dollar, with names and costs you can edit, and the ActBlue link builder (page, tag, amount, monthly, Express Lane)
// that makes a tracked short link and a QR code. Data from /api/fundraising/refcodes, /links (crates/fundraising).

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import {
  Page, Section, Card, Button, Badge, EmptyState, Skeleton, Table, List, ListRow, Sheet, Field, Input, Textarea, Select,
  MoneyInput, DateInput, Toggle, Callout, CopyButton, DateRange, Chip, IconButton, Stat, Grid, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { Sparkline, LineChart } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { money, moneyExact, num, pct, date, plural, todayKey } from '/js/lib/format.js';
import { LIVE, useRange, TagName, ChannelBadge, CHANNELS, Ago, LoadError, slugCode, axisMoney, headBits } from './shared.js';

const ratio = (r) => (r === null || r === undefined ? null : `$${Number(r).toFixed(2)}`);

export default function RefCodesPage() {
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const route = useRoute();
  const canEdit = s.can('edit_fundraising');
  const { range, setRange, params } = useRange();
  const [hidden, setHidden] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  const [sort, setSort] = useState({ key: 'raised_cents', dir: 'desc' });
  const [open, setOpen] = useState(null);
  const building = route.query && route.query.build === '1';
  const q = useApi('/api/fundraising/refcodes', { params: { ...params, archived: hidden ? 1 : undefined }, live: LIVE });
  const phone = usePhone();
  const all = q.data ? q.data.items : [];
  const quiet = all.filter((r) => !r.raised_cents && !r.gifts && !r.cost_cents);
  const items = showEmpty ? [...all] : all.filter((r) => r.raised_cents || r.gifts || r.cost_cents);
  items.sort((a, b) => {
    const av = a[sort.key] ?? -1; const bv = b[sort.key] ?? -1;
    const c = typeof av === 'string' ? String(av).localeCompare(String(bv)) : av - bv;
    return sort.dir === 'asc' ? c : -c;
  });
  const totals = all.reduce((t, r) => ({
    raised: t.raised + (r.code ? r.raised_cents : 0), plain: t.plain + (r.code ? 0 : r.raised_cents),
    cost: t.cost + (r.cost_cents || 0), unlabeled: t.unlabeled + (r.code && !r.has_label ? 1 : 0),
  }), { raised: 0, plain: 0, cost: 0, unlabeled: 0 });

  const columns = [
    { key: 'label', label: 'Link tag', sortable: true, render: (r) => html`<${TagName} label=${r.label} code=${r.code} hasLabel=${r.has_label} />` },
    { key: 'channel', label: 'Where', render: (r) => html`<${ChannelBadge} channel=${r.channel} />` },
    { key: 'raised_cents', label: 'Money raised', num: true, sortable: true, render: (r) => html`<strong>${money(r.raised_cents)}</strong>` },
    { key: 'gifts', label: 'Gifts', num: true, sortable: true, render: (r) => num(r.gifts) },
    { key: 'donors', label: 'People', num: true, sortable: true, render: (r) => num(r.donors) },
    { key: 'avg_cents', label: 'Average gift', num: true, sortable: true, render: (r) => money(r.avg_cents) },
    { key: 'clicks', label: 'Clicks', num: true, sortable: true, render: (r) => (r.clicks ? num(r.clicks) : '') },
    { key: 'cost_cents', label: 'Cost', num: true, sortable: true, render: (r) => (r.cost_cents ? money(r.cost_cents) : '') },
    { key: 'return_ratio', label: 'Back per $1', num: true, sortable: true, render: (r) => (r.return_ratio !== null && r.return_ratio !== undefined ? html`<${Badge} tone=${r.return_ratio >= 1 ? 'good' : 'warn'}>${ratio(r.return_ratio)}<//>` : '') },
    { key: 'trend', label: 'Trend', render: (r) => html`<${Sparkline} values=${r.trend} tone="mint" width=${84} height=${26} />` },
  ];

  return html`<${Page} title="Link tags" subtitle="What each ActBlue link raised after refunds, and what it cost" wide
    ...${headBits(phone, canEdit && html`<${Button} variant="primary" icon="link" onClick=${() => setQuery({ build: building ? null : '1' })}>${building ? 'Close the link builder' : 'Make a donate link'}<//>`,
      html`<${DateRange} value=${range} onChange=${setRange} />`)}>
    <div class="fr-page">
      ${building && canEdit && html`<${LinkBuilder} onClose=${() => setQuery({ build: null })} />`}
      <${Grid} cols=${3} min=${200}>
        <${Stat} filled tone="mint" label="Money raised through link tags" value=${q.data ? money(totals.raised) : null} loading=${!q.data}
          sub=${q.data ? (totals.plain ? `Plus ${money(totals.plain)} from links with no tag` : totals.raised ? 'Every gift came through a tagged link' : 'No gifts in these dates') : ''} />
        <${Stat} label="Spent on tagged links" value=${q.data ? money(totals.cost) : null} loading=${!q.data} icon="receipt" tone="peach"
          sub=${totals.cost ? `${ratio(totals.raised / totals.cost)} back for each $1` : 'Add costs to see what came back'} />
        <${Stat} label="Tags with no name" value=${q.data ? num(totals.unlabeled) : null} loading=${!q.data} icon="tag" tone="butter"
          sub=${totals.unlabeled ? 'Give them a name so everyone knows what they are' : 'Every tag has a name'} />
      <//>
      <${Card} flush title="Every link tag" subtitle="Click one to name it, add costs and see its links"
        action=${html`<div class="fr-headbar">
          ${quiet.length > 0 && html`<${Chip} selected=${showEmpty} onClick=${() => setShowEmpty(!showEmpty)} icon="eye">${showEmpty ? 'Hide tags with no gifts' : `Show ${plural(quiet.length, 'tag')} with no gifts`}<//>`}
          <${Chip} selected=${hidden} onClick=${() => setHidden(!hidden)} icon="archive">Show hidden<//></div>`}>
        ${q.error && !q.data ? html`<${LoadError} error=${q.error} reload=${q.reload} what="the link tags" />`
          : phone ? html`<${List} inset=${false}>
              ${q.loading && !q.data ? html`<div class="fr-pad"><${Skeleton} lines=${6} /></div>` : items.length === 0 ? html`<${EmptyState} icon="tag" title="No link tags in these dates" />`
                : items.map((r) => html`<${ListRow} key=${r.code || 'none'} title=${r.code ? (r.has_label ? r.label : r.code) : 'No link tag'}
                    subtitle=${`${plural(r.gifts, 'gift')}, ${r.return_ratio !== null && r.return_ratio !== undefined ? `${ratio(r.return_ratio)} back per $1` : r.code || 'plain links'}`}
                    value=${money(r.raised_cents)} chevron onClick=${() => setOpen(r.code || 'none')} />`)}
            <//>`
          : html`<${Table} columns=${columns} rows=${items} rowKey=${(r) => r.code || 'none'} loading=${q.loading && !q.data} sort=${sort} onSort=${setSort}
              onRowClick=${(r) => setOpen(r.code || 'none')} caption="Money raised by link tag"
              empty=${html`<${EmptyState} icon="tag" title="No link tags in these dates">Pick a longer stretch, or make a donate link with a tag.<//>`} />`}
      <//>
      <${RecentLinks} />
    </div>
    ${open && html`<${RefSheet} code=${open} params=${params} canEdit=${canEdit} onClose=${() => setOpen(null)} onChanged=${q.reload} />`}
  <//>`;
}

function RefSheet({ code, params, canEdit, onClose, onChanged }) {
  const d = useApi(`/api/fundraising/refcodes/${encodeURIComponent(code)}`, { params, live: LIVE });
  const rc = d.data && d.data.refcode;
  const [f, setF] = useState(null);
  const [cost, setCost] = useState({ amount_cents: null, date: todayKey(), note: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (rc && !f) setF({ label: rc.has_label ? rc.label : '', channel: rc.channel || '', campaign: rc.campaign || '', notes: rc.notes || '' }); }, [rc]);
  const real = code !== 'none';
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/fundraising/refcodes/${encodeURIComponent(code)}`, f);
      toast('Saved.', { tone: 'good' }); onChanged(); d.reload();
    } finally { setBusy(false); }
  };
  const hide = async () => {
    await api.patch(`/api/fundraising/refcodes/${encodeURIComponent(code)}`, { archived: !rc.archived });
    toast(rc.archived ? 'Brought back.' : 'Hidden. Gifts still count.'); onChanged(); onClose();
  };
  const addCost = async () => {
    if (!cost.amount_cents) { toast('Type how much it cost.', { tone: 'warn' }); return; }
    await api.post(`/api/fundraising/refcodes/${encodeURIComponent(code)}/costs`, cost);
    setCost({ ...cost, amount_cents: null, note: '' }); toast('Cost added.', { tone: 'good' }); d.reload(); onChanged();
  };
  const delCost = async (c) => {
    if (!(await confirm({ title: 'Remove this cost?', body: `${money(c.amount_cents)} on ${date(c.date)}`, confirmLabel: 'Remove', danger: true }))) return;
    await api.del(`/api/fundraising/refcodes/costs/${c.id}`); d.reload(); onChanged();
  };
  const ser = d.data && d.data.series;
  return html`<${Sheet} open onClose=${onClose} size="lg" title=${rc ? (real ? (rc.has_label ? rc.label : code) : 'Gifts with no link tag') : 'Link tag'}
    subtitle=${real ? html`<code class="fr-code">${code}</code>` : 'Gifts from plain links'}
    footer=${canEdit && real && f && html`${rc && html`<${Button} variant="ghost" icon="archive" onClick=${hide}>${rc.archived ? 'Bring back' : 'Hide'}<//>`}
      <${Button} onClick=${onClose}>Close<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>`}>
    ${d.error && !d.data ? html`<${LoadError} error=${d.error} reload=${d.reload} />` : !d.data ? html`<${Skeleton} lines=${8} />` : html`<div class="fr-detail">
      <${Grid} cols=${3} min=${140}>
        <${Stat} label="Money raised" value=${money(rc.raised_cents)} />
        <${Stat} label="Gifts" value=${num(rc.gifts)} sub=${`${plural(rc.donors, 'person', 'people')}`} />
        <${Stat} label="Back per $1" value=${rc.return_ratio !== null && rc.return_ratio !== undefined ? ratio(rc.return_ratio) : 'None'} sub=${rc.cost_cents ? `Cost ${money(rc.cost_cents)}` : 'No costs added'} />
      <//>
      ${ser && ser.cents.some((c) => c > 0) && html`<${LineChart} height=${180} yFormat=${axisMoney} label="Money raised over time"
        series=${[{ name: 'Money raised', points: ser.cents.map((c, i) => ({ x: date(ser.buckets[i]), y: c })) }]} />`}
      ${real && canEdit && f && html`<div class="fr-form">
        <${Field} label="Name" hint="What this tag is, in plain words."><${Input} value=${f.label} onInput=${(v) => setF({ ...f, label: v })} placeholder="Instagram bio link" /><//>
        <div class="fr-form__row">
          <${Field} label="Where it was shared"><${Select} value=${f.channel} placeholder="Pick one" onChange=${(v) => setF({ ...f, channel: v })} options=${CHANNELS} /><//>
          <${Field} label="Group" optional><${Input} value=${f.campaign} onInput=${(v) => setF({ ...f, campaign: v })} placeholder="December push" /><//>
        </div>
        <${Field} label="Notes" optional><${Textarea} value=${f.notes} rows=${2} onInput=${(v) => setF({ ...f, notes: v })} /><//>
      </div>`}
      ${real && html`<${Section} title="What it cost" subtitle="Ad buys, printing, postage">
        ${d.data.costs.length === 0 ? html`<p class="fr-muted">No costs yet.</p>` : html`<ul class="fr-costs">${d.data.costs.map((c) => html`<li key=${c.id}>
          <span><strong>${moneyExact(c.amount_cents)}</strong> on ${date(c.date)}${c.note ? `, ${c.note}` : ''}</span>
          ${canEdit && html`<${IconButton} icon="trash-2" label="Remove this cost" size="sm" onClick=${() => delCost(c)} />`}</li>`)}</ul>`}
        ${canEdit && html`<div class="fr-form__row">
          <${Field} label="Amount"><${MoneyInput} cents=${cost.amount_cents} onChange=${(v) => setCost({ ...cost, amount_cents: v })} /><//>
          <${Field} label="Date"><${DateInput} value=${cost.date} onChange=${(v) => setCost({ ...cost, date: v })} /><//>
          <${Field} label="What for" optional><${Input} value=${cost.note} onInput=${(v) => setCost({ ...cost, note: v })} placeholder="Boosted post" /><//>
        </div>
        <div><${Button} icon="plus" onClick=${addCost}>Add cost<//></div>`}
      <//>`}
      ${d.data.forms.length > 0 && html`<${Section} title="Donate pages used">
        <${List}>${d.data.forms.map((fm) => html`<${ListRow} key=${fm.form_name || 'x'} title=${fm.form_name || 'Unknown page'} value=${money(fm.raised_cents)} subtitle=${plural(fm.gifts, 'gift')} />`)}<//>
      <//>`}
      ${d.data.links.length > 0 && html`<${Section} title="Short links with this tag">
        <${List}>${d.data.links.map((l) => html`<${ListRow} key=${l.id} title=${l.label || l.short_url} subtitle=${`${plural(l.clicks, 'click')}, made ${date(l.created_at)}`}
          trailing=${html`<${CopyButton} text=${l.short_url} label="Copy link" />`} />`)}<//>
      <//>`}
    </div>`}
  <//>`;
}

function LinkBuilder({ onClose }) {
  const forms = useApi('/api/fundraising/link-forms');
  const [f, setF] = useState({ form: '', refcode: '', amount_cents: null, amounts: '', recurring: false, express: false, label: '', channel: '' });
  const [preview, setPreview] = useState(null);
  const [err, setErr] = useState(null);
  const [made, setMade] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  useEffect(() => {
    if (!f.form && forms.data && forms.data.items.length) setF((o) => ({ ...o, form: forms.data.items[0].url }));
  }, [forms.data]);
  const spec = () => ({
    form: f.form, refcode: f.refcode || null, amount_cents: f.amount_cents || null, recurring: f.recurring, express: f.express && !!f.amount_cents,
    amounts: f.amounts.split(/[,\s]+/).map((x) => Math.round(Number(x.replace(/[^0-9.]/g, '')) * 100)).filter((x) => x > 0),
    label: f.label || null, channel: f.channel || null,
  });
  useEffect(() => {
    clearTimeout(timer.current);
    if (!f.form) return undefined;
    const sp = spec();
    const local = f.express && !f.amount_cents ? 'Express Lane links need an amount.'
      : sp.amounts.length > 8 ? 'Use at most eight amount buttons.'
      : sp.amounts.some((a) => a < 100 || a > 100000000) || (sp.amount_cents && (sp.amount_cents < 100 || sp.amount_cents > 100000000)) ? 'Amounts need to be between $1 and $1,000,000.'
      : !/^https?:\/\//.test(f.form) && !/^[A-Za-z0-9_-]+$/.test(f.form) ? 'Pick an ActBlue page from the list, or paste its address.' : null;
    if (local) { setPreview(null); setErr(local); return undefined; }
    timer.current = setTimeout(() => {
      api.post('/api/fundraising/links/build', sp, { quiet: true }).then((r) => { setPreview(r.url); setErr(null); }, (e) => { setPreview(null); setErr(e.message); });
    }, 250);
    return () => clearTimeout(timer.current);
  }, [JSON.stringify(f)]);
  const set = (k) => (v) => { setF((o) => ({ ...o, [k]: v })); setMade(null); };
  const make = async () => {
    setBusy(true);
    try { const r = await api.post('/api/fundraising/links', spec()); setMade(r); toast('Link made.', { tone: 'good' }); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const options = forms.data ? forms.data.items.map((x) => ({ value: x.url, label: x.name })) : [];
  return html`<${Card} title="Make a donate link" subtitle="Pick the page and a tag. You get a short link that counts clicks, and a QR code."
    action=${html`<${IconButton} icon="x" label="Close the link builder" onClick=${onClose} />`}>
    <div class="fr-builder">
      <div class="fr-form">
        <${Field} label="ActBlue page">${forms.loading && !forms.data ? html`<${Skeleton} h=${40} />`
          : options.length ? html`<${Select} value=${f.form} onChange=${set('form')} options=${options} />`
          : html`<${Input} value=${f.form} onInput=${set('form')} placeholder="https://secure.actblue.com/donate/your-page" />`}<//>
        <${Field} label="Link tag (ref code)" hint="Lower case letters, numbers, dashes and underscores. For example ig_bio or dec_email.">
          <${Input} value=${f.refcode} onInput=${(v) => set('refcode')(slugCode(v))} placeholder="ig_bio" /><//>
        <${Field} label="Name for the tag" optional><${Input} value=${f.label} onInput=${set('label')} placeholder="Instagram bio link" /><//>
        <div class="fr-form__row">
          <${Field} label="Amount picked for them" optional><${MoneyInput} cents=${f.amount_cents} onChange=${set('amount_cents')} placeholder="25" /><//>
          <${Field} label="Where it will be shared" optional><${Select} value=${f.channel} placeholder="Pick one" onChange=${set('channel')} options=${CHANNELS} /><//>
        </div>
        <${Field} label="Amount buttons" optional hint="Up to eight, with commas: 10, 25, 50, 100"><${Input} value=${f.amounts} onInput=${set('amounts')} placeholder="10, 25, 50, 100" /><//>
        <${Toggle} checked=${f.recurring} onChange=${set('recurring')} label="Make it monthly" hint="Ticks the monthly box for them. They can still untick it." />
        <${Toggle} checked=${f.express && !!f.amount_cents} disabled=${!f.amount_cents} onChange=${set('express')} label="Express Lane"
          hint=${f.amount_cents ? 'People saved with ActBlue Express give in one tap.' : 'Pick an amount first: Express Lane gives that amount in one tap.'} />
      </div>
      <div class="fr-result">
        <h3 class="hq-section__title">The address</h3>
        ${err ? html`<${Callout} tone="warn">${err}<//>` : html`<p class="fr-url">${preview || 'Pick a page to see the address.'}</p>`}
        ${preview && html`<div class="fr-row"><${CopyButton} text=${preview} label="Copy the address" />
          <${Button} size="sm" variant="ghost" icon="external-link" href=${preview}>Open it<//></div>`}
        <${Button} variant="primary" icon="link-2" loading=${busy} disabled=${!f.refcode || !!err} onClick=${make}>Make the tracked link<//>
        ${!f.refcode && html`<p class="fr-small">A tracked link needs a tag, so you can see what it raised.</p>`}
        ${made && html`<${Callout} tone="good" title="Your link is ready">
          <div class="fr-result">
            <span class="fr-short">${made.short_url}</span>
            <div class="fr-row"><${CopyButton} text=${made.short_url} label="Copy short link" /></div>
            <div class="fr-qr">
              <img src=${made.qr_svg} alt=${`QR code for ${made.short_url}`} width="144" height="144" />
              <div class="fr-row">
                <${Button} size="sm" icon="download" href=${made.qr_png} download=${`qr-${f.refcode}.png`}>QR code picture<//>
                <${Button} size="sm" variant="ghost" icon="file-down" href=${made.qr_svg} download=${`qr-${f.refcode}.svg`}>For printing<//>
              </div>
            </div>
          </div>
        <//>`}
      </div>
    </div>
  <//>`;
}

function RecentLinks() {
  const q = useApi('/api/fundraising/links', { live: LIVE });
  const items = q.data ? q.data.items : [];
  if (q.loading && !q.data) return null;
  return html`<${Section} title="Donate links you made" subtitle="Short links count clicks; gifts count once ActBlue reports them">
    ${items.length === 0 ? html`<${EmptyState} icon="link" title="No tracked links yet">Make one with the link builder above.<//>`
      : html`<${Card} flush><${List} inset=${false}>${items.map((l) => html`<${ListRow} key=${l.id} title=${l.label || l.refcode}
          subtitle=${html`<span class="fr-code">${l.short_url}</span>, ${plural(l.clicks, 'click')}, ${money(l.raised_cents)} from ${plural(l.gifts, 'gift')}`}
          trailing=${html`<${CopyButton} text=${l.short_url} label="Copy" />`} />`)}<//><//>`}
  <//>`;
}
