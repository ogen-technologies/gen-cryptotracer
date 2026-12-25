<script setup lang="ts">
import { revealStep } from '../../../../packages/core/map-view.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';

defineProps<{
  trail: { id: string; label: string }[];
  canOpen: boolean;
  shown: number;
  total: number;
  outside: number;
}>();
defineEmits<{ back: [depth: number]; open: []; more: [all: boolean] }>();
</script>

<template>
  <section v-if="trail.length || canOpen" class="orbit-branch" :aria-label="$t('Exploration de branche')">
    <nav v-if="trail.length" class="orbit-trail" :aria-label="$t('Parcours orbital')">
      <button type="button" class="orbit-back" @click="$emit('back', trail.length - 1)">
        <span aria-hidden="true">←</span> {{ $t('Retour') }}
      </button>
      <ol>
        <li v-for="(node, depth) in trail" :key="node.id">
          <button v-if="depth < trail.length - 1" type="button" :title="node.label" @click="$emit('back', depth + 1)">{{ node.label }}</button>
          <strong v-else aria-current="page" :title="node.label">{{ node.label }}</strong>
        </li>
      </ol>
    </nav>
    <div v-if="trail.length" class="orbit-batch">
      <span role="status">{{ $t('Descendants directs') }} {{ number(shown) }} / {{ number(total) }}
        <template v-if="outside"> · {{ $t('Contreparties externes') }} {{ number(outside) }}</template>
      </span>
      <template v-if="shown < total">
        <button type="button" @click="$emit('more', false)">+ {{ number(Math.min(revealStep, total - shown)) }}</button>
        <button type="button" @click="$emit('more', true)">{{ $t('Tout afficher') }}</button>
      </template>
    </div>
    <button v-if="canOpen" type="button" class="orbit-open" @click="$emit('open')">
      <Icon name="network" :size="15" /> {{ $t('Explorer la branche') }}
    </button>
  </section>
</template>
