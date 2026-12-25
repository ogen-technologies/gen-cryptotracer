import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { Relation } from '../../../packages/core/model.ts';
import {
  creditedAmount,
  eligibleSeed,
  type AutomaticReason,
  type ScenarioSuggestion,
  type TraceDirection,
} from '../../../packages/core/simulation.ts';
import { getRun } from '../case-store.ts';
import { follows } from '../chronology.ts';
import { transferRanking, type Conn, type Store } from '../sql.ts';
import { fail } from './reads.ts';
import { readReceipt, matchesBlock } from '../receipt-data.ts';
import { MovementIndex, followsMove, transfer } from './index.ts';

interface Subject {
  run: string;
  node: string;
}
interface Signal {
  seed: Relation;
  direction: TraceDirection;
  reason: AutomaticReason;
  proofs: Relation[];
}
const sample = 24;
const decode = (rows: { payload: string }[]): Relation[] => rows.map((r) => JSON.parse(r.payload));
const byAmount = (a: Relation, b: Relation) => {
  const x = BigInt(creditedAmount(a) ?? 0),
    y = BigInt(creditedAmount(b) ?? 0);
  return x === y ? a.id.localeCompare(b.id) : x > y ? -1 : 1;
};
async function side(q: Conn, t: Subject, column: 'a' | 'b') {
  return decode(
    await q.rows(
      'SELECT payload FROM event_records WHERE run=$1 AND ' +
        column +
        "=$2 AND kind IN ('transfer','bridge') ORDER BY height DESC,id DESC LIMIT 24",
      [t.run, t.node],
    ),
  );
}
function compatible(a: Relation, b: Relation) {
  const debit = transfer(a),
    credit = transfer(b);
  return (
    a.asset?.id === b.asset?.id &&
    !!debit &&
    !!credit &&
    !debit.missingTokenDestination &&
    !credit.missingTokenSource &&
    follows(a, b) &&
    followsMove(debit, credit)
  );
}
async function signals(
  q: Conn,
  t: Subject,
  incoming: Relation[],
  outgoing: Relation[],
  multipleRoots: boolean,
) {
  const found: Signal[] = [];
  const assets = new Set([...incoming, ...outgoing].map((e) => e.asset?.id).filter(Boolean));
  for (const asset of assets)
    for (const forward of [true, false]) {
      const seeds = (forward ? incoming : outgoing)
        .filter((e) => e.asset?.id === asset && transfer(e))
        .sort(byAmount);
      for (const s of seeds) {
        const witnesses = new Map<string, Relation>();
        for (const other of forward ? outgoing : incoming) {
          if (forward ? compatible(s, other) : compatible(other, s))
            witnesses.set((forward ? other.to : other.from).id, other);
        }
        if (witnesses.size < 2) continue;
        let seed = s;
        if (forward && s.proof.chain === 'btc' && s.proof.position.startsWith('vin/')) {
          const raw = s.proof.raw as { txid?: string; vout?: number };
          const [origin] = await q.rows(
            "SELECT payload FROM event_records WHERE run=$1 AND tx=$2 AND position=$3 AND a LIKE 'btc:%' LIMIT 1",
            [t.run, raw?.txid, 'vout/' + raw?.vout],
          );
          if (!origin || !follows((seed = JSON.parse(origin.payload)), s)) continue;
        }
        if (!eligibleSeed(seed)) continue;
        found.push({
          seed,
          direction: forward ? 'forward' : 'backward',
          reason: forward ? 'split' : 'merge',
          proofs: [seed, s, ...witnesses.values()],
        });
        break;
      }
    }
  const bridge = [...incoming, ...outgoing].find((e) => e.kind === 'bridge' && e.counterpart);
  if (bridge?.counterpart && t.node === bridge.from.id) {
    const legs: Relation[] = [],
      receipts = new Map();
    for (const proof of [bridge.proof, bridge.counterpart]) {
      const [row] = await q.rows(
        'SELECT data FROM receipt_records WHERE run=$1 AND chain=$2 AND tx=$3 AND length(data)<=2000000',
        [t.run, proof.chain, proof.tx],
      );
      const receipt = readReceipt(row?.data, proof.chain, proof.tx);
      if (receipt && matchesBlock(receipt.proof, proof))
        receipts.set(proof.chain + '/' + proof.tx, receipt);
      legs.push(
        ...decode(
          await q.rows(
            "SELECT payload FROM event_records WHERE run=$1 AND tx=$2 AND kind='transfer' AND a LIKE $3 ORDER BY id LIMIT 24",
            [t.run, proof.tx, proof.chain + ':%'],
          ),
        ).filter((e) => matchesBlock(e.proof, proof)),
      );
    }
    const index = receipts.size === 2 ? new MovementIndex([bridge, ...legs], receipts) : undefined;
    const matched =
      index &&
      [...index.moves.values()].find((m) => m.kind === 'bridge' && m.proofIds.includes(bridge.id));
    const seed = matched && legs.find((e) => e.id === matched.after && eligibleSeed(e));
    if (seed)
      found.push({
        seed,
        direction: 'forward',
        reason: 'bridge',
        proofs: [seed, bridge, ...legs.filter((e) => matched!.proofIds.includes(e.id))],
      });
  }
  const candidates = incoming.filter((e) => e.to.id === t.node && eligibleSeed(e)).sort(byAmount);
  if (candidates.length && multipleRoots) {
    const txNode = (e: Relation) => e.proof.chain + ':tx:' + e.proof.tx;
    const endpoints = [...new Set([t.node, ...candidates.flatMap((e) => [e.from.id, txNode(e)])])];
    const ids = endpoints.map((_, i) => '$' + (i + 2)).join(',');
    const rows = await q.rows(
      `WITH RECURSIVE tree(subject,id,parent) AS (
      SELECT id,id,parent FROM nodes WHERE run=$1 AND id IN (${ids}) UNION
      SELECT t.subject,n.id,n.parent FROM nodes n JOIN tree t ON t.parent=n.id WHERE n.run=$1
    ) SELECT t.subject,t.id FROM tree t JOIN exploration_seeds s ON s.run=$1 AND s.node=t.id WHERE t.parent IS NULL`,
      [t.run, ...endpoints],
    );
    const origins = new Map(rows.map((r) => [r.subject, r.id]));
    const meeting = candidates.find(
      (e) =>
        new Set(
          [origins.get(e.from.id), origins.get(e.to.id), origins.get(txNode(e))].filter(Boolean),
        ).size > 1,
    );
    if (meeting)
      found.push({ seed: meeting, direction: 'forward', reason: 'meeting', proofs: [meeting] });
  }
  return found;
}
async function inspect(q: Conn, t: Subject, dialect: Store['dialect'], multipleRoots: boolean) {
  const incoming = await side(q, t, 'b'),
    outgoing = await side(q, t, 'a');
  const assets = new Set(
    [...incoming, ...outgoing].flatMap((e) =>
      e.asset && e.asset.tokenId === undefined ? [e.asset.id] : [],
    ),
  );
  for (const [endpoint, movements] of [
    ['b', incoming],
    ['a', outgoing],
  ] as const) {
    if (movements.length < sample) continue;
    const known = new Set(movements.map((e) => e.id));
    const { filter, units, order } = transferRanking(dialect, endpoint);
    for (const asset of assets) {
      const highest = decode(
        await q.rows(
          `SELECT payload FROM event_records WHERE run=$1 AND ${endpoint}=$2 AND asset=$3 AND ${filter} AND ${units}<>'' ORDER BY ${order} LIMIT 8`,
          [t.run, t.node, asset],
        ),
      );
      for (const e of highest)
        if (!known.has(e.id)) {
          known.add(e.id);
          movements.push(e);
        }
    }
  }
  if (outgoing.length >= sample && !outgoing.some((e) => e.kind === 'bridge'))
    outgoing.push(
      ...decode(
        await q.rows("SELECT payload FROM event_records WHERE run=$1 AND a=$2 AND kind='bridge' LIMIT 1", [
          t.run,
          t.node,
        ]),
      ),
    );
  return signals(q, t, incoming, outgoing, multipleRoots);
}

