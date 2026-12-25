<script setup lang="ts">
import { computed, shallowRef, watch, useId, onScopeDispose } from 'vue';
import type { FlowHistogram, FlowPeriod } from '../../../../packages/core/flows.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { regionalLocale } from '../locales/messages.ts';
const props = defineProps<{ path: string; revision?: number; period?: FlowPeriod }>();
const emit = defineEmits<{ change: [value?: FlowPeriod] }>();
const id = useId(),
  { useLoad } = useAtlasServices(),
  retry = shallowRef(0);
const resource = computed(() => {
  const [base, search] = props.path.split('?'),
    params = new URLSearchParams(search);
  // The server expands the histogram while keeping wallet qualification on the selected period.
  const filter = params.get('amountFilter');
  const rule = filter ? JSON.parse(filter) : undefined;
  if (!(rule?.basis === 'wallets' && rule.volume)) {
    params.delete('from');
    params.delete('to');
  }
  return base + '/time?' + params;
});
// A moving collector may publish many revisions while the user is dragging.
const stamp = shallowRef(props.revision);
let refresh: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.revision,
  () => {
    refresh ??= setTimeout(() => {
      refresh = undefined;
      stamp.value = props.revision;
    }, 6000);
  },
);
onScopeDispose(() => clearTimeout(refresh));
const load = useLoad<FlowHistogram>(
  () => resource.value,
  () => stamp.value + '/' + retry.value,
);
const draft = shallowRef<FlowPeriod>();
const extent = computed(() => {
  const h = load.data;
  if (h?.from == null || h.to == null) return props.period;
  return {
    from: Math.min(h.from, props.period?.from ?? Infinity),
    to: Math.max(h.to, props.period?.to ?? -Infinity),
  };
});
const range = computed(() => draft.value ?? props.period ?? extent.value);
const day = 86_400_000;
const shortcuts = computed(() => {
  const h = load.data;
  if (h?.from == null || h.to == null) return [];
  const span = h.to - h.from;
  return [1, 7, 30].filter(days => span > days * day);
});
function recent(days: number) {
  const to = load.data?.to;
  if (to == null) return;
  draft.value = undefined;
  emit('change', { from: to - days * day, to });
}
const utc = (n: number) => new Date(n).toISOString().slice(0, -1);
const display = (n: number) =>
  new Date(n).toLocaleString(regionalLocale(), { timeZone: 'UTC' }) + ' UTC';
const ratio = (t: number) =>
  (100 * (t - extent.value!.from)) / (extent.value!.to - extent.value!.from || 1);
const peak = computed(() => Math.log1p(Math.max(1, ...(load.data?.bins ?? []))));
const rail = shallowRef<HTMLElement>(),
  low = shallowRef<HTMLInputElement>(),
  high = shallowRef<HTMLInputElement>();
let drag: { pointer: number; bound?: keyof FlowPeriod } | undefined;
function change(bound: keyof FlowPeriod, n: number) {
  if (!range.value || !Number.isFinite(n)) return;
  const r = range.value;
  draft.value = { ...r, [bound]: bound === 'from' ? Math.min(n, r.to) : Math.max(n, r.from) };
}
function commit() {
  if (draft.value) {
    emit('change', draft.value);
    draft.value = undefined;
  }
}
function date(bound: keyof FlowPeriod, el: HTMLInputElement) {
  const t = Date.parse(el.value + 'Z');
  if (Number.isFinite(t) && t >= 0) {
    change(bound, t);
    commit();
  }
  if (range.value) el.value = utc(range.value[bound]);
}
function move(e: PointerEvent) {
  if (drag?.pointer !== e.pointerId || !rail.value || !extent.value || !range.value) return;
  const box = rail.value.getBoundingClientRect(),
    fraction = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
  const n = Math.round(extent.value.from + fraction * (extent.value.to - extent.value.from));
  const r = range.value;
  if (!drag.bound && r.from === r.to && r.from === n) return;
  drag.bound ??=
    r.from === r.to ? (n < r.from ? 'from' : 'to') : n - r.from <= r.to - n ? 'from' : 'to';
  (drag.bound === 'from' ? low : high).value?.focus({ preventScroll: true });
  change(drag.bound, n);
}
function keyboard(e: KeyboardEvent, bound: keyof FlowPeriod) {
  if (
    !range.value ||
    !extent.value ||
    !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)
  )
    return;
  e.preventDefault();
  const direction = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
  const step =
    Math.max(1, Math.round((extent.value.to - extent.value.from) / 256)) * (e.shiftKey ? 10 : 1);
  change(
    bound,
    Math.max(extent.value.from, Math.min(extent.value.to, range.value[bound] + direction * step)),
  );
  commit();
}
function start(e: PointerEvent) {
  if (drag || e.button !== 0) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag = { pointer: e.pointerId };
  move(e);
}
function finish(e: PointerEvent) {
  if (drag?.pointer === e.pointerId) {
    drag = undefined;
    commit();
  }
}
function cancel(e: PointerEvent) {
  if (drag?.pointer !== e.pointerId) return;
  drag = undefined;
  draft.value = undefined;
}
</script>

