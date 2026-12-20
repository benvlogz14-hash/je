// Formatting helpers from the contract. Money is integer cents in data.
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const n0 = new Intl.NumberFormat('en-US');

export const money = (cents) => usd0.format(Math.round(cents / 100));
export const moneyExact = (cents) => usd2.format(cents / 100);
export function moneyCompact(cents) {
  const d = cents / 100;
  if (Math.abs(d) >= 1e6) return '$' + (d / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (Math.abs(d) >= 1e3) return '$' + (d / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return usd0.format(d);
}
export const num = (n) => n0.format(n);
export const pct = (f, digits = 0) => (f * 100).toFixed(digits) + '%';
export const delta = (f) => (f >= 0 ? '+' : '\u2212') + Math.round(Math.abs(f) * 100) + '%';
export const plural = (n, word, many = word + 's') => `${num(n)} ${n === 1 ? word : many}`;
export function relTime(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return `${Math.round(s / 86400)} days ago`;
}
const d1 = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const t1 = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
export const date = (iso) => d1.format(new Date(iso.length === 10 ? iso + 'T12:00:00' : iso));
export const time = (iso) => t1.format(new Date(iso));
export { initials } from '/js/ui/base.js';
