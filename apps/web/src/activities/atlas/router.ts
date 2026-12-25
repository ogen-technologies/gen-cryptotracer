import type { RouteRecordRaw } from 'vue-router';
import Atlas from './index.vue';
export const atlasRoute: RouteRecordRaw = {
  path: '/',
  name: 'atlas',
  component: Atlas,
  meta: { genVue: { title: 'CryptoTracer · Atlas des relations' } },
};
