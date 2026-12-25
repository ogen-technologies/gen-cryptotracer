<script setup lang="ts">
import { formatTime } from '../inspection/identity.ts';

const { source, loading = 'Lecture en cours…' } = defineProps<{
  source: {
    status: 'idle' | 'loading' | 'ready' | 'stale' | 'error';
    error?: string;
    updatedAt?: number;
    pending: boolean;
    retry: () => void;
  };
  loading?: string;
}>();
</script>

<template>
  <div v-if="source.status === 'loading' || source.error" class="resource-status">
    <p v-if="source.error" role="alert">
      {{ $message(source.error) }}
      <button type="button" class="text-button" :disabled="source.pending" @click="source.retry()">
        {{ $t(source.pending ? 'Actualisation…' : 'Réessayer') }}
      </button>
    </p>
    <p v-else role="status">{{ $t(loading) }}</p>
    <small v-if="source.error && source.updatedAt" role="status">
      {{ $t('Dernière lecture disponible') }} · {{ formatTime.format(source.updatedAt) }} UTC
    </small>
  </div>
</template>

<style lang="scss">
.resource-status {
  padding: .5rem;
  overflow-wrap: anywhere;
  color: var(--muted);
  line-height: 1.5;
  p { margin: 0; }
  [role='alert'] { color: var(--ink); }
  button { color: var(--accent); margin-inline-start: .5rem; }
}
</style>
