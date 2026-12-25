import { language, translate } from '../locales/messages.ts';
import { type Chain, type Vertex } from '../../../../packages/core/model.ts';
import { nodeType } from '../../../../packages/core/inspection.ts';
export const symbols: Record<Chain, string> = {
  eth: 'Ξ',
  btc: '₿',
  bsc: '⬡',
  etc: 'Ξ',
  tron: 'T',
  sol: '≋',
};

const options: Intl.DateTimeFormatOptions = {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'UTC',
};
const times = { fr: new Intl.DateTimeFormat('fr-FR', options), en: new Intl.DateTimeFormat('en-US', options) };
export const formatTime = { format: (at: number) => times[language.value].format(at) };

export function nodeTitle(node: Vertex, root?: string) {
  if (node.label) return node.label;
  const type = translate(nodeType(node));
  if (node.id !== root) return type;
  return language.value === 'fr' ? type + ' de départ' : 'Starting ' + type.toLowerCase();
}
