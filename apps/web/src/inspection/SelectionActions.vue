<script setup lang="ts">
defineProps<{ count: number }>();
const emit = defineEmits<{ save: []; clear: [] }>();
</script>
<template>
  <div v-if="count" class="sim-actions">
    <button class="secondary small-button" @click="emit('save')">
      {{ $t('Exporter la sélection (') }}{{ count }})
    </button>
    <button class="secondary small-button" @click="emit('clear')">{{ $t('Effacer la sélection') }}</button>
  </div>
</template>
