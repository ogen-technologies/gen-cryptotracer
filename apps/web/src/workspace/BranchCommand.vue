<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import type { BranchAction } from '../../../../packages/core/supervision.ts';
import { query } from '../api.ts';
import { useAtlasServices, useDossiers } from '../providers/composables.ts';
import Icon from '../ui/Icon.vue';

const props = defineProps<{ run: Run; node: string; iconOnly?: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { call, useLoad } = useAtlasServices();
const dossiers = useDossiers();
const base = computed(() => '/runs/' + props.run.id);
const mode = computed(() => props.run.options.explorationMode ?? 'auto');
const depth = shallowRef(1),
  busy = shallowRef(false),
  message = shallowRef(''),
  refresh = shallowRef(0);
type Reading = { at: number; branch: BranchAction };
const eligibility = useLoad<Reading>(
  () => query(base.value + '/branches/eligibility', { node: props.node }),
  () =>
    [
      props.run.status,
      props.run.status === 'running' ? 0 : props.run.revision,
      mode.value,
      props.run.options.maxDepth,
      props.run.options.stops,
      refresh.value,
    ].join('/'),
  undefined,
  async (path, signal) => ({
    at: performance.now(),
    branch: await call<BranchAction>(path, 'GET', undefined, signal),
  }),
);
const confirmed = shallowRef<Reading>();
const state = computed(() => {
  const read = eligibility.data,
    ack = confirmed.value;
  return ack && (!read || read.at <= ack.at) ? ack.branch : read?.branch;
});
const manual = computed(() => mode.value === 'manual');
const withdraw = computed(() => !manual.value && !!state.value?.canWithdraw);
const label = computed(() =>
  manual.value
    ? 'Étendre depuis ce nœud'
    : withdraw.value
      ? 'Retirer la priorité de cette branche'
      : state.value?.state === 'priority'
        ? 'Branche prioritaire'
        : 'Prioriser cette branche',
);
const disabled = computed(
  () =>
    busy.value ||
    (!withdraw.value && state.value?.state !== 'available') ||
    (manual.value &&
      (!Number.isSafeInteger(depth.value) || depth.value <= (state.value?.grantedDepth ?? 0))),
);
const reason = computed(
  () => eligibility.error || state.value?.reason || 'Vérification de la branche…',
);
watch(message, (text, _, cleanup) => {
  if (!text || !props.iconOnly) return;
  const timer = setTimeout(() => {
    message.value = '';
  }, 4500);
  cleanup(() => clearTimeout(timer));
});
watch(
  () => props.run.status,
  (state, _, cleanup) => {
    if (state !== 'running') return;
    const timer = setInterval(() => {
      if (!document.hidden) refresh.value++;
    }, 5000);
    cleanup(() => clearInterval(timer));
  },
  { immediate: true },
);
watch([() => props.node, mode], () => {
  depth.value = 1;
  message.value = '';
  confirmed.value = undefined;
});
watch(
  () => state.value?.grantedDepth,
  (granted) => {
    if (mode.value === 'manual' && granted && depth.value <= granted) depth.value = granted + 1;
  },
);
async function explore() {
  if (disabled.value) return;
  busy.value = true;
  const node = props.node,
    requestedMode = mode.value;
  try {
    const result = withdraw.value
      ? await dossiers.withdrawPriority(base.value, node)
      : await dossiers.explore(base.value, node, depth.value, requestedMode);
    if (node === props.node && requestedMode === mode.value) {
      confirmed.value = { at: performance.now(), branch: result };
      message.value = result.reason;
    }
    emit('changed');
  } catch (e) {
    if (node === props.node && requestedMode === mode.value) message.value = (e as Error).message;
  } finally {
    busy.value = false;
    refresh.value++;
  }
}
</script>
<template>
  <div :class="iconOnly ? 'priority-control' : 'branch-command'">
    <label v-if="mode === 'manual'" class="depth-field"
      >{{ $t('Profondeur d’extension') }}
      <input v-model.number="depth" type="number" min="1" step="1" />
    </label>
    <small v-if="mode === 'manual' && state?.grantedDepth"
      >{{ $t('Profondeur déjà choisie') }} · {{ state.grantedDepth }}</small
    >
    <button
      type="button"
      :class="iconOnly ? 'inspection-action priority-action' : 'secondary small-button'"
      :disabled="disabled"
      :aria-pressed="manual ? undefined : state?.state === 'priority'"
      :aria-label="$t(label)"
      :title="[$t(label), $message(reason)].join(' · ')"
      @click="explore"
    >
      <Icon :name="manual ? 'split' : 'branch-priority'" :size="iconOnly ? 17 : 15" />
      <span v-if="!iconOnly">{{ $t(label) }}</span>
    </button>
    <small
      v-if="!iconOnly || message || eligibility.error"
      role="status"
      :class="{ 'node-action-status': iconOnly }"
      >{{ $message(message || reason) }}</small
    >
  </div>
</template>
<style lang="scss">
.branch-command {
  display: grid;
  justify-items: start;
  gap: 6px;
  width: 100%;
  small {
    color: var(--muted);
  }
}
</style>
