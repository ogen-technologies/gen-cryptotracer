<script setup lang="ts">
import { kindNames, short } from '../../../../packages/core/model.ts';
import { type NodeProfile } from '../../../../packages/core/inspection.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';
import { type Props } from './profile.ts';
const { path, p, onSelect, onEvidence } = defineProps<{
  p: NodeProfile;
  path?: NodeProfile['path'];
  onSelect: Props['onSelect'];
  onEvidence: Props['onEvidence'];
}>();
</script>

<template>
  <details class="profile-disclosure">
    <summary>
      {{ $t('Preuves du chemin') }}
      <span>
        {{ number((path ?? p.path).nodes.length - 1) }} {{ $t('étape') }}{{ (path ?? p.path).nodes.length > 2 ? 's' : '' }}
      </span>
    </summary>
    <ol class="profile-trail">
      <li v-for="(n, i) in (path ?? p.path).nodes" :key="n.id">
        <button @click="onSelect(n)" :disabled="n.id === p.node.id" :title="n.value">
          {{ n.label || short(n.value) }}
        </button>
        <template v-if="i > 0">
          <button
            v-if="n.via"
            class="profile-link"
            :aria-label="$t('Étape ') + i"
            @click="onEvidence(n.via!)"
          >
            {{ n.discovery ? $t(kindNames[n.discovery.kind]) : $t('Preuve') }}
            <Icon name="file" :size="12" />
          </button>
          <small v-else>{{ $t('Lien de contexte') }}</small>
        </template>
      </li>
    </ol>
  </details>
</template>
