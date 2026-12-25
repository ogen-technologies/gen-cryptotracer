// Integral circulation with lower bounds. All capacities remain arbitrary-precision integers.
export interface Bound {
  from: number;
  to: number;
  low: bigint;
  high: bigint;
  quantum: bigint;
}
type Residual = { to: number; back: number; room: bigint };
export type Limits = Map<number, [bigint, bigint]>;
export class Network {
  check: () => void;
  constructor(check: () => void = () => {}) {
    this.check = check;
  }
  size = 0;
  arcs: Bound[] = [];
  node() {
    return this.size++;
  }
  edge(from: number, to: number, low: bigint, high: bigint, quantum = 1n) {
    this.arcs.push({ from, to, low, high, quantum });
    return this.arcs.length - 1;
  }
  solve(limits: Limits, objective?: { edge: number; max: boolean }) {
    const src = this.size,
      sink = src + 1;
    const graph: Residual[][] = Array.from({ length: sink + 1 }, () => []);
    const balance = Array<bigint>(this.size).fill(0n);
    function edge(a: number, b: number, room: bigint) {
      const f = { to: b, back: graph[b].length, room },
        r = { to: a, back: graph[a].length, room: 0n };
      graph[a].push(f);
      graph[b].push(r);
      return [f, r] as const;
    }
    const refs: { f: Residual; r: Residual; base: bigint }[] = [];
    for (const [i, a] of this.arcs.entries()) {
      const [lo, hi] = limits.get(i) || [a.low, a.high];
      if (lo > hi) return;
      const [f, r] = edge(a.from, a.to, hi - lo);
      refs.push({ f, r, base: lo });
      balance[a.from] -= lo;
      balance[a.to] += lo;
    }
    const parents = new Int32Array(graph.length),
      slots = new Int32Array(graph.length),
      queue = new Int32Array(graph.length);
    const check = this.check;
    function push(start: number, end: number, limit: bigint) {
      let sent = 0n;
      while (sent < limit) {
        check();
        parents.fill(-1);
        parents[start] = start;
        queue[0] = start;
        let read = 0,
          write = 1;
        while (read < write && parents[end] < 0) {
          if ((read & 1023) === 0) check();
          const u = queue[read++];
          for (let j = 0; j < graph[u].length; j++) {
            const a = graph[u][j];
            if (a.room <= 0n || parents[a.to] >= 0) continue;
            parents[a.to] = u;
            slots[a.to] = j;
            queue[write++] = a.to;
            if (a.to === end) break;
          }
        }
        if (parents[end] < 0) break;
        let qty = limit - sent;
        for (let v = end; v !== start; v = parents[v]) {
          const a = graph[parents[v]][slots[v]];
          if (a.room < qty) qty = a.room;
        }
        for (let v = end; v !== start; v = parents[v]) {
          const a = graph[parents[v]][slots[v]];
          a.room -= qty;
          graph[v][a.back].room += qty;
        }
        sent += qty;
      }
      return sent;
    }
    let demand = 0n;
    const temp: (readonly [Residual, Residual])[] = [];
    balance.forEach((v, i) => {
      if (v > 0n) {
        temp.push(edge(src, i, v));
        demand += v;
      } else if (v < 0n) temp.push(edge(i, sink, -v));
    });
    if (push(src, sink, demand) !== demand) return;
    for (const [f, r] of temp) f.room = r.room = 0n;
    if (objective) {
      const i = objective.edge,
        a = this.arcs[i],
        { f, r } = refs[i],
        used = r.room,
        room = objective.max ? f.room : r.room;
      f.room = r.room = 0n;
      const change = objective.max ? push(a.to, a.from, room) : -push(a.from, a.to, room);
      r.room = used + change;
    }
    return refs.map((e) => e.base + e.r.room);
  }
}
export function restrict(net: Network, limits: Limits, edge: number, low?: bigint, high?: bigint) {
  const [a, b] = limits.get(edge) || [net.arcs[edge].low, net.arcs[edge].high];
  const lo = low !== undefined && low > a ? low : a,
    hi = high !== undefined && high < b ? high : b;
  if (lo > hi || (lo === a && hi === b)) return;
  const result = new Map(limits);
  result.set(edge, [lo, hi]);
  return result;
}
// An optimum is published only with a feasible integral witness. A disjunction here
// keeps an earlier frontier open, or enforces divisibility across a verified bridge.
export function witness(
  net: Network,
  open: number[][],
  ceilings: { edges: number[]; max: bigint }[],
  objective?: { edge: number; max: boolean },
) {
  let best: bigint[] | undefined;
  const pending: Limits[] = [new Map()];
  while (pending.length) {
    net.check();
    const limits = pending.pop()!,
      f = net.solve(limits, objective);
    if (!f) continue;
    if (
      best &&
      objective &&
      (objective.max
        ? f[objective.edge] <= best[objective.edge]
        : f[objective.edge] >= best[objective.edge])
    )
      continue;
    const wrong = f.findIndex((v, i) => v % net.arcs[i].quantum !== 0n);
    const next = (e: number, lo?: bigint, hi?: bigint) => {
      const v = restrict(net, limits, e, lo, hi);
      if (v) pending.push(v);
    };
    if (wrong >= 0) {
      const q = net.arcs[wrong].quantum,
        floor = (f[wrong] / q) * q;
      next(wrong, undefined, floor);
      next(wrong, floor + q);
      continue;
    }
    const excess = ceilings.find((c) => c.edges.reduce((sum, i) => sum + f[i], 0n) > c.max);
    if (excess) {
      const active = excess.edges.filter((i) => f[i] > (limits.get(i)?.[0] ?? net.arcs[i].low));
      if (active.length) {
        const sum = excess.edges.reduce((n, i) => n + f[i], 0n),
          n = BigInt(active.length);
        const drop = (sum - excess.max + n - 1n) / n;
        for (const i of active) next(i, undefined, f[i] - drop);
      }
      continue;
    }
    const closed = open.find((group) => !group.some((e) => f[e] > 0n));
    if (closed) {
      for (const e of closed) next(e, 1n);
      continue;
    }
    best = f;
    if (!objective) break;
  }
  return best;
}
