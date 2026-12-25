import type { Link, MapView } from './layout.ts';

export const linkFamilies = { relations: 1, transactions: 2, both: 3 } as const;
export type LinkFamily = keyof typeof linkFamilies;

export function readLinkFamily(value: unknown): LinkFamily {
  return value === 'relations' || value === 'transactions' ? value : 'both';
}

// An observed transfer can also be the discovery edge of a node or a folded group.
// A participant with a receipt reference and zero events is purely relational.
export function linkFamilyMask(link: Link): number {
  if (link.flow?.familyMask !== undefined) return link.flow.familyMask;
  const observed = link.data.count > 0;
  const relation = !observed || link.tree || link.groupParent;
  return (relation ? linkFamilies.relations : 0) | (observed ? linkFamilies.transactions : 0);
}

export function showsLink(link: Link, family: LinkFamily): boolean {
  return family === 'both' || (linkFamilyMask(link) & linkFamilies[family]) !== 0;
}

export function filterCapturedLinks(view: MapView, family: LinkFamily): MapView {
  const links = family === 'both' ? view.links : view.links.filter(link => showsLink(link, family));
  return { ...view, family, links, candidatePairs: undefined, available: links.length, canSimplify: false };
}
