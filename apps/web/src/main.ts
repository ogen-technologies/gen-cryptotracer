import { createWebHistory } from 'vue-router';
import { mountAtlas } from './app.gen-vue.ts';
import { atlasRoute } from './activities/atlas/router.ts';
void mountAtlas(
  atlasRoute,
  createWebHistory(),
  () => new Worker(new URL('./map/layout.worker.ts', import.meta.url), { type: 'module' }),
);
