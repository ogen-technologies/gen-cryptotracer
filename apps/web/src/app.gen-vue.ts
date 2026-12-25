import { atlasLocale } from './locales/runtime.ts';
import { translate, diagnostic, regionalLocale } from './locales/messages.ts';
import { createApp } from 'vue';
import { createRouter, RouterView, type RouteRecordRaw, type RouterHistory } from 'vue-router';
import { createGenVue } from '@ogen-technologies/gen-vue/runtime';
import {
  createHttpFeature,
  createFetchTransport,
  type HttpTransport,
} from '@ogen-technologies/gen-vue/http';
import { createQueryFeature } from '@ogen-technologies/gen-vue/query';
import { atlasFeature, type ArchiveConnection } from './providers/atlas/atlas.provider.ts';
import '@ogen-technologies/gen-vue/assets/styles/index.css';
import './assets/components.scss';

import { dossiersFeature } from './providers/dossiers/dossiers.provider.ts';
import { simulationsFeature } from './providers/simulations/simulations.provider.ts';
import { transmissionsFeature } from './providers/transmissions/transmissions.provider.ts';
export async function mountAtlas(
  route: RouteRecordRaw,
  history: RouterHistory,
  createLayoutWorker: () => Worker,
  archive?: ArchiveConnection,
) {
  const root = document.getElementById('root')!;
  const localOnly: HttpTransport = {
    async request() {
      throw Error('Copie en lecture seule.');
    },
  };
  const locale = atlasLocale(!!archive);
  const runtime = createGenVue({
    services: [locale.service],
    features: [
      locale.feature,
      createHttpFeature({
        transport: archive ? localOnly : createFetchTransport(),
        baseUrl: '/api/v1',
      }),
      createQueryFeature({ defaultGcTimeMs: 0 }),
      atlasFeature(createLayoutWorker, archive),
      dossiersFeature,
      simulationsFeature,
      transmissionsFeature,
    ],
  });
  const app = createApp(RouterView);
  Object.assign(app.config.globalProperties, { $t: translate, $message: diagnostic, $region: regionalLocale });
  const router = createRouter({ history, routes: [route] });
  try {
    await runtime.start();
    app.use(runtime).use(router);
    if (archive) await router.replace('/');
    await router.isReady();
    app.mount(root);
  } catch (error) {
    await runtime.stop();
    root.setAttribute('role', 'alert');
    root.textContent = translate('Impossible d’ouvrir l’Atlas. ') + diagnostic((error as Error).message);
    throw error;
  }
  return app;
}
