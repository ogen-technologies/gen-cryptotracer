import { atlasId } from '../../../packages/core/projects.ts';
import { publishScenarioReceipt } from './project-evidence.ts';
import { admitted, excluded } from '../storage/exclusions.ts';
import { resolveInput } from '../../../packages/core/input.ts';
import { eligibleSeed } from '../../../packages/core/simulation.ts';
import type { Anchor, Chain, Options, Relation } from '../../../packages/core/model.ts';
import type { Conn, Store } from '../sql.ts';
import { getRun } from '../case-store.ts';
import { networkAdapter } from '../adapters/registry.ts';
import type { Adapter, Decoded } from '../adapters/base.ts';
import { PendingReads } from '../reads.ts';
import { matchesBlock, readReceipt } from '../receipt-data.ts';
import { receiptFee } from './fee.ts';
import { fail } from './reads.ts';
const pending = new PendingReads();
export async function savedReceipt(q: Conn, run: string, chain: Chain, tx: string) {
  const rows = await q.rows(
    'SELECT data,NULL AS anchor FROM receipt_records WHERE run=$1 AND chain=$2 AND tx=$3 UNION ALL SELECT data,anchor FROM sim_lookup_receipts WHERE run=$1 AND chain=$2 AND tx=$3',
    [run, chain, tx],
  );
  for (const row of rows) {
    const receipt = readReceipt(row.data, chain, tx);
    if (receipt)
      return {
        data: row.data as string,
        receipt,
        anchor: row.anchor ? (JSON.parse(row.anchor) as Anchor) : undefined,
      };
  }
}
export function allowedMovement(e: Relation, o: Options) {
  return (
    eligibleSeed(e) &&
    o.kinds.includes('transfer') &&
    (!o.assets.length || o.assets.includes(e.asset!.id)) &&
    (o.after === null || e.proof.time >= o.after) &&
    (o.before === null || e.proof.time <= o.before) &&
    BigInt(e.amount!) >= BigInt(o.minAmounts[e.asset!.id] ?? 0)
  );
}
export async function lookupTransaction(
  db: Store,
  run: string,
  chain: Chain,
  tx: string,
  adapter: (chain: Chain) => Adapter = networkAdapter,
) {
  const match =
    typeof tx === 'string' &&
    resolveInput(tx).find((c) => c.node.type === 'transaction' && c.node.chain === chain);
  if (!match) throw fail(400, 'Choisissez le réseau de la transaction.');
  tx = match.node.value;
  const r = await getRun(db, run, false);
  if (!r) throw fail(404, 'Dossier introuvable.');
  const blocked = await excluded(db, run);
  if (blocked.has(chain + ':tx:' + tx)) throw fail(409, 'Cette branche est exclue.');
  const evidenceId = r.role === 'folder' ? atlasId(r.project!) : run;
  const [stamp] = await db.rows('SELECT evidence_epoch,anchors FROM runs WHERE id=$1', [evidenceId]);
  if (!stamp) throw fail(404, 'Dossier introuvable.');
  let receipt = (await savedReceipt(db, evidenceId, chain, tx))?.receipt;
  const rows = await db.rows(
    'SELECT payload FROM event_records WHERE run=$1 AND tx=$2 AND a LIKE $3 ORDER BY position,id',
    [evidenceId, tx, chain + ':%'],
  );
  const known: Relation[] = rows.map((row) => JSON.parse(row.payload));
  const conflicts = (d: Decoded) => known.some((e) => !matchesBlock(e.proof, d.proof));
  if (receipt && conflicts(receipt)) throw fail(409, 'Le reçu ne correspond pas au bloc archivé.');
  const movements = new Map<string, Relation>();
  for (const e of known) if (allowedMovement(e, r.options)) movements.set(e.id, e);
  if (!receipt && !r.example) {
    const source = adapter(chain);
    let pin: Anchor | undefined = JSON.parse(stamp.anchors)[chain];
    try {
      pin ??= await pending.get('scenario/anchor/' + run + '/' + chain, () =>
        source.anchor(Math.min(r.created, r.options.before ?? r.created)),
      );
      const d: Decoded = await pending.get('scenario/' + chain + '/' + tx, () =>
        source.transaction(tx),
      );
      if (
        !readReceipt(JSON.stringify(d), chain, tx) ||
        conflicts(d) ||
        (pin &&
          (d.proof.height > pin.height || (await source.block(pin.height)).hash !== pin.hash)) ||
        !matchesBlock(d.proof, {
          height: d.proof.height,
          blockHash: (await source.block(d.proof.height)).hash,
        })
      )
        throw fail(409, 'Le reçu ne correspond pas au bloc archivé.');
      if (blocked.size && d.events.length && d.events.every((e) => !admitted(e, blocked)))
        throw fail(409, 'Cette branche est exclue.');
      receipt = d;
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode) throw e;
      if (!movements.size) throw fail(502, (e as Error).message);
    }
    if (receipt) {
      const verified = receipt;
      const data = JSON.stringify(verified);
      await db.atomic(async (q) => {
        const [live] = await q.rows(
          "SELECT e.evidence_epoch FROM runs e JOIN runs owner ON owner.id=$1 WHERE e.id=$2 AND owner.status<>'deleting'" +
            (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
          [run,evidenceId],
        );
        if (live?.evidence_epoch !== stamp.evidence_epoch)
          throw fail(409, 'Le reçu ne correspond pas au bloc archivé.');
        if (r.role === 'folder') await publishScenarioReceipt(q, r.project!, verified, verified.events);
        await q.rows(
          'INSERT INTO sim_lookup_receipts(run,chain,tx,data,anchor) VALUES($1,$2,$3,$4,$5) ON CONFLICT(run,chain,tx) DO UPDATE SET data=excluded.data,anchor=excluded.anchor',
          [run, chain, tx, data, JSON.stringify(pin)],
        );
      });
    }
  }
  if (receipt)
    for (const e of receipt.events)
      if (
        e.proof.tx === tx &&
        e.proof.chain === chain &&
        matchesBlock(e.proof, receipt.proof) &&
        allowedMovement(e, r.options)
      )
        movements.set(e.id, e);
  const fee = receipt && receiptFee(receipt);
  return {
    chain,
    tx,
    partial: !receipt || !!receipt.gaps?.length,
    items: [...movements.values()]
      .filter((e) => admitted(e, blocked))
      .sort((a, b) =>
        a.proof.position.localeCompare(b.proof.position, undefined, { numeric: true }),
      ),
    fee: fee ? { asset: fee.asset, amount: fee.amount } : undefined,
  };
}
