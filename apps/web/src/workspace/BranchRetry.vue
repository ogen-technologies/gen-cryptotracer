<script setup lang="ts">
import { shallowRef } from 'vue';
import { useDossiers } from '../providers/composables.ts';
const dossiers = useDossiers();
const { base, node } = defineProps<{ base: string; node: string }>();
const state = shallowRef('');
</script>

<template>
  <button
    class="secondary small-button"
    :disabled="state === 'Programmée'"
    @click="
      async () => {
        try {
          await dossiers.retry(base, { node });
          state = 'Programmée';
        } catch (e) {
          state = (e as Error).message;
        }
      }
    "
  >
    {{ $t('Relancer la branche') }}
  </button>
  <span v-if="state" role="status">{{ $message(state) }}</span>
</template>
