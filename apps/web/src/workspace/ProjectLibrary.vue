<script setup lang="ts">
import { shallowRef } from 'vue';
import type { Project } from '../../../../packages/core/projects.ts';
import { caseNameLimit } from '../../../../packages/core/model.ts';
import { useAtlasServices } from '../providers/composables.ts';
import Modal from '../ui/Modal.vue';
import Icon from '../ui/Icon.vue';
import RestoreCase from './RestoreCase.vue';
import DemoLink from './DemoLink.vue';
import LibraryLocation from './LibraryLocation.vue';
const props = defineProps<{ creating: boolean; close: () => void; opening: string; problem: string; create: (name: string) => Promise<void>; restore: (file: File) => Promise<void> }>();
const emit = defineEmits<{ open: [project: Project]; renamed: [] }>();
const { call, useLoad } = useAtlasServices();
const name = shallowRef(''),
  editing = shallowRef(''),
  revision = shallowRef(0),
  busy = shallowRef(false),
  error = shallowRef('');
const projects = useLoad<(Project & { points: number })[]>(
  () => (props.creating ? null : '/projects'),
  () => revision.value,
);
async function save() {
  if (busy.value || !name.value.trim()) return;
  busy.value = true;
  error.value = '';
  try {
    if (props.creating)
      await props.create(name.value);
    else {
      await call('/projects/' + editing.value + '/name', 'PUT', { name: name.value });
      editing.value = '';
      revision.value++;
      emit('renamed');
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal :title="$t(creating ? 'Créer un projet' : 'Projets')" :close="close">
    <LibraryLocation />
    <form v-if="creating" class="launch-form" @submit.prevent="save">
      <label>
        {{ $t('Nom du projet') }}
        <input v-model="name" autofocus required :maxlength="caseNameLimit" />
      </label>
      <p class="muted">
        {{
          $t(
            'Votre projet sera enregistré dans cette base. Ajoutez ensuite une adresse publique ou une transaction pour commencer.',
          )
        }}
      </p>
      <button class="primary primary-button" :disabled="busy || !name.trim()">
        {{ $t('Créer le projet') }}
      </button>
    </form>
    <template v-else>
      <RestoreCase :restore="restore" />
      <p v-if="projects.data?.length === 0" class="empty">{{ $t('Aucun projet enregistré.') }}</p>
      <p v-if="projects.data?.length === 0" class="muted">
        {{ $t('Une autre bibliothèque ? Docker utilise PostgreSQL par défaut. Le mode local utilise SQLite par défaut. Relancez le mode utilisé à la création du projet.') }}
      </p>
      <div v-for="p in projects.data" :key="p.id" class="case-entry">
        <form v-if="editing === p.id" class="project-rename" @submit.prevent="save">
          <input
            v-model="name"
            :aria-label="$t('Nom du projet')"
            :maxlength="caseNameLimit"
            required
            autofocus
          />
          <button :disabled="busy">{{ $t('Enregistrer') }}</button>
          <button type="button" @click="editing = ''">{{ $t('Annuler') }}</button>
        </form>
        <template v-else>
          <button class="case-row" @click="emit('open', p)">
            <Icon name="folder" />
            <span>
              <strong>{{ p.id === 'atlas-example' ? $t(p.name) : p.name }}</strong>
              <small>{{ p.points }} · {{ $t('Nœuds principaux') }}</small>
            </span>
          </button>
          <button
            v-if="p.id !== 'atlas-example'"
            class="icon-btn icon-button"
            :aria-label="$t('Renommer le projet') + ' ' + p.name"
            @click="
              editing = p.id;
              name = p.name;
            "
          >
            <Icon name="pencil" :size="16" />
          </button>
        </template>
      </div>
      <DemoLink />
    </template>
    <p v-if="opening" role="status">{{ $t('Ouverture du projet…') }} {{ opening }}</p>
    <p v-if="error || problem || projects.error" role="alert">{{ $message(error || problem || projects.error) }}</p>
  </Modal>
</template>
