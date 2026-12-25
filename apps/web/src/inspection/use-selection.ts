import { shallowReactive, shallowRef } from 'vue';
import type { Vertex } from '../../../../packages/core/model.ts';
import type { ScenarioStep } from '../../../../packages/core/simulation.ts';
import type { ReplayLeg } from '../../../../packages/core/flow-time.ts';
import type { PairView } from '../map/pair-view.ts';
import { initialView, type ProfileView } from './profile.ts';

export interface PassageView {
  type: 'passages';
  id: string;
  archive: string;
  folder?: string;
  scenario: string;
  address: Vertex;
  steps: { step: ScenarioStep; order: number }[];
}
export type RecordView =
  | { type: 'node'; id: string; archive?: string }
  | { type: 'proof'; id: string; archive?: string; folder?: string; leg?: ReplayLeg }
  | ({ type: 'pair' } & PairView)
  | PassageView;

export interface InspectionEntry {
  key: number;
  view: RecordView;
  profile: ProfileView;
  passageLimit: number;
  positions: Map<string, number>;
}

function sameRecord(a: RecordView, b: RecordView) {
  if (a.type === 'proof' && b.type === 'proof')
    return a.id === b.id && a.archive === b.archive && (a.leg ?? 'source') === (b.leg ?? 'source');
  if (a.type === 'pair' && b.type === 'pair')
    return a.a === b.a && a.b === b.b && a.params === b.params && a.contextLink === b.contextLink;
  if (a.type === 'passages' && b.type === 'passages')
    return a.id === b.id && a.archive === b.archive && a.scenario === b.scenario;
  return a.type !== 'pair' && b.type !== 'pair' && a.type === b.type && a.id === b.id && a.archive === b.archive;
}

export function useInspection(savedDrafts = new Map<string, string>()) {
  const drafts = shallowReactive(savedDrafts);
  let counter = 0;
  const active = shallowRef(false);
  const history = shallowRef<{ entries: InspectionEntry[]; at: number }>({ entries: [], at: -1 });

  function append(entry: InspectionEntry) {
    const h = history.value;
    const entries = [...h.entries.slice(Math.max(0, h.at - 40), h.at + 1), entry];
    history.value = { entries, at: entries.length - 1 };
  }

  function visit(view: RecordView) {
    active.value = true;
    const h = history.value;
    if (h.entries[h.at] && sameRecord(h.entries[h.at].view, view)) return;
    const entry = shallowReactive<InspectionEntry>({
      key: ++counter, view, profile: initialView, passageLimit: 30, positions: new Map(),
    });
    append(entry);
  }
  function changePair(patch: Partial<PairView>) {
    const h = history.value;
    const entry = h.entries[h.at];
    if (entry?.view.type !== 'pair') return;
    const previous = entry.view;
    const changed = (patch.a !== undefined && patch.a !== previous.a) || (patch.b !== undefined && patch.b !== previous.b);
    if (changed || (patch.params !== undefined && patch.params !== previous.params)) {
      entry.positions.clear();
      entry.view = { ...previous, ...patch, offset: 0, commonOffset: 0, btcOffset: 0, assetOffset: 0, filter: {},
        ...(changed ? { contextLink: false, tab: 'summary' as const } : {}) };
    } else {
      if (patch.filter) entry.positions.delete('activity');
      entry.view = { ...previous, ...patch };
    }
  }
  function move(step: number) {
    const h = history.value;
    if (h.entries[h.at + step]) history.value = { ...h, at: h.at + step };
  }
  function restore(entry: InspectionEntry) {
    const h = history.value;
    const at = h.entries.indexOf(entry);
    if (at >= 0) history.value = { ...h, at };
    else append(entry);
    active.value = true;
  }
  function forgetFolder(folder: string) {
    for (const entry of history.value.entries) {
      const view = entry.view;
      if (view.type === 'passages' && view.folder === folder)
        entry.view = { type: 'node', id: view.id };
      if (view.type === 'proof' && view.folder === folder)
        entry.view = { type: 'proof', id: view.id, leg: view.leg };
    }
    for (const key of drafts.keys()) if (key.endsWith('/' + folder)) drafts.delete(key);
  }
  return {
    drafts,
    get entry() { return active.value ? history.value.entries[history.value.at] : undefined; },
    clear() { active.value = false; },
    visit, changePair, move, restore, forgetFolder,
    get back() { return history.value.entries[history.value.at - 1]; },
    get next() { return history.value.entries[history.value.at + 1]; },
  };
}
