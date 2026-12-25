import type { MapDates } from '../../../../packages/core/map-view.ts';
import type { Layout } from './layout.ts';
import type { SceneIndex } from './visibility.ts';

type Unit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
interface TimeColumn {
  period: number;
  first: number;
  last: number;
  distributed: boolean;
}
export interface TimeAxis {
  unit: Unit;
  columns: (TimeColumn | null)[];
  extent?: [number, number];
  undated: number;
}
export interface TimePlan {
  axis: TimeAxis;
  /** World x, world y and exact evidence time, in structural node order. Zero means undated. */
  positions: Float64Array;
  rows: number;
  spatial?: SceneIndex;
}
const second = 1000, minute = 60 * second, hour = 60 * minute, day = 24 * hour;
const widths = { millisecond: 1, second, minute, hour, day };
const units: Unit[] = ['millisecond', 'second', 'minute', 'hour', 'day', 'week', 'month', 'year'];
const columnWidth = 160, rowHeight = 38;
// Leave a gutter between successive time windows, even when both contain many events.
const halfWindow = 0.42;

function period(time: number, unit: Unit) {
  // 1970-01-01 was a Thursday. Weeks start on Monday at 00:00 UTC.
  if (unit === 'week') return Math.floor((time + 3 * day) / (7 * day)) * 7 * day - 3 * day;
  if (unit === 'month' || unit === 'year') {
    const date = new Date(time);
    return Date.UTC(date.getUTCFullYear(), unit === 'month' ? date.getUTCMonth() : 0, 1);
  }
  return Math.floor(time / widths[unit]) * widths[unit];
}
export function timeColumnX(index: number, count: number) {
  return (index - (count - 1) / 2) * columnWidth;
}
// A distributed window occupies at most ±0.42 columns. Retain the exact
// sub-column, even for equal timestamps split into multiple lanes.
export function timeColumnAt(x: number, axis: TimeAxis) {
  return Math.round(x / columnWidth + (axis.columns.length - 1) / 2);
}
export function timeTickX(index: number, axis: TimeAxis) {
  return timeColumnX(index - (axis.columns[index]?.distributed ? halfWindow : 0), axis.columns.length);
}

export function buildTimePlan(base: Layout, dates: MapDates): TimePlan {
  const positions = new Float64Array(3 * base.nodes.length);
  for (const [id, stamp] of dates) {
    const i = base.index.get(id);
    if (i === undefined || !Number.isSafeInteger(stamp) || stamp <= 0 || stamp > 8640000000000000) continue;
    positions[3 * i + 2] = Math.min(stamp, positions[3 * i + 2] || Infinity);
  }
  const stamp = (i: number) => positions[3 * i + 2];
  const dated: number[] = [], unknown: number[] = [];
  for (const i of base.discoveryOrder) (stamp(i) ? dated : unknown).push(i);
  // The stable sort also gives simultaneous observations a reproducible order.
  dated.sort((a, b) => stamp(a) - stamp(b));
  const min = dated.length ? stamp(dated[0]) : 0, max = dated.length ? stamp(dated[dated.length - 1]) : 0;
  const span = max - min, limit = Math.max(8, Math.min(32, Math.ceil(Math.sqrt(dated.length))));
  const first: Unit = span >= 2 * day ? 'day' : span >= 2 * hour ? 'hour'
    : span >= 2 * minute ? 'minute' : span >= second || min === max ? 'second' : 'millisecond';
  let unit: Unit = first;
  for (const candidate of units.slice(units.indexOf(first))) {
    unit = candidate;
    let columns = 0, previous: number | undefined;
    for (const i of dated) {
      const start = period(stamp(i), unit);
      if (start !== previous) columns++;
      if (columns > limit) break;
      previous = start;
    }
    if (columns <= limit) break;
  }
  const columns: TimeAxis['columns'] = [];
  const capacity = Math.max(8, Math.ceil(Math.sqrt(base.nodes.length)));
  let rows = 0;
  const branchY = (i: number) => base.nodes[base.nodes[i].parent]?.point.y ?? base.nodes[i].point.y;
  function place(ids: number[], start: number, end: number, bucket: number | null, busy: boolean) {
    const height = end - start, col = columns.length;
    const first = stamp(ids[start]), last = stamp(ids[end - 1]);
    const distributed = busy && last > first;
    rows = Math.max(rows, height);
    columns.push(bucket === null ? null : { period: bucket, first, last, distributed });
    const members = ids.slice(start, end);
    if (busy) members.sort((a, b) => branchY(a) - branchY(b) || base.nodes[a].parent - base.nodes[b].parent ||
      base.nodes[a].point.y - base.nodes[b].point.y || a - b);
    for (let row = 0; row < height; row++) {
      const i = members[row];
      const fraction = distributed ? (stamp(i) - first) / (last - first) : 0.5;
      positions[3 * i] = col + (2 * fraction - 1) * halfWindow;
      positions[3 * i + 1] = (row - (height - 1) / 2) * rowHeight;
    }
  }
  // A single instant or an undated group can contain the entire investigation.
  // Give it balanced lanes under the same label, with no synthetic timestamps.
  function placeTied(ids: number[], start: number, end: number, bucket: number | null) {
    const size = end - start, lanes = Math.ceil(size / capacity);
    for (let k = 0; k < lanes; k++)
      place(ids, start + Math.floor(k * size / lanes), start + Math.floor((k + 1) * size / lanes), bucket, lanes > 1);
  }
  for (let start = 0; start < dated.length;) {
    const bucket = period(stamp(dated[start]), unit);
    let end = start + 1;
    while (end < dated.length && period(stamp(dated[end]), unit) === bucket) end++;
    const size = end - start, busy = size > capacity;
    const target = Math.ceil(size / Math.ceil(size / capacity));
    let pending = start;
    for (let run = start; run < end;) {
      let next = run + 1;
      while (next < end && stamp(dated[next]) === stamp(dated[run])) next++;
      if (run > pending && next - pending > target) {
        place(dated, pending, run, bucket, busy);
        pending = run;
      }
      if (next - run > capacity) {
        placeTied(dated, run, next, bucket);
        pending = next;
      }
      run = next;
    }
    if (pending < end) place(dated, pending, end, bucket, busy);
    start = end;
  }
  placeTied(unknown, 0, unknown.length, null);
  for (let i = 0; i < positions.length; i += 3) positions[i] = timeColumnX(positions[i], columns.length);
  return { axis: { unit, columns, extent: dated.length ? [min, max] : undefined, undated: unknown.length }, positions, rows };
}

export function chronologicalLayout(base: Layout, plan: TimePlan): Layout {
  const columns = plan.axis.columns;
  const margin = columns[0]?.distributed || columns.at(-1)?.distributed ? 2 * halfWindow : 0;
  const width = (Math.max(0, columns.length - 1) + margin) * columnWidth;
  const height = Math.max(0, plan.rows - 1) * rowHeight;
  return {
    ...base,
    timeAxis: plan.axis,
    levelWidth: columnWidth,
    extentX: Math.max(115, width / 2),
    extentY: Math.max(75, height / 2),
    aspect: Math.max(100, width) / Math.max(80, height),
    spatial: plan.spatial && base.spatial ? [plan.spatial, base.spatial[1]] : undefined,
    nodes: base.nodes.map((node, i) => ({
      ...node,
      firstActivity: plan.positions[3 * i + 2] || undefined,
      point: { x: plan.positions[3 * i], y: plan.positions[3 * i + 1], z: 0 },
    })),
  };
}
