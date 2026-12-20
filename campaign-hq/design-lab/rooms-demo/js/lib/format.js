// Formatting. Money is integer cents in data.
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const n0 = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export const money = (c) => usd0.format(Math.round(c / 100));
export const moneyExact = (c) => usd2.format(c / 100);
export const moneyCompact = (c) => '$' + compact.format(c / 100);
export const num = (n) => n0.format(n);
export const pct = (f, d = 0) => (f * 100).toFixed(d) + '%';
export const delta = (f) => (f > 0 ? '+' : f < 0 ? '\u2212' : '') + Math.abs(Math.round(f * 100)) + '%';
const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const date = (iso) => { const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : '')); return mon[d.getMonth()] + ' ' + d.getDate(); };
export const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export function relTime(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}
export const plural = (n, w, p) => num(n) + ' ' + (n === 1 ? w : p || w + 's');
export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
