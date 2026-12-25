<script setup lang="ts">
import { displayAmount } from '../locales/format.ts';
import { computed, shallowRef } from 'vue';

import { type NodeProfile } from '../../../../packages/core/inspection.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';
const { p } = defineProps<{ p: NodeProfile }>();
const all = shallowRef(false);
const visible = computed(() => (all.value ? p.volumes : p.volumes.slice(0, 3)));
</script>

<template>
  <section class="profile-section">
    <h4>
      {{
        p.node.type === 'transaction' && p.node.chain === 'btc'
          ? $t('Montants de la transaction')
          : $t('Transferts observés dans le dossier')
      }}
    </h4>
    <template v-if="p.volumes.length">
      <div class="asset-list">
        <div
          v-for="v in visible"
          :key="JSON.stringify([v.asset.id, v.asset.tokenId])"
          class="asset-flow"
        >
          <details>
            <summary>
              {{ v.asset.symbol }}
              {{ v.asset.tokenId !== undefined ? ' #' + v.asset.tokenId : '' }}
            </summary>
            <code>{{ v.asset.id }}</code>
          </details>
          <dl>
            <div>
              <dt>
                <Icon name="incoming" :size="12" />
                {{ $t('Reçu') }}
              </dt>
              <dd>
                {{
                  v.unknown && !v.known
                    ? $t('Indéterminé')
                    : (v.unknown ? '≥ ' : '') + displayAmount(v.in, v.asset)
                }}
                <small v-if="!!v.unknown">{{ v.unknown }} {{ $t('crédit(s) inconnu(s)') }}</small>
                <small v-if="v.grossIn !== undefined && v.grossIn !== v.in">
                  {{ $t('Brut observé') }} {{ displayAmount(v.grossIn, v.asset) }}
                </small>
                <small v-if="!!v.fees && v.fees !== '0'">
                  {{ $t('Frais de transfert') }} {{ displayAmount(v.fees, v.asset) }}
                </small>
              </dd>
            </div>
            <div>
              <dt>
                <Icon name="outgoing" :size="12" />
                {{ $t('Envoyé') }}
              </dt>
              <dd>
                {{
                  v.sentUnknown && !v.sentKnown
                    ? $t('Indéterminé')
                    : (v.sentUnknown ? '≥ ' : '') + displayAmount(v.out, v.asset)
                }}
              </dd>
            </div>
          </dl>
        </div>
      </div>
      <small v-if="visible.some((v) => v.asset.decimals === null)" class="profile-empty">
        {{ $t('Unités brutes · nombre de décimales du jeton inconnu dans le dossier.') }}
      </small>
      <button v-if="p.volumes.length > 3" class="profile-link" @click="all = !all">
        {{ all ? $t('Réduire les actifs') : $t('Voir les ') + number(p.volumes.length) + $t(' actifs') }}
      </button>
    </template>
    <p v-else class="profile-empty">
      {{
        p.directions.context
          ? $t('Les montants échangés entre participants figurent dans l’activité.')
          : $t('Aucun transfert direct enregistré dans ce dossier.')
      }}
    </p>
  </section>
</template>
