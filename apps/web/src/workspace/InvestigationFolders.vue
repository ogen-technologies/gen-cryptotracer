<script setup lang="ts">
import { computed, nextTick, shallowReactive, shallowRef, useId } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import type { InvestigationFolder, PrimarySource } from '../../../../packages/core/projects.ts';
import FolderReferences from './FolderReferences.vue';
import { useAtlasServices, useDossiers } from '../providers/composables.ts';
import Modal from '../ui/Modal.vue';
import Icon from '../ui/Icon.vue';

const props = defineProps<{
  project: string;
  folders: InvestigationFolder[];
  nodes: Run[];
  retired?: PrimarySource[];
  destination: string;
  creating?: boolean;
  readonly?: boolean;
  problem?: string;
}>();
const emit = defineEmits<{ close: []; updated: [owner: string, created?: string]; choose: [id: string]; patched: [owner: string, folder: InvestigationFolder] }>();
const { call, useLoad } = useAtlasServices();
const name = shallowRef(''),
  editing = shallowRef(''),
  removing = shallowRef(''),
  busy = shallowRef(false),
  error = shallowRef('');
const dossiers = useDossiers();
const groupId = useId();
const nameField = shallowRef<HTMLInputElement>();
const expanded = shallowReactive(new Set<string>());
const visibility = shallowReactive(new Map<string, boolean>());
const activeIds = computed(() => new Set(props.nodes.map(n => n.root.id)));
const retiredNames = computed(() => new Map(props.retired?.map(n => [n.root.id, n.name])));
function showReferences(id: string, event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) expanded.add(id); else expanded.delete(id);
}
async function setVisible(folder: InvestigationFolder, event: Event) {
  const owner = props.project;
  const checked = (event.target as HTMLInputElement).checked;
  if (visibility.has(folder.id)) return;
  visibility.set(folder.id, checked);
  error.value = '';
  try { emit('patched', owner, await dossiers.updateFolder(owner, folder.id, { visible: checked })); }
  catch (cause) { error.value = (cause as Error).message; }
  finally { visibility.delete(folder.id); }
}
const root = () => '/projects/' + encodeURIComponent(props.project) + '/folders';
const preview = useLoad<{
  notes: number;
  bookmarks: number;
  tags: number;
  scenarios: number;
  nodes: number;
}>(
  () => (removing.value ? root() + '/' + removing.value : null),
  () => 0,
);
const detach = shallowRef<{ folder: string; node: string }>();
async function act(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function beginRename(folder: InvestigationFolder) {
  editing.value = folder.id;
  name.value = folder.name;
  await nextTick();
  nameField.value?.focus();
  nameField.value?.select();
}
function save() {
  void act(async () => {
    const owner = props.project;
    if (editing.value) emit('patched', owner, await dossiers.updateFolder(owner, editing.value, { name: name.value }));
    else {
      const f = await call<InvestigationFolder>(root(), 'POST', { name: name.value });
      emit('updated', owner, f.id);
    }
    editing.value = '';
    name.value = '';
  });
}
function toggle(f: InvestigationFolder, node: string) {
  const owner = props.project;
  void act(async () => {
    await call(
      root() + '/' + f.id + '/nodes/' + encodeURIComponent(node),
      f.nodes.includes(node) ? 'DELETE' : 'PUT',
    );
    emit('updated', owner);
  });
}
</script>
<template>
  <Modal
    class="folders-dialog"
    :title="$t(creating ? 'Créer un dossier d’enquête' : 'Dossiers d’enquête')"
    :close="() => emit('close')"
  >
    <div class="folders-body">
      <form v-if="!readonly" class="folder-form" @submit.prevent="save">
        <label class="folder-name">
          {{ $t('Nom du dossier') }}
          <input ref="nameField" v-model="name" required maxlength="120" :autofocus="creating" />
        </label>
        <button class="primary primary-button" :disabled="busy || !name.trim()">
          {{ $t(editing ? 'Enregistrer' : 'Créer le dossier') }}
        </button>
      </form>
      <section v-for="f in folders" :key="f.id" class="folder-entry" role="group" :aria-labelledby="groupId + f.id">
        <header class="folder-heading">
          <strong :id="groupId + f.id">{{ f.name }}</strong>
          <div v-if="!readonly" class="folder-actions">
            <button type="button" class="icon-btn"
              :aria-label="$t('Renommer') + ' ' + f.name" :title="$t('Renommer')"
              @click="beginRename(f)">
              <Icon name="pencil" :size="16" />
            </button>
            <button type="button" class="icon-btn"
              :aria-label="$t('Supprimer le dossier') + ' ' + f.name" :title="$t('Supprimer le dossier')"
              @click="removing = f.id">
              <Icon name="trash" :size="16" />
            </button>
          </div>
        </header>
        <div class="folder-options checkboxes">
          <label>
            <input type="radio" :name="groupId + '-destination'"
              :aria-label="$t('Dossier de destination') + ' · ' + f.name"
              :checked="f.id === destination" @change="emit('choose', f.id)" />
            <span>{{ $t('Dossier de destination') }}</span>
          </label>
          <label v-if="!readonly">
            <input type="checkbox" :checked="visibility.get(f.id) ?? f.visible"
              :aria-label="$t('Afficher les annotations') + ' · ' + f.name"
              :aria-busy="visibility.has(f.id)" :aria-disabled="visibility.has(f.id)"
              @click="visibility.has(f.id) && $event.preventDefault()" @change="setVisible(f, $event)" />
            <span>{{ $t('Afficher les annotations') }}</span>
          </label>
        </div>
        <details v-if="nodes.length || f.nodes.length" @toggle="showReferences(f.id, $event)">
          <summary>{{ $t('Nœuds principaux') }} · {{ f.nodes.length }}</summary>
          <div v-if="expanded.has(f.id)" class="folder-references checkboxes">
            <FolderReferences :folder="f" :nodes="nodes" :active="activeIds" :retired="retiredNames"
              :readonly="readonly" :busy="busy" @attach="toggle(f, $event)" @detach="detach = { folder: f.id, node: $event }" />
          </div>
        </details>
        <p v-else class="folder-count">{{ $t('Nœuds principaux') }} · 0</p>
        <div v-if="detach?.folder === f.id" class="folder-confirm">
          <p>{{ $t('Retirer du dossier') }} · <code>{{ detach.node }}</code></p>
          <p>{{ $t('La collecte et les preuves de ce nœud resteront disponibles.') }}</p>
          <div class="folder-actions">
            <button class="secondary small-button" @click="detach = undefined">{{ $t('Annuler') }}</button>
            <button class="secondary small-button" @click="toggle(f, detach!.node); detach = undefined">
              {{ $t('Retirer du dossier') }}
            </button>
          </div>
        </div>
        <div v-if="removing === f.id" class="folder-confirm">
          <p v-if="preview.data">
            {{ preview.data.nodes }} {{ $t('références') }} · {{ preview.data.notes }}
            {{ $t('notes') }} · {{ preview.data.bookmarks }} {{ $t('repères') }} ·
            {{ preview.data.tags }} {{ $t('étiquettes') }} · {{ preview.data.scenarios }} {{ $t('scénarios') }}
          </p>
          <p>{{ $t('Ses notes, repères, étiquettes et scénarios seront supprimés. La carte, ses preuves et les collectes resteront disponibles.') }}</p>
          <div class="folder-actions">
            <button class="secondary small-button" @click="removing = ''">{{ $t('Annuler') }}</button>
            <button class="danger-action" :disabled="busy"
              @click="act(async () => {
                const owner = props.project;
                await call(root() + '/' + f.id, 'DELETE');
                emit('updated', owner);
                removing = '';
              })">
              {{ $t('Supprimer le dossier') }}
            </button>
          </div>
        </div>
      </section>
      <p v-if="readonly && !folders.length">{{ $t('Aucun dossier enregistré.') }}</p>
      <p v-if="error || problem" role="alert">{{ $message(error || problem) }}</p>
    </div>
  </Modal>
