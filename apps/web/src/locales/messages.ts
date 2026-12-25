import { shallowRef } from 'vue';

export type Language = 'en' | 'fr';
let messages: Record<string, string> = {};
export async function loadEnglish() {
  messages = (await import('./en.json', { with: { type: 'json' } })).default;
}
const preferenceKey = 'cryptotracer.language';

function initialLanguage(): Language {
  if (typeof document === 'undefined') return 'fr';
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved === 'en' || saved === 'fr') return saved;
  } catch { /* Local files may have no storage. */ }
  for (const tag of navigator.languages ?? [navigator.language]) {
    const lang = tag.split('-')[0];
    if (lang === 'fr' || lang === 'en') return lang;
  }
  return 'en';
}

export const language = shallowRef<Language>(initialLanguage());
export const regionalLocale = () => language.value === 'fr' ? 'fr-FR' : 'en-US';

export function applyLanguage(value: string) {
  if (value !== 'en' && value !== 'fr') return;
  language.value = value;
  try { localStorage.setItem(preferenceKey, value); } catch { /* The in-memory choice still applies. */ }
}

/** Call only for interface copy. Identifiers, notes and provider-supplied names are case data. */
export function translate(text: string | null | undefined, lang = language.value): string {
  if (!text || lang === 'fr') return text ?? '';
  const key = text.trim().replace(/\s+/g, ' ');
  if (!Object.hasOwn(messages, key)) return text;
  return text.replace(/\S[\s\S]*\S|\S/, () => messages[key]);
}

const diagnosticPrefixes = [
  'Source en temporisation ·', 'Source injoignable ·', 'Réponse illisible ·', 'Quota HTTP',
  'Réponse HTTP', 'Source à configurer pour', 'Résultat RPC absent pour', 'Reçu indisponible pour',
  'Traces internes indisponibles pour', 'Historique Blockscout indisponible pour',
  'Limite invalide pour', 'Adresse d’arrêt invalide :', 'Identifiant de transaction illisible dans l’index TronGrid des',
  'Page suivante illisible dans l’index TronGrid des', 'Pagination bloquée dans l’index TronGrid des',
];
/** The backend and older archives retain the original diagnostic and its evidence identifiers. */
export function diagnostic(text?: string | null): string {
  if (!text || language.value === 'fr') return text ?? '';
  const exact = translate(text);
  if (exact !== text) return exact;
  const prefix = diagnosticPrefixes.find(p => text.startsWith(p + ' '));
  if (prefix) return translate(prefix) + text.slice(prefix.length);
  if (text.includes(' · ')) return text.split(' · ').map(diagnostic).join(' · ');
  return text;
}

declare module 'vue' {
  interface ComponentCustomProperties {
    $t: typeof translate;
    $message: typeof diagnostic;
    $region: typeof regionalLocale;
  }
}
