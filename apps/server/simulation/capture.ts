import { admitted, excluded } from '../storage/exclusions.ts';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { outpoint, createdOutput } from '../../../packages/core/outpoint.ts';
import { vertex, type Relation } from '../../../packages/core/model.ts';
import type { ProfileSnapshot } from '../../../packages/core/account-profile.ts';
import { type Coverage } from '../../../packages/core/simulation.ts';
import { getRun } from '../case-store.ts';
import { readReceipt } from '../receipt-data.ts';
import { type Conn, type Store } from '../sql.ts';

const parameters = (items: unknown[]) => items.map((_, i) => '$' + (i + 2)).join(',');
type Row = { id: string; payload: string };
function batch<T>(items: Iterable<T>, limit: number) {
  const values: T[] = [];
  for (const item of items) {
    values.push(item);
    if (values.length === limit) break;
  }
  return values;
}
// A wallet can own thousands of independent Bitcoin outputs. Only the exact prevout funds a spend.
function accountScope(e: Relation, atTo: boolean) {
  if (e.proof.chain === 'btc') {
    if (atTo && e.proof.position.startsWith('vout/')) return createdOutput(e.proof);
    if (!atTo && e.proof.position.startsWith('vin/')) {
      const raw = e.proof.raw as { txid?: string; vout?: number } | null;
      return outpoint(raw?.txid, raw?.vout);
    }
  }
  return e.asset?.id;
}
export async function collectScope(q: Conn, run: string, version: string, coverage: Coverage) {
  const request = coverage.capture!;
  const blocked = await excluded(q, run);
  const seedRow = (
    await q.rows<Row>('SELECT id,payload FROM sim_events WHERE version=$1 AND id=$2', [
      version,
      request.event,
    ])
  )[0];
  const seed: Relation = JSON.parse(seedRow.payload);
  const current = await getRun(q, run);
  if (!current) throw Error('Dossier introuvable.');
  const boundaries = new Map((coverage.boundaries ?? []).map((b) => [b.node, b]));
  for (const node of coverage.options.stops)
    boundaries.set(node, { node, reason: 'Adresse d’arrêt du dossier.' });
  const options = coverage.options;
  const forward = request.direction === 'forward';
  const events = new Map<string, string>([[seed.id, seedRow.payload]]);
  const receipts = new Map<string, [string, string, string]>();
  const gaps: [string, string][] = [];
  const pending = new Map<string, Set<string>>(),
    visited = new Map<string, Set<string>>();
  const txs = new Map<string, Relation['proof']>(),
    seenTx = new Set<string>();
  const mark = (p: Relation['proof']) => {
    const key = p.chain + '/' + p.tx;
    if (!seenTx.has(key)) txs.set(key, p);
  };
  function addNode(node: string, asset: string) {
    if (visited.get(node)?.has(asset)) return;
    if (!pending.has(node)) pending.set(node, new Set());
    pending.get(node)!.add(asset);
  }
  const conversions = new Map<string, Relation[]>();
  const receiptMoves = new Map<string, Relation[]>();
  const followed = new Set<string>();
  function follow(e: Relation) {
    if (followed.has(e.id)) return;
    followed.add(e.id);
    if (!e.asset || e.kind !== 'transfer' || e.asset.tokenId !== undefined) return;
    const scope = accountScope(e, forward);
    if (scope) addNode((forward ? e.to : e.from).id, scope);
    mark(e.proof);
    for (const leg of conversions.get(e.id) ?? []) {
      events.set(leg.id, JSON.stringify(leg));
      follow(leg);
    }
  }
  const inWindow = (e: Relation) => {
    if (!admitted(e, blocked)) return false;
    const pin = coverage.anchors[e.proof.chain] ?? current.anchors[e.proof.chain];
    return (
      (!pin ||
        e.proof.height < pin.height ||
        (e.proof.height === pin.height && e.proof.blockHash === pin.hash)) &&
      (options.after === null || e.proof.time >= options.after) &&
      (options.before === null || e.proof.time <= options.before) &&
      (e.proof.chain !== seed.proof.chain ||
        (forward ? e.proof.height >= seed.proof.height : e.proof.height <= seed.proof.height)) &&
      !!e.asset &&
      (!options.assets.length || options.assets.includes(e.asset.id)) &&
      /^\d+$/.test(e.amount ?? '') &&
      BigInt(e.amount!) >= BigInt(options.minAmounts[e.asset.id] ?? 0)
    );
  };
  const external = await q.rows(
    'SELECT data FROM sim_receipts WHERE version=$1 AND chain=$2 AND tx=$3',
    [version, seed.proof.chain, seed.proof.tx],
  );
  follow(seed);
  while (pending.size || txs.size) {
    const nodes = batch(pending.keys(), 128);
    if (nodes.length) {
      for (const n of nodes) {
        const used = visited.get(n) ?? new Set<string>();
        for (const a of pending.get(n)!) used.add(a);
        visited.set(n, used);
        pending.delete(n);
      }
      for (const row of await q.rows(
        "SELECT node,data FROM profile_snapshots WHERE run=$1 AND part='identity' AND node IN (" +
          parameters(nodes) +
          ')',
        [run, ...nodes],
      )) {
        const profile: ProfileSnapshot = JSON.parse(row.data);
        const fact = profile.facts.find(
          (f) =>
            f.label === 'Catégorie du service' &&
            ['cex', 'centralized exchange', 'custodian', 'custodial service'].includes(f.value),
        );
        if (fact)
          boundaries.set(row.node, {
            node: row.node,
            reason: 'Service de garde identifié. La comptabilité interne est indisponible.',
            source: fact.source,
          });
      }
      const col = forward ? 'a' : 'b';
      const rows = await q.rows<Row>(
        'SELECT id,payload FROM event_records WHERE run=$1 AND ' +
          col +
          ' IN (' +
          parameters(nodes) +
          ") AND kind='transfer'",
        [run, ...nodes],
      );
      for (const node of nodes) {
        if (boundaries.has(node)) continue;
        for (const e of receiptMoves.get(node) ?? [])
          if (visited.get(node)?.has(accountScope(e, !forward) ?? '')) {
            events.set(e.id, JSON.stringify(e));
            follow(e);
          }
      }
      for (const row of rows) {
        const e: Relation = JSON.parse(row.payload);
        if (
          boundaries.has((forward ? e.from : e.to).id) ||
          !e.asset ||
          !inWindow(e) ||
          !visited.get((forward ? e.from : e.to).id)?.has(accountScope(e, !forward) ?? '')
        )
          continue;
        events.set(e.id, row.payload);
        follow(e);
      }
      const solNodes = nodes.filter((n) => n.startsWith('sol:') && !boundaries.has(n));
      if (solNodes.length) {
        const opposite = forward ? 'b' : 'a';
        for (const row of await q.rows<Row>(
          'SELECT id,payload FROM event_records WHERE run=$1 AND ' +
            opposite +
            ' IN (' +
            parameters(solNodes) +
            ") AND kind='transfer'",
          [run, ...solNodes],
        )) {
          const e: Relation = JSON.parse(row.payload);
          if (inWindow(e) && visited.get((forward ? e.to : e.from).id)?.has(e.asset!.id))
            mark(e.proof);
        }
      }
      for (const g of await q.rows(
        'SELECT node,reason FROM gaps WHERE run=$1 AND node IN (' +
          parameters(nodes) +
          ") UNION SELECT node,reason FROM jobs WHERE run=$1 AND state='limited' AND node IN (" +
          parameters(nodes) +
          ')',
        [run, ...nodes],
      ))
        gaps.push([g.node, g.reason]);
    }
    const group = batch(txs.entries(), 128);
    if (group.length) {
      const byChain = new Map<string, string[]>();
      for (const [key, p] of group) {
        txs.delete(key);
        seenTx.add(key);
        if (!byChain.has(p.chain)) byChain.set(p.chain, []);
        byChain.get(p.chain)!.push(p.tx);
      }
      for (const [chain, ids] of byChain) {
        const holder = ids.map((_, i) => '$' + (i + 3)).join(',');
        const rows = await q.rows(
          'SELECT tx,data FROM receipt_records WHERE run=$1 AND chain=$2 AND tx IN (' + holder + ')',
          [run, chain, ...ids],
        );
        if (chain === seed.proof.chain && ids.includes(seed.proof.tx) && external.length) {
          const stored = rows.find((r) => r.tx === seed.proof.tx);
          if (stored) stored.data = external[0].data;
          else rows.push({ tx: seed.proof.tx, data: external[0].data });
        }
        const bridgeIds = ids.map((tx) => chain + ':tx:' + tx);
        for (const row of await q.rows<Row>(
          'SELECT id,payload FROM event_records WHERE run=$1 AND ' +
            (forward ? 'a' : 'b') +
            ' IN (' +
            parameters(bridgeIds) +
            ") AND kind='bridge'",
          [run, ...bridgeIds],
        )) {
          const e: Relation = JSON.parse(row.payload);
          if (!e.counterpart || events.has(e.id)) continue;
          events.set(e.id, row.payload);
          for (const p of [e.proof, e.counterpart]) {
            mark(p);
            for (const leg of await q.rows<Row>(
              "SELECT id,payload FROM event_records WHERE run=$1 AND tx=$2 AND a LIKE $3 AND kind='transfer'",
              [run, p.tx, p.chain + ':%'],
            )) {
              const m: Relation = JSON.parse(leg.payload);
              if (inWindow(m)) {
                events.set(m.id, leg.payload);
                follow(m);
              }
            }
          }
        }
        for (const row of rows) {
          const p = group.find(([, p]) => p.chain === chain && p.tx === row.tx)![1];
          const d = readReceipt(row.data, p.chain, p.tx);
          if (!d || d.proof.blockHash !== p.blockHash) {
            gaps.push([
              vertex(p.chain, p.tx, 'transaction').id,
              'Le reçu ne correspond pas au bloc archivé.',
            ]);
            continue;
          }
          receipts.set(chain + '/' + p.tx, [chain, p.tx, row.data]);
          for (const leg of d.events) {
            if (
              leg.kind !== 'transfer' ||
              leg.asset?.tokenId !== undefined ||
              !inWindow(leg) ||
              leg.proof.chain !== p.chain ||
              leg.proof.tx !== p.tx ||
              leg.proof.height !== p.height ||
              leg.proof.blockHash !== p.blockHash
            )
              continue;
            const key = (forward ? leg.from : leg.to).id;
            const group = receiptMoves.get(key) ?? [];
            group.push(leg);
            receiptMoves.set(key, group);
            if (!boundaries.has(key) && visited.get(key)?.has(accountScope(leg, !forward) ?? '')) {
              events.set(leg.id, JSON.stringify(leg));
              follow(leg);
            }
          }
          for (const conversion of d.conversions ?? []) {
            const trigger = forward ? conversion.input : conversion.output;
            const leg = d.events.find(
              (e) => e.id === (forward ? conversion.output : conversion.input),
            );
            if (leg && inWindow(leg)) {
              const list = conversions.get(trigger) ?? [];
              list.push(leg);
              conversions.set(trigger, list);
              if (events.has(trigger)) {
                events.set(leg.id, JSON.stringify(leg));
                follow(leg);
              }
            }
          }
        }
      }
    }
    await yieldTurn();
  }
  const uniqueGaps = [...new Map(gaps.map((gap) => [JSON.stringify(gap), gap])).values()];
  return {
    events,
    receipts,
    gaps: uniqueGaps,
    coverage: {
      ...coverage,
      boundaries: [...boundaries.values()],
      status: current.status,
      anchors: { ...current.anchors, ...coverage.anchors },
      capturedEvents: events.size,
      capturedReceipts: receipts.size,
      graphRevision: current.graphRevision,
      pending: current.pending,
      nodes: current.nodes,
      events: current.events,
      gaps: uniqueGaps.length,
    },
  };
}
export async function saveScope(
  q: Conn,
  id: string,
  scope: Awaited<ReturnType<typeof collectScope>>,
) {
  for (const [table, cols, rows] of [
    ['sim_events', 'id,payload', [...scope.events]],
    ['sim_receipts', 'chain,tx,data', [...scope.receipts.values()]],
    ['sim_gaps', 'node,reason', scope.gaps],
  ] as const) {
    for (let i = 0; i < rows.length; i += 120) {
      const args: unknown[] = [id],
        values = rows
          .slice(i, i + 120)
          .map((row) => '($1,' + row.map((v) => '$' + args.push(v)).join(',') + ')');
      await q.rows(
        'INSERT INTO ' +
          table +
          '(version,' +
          cols +
          ') VALUES ' +
          values.join(',') +
          ' ON CONFLICT DO NOTHING',
        args,
      );
    }
  }
  await q.rows('UPDATE sim_versions SET frozen=1,coverage=$2 WHERE id=$1', [
    id,
    JSON.stringify(scope.coverage),
  ]);
}
export async function captureVersion(db: Store, run: string, version: string, coverage: Coverage) {
  const scope = await (db.isolatedSnapshot ?? db.snapshot)((q) =>
    collectScope(q, run, version, coverage),
  );
  await db.atomic(async (q) => {
    const [r] = await q.rows(
      'SELECT evidence_epoch FROM runs WHERE id=$1' + (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [run],
    );
    const [v] = await q.rows('SELECT frozen FROM sim_versions WHERE id=$1', [version]);
    if (v?.frozen !== 2) return;
    if (r?.evidence_epoch !== coverage.capture?.epoch)
      throw Error(
        'Réorganisation de chaîne au bloc de référence. Les preuves archivées sont conservées.',
      );
    await saveScope(q, version, scope);
  });
}
