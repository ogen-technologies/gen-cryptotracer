<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue';
import { isNodeTag, tagPresets, tagTitleLimit, type LayerTag, type NodeTag, type TagStyle } from '../../../../packages/core/node-tags.ts';
import { translate } from '../locales/messages.ts';
import Icon from '../ui/Icon.vue';
import TagChip from './TagChip.vue';

const props = defineProps<{
  node: string; point: string; tags: LayerTag[]; choices: LayerTag[];
  points: { id: string; name: string }[];
  editable: boolean; ready: boolean; error?: string;
  save: (node: string, value: NodeTag | null) => Promise<void>;
}>();
const emit = defineEmits<{ retry: [] }>();
const own = computed(() => props.tags.find(t => t.point === props.point));
const others = computed(() => props.tags.filter(t => t.point !== props.point));
const editing = shallowRef(false), busy = shallowRef(false), feedback = shallowRef('');
const input = ref<HTMLInputElement>(), trigger = ref<HTMLButtonElement>();
const draft = ref<NodeTag>({ title: '', ...styleOf(tagPresets[0]) });
const valid = computed(() => isNodeTag(draft.value));
const suggestions = computed(() => {
  if (!editing.value) return [];
  const distinct = new Map<string, LayerTag>();
  for (const t of props.choices) {
    if (t.point === props.point && t.node !== props.node)
      distinct.set(JSON.stringify([t.title, t.foreground, t.background]), t);
  }
  const styles = [...distinct.values()].sort((a, b) => a.title.localeCompare(b.title));
  return styles.map((tag, i) => ({
    ...tag, option: styles[i-1]?.title === tag.title || styles[i+1]?.title === tag.title
      ? tag.title + ' · ' + tag.foreground + ' / ' + tag.background : tag.title,
  }));
});
function styleOf({ foreground, background }: TagStyle) { return { foreground, background }; }
function luminance(color: string) {
  const rgb = [1, 3, 5].map(i => {
    const channel = parseInt(color.slice(i, i + 2), 16) / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}
const backgroundLight = computed(() => luminance(draft.value.background) + .05);
const lowContrast = computed(() => {
  const a = backgroundLight.value, b = luminance(draft.value.foreground) + .05;
  return Math.max(a, b) / Math.min(a, b) < 4.5;
});
function adjustText() {
  draft.value.foreground = backgroundLight.value / .05 > 1.05 / backgroundLight.value ? '#000000' : '#ffffff';
}
async function open() {
  const value = own.value ?? tagPresets[0];
  draft.value = { title: own.value?.title ?? '', ...styleOf(value) };
  feedback.value = '';
  editing.value = true;
  await nextTick();
  input.value?.focus();
}
async function close() {
  editing.value = false;
  await nextTick();
  trigger.value?.focus();
}
function reuse(event: Event) {
  const select = event.target as HTMLSelectElement;
  const tag = suggestions.value[Number(select.value)];
  if (select.value !== '' && tag) draft.value = { title: tag.title, ...styleOf(tag) };
  select.value = '';
}
async function apply(remove = false) {
  if (busy.value || (!remove && !valid.value)) return;
  busy.value = true;
  feedback.value = '';
  try {
    await props.save(props.node, remove ? null : draft.value);
    await close();
  } catch (e) {
    feedback.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div v-if="editable || tags.length" class="node-tags" :aria-label="$t('Étiquettes du calque')">
    <div v-if="!editing" class="tag-list">
      <button v-if="editable" ref="trigger" class="tag-trigger" type="button" :disabled="!ready || !!error"
        :aria-label="$t(own ? 'Modifier l’étiquette' : 'Étiqueter le nœud')" @click="open">
        <template v-if="own"><TagChip :tag="own" /><Icon name="pencil" :size="12" /></template>
        <template v-else><Icon name="tag" :size="14" />{{ $t('Étiqueter le nœud') }}</template>
      </button>
      <TagChip v-else-if="own" :tag="own" />
    </div>
    <form v-else-if="editable" class="tag-editor" :aria-label="$t('Étiquette du nœud')" @submit.prevent="apply()"
      @keydown.esc.stop.prevent="!busy && close()">
      <label class="tag-title">{{ $t('Titre de l’étiquette') }}
        <input ref="input" v-model="draft.title" type="text" required :maxlength="tagTitleLimit"
          autocomplete="off" :disabled="busy" />
      </label>
      <select v-if="suggestions.length" :aria-label="$t('Réutiliser une étiquette du calque')" :disabled="busy" @change="reuse">
        <option value="">{{ $t('Réutiliser une étiquette du calque') }}</option>
        <option v-for="(t, i) in suggestions" :key="i" :value="i">{{ t.option }}</option>
      </select>
      <div class="tag-styles" role="group" :aria-label="$t('Palettes de l’étiquette')">
        <button v-for="p in tagPresets" :key="p.name" type="button" :disabled="busy"
          :style="{ color: p.foreground, backgroundColor: p.background }" :aria-pressed="draft.foreground === p.foreground && draft.background === p.background"
          :title="$t(p.name)" :aria-label="$t(p.name)" @click="Object.assign(draft, styleOf(p))">Aa</button>
      </div>
      <div class="tag-colors">
        <label><input v-model="draft.foreground" type="color" :disabled="busy" />{{ $t('Couleur du texte') }}</label>
        <label><input v-model="draft.background" type="color" :disabled="busy" />{{ $t('Couleur du fond') }}</label>
      </div>
      <div class="tag-preview" :aria-label="$t('Aperçu de l’étiquette')">
        <TagChip :tag="{ ...draft, title: draft.title.trim() || translate('Étiquette du nœud') }" />
        <button v-if="lowContrast" type="button" class="profile-link" :disabled="busy" @click="adjustText">{{ $t('Améliorer le contraste') }}</button>
      </div>
      <div class="tag-actions">
        <button type="submit" class="secondary small-button" :disabled="busy || !valid">{{ $t('Enregistrer') }}</button>
        <button type="button" class="profile-link" :disabled="busy" @click="close">{{ $t('Annuler') }}</button>
        <button v-if="own" type="button" class="profile-link remove-tag" :title="$t('Retirer l’étiquette')" :aria-label="$t('Retirer l’étiquette')"
          :disabled="busy" @click="apply(true)"><Icon name="trash" :size="15" /></button>
      </div>
      <p v-if="feedback" role="alert">{{ $message(feedback) }}</p>
    </form>
    <div v-for="t in others" :key="t.point" class="layer-tag">
      <TagChip :tag="t" /><small>{{ points.find(p => p.id === t.point)?.name }}</small>
    </div>
    <p v-if="error" role="alert">{{ $message(error) }} <button type="button" class="profile-link" @click="emit('retry')">{{ $t('Réessayer') }}</button></p>
  </div>
</template>
<style lang="scss">
.node-tags {
  display: grid;
  gap: .35rem;
  min-width: 0;
  margin-top: .5rem;
  .tag-trigger, .layer-tag, .tag-colors, .tag-preview, .tag-actions, .tag-styles { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
  .tag-trigger { max-width: 100%; padding: .22rem 0; border: 0; color: var(--muted); background: transparent; font-size: .78rem; }
  .tag-trigger:hover, .tag-trigger:focus-visible { color: var(--ink); }
  .tag-editor { display: grid; gap: .65rem; padding: .65rem; border: 1px solid var(--line); border-radius: 6px; }
  .tag-title { display: grid; gap: .25rem; font-size: .8rem; }
  .tag-title input, .tag-editor select { width: 100%; min-width: 0; }
  .tag-title input {
    box-sizing: border-box;
    padding: .48rem .6rem;
    color: var(--ink);
    background: var(--field);
    font: inherit;
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  .tag-title input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .tag-styles button { width: 2rem; height: 1.65rem; border: 1px solid transparent; border-radius: 4px; font-size: .76rem; font-weight: 650; }
  .tag-styles button[aria-pressed="true"] { outline: 1px solid var(--ink); outline-offset: 2px; }
  .tag-colors { column-gap: 1rem; }
  .tag-colors label { display: inline-flex; align-items: center; gap: .35rem; font-size: .76rem; cursor: pointer; }
  .tag-colors input { appearance: none; box-sizing: border-box; width: 1.45rem; height: 1.45rem; padding: 2px; background: var(--field); border-radius: 4px; border: 1px solid var(--line); cursor: pointer; }
  .tag-colors input::-webkit-color-swatch-wrapper { padding: 0; }
  .tag-colors input::-webkit-color-swatch { border: 0; border-radius: 2px; }
  .tag-colors input::-moz-color-swatch { border: 0; border-radius: 2px; }
  .tag-preview { border-block: 1px solid var(--line); min-height: 2.4rem; padding-block: .35rem; }
  .remove-tag { margin-inline-start: auto; }
  .layer-tag small { color: var(--muted); }
}
</style>
