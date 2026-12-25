<script setup lang="ts">
import { nextTick, shallowRef, useId, watch } from 'vue';
import Icon from '../ui/Icon.vue';
import { defaultPlanSpacing, maxPlanSpacing, readPlanSpacing, spacingStops } from './plan-spacing.ts';

const width = defineModel<number>('width', { required: true });
const height = defineModel<number>('height', { required: true });
const axes = [
  { key: 'width', label: 'Largeur', inputLabel: 'Largeur en pourcentage', model: width },
  { key: 'height', label: 'Hauteur', inputLabel: 'Hauteur en pourcentage', model: height },
] as const;
const open = shallowRef(false),
  id = useId();
const trigger = shallowRef<HTMLButtonElement>(),
  panel = shallowRef<HTMLElement>();
function stopFor(value: number) {
  const upper = spacingStops.findIndex(stop => stop >= value);
  return upper > 0 && value - spacingStops[upper - 1] < spacingStops[upper] - value ? upper - 1 : upper;
}
function setNumber(input: HTMLInputElement, axis: typeof axes[number]) {
  const next = Number.isFinite(input.valueAsNumber) ? readPlanSpacing(input.valueAsNumber) : axis.model.value;
  axis.model.value = next;
  input.value = String(next);
}
function reset() {
  width.value = height.value = defaultPlanSpacing;
}
function close() {
  open.value = false;
  trigger.value?.focus({ preventScroll: true });
}
watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  void nextTick(() => panel.value?.querySelector<HTMLInputElement>('input[type=range]')?.focus({ preventScroll: true }));
  const outside = (e: PointerEvent) => {
    if (!panel.value?.contains(e.target as Node) && !trigger.value?.contains(e.target as Node))
      open.value = false;
  };
  document.addEventListener('pointerdown', outside);
  cleanup(() => document.removeEventListener('pointerdown', outside));
});
</script>
<template>
  <button
    ref="trigger"
    type="button"
    class="spacing-trigger"
    :class="{ applied: width !== defaultPlanSpacing || height !== defaultPlanSpacing }"
    :aria-expanded="open"
    :aria-controls="id"
    :aria-label="$t('Espacement du plan')"
    :title="$t('Espacement du plan') + ' · ' + $t('Largeur') + ' ' + width + ' % · ' + $t('Hauteur') + ' ' + height + ' %'"
    @click="open = !open"
  >
    <Icon name="stretch" :size="16" />
  </button>
  <section
    v-if="open"
    ref="panel"
    :id="id"
    class="plan-spacing"
    :aria-label="$t('Espacement du plan')"
    @keydown.esc.stop.prevent="close"
    @focusout="
      (e) => {
        if (
          e.relatedTarget &&
          !panel?.contains(e.relatedTarget as Node) &&
          e.relatedTarget !== trigger
        )
          open = false;
      }
    "
  >
    <header>
      <strong>{{ $t('Espacement du plan') }}</strong>
      <button type="button" class="spacing-reset" :disabled="width === defaultPlanSpacing && height === defaultPlanSpacing" @click="reset">
        {{ $t('Réinitialiser') }}
      </button>
    </header>
    <div v-for="axis in axes" :key="axis.key" class="spacing-axis">
      <label :for="id + axis.key">{{ $t(axis.label) }}</label>
      <div class="spacing-value">
        <input type="number" :value="axis.model.value" :min="defaultPlanSpacing" :max="maxPlanSpacing" step="10"
          :aria-label="$t(axis.inputLabel)" @change="setNumber($event.target as HTMLInputElement, axis)"
          @keydown.enter.stop.prevent="setNumber($event.target as HTMLInputElement, axis)" /> %
      </div>
      <input :id="id + axis.key" type="range" min="0" :max="spacingStops.length - 1" step="1"
        :value="stopFor(axis.model.value)" :aria-valuemin="defaultPlanSpacing" :aria-valuemax="maxPlanSpacing"
        :aria-valuenow="axis.model.value" :aria-valuetext="axis.model.value + ' %'"
        @input="axis.model.value = spacingStops[($event.target as HTMLInputElement).valueAsNumber]" />
    </div>
  </section>
</template>
