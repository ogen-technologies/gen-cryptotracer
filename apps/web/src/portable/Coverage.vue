<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { query } from '../api.ts';
import { type ArchiveManifest } from '../../../../packages/core/archive.ts';
import { ProjectScope } from '../../../../packages/core/projects.ts';
import { useAtlasServices } from '../providers/composables.ts';
const { useLoad } = useAtlasServices();
const { m } = defineProps<{ m: ArchiveManifest }>();
const base = computed(() => {
  if (m.version === 3 && m.project) return '/projects/' + m.project.id + '/atlas';
  return m.project && m.points && m.points.length > 1
    ? new ProjectScope(m.project.id, m.run.id, m.points.map(p => p.id)).path : '/runs/' + m.run.id;
});
const offset = shallowRef(0);
const missing = shallowRef(0);
const gaps = useLoad<{ node: string; reason: string }[]>(() =>
  query(base.value + '/gaps', { offset: offset.value }),
);

const receipts = useLoad<{ items: { chain: string; tx: string }[]; total: number }>(() =>
  m.missingReceipts ? query(base.value + '/missing-receipts', { offset: missing.value }) : null,
);
</script>

<template>
  <details>
    <summary>{{ $t('Lacunes enregistrées') }}</summary>
    <p v-for="g in gaps.data" :key="g.node + g.reason">
      <code>{{ g.node }}</code>
      · {{ $message(g.reason) }}
    </p>
    <p v-if="gaps.data?.length === 0">{{ $t('Aucune lacune à cette page.') }}</p>
    <button v-if="offset > 0" class="secondary small-button" @click="offset = offset - 100">
      {{ $t('Précédentes') }}
    </button>
    <button
      v-if="gaps.data?.length === 100"
      class="secondary small-button"
      @click="offset = offset + 100"
    >
      {{ $t('Suivantes') }}
    </button>
  </details>
  <details v-if="!!m.missingReceipts">
    <summary>{{ $t('Transactions sans reçu ·') }} {{ m.missingReceipts }}</summary>
    <p v-for="r in receipts.data?.items" :key="r.chain + r.tx">
      {{ r.chain }} ·
      <code>{{ r.tx }}</code>
    </p>
    <button v-if="missing > 0" class="secondary small-button" @click="missing = missing - 25">
      {{ $t('Précédentes') }}
    </button>
    <button
      v-if="missing + 25 < m.missingReceipts"
      class="secondary small-button"
      @click="missing = missing + 25"
    >
      {{ $t('Suivantes') }}
    </button>
  </details>
  <p v-if="gaps.error || receipts.error" role="alert">{{ $message(gaps.error) || $message(receipts.error) }}</p>
</template>
