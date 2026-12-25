import { regionalLocale } from './locales/messages.ts';
export const api = '/api/v1';
export function query(path: string, params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  return path + '?' + q;
}
const numbers = { 'fr-FR': new Intl.NumberFormat('fr-FR'), 'en-US': new Intl.NumberFormat('en-US') };
export const number = (n: number | undefined) => numbers[regionalLocale()].format(n || 0);
export const date = (n: number | undefined) =>
  n
    ? new Intl.DateTimeFormat(regionalLocale(), { day: '2-digit', month: 'short', year: 'numeric' }).format(
        n,
      )
    : '—';
