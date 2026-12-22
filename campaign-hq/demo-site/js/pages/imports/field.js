// Fundraising, Field and imports (/fundraising/field): the field numbers from imported VAN, NGP and texting exports
// (doors knocked this week, contacts by result, people knocked who then gave), a drop zone for new exports, recent
// imports and the people who did not match anyone yet. Counts are open to everyone with view_money; names of people
// need view_donors and importing needs edit_fundraising. Also exports `FieldCard` for the Fundraising overview.

import { html } from '../../lib/html.js';
import { Page, Section, Grid, Card, Stat, Badge, Button, Skeleton, EmptyState, Stack, List, ListRow } from '../../ui/index.js';
import { useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { money, num, plural, relTime, date } from '../../lib/format.js';
import { ImportDrop, RecentImports, Unmatched } from './importer.js';

/** The Field card: doors this week, results, knocked then gave. `compact` for the overview. */
export function FieldCard({ compact }) {
  useCss('/css/pages/imports.css');
  const r = useApi('/api/imports/field', { live: ['imports.events.*', 'actblue.contributions.*'] });
  const f = r.data;
  if (r.error) return null;
  if (!f) return html`<${Card} title="Field"><${Skeleton} lines=${4} /><//>`;
  if (!f.has_data) {
    return html`<${Card} title="Field" icon="door-open" iconTone="sky">
      <p class="imp-muted">Door knocks, calls and texts show here once you import an export from VAN or a texting tool.</p>
      <${Button} href="/fundraising/field" icon="upload">Import an export<//>
    <//>`;
  }
  const max = Math.max(1, ...f.by_result.map((x) => x.n));
  return html`<${Card} class="imp-field" title="Field" icon="door-open" iconTone="sky"
    subtitle=${f.last_import_at ? `From imported exports, last ${relTime(f.last_import_at)}` : 'From imported exports'}
    action=${compact && html`<${Button} size="sm" variant="ghost" href="/fundraising/field">Open<//>`}>
    <div class="imp-field__grid">
      <${Stat} label="Doors knocked this week" value=${num(f.doors_week)} sub=${`Since Monday, ${date(f.week_start)}. Last week: ${num(f.doors_last_week)}`} />
      <${Stat} label="Knocked, then gave" value=${num(f.knocked_then_gave)}
        sub=${f.knocked_then_gave ? `${money(f.knocked_then_gave_cents)} on ActBlue after a knock` : `Of ${plural(f.knocked_people, 'person', 'people')} knocked`} />
    </div>
    <div class="imp-field__results">
      <h3 class="imp-h4">Contacts by result, last 30 days</h3>
      ${f.by_result.length === 0 ? html`<p class="imp-muted">No results recorded.</p>` : f.by_result.slice(0, compact ? 4 : 8).map((x) => html`<div class="imp-bar" key=${x.result}>
        <span class="imp-bar__label" title=${x.result}>${x.result}</span>
        <span class="imp-bar__track" role="img" aria-label=${`${x.result}: ${x.n}`}><span class="imp-bar__fill" style=${{ width: `${Math.max(2, Math.round((x.n / max) * 100))}%` }}></span></span>
        <span class="imp-bar__n">${num(x.n)}</span>
      </div>`)}
      ${!compact && f.by_kind.length > 0 && html`<${Stack} row gap=${2} wrap>${f.by_kind.map((k) => html`<${Badge} key=${k.kind} tone="slate">${k.label}: ${num(k.n)}<//>`)}<//>`}
    </div>
    ${!compact && f.people.length > 0 && html`<div>
      <h3 class="imp-h4">People who gave after a knock</h3>
      <${List} inset=${false}>${f.people.map((p) => html`<${ListRow} key=${p.donor_id} title=${p.name} href=${`/fundraising/donors/${p.donor_id}`} chevron
        subtitle=${`Knocked ${date(p.first_knock)}, gave ${date(p.first_gift)}`} value=${money(p.cents)} />`)}<//>
    </div>`}
  <//>`;
}

export default function FieldPage() {
  useCss('/css/pages/imports.css');
  const s = useSession();
  const canImport = s.can('edit_fundraising');
  const canPeople = s.can('view_donors');
  return html`<${Page} title="Field and imports" subtitle="Door knocks, calls, texts and NGP gifts from your other tools, next to the money.">
    <div class="imp-page">
      <${FieldCard} />
      ${canImport && html`<${Section} title="Bring in an export" subtitle="From VAN, NGP, Switchboard, Scale to Win or any list."
        action=${s.can('manage_connections') && html`<${Button} size="sm" variant="ghost" href="/settings/connections/imports">Automatic pick-up and more<//>`}>
        <${ImportDrop} />
      <//>`}
      <${Grid} cols=${2} min=${320}>
        ${canImport && html`<${Section} title="Recent imports"><${Card}><${RecentImports} /><//><//>`}
        ${canPeople && html`<${Section} title="Not matched yet"><${Card}><${Unmatched} /><//><//>`}
      <//>
      ${!canImport && !canPeople && html`<${EmptyState} icon="lock" title="Only the numbers are open to you">Names stay with the people who work with donors.<//>`}
      <p class="imp-muted imp-small">Campaign HQ only reads these exports. NGP stays where compliance reports are filed and mass email is sent; nothing here changes VAN or NGP.</p>
    </div>
  <//>`;
}
