<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { CollectionActivity } from '../../../../packages/core/supervision.ts';
import { bookmarkColorName, isBookmarkColor, type Bookmark } from '../../../../packages/core/bookmarks.ts';
import { chains, short } from '../../../../packages/core/model.ts';
import type { MapGroup } from '../../../../packages/core/map-view.ts';
import type { Decoration } from './signals.ts';
import { groupTitle } from './navigation-groups.ts';
import Icon from '../ui/Icon.vue';
import TagChip from '../inspection/TagChip.vue';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';

const props = defineProps<{
  activity?: CollectionActivity;
  marks: Bookmark[];
  tags?: ReadonlyMap<string, LayerTag[]>;
  group: string;
  decoration?: Decoration;
  groups: MapGroup[];
  onAll: () => void;
  onLocate: (id: string) => void;
}>();
const tab = shallowRef<'active' | 'marks'>();
const offset = shallowRef(0);
const active = computed(() =>
  props.group ? (props.decoration?.active ?? []) : (props.activity?.nodes ?? []),
);
const marked = computed(() => (props.group ? (props.decoration?.marks ?? []) : props.marks));
const title = computed(() => props.groups.find((g) => g.id === props.group));
const items = computed(() => (tab.value === 'marks' ? marked.value : active.value));
watch(
  () => props.group,
  (id) => {
    if (id) tab.value = active.value.length ? 'active' : 'marks';
  },
  { immediate: true },
);
watch([tab, () => props.group], () => (offset.value = 0));
watch(
  () => items.value.length,
  (n) => {
    offset.value = Math.min(offset.value, Math.max(0, Math.ceil(n / 15) - 1) * 15);
  },
);
</script>
<template>
  <section class="nav-signals" :aria-label="$t('Activité et repères')">
    <div v-if="group" class="signal-scope">
      <span>{{ title ? groupTitle(title) : $t('Groupe sélectionné') }}</span
      ><button @click="onAll">{{ $t('Tout le dossier') }}</button>
    </div>
    <div class="signal-switch">
      <button
        v-if="activity || group"
        :aria-expanded="tab === 'active'"
        @click="tab = tab === 'active' ? undefined : 'active'"
      >
        <i class="signal-dot" /> {{ $t('En cours') }} <b>{{ active.length }}</b>
      </button>
      <button :aria-expanded="tab === 'marks'" @click="tab = tab === 'marks' ? undefined : 'marks'">
        <Icon name="star" :size="13" /> {{ $t('Repères') }} <b>{{ marked.length }}</b>
      </button>
    </div>
    <div v-if="tab" class="signal-list">
      <button
        v-for="n in items.slice(offset, offset + 15)"
        :key="n.id"
        @click="onLocate(n.id)"
        :title="n.value"
      >
        <span v-if="'color' in n && isBookmarkColor(n.color)" class="bookmark-list-star" :style="{color: n.color}" :title="$t(bookmarkColorName(n.color))">
          <Icon name="star" :size="13" /><span class="visually-hidden">{{ $t(bookmarkColorName(n.color)) }}</span>
        </span><small>{{ chains[n.chain].symbol }}</small
        ><span>{{ n.label || short(n.value) }} <TagChip v-if="tags?.get(n.id)?.[0]" :tag="tags.get(n.id)![0]" /></span
        ><Icon name="focus" :size="14" />
      </button>
      <p v-if="!items.length">
        {{ tab === 'active' ? $t('Aucun nœud en cours.') : $t('Aucun nœud mis en évidence.') }}
      </p>
      <div v-if="items.length > 15" class="pager">
        <button :disabled="!offset" @click="offset -= 15">{{ $t('Précédents') }}</button
        ><button :disabled="offset + 15 >= items.length" @click="offset += 15">{{ $t('Suivants') }}</button>
      </div>
    </div>
  </section>
</template>
