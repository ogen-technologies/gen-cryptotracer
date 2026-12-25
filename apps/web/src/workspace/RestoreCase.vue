<script setup lang="ts">
import { shallowRef } from 'vue';
const props = defineProps<{ restore: (file: File) => Promise<void> }>();
const input = shallowRef<HTMLInputElement | null>(null);
const busy = shallowRef(false);
const error = shallowRef('');

async function restore(file: File) {
  busy.value = true;
  error.value = '';
  try {
    await props.restore(file);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="archive-restore">
    <input
      ref="input"
      hidden
      type="file"
      accept=".ctbackup"
      @change="
        (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          (e.target as HTMLInputElement).value = '';
          if (file) void restore(file);
        }
      "
    />
    <button class="secondary small-button" :disabled="busy" @click="input?.click()">
      {{ busy ? $t('Vérification et restauration…') : $t('Restaurer une sauvegarde') }}
    </button>
    <p v-if="error" role="alert">{{ $message(error) }}</p>
  </div>
</template>
