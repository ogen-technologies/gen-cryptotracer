<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue';
import {
  bookmarkPalette,
  defaultBookmarkColor,
  type BookmarkColor,
} from '../../../../packages/core/bookmarks.ts';
import Icon from '../ui/Icon.vue';

const props = defineProps<{
  node: string;
  color?: BookmarkColor;
  readonly: boolean;
  save: (node: string, enabled: boolean, color?: BookmarkColor) => Promise<void>;
}>();
const host = shallowRef<HTMLElement>(),
  trigger = shallowRef<HTMLButtonElement>();
const open = shallowRef(false),
  busy = shallowRef(false),
  feedback = shallowRef('');
const focused = shallowRef(0);
const hovered = shallowRef<number>();
const selected = computed(() => bookmarkPalette.findIndex(([hex]) => hex === props.color));
const action = computed(() => (props.color ? 'Retirer le repère' : 'Mettre en évidence'));
function close(restore = false) {
  open.value = false;
  hovered.value = undefined;
  if (restore) trigger.value?.focus({ preventScroll: true });
}
function focusColor(index: number) {
  focused.value = index;
  void nextTick(() =>
    host.value?.querySelectorAll<HTMLButtonElement>('.bookmark-swatch')[index]?.focus(),
  );
}
function togglePalette() {
  if (open.value) return close();
  open.value = true;
  focusColor(Math.max(0, selected.value));
}
function navigate(event: KeyboardEvent) {
  const i = focused.value,
    n = bookmarkPalette.length;
  const index = {
    ArrowRight: i + 1,
    ArrowLeft: i - 1,
    ArrowUp: i - 8,
    ArrowDown: i + 8,
    Home: 0,
    End: n - 1,
  }[event.key];
  if (index === undefined) return;
  event.preventDefault();
  hovered.value = undefined;
  focusColor((index + n) % n);
}
async function save(enabled: boolean, color?: BookmarkColor) {
  if (busy.value || props.readonly) return;
  busy.value = true;
  feedback.value = '';
  try {
    await props.save(props.node, enabled, color);
    if (open.value) close(true);
  } catch (e) {
    feedback.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
watch(open, (value, _, cleanup) => {
  if (!value) return;
  const outside = (e: Event) => {
    if (!host.value?.contains(e.target as Node)) close();
  };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('focusin', outside);
  cleanup(() => {
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('focusin', outside);
  });
});
</script>
<template>
  <div
    ref="host"
    class="bookmark-control"
    :style="{ '--bookmark-color': color ?? defaultBookmarkColor }"
    @keydown.esc="
      (e) => {
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }
    "
  >
    <span
      v-if="readonly && color"
      class="inspection-action bookmark-readonly"
      :title="$t('★ Nœud mis en évidence') + ' · ' + $t(bookmarkPalette[selected][1])"
    >
      <Icon name="star" :size="16" /><span class="visually-hidden"
        >{{ $t('Repère') }} · {{ $t(bookmarkPalette[selected][1]) }}</span
      >
    </span>
    <template v-else-if="!readonly">
      <button
        type="button"
        class="inspection-action bookmark-star"
        :aria-pressed="!!color"
        :disabled="busy"
        :aria-label="$t(action)"
        :title="$t(action)"
        @click="save(!color)"
      >
        <Icon name="star" :size="17" />
      </button>
      <button
        type="button"
        ref="trigger"
        class="inspection-action bookmark-palette-toggle"
        :aria-expanded="open"
        :aria-label="$t('Choisir la couleur du repère')"
        :title="$t('Choisir la couleur du repère')"
        @click="togglePalette"
      >
        <Icon name="down" :size="12" />
      </button>
      <div
        v-if="open"
        class="bookmark-palette"
        role="group"
        :aria-label="$t('Couleur du repère')"
        @keydown="navigate"
      >
        <div class="bookmark-palette-heading">
          <strong>{{ $t('Couleur du repère') }}</strong
          ><span>{{ $t(bookmarkPalette[hovered ?? focused][1]) }}</span>
        </div>
        <div class="bookmark-swatches">
          <button
            v-for="([hex, name], i) in bookmarkPalette"
            :key="hex"
            class="bookmark-swatch"
            type="button"
            :style="{ '--swatch': hex }"
            :aria-pressed="hex === color"
            :aria-label="$t(name)"
            :title="$t(name)"
            :tabindex="focused === i ? 0 : -1"
            :aria-disabled="busy"
            @focus="focused = i"
            @pointerenter="hovered = i"
            @pointerleave="hovered = undefined"
            @click="save(true, hex)"
          >
            <Icon v-if="hex === color" name="check" :size="14" />
          </button>
        </div>
      </div>
      <small v-if="feedback" class="node-action-status" role="alert">{{
        $message(feedback)
      }}</small>
    </template>
  </div>
</template>
