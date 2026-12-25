import { onBeforeUnmount, onMounted, watch } from 'vue';
import type { ShallowRef } from 'vue';
import { language } from '../locales/messages.ts';
import type { createMapRenderer } from './renderer.ts';

type Renderer = ReturnType<typeof createMapRenderer>;
interface RenderState {
  scene: () => Parameters<Renderer['update']>;
  replay: () => Parameters<Renderer['replay']>;
  decorations: () => Parameters<Renderer['decorate']>[0];
  tags: () => Parameters<Renderer['setTags']>[0];
  display: () => Parameters<Renderer['setDisplay']>[0];
  positions: () => Parameters<Renderer['positions']>;
  organize: () => Parameters<Renderer['organize']>;
  suspended: () => boolean;
  panelLayout: () => string;
  spacing: () => Parameters<Renderer['setPlanSpacing']>;
}
export function useMapRenderer(api: ShallowRef<Renderer | null>, create: () => Renderer, state: RenderState) {
  onMounted(() => {
    const renderer = create();
    api.value = renderer;
    const afterRender = { immediate: true, flush: 'post' } as const;
    watch(state.positions, args => renderer.positions(...args), afterRender);
    watch(state.scene, args => renderer.update(...args), afterRender);
    watch(state.replay, args => renderer.replay(...args), afterRender);
    watch(state.display, value => renderer.setDisplay(value), afterRender);
    watch(state.decorations, value => renderer.decorate(value), afterRender);
    watch(state.tags, value => renderer.setTags(value), afterRender);
    watch(state.organize, args => renderer.organize(...args), { immediate: true, flush: 'sync' });
    watch(state.suspended, value => renderer.suspend(value), afterRender);
    watch(state.panelLayout, () => renderer.readArea(), afterRender);
    watch(state.spacing, value => renderer.setPlanSpacing(...value));
    watch(language, () => renderer.refreshLabels());
    if (document.fonts) void Promise.allSettled([
      document.fonts.load('12px "Instrument Sans"'), document.fonts.load('11px "IBM Plex Mono"'),
    ]).then(() => { if (api.value === renderer) renderer.refreshLabels(); });
  });
  onBeforeUnmount(() => { const renderer = api.value; api.value = null; renderer?.dispose(); });
}