// Map-order pagination stays stable while new nodes are added. Each signal refers to local
// observations. A page reads recent movements and indexed high-value witnesses on busy accounts.
export async function suggestions(db: Store, run: string, after = 0) {
  return (db.isolatedSnapshot ?? db.snapshot)(async (q) => {
    if (!(await getRun(q, run, false))) throw fail(404, 'Dossier introuvable.');
    const nodes = await q.rows(
      'SELECT id,map_order FROM nodes WHERE run=$1 AND map_order>$2 ORDER BY map_order,id LIMIT 25',
      [run, after],
    );
    const multipleRoots =
      (await q.rows('SELECT 1 FROM exploration_seeds WHERE run=$1 LIMIT 1 OFFSET 1', [run]))
        .length > 0;
    const items: ScenarioSuggestion[] = [];
    for (const n of nodes.slice(0, 24)) {
      for (const s of await inspect(q, { run, node: n.id }, db.dialect, multipleRoots)) {
        items.push({
          node: n.id,
          reason: s.reason,
          direction: s.direction,
          seed: s.seed,
          proofs: [...new Set(s.proofs.map((e) => e.id))],
        });
      }
      await yieldTurn();
    }
    return {
      items,
      examined: Math.min(24, nodes.length),
      next: nodes.length > 24 ? Number(nodes[23].map_order) : null,
    };
  });
}
