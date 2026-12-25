<script setup lang="ts">
import { kinds, kindNames } from '../../../../packages/core/model.ts';
import { sideName, sides, type Side, type NodeProfile } from '../../../../packages/core/inspection.ts';
import { number } from '../api.ts';
import When from './When.vue';

defineProps<{ p: NodeProfile }>();
const emit = defineEmits<{ activity: [side: Side | '']; peers: [] }>();
</script>
<template>
  <section class="profile-section">
    <div class="profile-stats">
      <button @click="emit('activity', '')">
        <b>{{ number(p.count) }}</b>
        <span>{{ $t('Événement') }}{{ p.count === 1 ? '' : 's' }}</span>
      </button>
      <button @click="emit('peers')">
        <b>{{ number(p.peerCount) }}</b>
        <span>
          {{ p.node.type === 'transaction' ? 'Participant' : $t('Voisin') }}
          {{ p.peerCount === 1 ? '' : 's' }}
        </span>
      </button>
    </div>
    <template v-if="p.count > 0">
      <div class="direction-band" aria-hidden="true">
        <i
          v-for="s in sides.filter((s) => !!p.directions[s])"
          :key="s"
          :class="s"
          :style="{ flex: p.directions[s] }"
        />
      </div>
      <div class="direction-key">
        <button
          v-for="s in sides.filter((s) => !!p.directions[s])"
          :key="s"
          :title="$t('Filtrer les événements · ') + $t(sideName(s, p.node))"
          :class="s"
          @click="emit('activity', s)"
        >
          <i />
          {{ $t(sideName(s, p.node)) }}
          <b>{{ number(p.directions[s]) }}</b>
        </button>
      </div>
      <div v-if="p.node.type === 'contract'" class="profile-kinds">
        <span v-for="k in kinds.filter((k) => p.kinds[k])" :key="k">
          {{ $t(kindNames[k]) }}
          <b>{{ number(p.kinds[k]) }}</b>
        </span>
      </div>
      <dl class="profile-data">
        <div>
          <dt>{{ $t('Premier événement') }}</dt>
          <dd>
            <When :at="p.first" />
          </dd>
        </div>
        <div>
          <dt>{{ $t('Dernier événement') }}</dt>
          <dd>
            <When :at="p.last" />
          </dd>
        </div>
      </dl>
    </template>
  </section>
</template>
