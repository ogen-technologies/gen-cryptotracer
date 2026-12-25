<script setup lang="ts">
import { displayAmount } from '../locales/format.ts';
import { chains, short, type Relation } from '../../../../packages/core/model.ts';
import { creditedAmount } from '../../../../packages/core/simulation.ts';
import { formatTime } from '../inspection/identity.ts';
import Icon from '../ui/Icon.vue';

defineProps<{ transfer?: Relation; title?: string; principal?: string; backward?: boolean }>();
</script>
<template>
  <div class="sim-origin">
    <div class="sim-principal">
      <small>{{
        principal
          ? $t('Montant suivi')
          : backward
            ? $t('Montant net reçu')
            : $t('Montant de départ')
      }}</small>
      <strong>{{
        transfer ? displayAmount(principal ?? creditedAmount(transfer), transfer.asset) : title
      }}</strong>
    </div>
    <div v-if="transfer" class="sim-origin-route">
      <div>
        <span :title="transfer.from.value">{{
          transfer.from.label || short(transfer.from.value)
        }}</span>
        <Icon name="arrow" :size="14" />
        <span :title="transfer.to.value">{{ transfer.to.label || short(transfer.to.value) }}</span>
      </div>
      <small :title="transfer.proof.tx">
        {{ chains[transfer.proof.chain].name }} · {{ formatTime.format(transfer.proof.time) }} UTC ·
        {{ short(transfer.proof.tx) }}
      </small>
    </div>
  </div>
</template>
