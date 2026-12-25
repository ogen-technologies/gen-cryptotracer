import { regionalLocale } from './messages.ts';
export function formatBytes(n: number | null) {
  if (n == null) return '—';
  const power = Math.min(3, Math.max(0, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024))));
  return (
    new Intl.NumberFormat(regionalLocale(), { maximumFractionDigits: 1 }).format(
      n / 1024 ** power,
    ) +
    ' ' +
    (regionalLocale().startsWith('fr') ? ['o', 'Kio', 'Mio', 'Gio'] : ['B', 'KiB', 'MiB', 'GiB'])[
      power
    ]
  );
}
