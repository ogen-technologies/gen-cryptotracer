<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { saveLocal } from '../portable/transport.ts';
import { chains, type Relation } from '../../../../packages/core/model.ts';
import { query } from '../api.ts';
import { useDossiers, useAtlasServices } from '../providers/composables.ts';
const dossiers = useDossiers();
const { useLoad, archive: archiveRead } = useAtlasServices();
const { readBase, id, event, e, sim, example, revision, editable = true } = defineProps<{
  editable?: boolean;
  readBase?: string;
  id: string;
  event: string;
  revision: number;
  example: boolean;
  e: Relation['proof'];
  sim?: string;
}>();

const open = shallowRef(false);
const message = shallowRef('');
const requesting = shallowRef(false), requested = shallowRef(false), retry = shallowRef(0);
const path = computed(() =>
  query((readBase ?? '/runs/' + id) + '/receipt', {
    chain: e.chain,
    tx: e.tx,
    simulation: sim,
    height: e.blockHash ? e.height : undefined,
    blockHash: e.blockHash || undefined,
  }),
);

const response = useLoad<{
  available: boolean;
  complete: boolean;
  blockMatches?: boolean;
  receipt?: unknown;
}>(
  () => (open.value ? path.value : null),
  () => revision + '/' + retry.value,
);

const data = computed(() => response.data);
const error = computed(() => response.error);
async function recover() {
  if (requesting.value || requested.value) return;
  requesting.value = true;
  try {
    await dossiers.retry('/runs/' + id, { event, chain: e.chain, tx: e.tx });
    requested.value = true;
    message.value = 'Récupération programmée.';
  } catch (err) {
    message.value = (err as Error).message;
  } finally {
    requesting.value = false;
  }
}
</script>

<template>
  <details @toggle="(evt) => (open = (evt.currentTarget as HTMLDetailsElement).open)">
    <summary>{{ $t('Reçu conservé ·') }} {{ chains[e.chain].name }}</summary>
    <template v-if="open && editable && data && !data.complete && !archiveRead && !sim && !example">
      <button
        class="secondary small-button"
        :disabled="requesting || requested"
        @click="recover"
      >
        {{ $t('Récupérer le reçu à son bloc') }}
      </button>
      <p role="status">{{ $message(message) }}</p>
    </template>
    <p v-if="open && data?.available && !data.complete">
      {{
        data.blockMatches === false
          ? $t('Le reçu conservé appartient à un autre bloc que cette preuve.')
          : $t('Reçu incomplet dans cette version.')
      }}
    </p>
    <template v-if="open">
      <p v-if="error" role="alert">{{ $message(error) }} <button class="cv-link" @click="retry++">{{ $t('Réessayer') }}</button></p>
      <template v-else>
        <template v-if="data?.available">
          <button
            class="secondary small-button"
            @click="saveLocal('recu-' + e.tx + '.json', data.receipt)"
          >
            {{ $t('Exporter le reçu') }}
          </button>
          <pre>{{ JSON.stringify(data.receipt, null, 2) }}</pre>
        </template>
        <p v-else>
          {{ data ? $t('Reçu manquant dans cette version.') : $t('Chargement du reçu…') }}
        </p>
      </template>
    </template>
  </details>
</template>
