import { computed, nextTick, shallowRef } from 'vue';
import type { InspectionEntry } from '../inspection/use-selection.ts';

/** Exploration can open a record and later resume at the same branch or coverage entry. */
export function useRightPanel(
  visible: () => boolean, show: () => void, hide: () => void,
  record: () => InspectionEntry | undefined, restoreRecord: (entry: InspectionEntry) => void,
) {
  const page = shallowRef<'record' | 'exploration' | 'exploration-record'>('record');
  const openedExploration = shallowRef(false), sheetExpanded = shallowRef(false);
  const priorRecord = shallowRef<InspectionEntry>();
  let opener: HTMLElement | null = null;
  const focusHeading = (selector: string) => nextTick(() =>
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
  function showExploration() {
    openedExploration.value = true;
    page.value = 'exploration';
    show();
    void focusHeading('.exploration-panel h2');
  }
  function openExploration() {
    if (page.value === 'record') priorRecord.value = visible() ? record() : undefined;
    showExploration();
  }
  function closeExploration() {
    page.value = 'record';
    if (priorRecord.value !== undefined && record() !== undefined) {
      restoreRecord(priorRecord.value);
      show();
      void focusHeading('.inspection-panel h2');
    } else {
      hide();
      void focusHeading('.exploration-trigger');
    }
    priorRecord.value = undefined;
  }
  function inspectRight() {
    if (page.value === 'exploration') page.value = 'exploration-record';
    else if (!visible()) {
      const active = document.activeElement;
      opener = active instanceof HTMLElement && !active.closest('.dock-right')
        ? active.closest('.atlas-locator')?.querySelector('input') ?? active : null;
      sheetExpanded.value = false;
    }
    show();
    void focusHeading('.inspection-panel h2');
  }
  function closeInspection() {
    if (page.value === 'exploration-record') {
      dismiss();
      void focusHeading('.exploration-trigger');
      return;
    }
    hide();
    void nextTick(() => {
      if (opener?.isConnected && opener !== document.body && opener.getClientRects().length)
        opener.focus({ preventScroll: true });
      else void focusHeading('.inspection-toggle');
      opener = null;
    });
  }
  function dismiss() {
    priorRecord.value = undefined;
    opener = null;
    sheetExpanded.value = false;
    page.value = 'record';
    hide();
  }
  function clearRecord() {
    if (page.value === 'exploration') priorRecord.value = undefined;
    else dismiss();
  }
  return {
    openedExploration, sheetExpanded, openExploration, closeExploration, inspectRight, closeInspection, clearRecord, dismiss,
    exploring: computed(() => page.value === 'exploration'),
    fromExploration: computed(() => page.value === 'exploration-record'),
    returnsToRecord: computed(() => priorRecord.value !== undefined && record() !== undefined),
  };
}
