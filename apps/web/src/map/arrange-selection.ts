import type { Link, MapNode } from './layout.ts';

export type RelationDirection = 'incoming' | 'outgoing' | 'both';
export interface Neighbourhood {
  direction: RelationDirection;
  from: number;
  to: number;
  terminals: boolean;
  includeSeeds: boolean;
}

/** Folded groups and discovery-only links do not establish an observed direction of transfer. */
export function arrangementGraph(nodes: MapNode[], links: Link[]) {
  const members = new Set(nodes.filter(n => !n.data.count).map(n => n.data.id));
  const outgoing = new Map<string, Set<string>>(), incoming = new Map<string, Set<string>>();
  function connect(from: string, to: string) {
    if (from === to || !members.has(from) || !members.has(to)) return;
    if (!outgoing.has(from)) outgoing.set(from, new Set());
    if (!incoming.has(to)) incoming.set(to, new Set());
    outgoing.get(from)!.add(to);
    incoming.get(to)!.add(from);
  }
  for (const link of links) {
    const { from, to, count } = link.data;
    const directions = link.flow ? link.flow.arrows : count ? 1 : 0;
    if (directions & 1) connect(from, to);
    if (directions & 2) connect(to, from);
  }
  return { members, outgoing, incoming };
}

export function selectNeighbours(graph: ReturnType<typeof arrangementGraph>, seeds: string[], rule: Neighbourhood) {
  const origin = seeds.filter(id => graph.members.has(id));
  const distance = new Map(origin.map(id => [id, 0]));
  const queue = [...distance.keys()];
  const result = rule.includeSeeds ? [...queue] : [];
  const first = Math.max(1, Math.floor(rule.from));
  const last = Math.max(first, Math.floor(rule.to));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor], depth = distance.get(id)!;
    let continues = false;
    function visit(next: string) {
      const known = distance.get(next);
      if (known === undefined || known > depth) continues = true;
      if (known === undefined && depth < last) {
        distance.set(next, depth + 1);
        queue.push(next);
      }
    }
    if (rule.direction !== 'incoming') graph.outgoing.get(id)?.forEach(visit);
    if (rule.direction !== 'outgoing') graph.incoming.get(id)?.forEach(visit);
    if (depth >= first && (rule.terminals || continues)) result.push(id);
  }
  return result;
}
