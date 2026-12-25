<script setup lang="ts">
import { computed, shallowRef, onMounted, onBeforeUnmount } from 'vue';
import { type Panel } from './use-panels.ts';
const { side, size, set, label, variable, expandable, expanded } = defineProps<{
  side: Panel;
  size: number;
  set: (n: number) => void;
  label: string;
  variable: string;
  expandable?: boolean;
  expanded?: boolean;
}>();
const emit = defineEmits<{ expand: [state: boolean] }>();

const drag = shallowRef<{
  origin: number;
  size: number;
  last: number;
  distance: number;
  workspace: HTMLElement;
} | null>(null);

const vertical = computed(() => side !== 'bottom');
const position = (e: PointerEvent) => (vertical.value ? e.clientX : e.clientY);
const sign = computed(() => (side === 'left' ? 1 : -1));
const min = computed(() => (vertical.value ? (side === 'left' ? 195 : 276) : 150));
const viewport = shallowRef({ width: innerWidth, height: innerHeight });
function resize() {
  viewport.value = { width: innerWidth, height: innerHeight };
}
onMounted(() => window.addEventListener('resize', resize));
onBeforeUnmount(() => window.removeEventListener('resize', resize));
const max = computed(() =>
  vertical.value
    ? viewport.value.width * (side === 'left' ? 0.29 : 0.4)
    : Math.max(150, viewport.value.height * 0.64),
);

const clampSize = (n: number) => Math.round(Math.max(min.value, Math.min(n, max.value)));
const onKey = (e: KeyboardEvent) => {
  const prev = vertical.value ? 'ArrowLeft' : 'ArrowUp',
    next = vertical.value ? 'ArrowRight' : 'ArrowDown';
  if (![prev, next, 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  if (expandable && (e.key === 'End' || (expanded && e.key !== 'ArrowUp'))) {
    emit('expand', e.key === 'End');
    if (e.key === 'Home') set(min.value);
    return;
  }
  set(
    e.key === 'Home'
      ? min.value
      : e.key === 'End'
        ? Math.round(max.value)
        : clampSize(size + (e.key === prev ? -24 : 24) * sign.value),
  );
};
function startDrag(event: PointerEvent) {
  if (event.button !== 0) return;
  const splitter = event.currentTarget as HTMLDivElement;
  const workspace = splitter.closest<HTMLElement>('.atlas-workspace');
  const box = splitter.parentElement?.getBoundingClientRect();
  if (!workspace || !box) return;
  splitter.setPointerCapture(event.pointerId);
  const measured = vertical.value ? box.width : box.height;
  drag.value = { origin: position(event), size: measured, last: measured, distance: 0, workspace };
}

function moveDrag(event: PointerEvent) {
  const active = drag.value;
  if (!active) return;
  active.distance = (position(event) - active.origin) * sign.value;
  if (expandable && expanded && active.distance >= -32) return;
  active.last = clampSize(active.size + active.distance);
  active.workspace.style.setProperty(variable, active.last + 'px');
  (event.currentTarget as HTMLElement).setAttribute('aria-valuenow', String(active.last));
}
function endDrag() {
  if (drag.value) {
    const { last, distance, workspace } = drag.value;
    if (expandable && !expanded && last >= max.value - 1 && distance > 24)
      emit('expand', true);
    else if (expandable && expanded && distance < -32) {
      set(last);
      emit('expand', false);
    } else if (!expanded) set(last);
    else workspace.style.setProperty(variable, size + 'px');
  }
  drag.value = null;
}
</script>

<template>
  <div
    :class="'panel-resizer resize-' + side"
    role="separator"
    :aria-orientation="vertical ? 'vertical' : 'horizontal'"
    :tabindex="0"
    :aria-label="$t('Redimensionner ') + label"
    :aria-valuenow="clampSize(size)"
    :aria-valuemin="min"
    :aria-valuemax="Math.round(max)"
    @keydown="onKey"
    @pointerdown="startDrag"
    @pointermove="moveDrag"
    @lostpointercapture="endDrag"
  />
</template>
