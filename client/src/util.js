import { workspace } from './api.js';
export const currencyKey = () => `lr_currency_${workspace.get() || 'default'}`;
export const money = n => new Intl.NumberFormat(undefined, { style: 'currency', currency: localStorage.getItem(currencyKey()) || 'USD', maximumFractionDigits: 0 }).format(Number(n) || 0);
export const today = () => new Date().toISOString().slice(0, 10);
export const localDateTime = d => { const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return x.toISOString().slice(0, 16); };
export const ago = iso => {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
export const duration = hours => {
  if (hours === null || hours === undefined) return '—';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${Math.round(hours * 10) / 10} h`;
  return `${Math.round(hours / 24)} days`;
};
