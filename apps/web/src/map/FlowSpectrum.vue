<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue';
import Icon from '../ui/Icon.vue';
import {
  flowBandColor, flowGradient, fullFlowRange, isFilteredRange, lastFlowBand, rangeSwatch,
  type FlowMetric, type FlowRange,
} from './flow-view.ts';
import type { MapView } from './layout.ts';
import { regionalLocale } from '../locales/messages.ts';

const props = defineProps<{
  open: boolean;
  range: FlowRange;
  metric: FlowMetric;
  scale?: MapView['scale'];
  extent?: MapView['flowExtent'];
  matched: number;
  updating: boolean; locked: boolean; stats?: MapView['flowStats'];
}>();
const emit = defineEmits<{ change: [range: FlowRange]; toggle: []; lock: [] }>();
const filtered = computed(() => isFilteredRange(props.range));
const id = useId();
const track = shallowRef<HTMLElement>();
const minInput = shallowRef<HTMLInputElement>();
const maxInput = shallowRef<HTMLInputElement>();
type Bound = keyof FlowRange;
const formatter = computed(() =>
  new Intl.NumberFormat(regionalLocale(), { style: 'percent', maximumFractionDigits: 1 }),
);
const percent = (band: number) => formatter.value.format(band / lastFlowBand);
const compactNumber = computed(() => new Intl.NumberFormat(regionalLocale(), { maximumSignificantDigits: 5, useGrouping: false }));
const scientific = computed(() => new Intl.NumberFormat(regionalLocale(), { notation: 'scientific', maximumSignificantDigits: 4 }));
function compact(text?: string) {
  if (!text) return '—';
  const match = /^(\d+(?:[,.]\d+)?)(.*)$/u.exec(text);
  if (!match || match[1].length <= 8) return text;
  const number = match[1].replace(',', '.');
  const value = number.includes('.') ? Number(number) : BigInt(number);
  const formatter = value >= 1e9 || value > 0 && value < 0.00001 ? scientific.value : compactNumber.value;
  return '≈' + formatter.format(value) + match[2];
}
const displayBounds = computed(() => {
  const values = props.stats?.bounds;
  return values ? values.map(compact) : [percent(props.range.min), percent(props.range.max)];
});
const trackStyle = computed(() => ({
  '--spectrum': flowGradient,
  '--low': props.range.min / lastFlowBand * 100 + '%',
  '--high': props.range.max / lastFlowBand * 100 + '%',
  '--low-color': flowBandColor(props.range.min),
  '--high-color': flowBandColor(props.range.max),
}));
const swatch = computed(() => filtered.value ? rangeSwatch(props.range) : props.scale?.swatch ?? flowGradient);
const measuredValues = computed(() => {
  if (!props.extent) return '';
  const [low, high] = props.extent;
  const span = low === high ? low : `${low} – ${high}`;
  if (props.metric === 'volume') return span;
  return span + (high === '1' ? ' transaction' : ' transactions');
});
function setBound(bound: Bound, value: number) {
  const { min, max } = props.range;
  const next = bound === 'min' ? Math.min(value, max) : Math.max(value, min);
  if (next !== props.range[bound]) emit('change', { ...props.range, [bound]: next });
}
let drag: { pointer: number; bound?: Bound } | undefined;
function move(event: PointerEvent) {
  if (event.pointerId !== drag?.pointer || !track.value) return;
  const rect = track.value.getBoundingClientRect();
  const band = Math.max(0, Math.min(lastFlowBand, Math.round((event.clientX - rect.left) / rect.width * lastFlowBand)));
  const { min, max } = props.range;
  if (!drag.bound) {
    if (min === max && band === min) return;
    drag.bound = min === max ? (band < min ? 'min' : 'max')
      : Math.abs(band - min) <= Math.abs(band - max) ? 'min' : 'max';
    (drag.bound === 'min' ? minInput : maxInput).value?.focus({ preventScroll: true });
  }
  setBound(drag.bound, band);
}
function start(event: PointerEvent) {
  if (drag || event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  drag = { pointer: event.pointerId };
  move(event);
}
function stop(event: PointerEvent) {
  if (drag?.pointer === event.pointerId) drag = undefined;
}
</script>

<template>
  <div class="flow-field spectrum-field">
    <span class="field-caption">{{ $t('Spectre') }}<span v-if="locked" class="scale-status"> · {{ $t('Verrouillé') }}</span></span>
    <button v-if="scale || filtered || open"
    type="button" class="flow-scale flow-legend" data-flow-editor :class="{ uniform: scale?.uniform && !filtered, applied: filtered }"
    :aria-label="$t('Filtrer le spectre des flux')" :aria-controls="id" :aria-expanded="open"
    :title="scale?.uniform ? $t('Tous les liens mesurables ont la même valeur.') : $t('Échelle logarithmique des liens de cette vue, du bleu vif au vert vif puis au rouge vif.')"
    @click="emit('toggle')"
  >
    <span v-if="filtered" :title="stats?.bounds?.[0]">{{ displayBounds[0] }}</span>
    <span v-else-if="scale && !scale.uniform" :title="scale.min">{{ compact(scale.min) }}</span>
    <i aria-hidden="true" :style="{ background: swatch }" />
    <span v-if="filtered" :title="stats?.bounds?.[1]">{{ displayBounds[1] }}</span>
    <span v-else-if="scale" :title="scale.max">{{ compact(scale.max) }}{{ scale.uniform ? ' ' + $t('par lien') : '' }}</span>
    <Icon name="down" :size="13" />
    </button>
    <span v-else class="flow-scale flow-scale-empty" aria-hidden="true">—</span>
  </div>
  <div v-if="open" :id="id" class="flow-editor spectrum-panel" :style="trackStyle">
    <div class="spectrum-bounds">
      <label :for="id + '-min'">Minimum <b :title="stats?.bounds?.[0]">{{ displayBounds[0] }}</b></label>
      <label :for="id + '-max'">Maximum <b :title="stats?.bounds?.[1]">{{ displayBounds[1] }}</b></label>
    </div>
    <div class="spectrum-control" @pointerdown.prevent="start" @pointermove="move"
      @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop">
      <div ref="track" class="spectrum-rail">
        <input ref="minInput" :id="id + '-min'" type="range" min="0" :max="range.max"
          :value="range.min" :aria-label="$t('Couleur minimale')" :aria-valuetext="stats?.bounds?.[0] ?? percent(range.min)"
          @input="setBound('min', ($event.target as HTMLInputElement).valueAsNumber)" />
        <input ref="maxInput" :id="id + '-max'" type="range" :min="range.min" :max="lastFlowBand"
          :value="range.max" :aria-label="$t('Couleur maximale')" :aria-valuetext="stats?.bounds?.[1] ?? percent(range.max)"
          @input="setBound('max', ($event.target as HTMLInputElement).valueAsNumber)" />
        <i class="spectrum-handle low" aria-hidden="true" /><i class="spectrum-handle high" aria-hidden="true" />
      </div>
    </div>
    <div class="spectrum-reading">
      <span v-if="!filtered">{{ $t('Tout le spectre, liens gris inclus.') }}</span>
      <span v-else-if="extent">
        <b>{{ measuredValues }}</b>
        {{ $t('par lien') }} · {{ matched.toLocaleString($region()) }} {{ matched === 1 ? $t('lien dans le spectre') : $t('liens dans le spectre') }}
      </span>
      <span v-else-if="!updating" role="status">{{ $t('Aucun lien dans cette plage.') }}</span>
      <button type="button" :disabled="!filtered" @click="emit('change', fullFlowRange)">{{ $t('Rétablir le spectre') }}</button>
    </div>
    <div class="spectrum-lock">
      <button type="button" :aria-pressed="locked" :disabled="!stats?.domain && !locked" @click="emit('lock')">
        {{ $t(locked ? 'Déverrouiller l’échelle' : 'Verrouiller l’échelle') }}</button>
      <small v-if="locked && (stats?.below || stats?.above)">{{ $t('Valeurs au-delà de l’échelle') }}
        <template v-if="stats.below"> · &lt; {{ scale?.min }}</template><template v-if="stats.above"> · &gt; {{ scale?.max }}</template></small>
    </div>
    <small class="spectrum-context">{{ $t('Les liens hors spectre restent visibles en gris.') }}</small>
  </div>
  <div v-else-if="filtered && !updating && !matched" class="spectrum-reading spectrum-empty" role="status">
    {{ $t('Aucun lien dans cette plage.') }}
    <button type="button" @click="emit('change', fullFlowRange)">{{ $t('Rétablir le spectre') }}</button>
  </div>
</template>
