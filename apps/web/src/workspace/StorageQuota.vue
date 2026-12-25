<script setup lang="ts">
import { shallowRef } from 'vue';
import { formatBytes as size } from '../locales/bytes.ts';

const props = defineProps<{
  title: string;
  used: number;
  limit: number;
  label?: string;
  busy?: boolean;
}>();
const emit = defineEmits<{ apply: [limitMiB: number] }>();
const draft = shallowRef<number>();
function apply() {
  if (props.busy || !draft.value || !Number.isSafeInteger(draft.value) || draft.value < 1) return;
  emit('apply', draft.value);
  draft.value = undefined;
}
</script>

<template>
  <div class="storage-quota" :class="{ full: used >= limit }">
    <div class="storage-title">
      <h3>{{ $t(title) }}</h3>
      <strong>{{ size(used) }} / {{ size(limit) }}</strong>
    </div>
    <progress :value="Math.min(used, limit)" :max="limit" :aria-label="$t(title)" />
    <form v-if="label" class="storage-controls" @submit.prevent="apply">
      <label>
        {{ $t(label) }}
        <input v-model.number="draft" required type="number" min="1" step="1"
          :disabled="busy" :placeholder="String(limit / 1048576)" />
      </label>
      <button class="secondary" :disabled="busy || !Number.isSafeInteger(draft) || !draft || draft < 1">
        {{ $t('Appliquer') }}
      </button>
    </form>
  </div>
</template>

<style lang="scss">
.storage-quota {
  display: grid;
  gap: .35rem;
  min-width: 0;
  + .storage-quota { margin-top: 1.15rem; }
  .storage-title h3 { margin: 0; }
  strong { font-variant-numeric: tabular-nums; }
  &.full progress { accent-color: var(--warn, #df9228); }
  .storage-controls { align-items: flex-end; justify-content: flex-start; }
  .storage-controls label { margin: .25rem 0 0; flex: 1 1 10rem; min-width: 0; font-size: .82rem; }
  .storage-controls input { width: 100%; min-width: 0; }
}
</style>
