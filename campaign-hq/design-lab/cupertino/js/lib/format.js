// Formatting helpers. Money is always integer cents in data.
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const n0 = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const dShort = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const dLong = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const tShort = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

export const money = (cents) => usd0.format(Math.round(cents / 100));
export const moneyExact = (cents) => usd2.format(cents / 100);
export const moneyCompact = (cents) => '$' + compact.format(cents / 100);
export const num = (n) => n0.format(n);
export const pct = (f, digits = 0) => `${(f * 100).toFixed(digits)}%`;
export const delta = (f) => `${f > 0 ? '+' : f < 0 ? '\u2212' : ''}${Math.abs(Math.round(f * 100))}%`;
const asDate = (iso) => (iso instanceof Date ? iso : new Date(iso.length === 10 ? iso + 'T12:00:00' : iso));
export const date = (iso) => dShort.format(asDate(iso));
export const dateLong = (iso) => dLong.format(asDate(iso));
export const time = (iso) => tShort.format(asDate(iso));
export const dateTime = (iso) => `${date(iso)}, ${time(iso)}`;
export function relTime(iso, now = Date.now()) {
  const s = Math.max(0, (now - asDate(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
export const plural = (n, word, many = word + 's') => `${num(n)} ${n === 1 ? word : many}`;
export const initials = (name = '') => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