<template>
  <div class="flow-period">
    <div v-if="load.error" role="alert">
      {{ $message(load.error) }}
      <button type="button" @click="retry++">{{ $t('Réessayer') }}</button>
    </div>
    <template v-if="range && extent">
      <div
        class="time-track"
        :style="{ '--low': ratio(range.from) + '%', '--high': ratio(range.to) + '%' }"
        @pointerdown.prevent="start"
        @pointermove="move"
        @pointerup="finish"
        @pointercancel="cancel"
        @lostpointercapture="finish"
      >
        <div ref="rail" class="time-rail">
          <div
            class="time-bins"
            aria-hidden="true"
            v-if="load.data?.from != null"
            :style="{ left: ratio(load.data.from) + '%', right: 100 - ratio(load.data.to!) + '%' }"
          >
            <i
              v-for="(n, i) in load.data.bins"
              :key="i"
              :style="{ height: (Math.log1p(n) / peak) * 100 + '%' }"
            />
          </div>
          <span class="time-line" />
          <input
            ref="low"
            type="range"
            :min="extent.from"
            :max="range.to"
            :value="range.from"
            :aria-label="$t('Début de la période')"
            :aria-valuetext="display(range.from)"
            @keydown="keyboard($event, 'from')"
            @input="change('from', ($event.target as HTMLInputElement).valueAsNumber)"
            @change="commit"
          />
          <input
            ref="high"
            type="range"
            :min="range.from"
            :max="extent.to"
            :value="range.to"
            :aria-label="$t('Fin de la période')"
            :aria-valuetext="display(range.to)"
            @keydown="keyboard($event, 'to')"
            @input="change('to', ($event.target as HTMLInputElement).valueAsNumber)"
            @change="commit"
          />
          <i class="time-knob low" /><i class="time-knob high" />
        </div>
      </div>
      <div v-if="shortcuts.length" class="time-shortcuts" role="group" :aria-label="$t('Jusqu’au dernier mouvement')">
        <small>{{ $t('Jusqu’au dernier mouvement') }}</small>
        <button v-for="days in shortcuts" :key="days" type="button"
          :aria-pressed="period?.to === load.data?.to && period?.from === (load.data?.to ?? 0) - days * day"
          @click="recent(days)">{{ days === 1 ? '24 h' : days + ' ' + $t('jours') }}</button>
      </div>
      <div class="flow-dates">
        <label :for="id + '-from'"
          >{{ $t('Du (UTC)')
          }}<input
            :id="id + '-from'"
            type="datetime-local"
            step="0.001"
            :value="utc(range.from)"
            :max="utc(range.to)"
            @change="date('from', $event.target as HTMLInputElement)"
        /></label>
        <label :for="id + '-to'"
          >{{ $t('Au (UTC)')
          }}<input
            :id="id + '-to'"
            type="datetime-local"
            step="0.001"
            :value="utc(range.to)"
            :min="utc(range.from)"
            @change="date('to', $event.target as HTMLInputElement)"
        /></label>
      </div>
    </template>
    <small v-else-if="!load.error" role="status">{{
      $t(load.data ? 'Aucun mouvement daté.' : 'Lecture des dates…')
    }}</small>
  </div>
</template>
