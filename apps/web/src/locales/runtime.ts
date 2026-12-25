import { shallowReactive, shallowReadonly } from 'vue';
import { applyLanguage, language, loadEnglish, translate } from './messages.ts';
import { createLocaleFeature, createDocumentLocaleApplier } from '@ogen-technologies/gen-vue/i18n';
import { createServiceToken } from '@ogen-technologies/gen-vue/runtime';

const french = {
  cases: 'Dossiers',
  caseActions: 'Actions du dossier',
  newTrace: 'Nouveau traçage',
  sources: 'Sources',
  settings: 'Réglages',
  export: 'Exporter',
  close: 'Fermer',
  pause: 'Mettre en pause',
  resume: 'Reprendre',
  readOnly: 'Copie en lecture seule',
};
type Labels = Record<keyof typeof french, string>;
export const LABELS = createServiceToken<Readonly<Labels>>('cryptotracer.labels');
export function atlasLocale(archive: boolean) {
  const messages = new Map<string, Labels>([['fr', french]]);
  const labels = shallowReactive({ ...french });
  const updateDocument = createDocumentLocaleApplier(() => document);
  return {
    service: { token: LABELS, service: shallowReadonly(labels) },
    feature: createLocaleFeature<Labels>({
      runtime: {
        initialLocale: language.value,
        fallbackLocale: 'en',
        supportedLocales: ['en', 'fr'],
        messages: { fr: french },
        loaders: { en: async () => {
          await loadEnglish();
          return Object.fromEntries(Object.entries(french).map(([key, text]) => [key, translate(text, 'en')])) as Labels;
        } },
        applyLocale(value) {
          updateDocument(value);
          const lang = value === 'fr' ? 'fr' : 'en';
          document.title = translate(archive ? 'CryptoTracer · Dossier transmis' : 'CryptoTracer · Atlas des relations', lang);
          document.querySelector('meta[name="description"]')?.setAttribute('content',
            translate('Explorer les relations blockchain depuis une adresse ou une transaction.', lang));
        },
        adapter: {
          getLocale: () => language.value,
          setLocale(lang) {
            applyLanguage(lang);
            Object.assign(labels, messages.get(language.value));
          },
          hasLocale: lang => messages.has(lang),
          mergeMessages: (lang, value) => { messages.set(lang, value); },
        },
      },
    }),
  };
}
