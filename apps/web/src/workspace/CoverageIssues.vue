<script setup lang="ts">
import { shallowRef } from 'vue';
import { short, type Run } from '../../../../packages/core/model.ts';
import { number, query } from '../api.ts';
import { useAtlasServices, useDossiers } from '../providers/composables.ts';
import Pagination from '../ui/Pagination.vue';

const props = defineProps<{
  run: Run;
  base: string;
  gapPage: number;
  receiptPage: number;
  clock: number;
  onLocate: (id: string) => void;
  onResume: () => void;
}>();
const emit = defineEmits<{ gaps: [number]; receipts: [number] }>();
const { useLoad } = useAtlasServices(),
  dossiers = useDossiers();
const revision = shallowRef(0),
  busy = shallowRef(''),
  feedback = shallowRef('');
type Missing = { chain: string; tx: string; event: string };
const gaps = useLoad<{ node: string; reason: string; kind: string }[]>(
  () => query(props.base + '/gaps', { offset: props.gapPage }),
  () => props.clock + '/' + props.run.status + '/' + revision.value,
);
const receipts = useLoad<{ items: Missing[]; total: number }>(
  () => query(props.base + '/missing-receipts', { offset: props.receiptPage }),
  () => props.clock + '/' + props.run.status + '/' + revision.value,
);
async function repair(target: { node: string } | Missing) {
  if (busy.value) return;
  busy.value = 'node' in target ? target.node : target.tx;
  try {
    await dossiers.retry(props.base, target);
    feedback.value = 'Réparation programmée.';
    revision.value++;
  } catch (e) {
    feedback.value = (e as Error).message;
  } finally {
    busy.value = '';
  }
}
</script>
<template>
  <section class="cv-section">
    <h3>{{ $t('Branches à vérifier') }}</h3>
    <p v-if="gaps.error" role="alert">
      {{ $message(gaps.error) }} <button class="cv-link" @click="revision++">{{ $t('Réessayer') }}</button>
    </p>
    <p v-else-if="!gaps.data" class="cv-muted">{{ $t('Lecture des lacunes…') }}</p>
    <p v-else-if="!gaps.data.length" class="cv-muted">{{ $t('Aucune lacune enregistrée sur cette page.') }}</p>
    <div v-for="g in gaps.data" :key="g.node + g.reason + g.kind" class="cv-row">
      <div>
        <strong>{{ g.kind === 'limit' ? $t('Limite de collecte') : $t('Couverture incomplète') }}</strong
        ><small>{{ $message(g.reason) }}</small>
        <button class="cv-link" :title="g.node" @click="onLocate(g.node)">
          {{ short(g.node.split(':').at(-1)!) }} {{ $t('· Localiser') }}
        </button>
      </div>
      <button
        v-if="!run.example && g.kind !== 'limit'"
        class="secondary small-button"
        :disabled="!!busy"
        @click="repair({ node: g.node })"
      >
        {{ $t('Relancer la branche') }}
      </button>
      <button
        v-else-if="!run.example && run.status !== 'running'"
        class="secondary small-button"
        @click="onResume"
      >
        {{ $t('Ajuster les limites') }}
      </button>
    </div>
    <div v-if="gapPage || gaps.data?.length === 100" class="pager">
      <button :disabled="!gapPage" @click="emit('gaps', gapPage - 100)">{{ $t('Précédentes') }}</button
      ><button :disabled="gaps.data?.length !== 100" @click="emit('gaps', gapPage + 100)">
        {{ $t('Suivantes') }}
      </button>
    </div>
  </section>
  <section class="cv-section">
    <h3>
      {{ $t('Transactions sans reçu') }} <span v-if="receipts.data">{{ number(receipts.data.total) }}</span>
    </h3>
    <p v-if="receipts.error" role="alert">
      {{ $message(receipts.error) }} <button class="cv-link" @click="revision++">{{ $t('Réessayer') }}</button>
    </p>
    <p v-else-if="!receipts.data" class="cv-muted">{{ $t('Vérification des reçus…') }}</p>
    <p v-else-if="!receipts.data.total" class="cv-muted">
      {{ $t('Toutes les transactions référencées ont un reçu conservé.') }}
    </p>
    <div v-for="m in receipts.data?.items" :key="m.chain + m.tx" class="cv-row">
      <div>
        <strong>{{ m.chain.toUpperCase() }}</strong
        ><code :title="m.tx">{{ short(m.tx) }}</code>
      </div>
      <button
        v-if="!run.example"
        class="secondary small-button"
        :disabled="!!busy"
        @click="repair(m)"
      >
        {{ $t('Récupérer le reçu') }}
      </button>
    </div>
    <Pagination
      v-if="receipts.data"
      compact
      :offset="receiptPage"
      :total="receipts.data.total"
      :size="25"
      :onChange="(n) => emit('receipts', n)"
    />
  </section>
  <p v-if="feedback" role="status">{{ $message(feedback) }}</p>
</template>