</template>
<style lang="scss">
.folders-dialog {
  &[open] {
    --folder-padding: clamp(14px, 3vw, 22px);
    display: flex;
    flex-direction: column;
    background: var(--paper);
  }
  .dialog-content {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0;
  }
  .dialog-content > header {
    flex: none;
    margin: 0;
    padding: var(--folder-padding) var(--folder-padding) 12px;
  }
  .folders-body {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0 var(--folder-padding) var(--folder-padding);
  }
  .folder-form {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 8px 10px;
  }
  .folder-form .folder-name {
    flex: 1 1 11rem;
    min-width: 0;
    margin: 0;
  }
  .folder-form .primary { min-height: 38px; }
  .folder-form + .folder-entry { margin-top: 16px; }
  .folder-entry {
    display: grid;
    gap: 5px;
    min-width: 0;
    padding-block: 12px;
  }
  .folder-form + .folder-entry, .folder-entry + .folder-entry { border-top: 1px solid var(--line); }
  .folder-entry:first-child { padding-top: 0; }
  .folder-entry:last-child { padding-bottom: 0; }
  .folder-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .folder-heading strong, .folder-references, .folder-confirm { min-width: 0; overflow-wrap: anywhere; }
  .folder-heading strong { font-size: 15px; }
  .folder-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .folder-heading .folder-actions { flex: none; flex-wrap: nowrap; }
  .folder-heading .icon-btn { width: 32px; height: 32px; }
  .folder-options { gap: 0 18px; }
  .folder-entry .checkboxes label {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    min-height: 32px;
    margin: 0;
    font-size: 13px;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .folder-entry .checkboxes input {
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    margin: 0;
  }
  .folder-entry summary, .folder-count { padding-block: 5px; font-size: 13px; }
  .folder-count { color: var(--muted); }
  .folder-references {
    display: grid;
    gap: 4px;
    margin: 4px 0 2px 6px;
    border-inline-start: 1px solid var(--line);
    padding-inline-start: 12px;
  }
  .folder-confirm { display: grid; gap: 8px; padding-block-start: 8px; font-size: 13px; }
}
</style>
