import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import type { ActivityFilter, PairActivity, PairCommon, PairDetail } from '../../../../packages/core/flows.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { saveLocal } from '../portable/transport.ts';
import type { PairView } from './pair-view.ts';

export const pairPageSize = 8;
type PairSource = {
  value: PairView;
  ready: boolean;
  base: string;
  revision?: number;
  statusRevision: string;
  change: (patch: Partial<PairView>) => void;
};

export function usePair(props: PairSource) {
  const { useLoad, exportPair } = useAtlasServices();
  const scope = computed(() => {
    const { a, b, params } = props.value;
    const search = new URLSearchParams(params);
    search.set('a', a);
    search.set('b', b);
    return search;
  });
  const path = computed(() => props.ready && props.value.a && props.value.b ? props.base + '/flows/pair' : '');
  const revision = () => props.revision + '/' + props.statusRevision;
  const summary = useLoad<PairDetail>(() => {
    if (!path.value) return null;
    const { a, b, btcOffset } = props.value;
    const page = a.startsWith('btc:account:') && b.startsWith('btc:account:')
      ? '&limit=' + pairPageSize + '&btcOffset=' + btcOffset : '&summary=1';
    return path.value + '?' + scope.value + page;
  }, revision);
  const activity = useLoad<PairActivity>(() => {
    const { tab, filter, offset } = props.value;
    if (!path.value || tab !== 'activity') return null;
    if (summary.data?.bitcoin?.shared && !summary.data.pair.events) return null;
    const query = new URLSearchParams(scope.value);
    const { asset, ...criteria } = filter;
    const fields = { ...criteria, asset: asset?.id, tokenId: asset?.tokenId, offset, limit: pairPageSize };
    for (const [k,v] of Object.entries(fields)) if (v !== undefined && v !== '') query.set(k, String(v));
    return path.value + '/activity?' + query;
  }, revision);
  const common = useLoad<PairCommon>(() => {
    const { a, b, tab, commonOffset } = props.value;
    return path.value && a !== b && tab === 'common'
      ? path.value + '/common?' + scope.value + '&limit=' + pairPageSize + '&offset=' + commonOffset : null;
  }, revision);

  function clamp(field: 'offset' | 'btcOffset' | 'commonOffset', count?: number) {
    if (count === undefined || !props.value[field] || props.value[field] < count) return;
    props.change({ [field]: Math.max(0, Math.ceil(count / pairPageSize) - 1) * pairPageSize });
  }
  watch(() => summary.data, data => clamp('btcOffset', data?.bitcoin?.shared));
  watch(() => activity.data, data => clamp('offset', data?.total));
  watch(() => common.data, data => clamp('commonOffset', data?.total));

  function inspect(filter: ActivityFilter = {}) {
    props.change({ tab: 'activity', offset: 0, filter });
  }

  const progress = shallowRef<{count: number; total?: number}>(), error = shallowRef('');
  let controller: AbortController | undefined;
  function cancel() {
    controller?.abort();
    controller = undefined;
    progress.value = undefined;
  }
  watch([path, () => scope.value.toString()], () => { cancel(); error.value = ''; });
  onScopeDispose(cancel);
  async function download() {
    if (controller || !path.value) return;
    controller = new AbortController();
    const { signal } = controller;
    error.value = '';
    progress.value = { count: 0 };
    try {
      const file = await exportPair(props.base, scope.value, signal, (count, total) => {
        if (!signal.aborted) progress.value = { count, total };
      });
      if (!signal.aborted) saveLocal('comparaison.json', file);
    } catch (e) {
      if (!signal.aborted) error.value = (e as Error).message;
    } finally {
      if (!signal.aborted) cancel();
    }
  }
  return { scope, summary, activity, common, inspect, download, cancel, progress, error };
}
