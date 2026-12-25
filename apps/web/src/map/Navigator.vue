<script setup lang="ts">
import { useId } from 'vue';
import { chains } from '../../../../packages/core/model.ts';
import { nodeNames, revealStep } from '../../../../packages/core/map-view.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';
import PanelSections from '../workspace/PanelSections.vue';
import { networks } from './layout.ts';
import { groupTitle, type NavigatorSection, type Props } from './navigation-groups.ts';
const sections = [['groups', 'Groupes'], ['hidden', 'Masqués']] as const;
const panelId = useId();
const emit = defineEmits<{ section: [key: NavigatorSection] }>();
const {
  section,
  hiddenCount,
  detail,
  groups,
  busy,
  pathView,
  active,
  onClose,
  onMode,
  onGroup,
  onGroupTable,
  hasPrevious,
  hasNext,
  onMove,
} = defineProps<Props>();
</script>

<template>
  <aside class="map-navigator" :aria-label="$t('Navigateur de la carte')">
    <header>
      <strong>{{ $t('Navigateur') }}</strong>
      <div v-if="section === 'groups'" class="map-history">
        <button
          :aria-label="$t('Vue précédente')"
          :disabled="!hasPrevious"
          :title="$t('Revenir au niveau de détail précédent')"
          @click="
            () => {
              onMove(-1);
            }
          "
        >
          <Icon name="right" :size="14" :style="{ transform: 'rotate(180deg)' }" />
        </button>
        <button
          :aria-label="$t('Vue suivante')"
          :disabled="!hasNext"
          :title="$t('Rétablir le niveau de détail suivant')"
          @click="
            () => {
              onMove(1);
            }
          "
        >
          <Icon name="right" :size="14" />
        </button>
      </div>
      <button class="map-tool-icon" :aria-label="$t('Fermer le navigateur')" @click="onClose">
        <Icon name="close" :size="15" />
      </button>
    </header>
    <PanelSections class="navigator-sections" :items="sections" :active="section" :panel-id="panelId"
      label="Sections du navigateur" @select="emit('section', $event)">
      <template #default="{ value, label }">
        <span v-if="value === 'hidden'" class="hidden-tab">
          <Icon name="eyeOff" :size="14" />{{ label }}
          <b :class="{ populated: hiddenCount }">{{ number(hiddenCount) }}</b>
        </span>
        <template v-else>{{ label }}</template>
      </template>
    </PanelSections>
    <div :id="panelId" :key="section" class="navigator-body" role="tabpanel" :aria-labelledby="panelId + '-' + section">
      <slot v-if="section === 'hidden'" name="hidden" />
      <template v-else>
        <slot />
        <div class="map-policies" role="group" :aria-label="$t('Détail de la vue générale')">
          <button
            v-for="[m, title] in [
              ['auto', 'Auto'],
              ['compact', 'Tout regrouper'],
              ['full', 'Tout déplier'],
            ] as const"
            :key="m"
            :aria-pressed="!pathView && detail.mode === m && !Object.keys(detail.groups).length"
            @click="onMode(m)"
          >
            {{ $t(title) }}
          </button>
        </div>
        <p v-if="pathView">
          {{ $t('Un chemin est isolé. Choisissez une vue générale pour parcourir ses groupes.') }}
        </p>
        <template v-else>
          <p class="map-list-heading">
            {{ $t('Groupes') }}
            <span>{{ $t('Nœuds individuels / total') }}</span>
          </p>
          <div class="map-groups">
            <div
              v-for="g in groups"
              :key="g.id"
              :class="'map-group' + (active === g.id ? ' active' : '')"
              role="group"
              :aria-label="groupTitle(g)"
            >
              <div class="map-group-title">
                <i :style="{ background: networks[g.chain] }" />
                <strong>{{ g.pointName ? g.pointName + ' · ' : '' }}{{ chains[g.chain].symbol }} · {{ $t(nodeNames[g.type][1]) }}</strong>
                <small>
                  {{ $t('Niv.') }} {{ g.depth }}
                  {{ g.depth === 6 ? '+' : '' }}
                </small>
                <button
                  class="map-table-link"
                  :title="$t('Lister les membres dans la table')"
                  :aria-label="$t('Lister les membres dans la table')"
                  @click="onGroupTable(g.id)"
                >
                  <Icon name="table" :size="13" />
                </button>
              </div>
              <div class="map-group-progress">
                <span>
                  <i
                    :style="{
                      width: (100 * g.shown) / g.total + '%',
                      background: networks[g.chain],
                    }"
                  />
                </span>
                <output>{{ number(g.shown) }} / {{ number(g.total) }}</output>
              </div>
              <div class="map-group-actions">
                <button
                  v-if="g.shown < g.total"
                  :disabled="busy"
                  @click="onGroup(g, g.total - g.shown <= revealStep ? -1 : g.shown + revealStep)"
                >
                  {{ $t('Déplier') }} {{ number(Math.min(revealStep, g.total - g.shown)) }}
                </button>
                <button v-if="g.total - g.shown > revealStep" :disabled="busy" @click="onGroup(g, -1)">
                  {{ $t('Tout le groupe') }}
                </button>
                <button v-if="g.shown > 0" :disabled="busy" @click="onGroup(g, 0)">{{ $t('Replier') }}</button>
              </div>
            </div>
            <p v-if="!groups.length">{{ $t('Aucun groupe à déplier.') }}</p>
          </div>
        </template>
      </template>
    </div>
  </aside>
</template>
