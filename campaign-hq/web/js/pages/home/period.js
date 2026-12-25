// The Week / Month / Quarter / Year switch on Home and Analytics. One choice for both, remembered on this browser.

import { html, useState } from '/js/lib/html.js';
import { Segmented } from '/js/ui/index.js';

const KEY = 'hq.period';
const OPTIONS = [
  { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' }, { value: 'year', label: 'Year' },
];

function saved() {
  try {
    const v = localStorage.getItem(KEY);
    return OPTIONS.some((o) => o.value === v) ? v : 'month';
  } catch { return 'month'; }
}

/** `[period, choose]`. */
export function usePeriod() {
  const [period, set] = useState(saved);
  return [period, (v) => {
    set(v);
    try { localStorage.setItem(KEY, v); } catch { /* private window: the choice lasts until the page closes */ }
  }];
}

export function PeriodSwitch({ value, onChange }) {
  return html`<${Segmented} size="sm" label="Show numbers for" value=${value} onChange=${onChange} options=${OPTIONS} class="period-switch" />`;
}

/** "Compared with the same days last month", from the reply's `period`. */
export const comparedWith = (p) => `Compared with the same stretch of ${p.compare_label}`;

// Fundraising's report dates (the key fundraising/shared.js reads), so a money number opens on the same stretch.
const RANGES = { month: 'mtd', quarter: 'qtd', year: 'ytd' };
export function showSameOnFundraising(p) {
  const range = RANGES[p.key] ? { preset: RANGES[p.key] } : { preset: 'custom', from: p.from, to: p.to };
  try { sessionStorage.setItem('hq.fundraising.range', JSON.stringify(range)); } catch { /* private window */ }
}

/** `onClickCapture` for a block of numbers: any link in it that goes to Fundraising keeps the stretch on screen. */
export const carryPeriod = (p) => (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (a && /^\/fundraising(\/refcodes)?(\?|$)/.test(a.getAttribute('href'))) showSameOnFundraising(p);
};
