<script setup lang="ts">
import { chains } from '../../../../packages/core/model.ts';
import type { Source } from './cases.ts';
import ChainBadge from '../inspection/ChainBadge.vue';
import When from '../inspection/When.vue';
defineProps<{ source: Source }>();
const labels = {
  blocks: 'Blocs confirmés',
  receipts: 'Reçus de transaction',
  history: 'Historique des adresses',
};
</script>
<template>
  <section class="source-row capabilities" :aria-label="chains[source.chain].name">
    <header>
      <ChainBadge :chain="source.chain" /><strong>{{ chains[source.chain].name }}</strong>
    </header>
    <dl>
      <div v-for="c in source.capabilities" :key="c.key">
        <dt>{{ $t(labels[c.key]) }}</dt>
        <dd>
          <strong v-if="c.retryAt" class="attention"
            >{{ $t('Reprise prévue') }} · <When :at="c.retryAt"
          /></strong>
          <strong v-else-if="c.state === 'unconfigured'" class="attention">{{
            $t('À configurer')
          }}</strong>
          <strong v-else-if="c.state === 'partial'">{{ $t('Couverture partielle') }}</strong>
          <span v-else>{{ $t('Configurée') }}</span>
          <small v-if="c.host">{{ c.host }}</small>
          <small v-if="c.lastSuccess"
            >{{ $t('Dernier succès') }} · <When :at="c.lastSuccess"
          /></small>
          <small v-else-if="c.host">{{ $t('Aucune lecture observée') }}</small>
        </dd>
      </div>
    </dl>
    <small v-if="source.chain === 'bsc' && !source.configured">{{
      $t('Historique des adresses disponible avec NODEREAL_API_KEY ou BSC_RPC_URL.')
    }}</small>
    <small v-if="source.chain === 'sol'">{{
      source.extended
        ? $t('Historique des comptes de jetons par propriétaire.')
        : $t('L’historique public peut omettre les comptes de jetons fermés.')
    }}</small>
  </section>
</template>
<style lang="scss">
.capabilities {
  display: grid;
  gap: 0.55rem;
  header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  dl {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
    gap: 0.6rem;
  }
  dt,
  small {
    color: var(--muted);
  }
  dd {
    margin: 0.2rem 0 0;
    overflow-wrap: anywhere;
  }
  dd strong {
    font-size: inherit;
  }
  .attention {
    color: var(--ink);
  }
}
</style>
