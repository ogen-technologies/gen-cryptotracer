import { displayAmount as formatAmount, type Asset, type GraphNode, type Relation } from '../../../../packages/core/model.ts';
import { eventAmount as formatEvent } from '../../../../packages/core/inspection.ts';
import { nodeNames } from '../../../../packages/core/map-view.ts';
import { language, translate } from './messages.ts';

export const displayAmount = (value?: string, asset?: Asset) => formatAmount(value, asset, language.value);
export const eventAmount = (event: Relation) => translate(formatEvent(event, language.value));

export function nodeLabel(node: Pick<GraphNode, 'type' | 'label' | 'count'>, example: boolean) {
  if (node.count) return node.count + ' ' + translate(nodeNames[node.type][node.count === 1 ? 0 : 1]);
  return example ? translate(node.label) : node.label;
}

const exampleLabels = ['Adresse racine', 'Contrat de dépôt', 'Relais interchaînes'];
export function nodeSearch(term: string, example: boolean) {
  if (!example || language.value === 'fr' || term.length < 2 || /^[0-9a-f]+$/i.test(term)) return term;
  const matches = exampleLabels.filter(label => translate(label).toLowerCase().includes(term.toLowerCase()));
  return matches.length === 1 ? matches[0] : term;
}
