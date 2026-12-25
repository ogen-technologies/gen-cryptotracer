<script setup lang="ts">
import { chains, type Chain } from '../../../../packages/core/model.ts';
import { symbols } from './identity.ts';
const { chain } = defineProps<{ chain: Chain }>();
</script>

<template>
  <span :class="'chain-badge ' + chain">
    <b>{{ symbols[chain] }}</b>
    {{ chains[chain].symbol }}
  </span>
</template>
