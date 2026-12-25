import type { Scenario, ScenarioStep } from './simulation.ts';
export function compareScenarios(a: Scenario, b: Scenario) {
  function allocation(s: ScenarioStep) {
    return JSON.stringify([
      s.attributed,
      s.funding?.map((f) => [f.event, f.amount]).sort((a, b) => a[0].localeCompare(b[0])) ?? [],
    ]);
  }
  const bSteps = new Map(b.steps.map((s) => [s.event, allocation(s)]));
  const common = a.steps.filter((s) => bSteps.get(s.event) === allocation(s));
  const same = new Set(common.map((s) => s.event));
  const first = (['A', 'B'] as const).flatMap((side) => {
    const step = (side === 'A' ? a : b).steps.find((s) => !same.has(s.event));
    return step ? [{ side, step }] : [];
  });
  const aEnds = new Map(a.ends.map((h) => [h.node.id, h])),
    bEnds = new Map(b.ends.map((h) => [h.node.id, h]));
  const holdings = [...new Set([...aEnds.keys(), ...bEnds.keys()])].sort().map((id) => ({
    node: (aEnds.get(id) ?? bEnds.get(id))!.node,
    a: aEnds.get(id)?.amount ?? '0',
    b: bEnds.get(id)?.amount ?? '0',
  }));
  return { common, first, holdings };
}
