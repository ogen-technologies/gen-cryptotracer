<script setup lang="ts">
import { useAtlasServices } from '../providers/composables.ts';
import Icon from '../ui/Icon.vue';

const { useLoad } = useAtlasServices();
const health = useLoad<{ database: 'sqlite' | 'pg' }>(() => '/health');
</script>

<template>
  <span class="library-location" role="status">
    <Icon name="database" :size="15" />
    <template v-if="health.data">
      {{ $t('Base active') }} · {{ health.data.database === 'pg' ? 'PostgreSQL' : 'SQLite' }}
    </template>
    <template v-else>{{ $t(health.error ? 'Base indisponible' : 'Connexion à la base…') }}</template>
  </span>
</template>

<style lang="scss">
.library-location {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
  font-size: 13px;
}
</style>
