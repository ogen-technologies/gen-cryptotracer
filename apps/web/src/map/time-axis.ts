import { regionalLocale, translate } from '../locales/messages.ts';
import { timeColumnX, timeTickX, type TimeAxis } from './chronological-plan.ts';
import type { Projection, ViewportArea } from './geometry.ts';

interface LabelSpan { start: number; end: number; label: string }
interface PeriodLabels extends LabelSpan { ticks: LabelSpan[]; undated: boolean }
const cache = new WeakMap<TimeAxis, { locale: string; range: string; periods: PeriodLabels[]; details: boolean }>();
const dayMs = 86400000;
export function timeAxisLabels(axis: TimeAxis) {
  const locale = regionalLocale(), previous = cache.get(axis);
  if (previous?.locale === locale) return previous;
  const [first, last] = axis.extent ?? [];
  const calendar: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' };
  const day = new Intl.DateTimeFormat(locale, calendar);
  const sameDay = first !== undefined && last !== undefined && day.format(first) === day.format(last);
  const sameYear = first !== undefined && last !== undefined && new Date(first).getUTCFullYear() === new Date(last).getUTCFullYear();
  const clock: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  if (axis.unit === 'millisecond' || axis.unit === 'second') clock.second = '2-digit';
  if (axis.unit === 'millisecond') clock.fractionalSecondDigits = 3;
  const options = axis.unit === 'year' ? { year: 'numeric' } as const
    : axis.unit === 'month' ? { month: 'short', year: 'numeric' } as const
    : axis.unit === 'day' || axis.unit === 'week' ? sameYear ? { month: 'short', day: 'numeric' } as const : calendar
    : sameDay ? clock : { ...calendar, ...clock };
  const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  const range = first === undefined || last === undefined ? '' : day.formatRange(first, last);
  const periods: PeriodLabels[] = [];
  let details = false;
  for (let i = 0; i < axis.columns.length;) {
    const column = axis.columns[i];
    let end = i + 1;
    while (end < axis.columns.length && axis.columns[end]?.period === column?.period) end++;
    const label = !column ? translate('Sans date') : axis.unit === 'week'
      ? formatter.formatRange(column.period, Math.min(column.period + 6 * dayMs, 8640000000000000))
      : formatter.format(column.period);
    const ticks: LabelSpan[] = [];
    if (column && end > i + 1) {
      const opts: Intl.DateTimeFormatOptions = { ...clock, timeZone: 'UTC' };
      if (Math.floor(column.first / dayMs) !== Math.floor(axis.columns[end - 1]!.last / dayMs)) {
        opts.day = 'numeric'; opts.month = 'short';
      }
      for (let j = i + 1; j < end; j++) {
        const a = axis.columns[j - 1]!.first, b = axis.columns[j]!.first;
        if (a === b) continue;
        if (Math.floor(a / 60000) === Math.floor(b / 60000)) opts.second = '2-digit';
        if (Math.floor(a / 1000) === Math.floor(b / 1000)) opts.fractionalSecondDigits = 3;
      }
      const detail = new Intl.DateTimeFormat(locale, opts);
      for (let j = i; j < end;) {
        let stop = j + 1;
        while (stop < end && axis.columns[stop]!.first === axis.columns[j]!.first) stop++;
        const text = detail.format(axis.columns[j]!.first);
        if (text !== label) ticks.push({ start: j, end: stop - 1, label: text });
        j = stop;
      }
    }
    details ||= ticks.length > 0;
    periods.push({ start: i, end: end - 1, label, undated: !column, ticks });
    i = end;
  }
  const result = { locale, range, periods, details };
  cache.set(axis, result);
  return result;
}

const screenX = (v: Projection, worldX: number) => v.cx + worldX * v.scale * v.horizontal;
export const timeAxisHeight = (axis: TimeAxis) => timeAxisLabels(axis).details ? 38 : 22;
function clip(ctx: CanvasRenderingContext2D, area: ViewportArea) {
  ctx.beginPath(); ctx.rect(area.x, area.y, area.width, area.height); ctx.clip();
}
export function drawTimeGrid(ctx: CanvasRenderingContext2D, v: Projection, axis: TimeAxis, area: ViewportArea) {
  const { periods } = timeAxisLabels(axis);
  const x = (index: number) => screenX(v, timeColumnX(index, axis.columns.length));
  const bottom = area.y + area.height - timeAxisHeight(axis);
  function vertical(px: number) {
    if (px < area.x || px > area.x + area.width) return;
    ctx.moveTo(px, area.y + 3); ctx.lineTo(px, bottom);
  }
  ctx.save(); clip(ctx, area);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#69849c65'; ctx.setLineDash([4, 6]); ctx.beginPath();
  for (const group of periods) vertical(x(group.start - 0.5));
  vertical(x(axis.columns.length - 0.5)); ctx.stroke();
  if (x(1) - x(0) >= 72) {
    ctx.strokeStyle = '#54718b55'; ctx.setLineDash([2, 8]); ctx.beginPath();
    for (const group of periods) for (const tick of group.ticks) vertical(screenX(v, timeTickX(tick.start, axis)));
    ctx.stroke();
  }
  ctx.restore();
}

export function drawTimeAxis(ctx: CanvasRenderingContext2D, v: Projection, axis: TimeAxis, area: ViewportArea) {
  if (!axis.columns.length) return;
  const { periods } = timeAxisLabels(axis);
  const x = (index: number) => screenX(v, timeColumnX(index, axis.columns.length));
  const bottom = area.y + area.height - 2, top = area.y + area.height - timeAxisHeight(axis);
  const left = area.x + 3, right = area.x + area.width - 3;
  ctx.save(); clip(ctx, area);
  ctx.fillStyle = '#101b2bf0'; ctx.fillRect(area.x, top, area.width, bottom - top);
  ctx.textBaseline = 'middle';
  let majorRight = -Infinity, tickRight = -Infinity;
  for (const group of periods) {
    const start = x(group.start - 0.5), end = x(group.end + 0.5);
    const a = Math.max(left, start), b = Math.min(right, end);
    if (a >= b) continue;
    ctx.fillStyle = group.undated ? '#8a94a5' : '#55718b';
    ctx.fillRect(a, top, Math.max(0, b - a - 2), 1);
    if (start >= left) ctx.fillRect(start, top, 1, 5);
    ctx.font = '600 12px "Instrument Sans", sans-serif';
    const width = ctx.measureText(group.label).width;
    const labelX = Math.max(left, Math.min((a + b - width) / 2, right - width));
    if (labelX < majorRight + 6) continue;
    ctx.fillStyle = group.undated ? '#afbaca' : '#d8e6f3';
    ctx.fillText(group.label, labelX, top + 11);
    majorRight = labelX + width;
    ctx.font = '10px "IBM Plex Mono", monospace'; ctx.fillStyle = '#a4b9ce';
    for (const tick of group.ticks) {
      const first = screenX(v, timeTickX(tick.start, axis));
      const last = screenX(v, timeTickX(tick.end, axis));
      if (last < a || first > b) continue;
      const mid = (Math.max(a, first) + Math.min(b, last)) / 2;
      const width = ctx.measureText(tick.label).width;
      const px = Math.max(a, Math.min(mid - width / 2, b - width));
      if (px < tickRight + 16 || px + width > b - 2) continue;
      ctx.fillText(tick.label, px, bottom - 6);
      tickRight = px + width;
    }
  }
  ctx.restore();
}
