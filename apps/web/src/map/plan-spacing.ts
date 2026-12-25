export const defaultPlanSpacing = 100;
export const maxPlanSpacing = 10_000;

export function readPlanSpacing(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultPlanSpacing;
  return Math.min(maxPlanSpacing, Math.max(defaultPlanSpacing, Math.round(value / 10) * 10));
}

// Keep fine adjustments near the original layout and make large expansions reachable in one drag.
export const spacingStops = [defaultPlanSpacing];
for (const [end, step] of [[400, 10], [1000, 50], [3000, 100], [maxPlanSpacing, 500]]) {
  for (let next = spacingStops.at(-1)! + step; next <= end; next += step) spacingStops.push(next);
}
