import { allChains, type Chain, type NodeType, type GraphNode } from './model.ts';

export type PlanLayout = 'relations' | 'chronology';
/** First evidenced activity, in UTC milliseconds, keyed by the displayed vertex. */
export type MapDates = [node: string, time: number][];

export const initialMapNodes = 420;
export const overviewLinkBudget = 850;
export const revealStep = 80;
export const mapModes = ['auto', 'compact', 'full'] as const;
export type MapMode = (typeof mapModes)[number];
export interface MapDetail {
  mode: MapMode;
  groups: Record<string, number>;
  pin?: string;
  near?: string;
}
export const defaultDetail: MapDetail = { mode: 'auto', groups: {} };
export const nodeNames: Record<NodeType, [string, string]> = {
  address: ['adresse', 'adresses'],
  contract: ['contrat', 'contrats'],
  transaction: ['transaction', 'transactions'],
  script: ['script', 'scripts'],
};
export function mapGroupId(node: Pick<GraphNode, 'chain' | 'depth' | 'type' | 'homePoint'>) {
  return 'group:' + node.chain + ':' + Math.min(6, node.depth) + ':' + node.type + (node.homePoint ? ':'+node.homePoint : '');
}
export function validMapGroup(id: string) {
  const [prefix, chain, depth, type, ...extra] = id.split(':');
  return (
    prefix === 'group' &&
    allChains.includes(chain as Chain) &&
    /^[0-6]$/.test(depth) &&
    Object.hasOwn(nodeNames, type) &&
    (extra.length===0 || extra.length===1 && /^[a-zA-Z0-9_-]{1,120}$/.test(extra[0]))
  );
}
/** Resolve saved group choices from before a project's first point had its own group IDs. */
export function projectMapDetail(detail: MapDetail, firstPoint?: string): MapDetail {
  if (!firstPoint) return detail;
  const old = Object.keys(detail.groups).filter(id => id.split(':').length === 4);
  if (!old.length) return detail;
  const groups = { ...detail.groups };
  for (const id of old) {
    groups[id + ':' + firstPoint] ??= groups[id];
    delete groups[id];
  }
  return { ...detail, groups };
}
export function readDetail(mode: unknown, groups: unknown, pin?: unknown, near?: unknown): MapDetail {
  if (
    !mapModes.includes(mode as MapMode) ||
    !groups ||
    typeof groups !== 'object' ||
    Array.isArray(groups)
  )
    throw Error('Vue de carte invalide.');
  const entries = Object.entries(groups);
  for (const [id, count] of entries)
    if (!validMapGroup(id) || !Number.isSafeInteger(count) || count < -1)
      throw Error('Niveau de détail de groupe invalide.');
  for (const id of [pin, near])
    if (id !== undefined && (typeof id !== 'string' || id.length > 8192))
      throw Error('Nœud à localiser invalide.');
  return {
    mode: mode as MapMode,
    groups: Object.fromEntries(entries),
    pin: pin as string | undefined,
    near: near as string | undefined,
  };
}
export interface MapGroup {
  pointName?: string;
  id: string;
  chain: Chain;
  depth: number;
  type: NodeType;
  total: number;
  shown: number;
}
export function describeGroups(nodes: GraphNode[], root: string): MapGroup[] {
  const groups = new Map<string, MapGroup>();
  for (const n of nodes) {
    if (n.id === root || n.seed) continue;
    const id = mapGroupId(n);
    let group = groups.get(id);
    if (!group) {
      group = { id, chain: n.chain, depth: Math.min(6, n.depth), type: n.type, total: 0, shown: 0 };
      groups.set(id, group);
    }
    group.total += n.count ?? 1;
    if (!n.count) group.shown++;
  }
  return [...groups.values()].sort(
    (a, b) => a.depth - b.depth || a.chain.localeCompare(b.chain) || a.type.localeCompare(b.type),
  );
}
