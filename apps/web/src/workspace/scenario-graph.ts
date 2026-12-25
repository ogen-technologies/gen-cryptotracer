import { displayAmount } from '../locales/format.ts';
import {
  short,
  type Graph,
  type GraphNode,
} from '../../../../packages/core/model.ts';
import { type Scenario } from '../../../../packages/core/simulation.ts';
export function scenarioRoot(s: Scenario) {
  return (s.direction === 'backward' ? s.steps[0].to : s.steps[0].from).id;
}
export function scenarioGraph(s: Scenario): Graph {
  const nodes = new Map<string, GraphNode>();
  const dates = new Map<string, number>();
  const edges = s.steps.map((m, i) => {
    const [parent, child] = s.direction === 'backward' ? [m.to, m.from] : [m.from, m.to];
    for (const n of [m.from, m.to]) {
      if (m.at && m.at.time > 0 && n.chain === m.at.chain && (n.type !== 'transaction' || n.value === m.at.tx))
        dates.set(n.id, Math.min(m.at.time, dates.get(n.id) ?? Infinity));
    }
    if (!nodes.has(parent.id)) nodes.set(parent.id, { ...parent, depth: 0 });
    if (!nodes.has(child.id))
      nodes.set(child.id, {
        ...child,
        depth: nodes.get(parent.id)!.depth + 1,
        parent: parent.id,
        via: m.event,
      });
    const assigned = displayAmount(m.attributed, m.asset),
      observed = displayAmount(m.observed, m.asset);
    const normalized =
      BigInt(m.attributed) * 10n ** BigInt((s.unit.decimals ?? 0) - (m.asset.decimals ?? 0));
    const weight = Number((normalized * 1000n) / BigInt(s.principal)) / 1000;
    return {
      id: m.event,
      from: m.from.id,
      to: m.to.id,
      kind: m.kind === 'bridge' ? ('bridge' as const) : ('transfer' as const),
      count: 1,
      eventId: m.proofs[0],
      annotation: { assigned, observed, weight, first: i === 0, fee: m.kind === 'fee' },
    };
  });
  for (const h of s.ends) {
    const node = nodes.get(h.node.id);
    if (node)
      node.label = (node.label || short(node.value)) + ' · ' + displayAmount(h.amount, s.unit);
  }
  return {
    nodes: [...nodes.values()],
    activityDates: [...dates],
    edges,
    grouped: false,
    totalNodes: nodes.size,
    totalEvents: edges.length,
  };
}
