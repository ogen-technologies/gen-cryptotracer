<script setup lang="ts">
import { computed } from 'vue';
import { chains, short, type Relation } from '../../../../packages/core/model.ts';
import { evidenceDisplay } from '../inspection/evidence-fields.ts';
import When from '../inspection/When.vue';

const { event } = defineProps<{ event: Relation; direction: string; at?: number; compact?: boolean }>();
const emit = defineEmits<{ open: [id: string] }>();
const display = computed(() => evidenceDisplay(event));
</script>
<template>
  <button class="pair-proof" type="button" @click="emit('open',event.id)">
    <span>{{ direction }} · {{ $t(display.title) }}</span>
    <strong>{{ event.kind === 'approval' ? event.protocol || chains[event.proof.chain].symbol : display.value }}</strong>
    <small v-if="!compact">
      <When v-if="at ?? event.proof.time" :at="at ?? event.proof.time" /><template v-else>{{ $t('Sans date') }}</template>
      · {{ short(event.proof.tx) }}
    </small>
    <small>{{ short(event.from.value) }} → {{ short(event.to.value) }} · {{ event.proof.position }}
      <template v-if="event.counterpart">{{ $t(' · réception ') }}{{ short(event.counterpart.tx) }}</template>
    </small>
  </button>
</template>
