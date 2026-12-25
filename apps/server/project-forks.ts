import { createHash } from 'node:crypto';
import type { Chain, Evidence, Relation } from '../../packages/core/model.ts';
import { waitForRead } from './reads.ts';
import { SourceError } from './adapters/transport.ts';
import { jsonText, type Conn, type Store } from './sql.ts';

export async function preserveProof(
  q: Conn,
  atlas: string,
  kind: 'receipt' | 'event',
  entity: string,
  data: string,
) {
  const hash = createHash('sha256').update(data).digest('hex');
  await q.rows(
    'INSERT INTO superseded_proofs(run,kind,entity,hash,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [atlas, kind, entity, hash, data],
  );
}
type Check = { kind: 'receipt' | 'event'; chain: string; key: string; fact: string };
type BlockRead = (chain: Chain, height: number) => Promise<{ hash: string }>;
interface EvidenceStamp { evidence_epoch: number; graph_revision: number; revision: number }

export async function evidenceStamp(q: Conn, atlas: string, lock?: Store['dialect']) {
  const [stamp] = await q.rows<EvidenceStamp>(
    'SELECT evidence_epoch,graph_revision,revision FROM runs WHERE id=$1' + (lock === 'pg' ? ' FOR UPDATE' : ''),
    [atlas],
  );
  return stamp;
}

/** Hold the atlas row through publication. A fork check also depends on the set of facts it inspected. */
export async function lockEvidence(q: Conn, dialect: Store['dialect'], atlas: string, epoch: number, checked?: EvidenceStamp) {
  const current = await evidenceStamp(q, atlas, dialect);
  if (current.evidence_epoch !== epoch ||
      (checked && (current.graph_revision !== checked.graph_revision || current.revision !== checked.revision)))
    throw new SourceError('Les blocs de référence ont changé. Reprise de la lecture.', 1000);
}

/** Check the public block references before opening the write transaction. Keep independent chains and confirmed earlier blocks. */
export async function invalidProjectFacts(
  db: Store,
  atlas: string,
  changed: Chain[],
  block: BlockRead,
) {
  const invalid: Check[] = [];
  const confirmed = new Map<string, string>();
  async function divergent(proof?: Evidence) {
    if (!proof || !changed.includes(proof.chain)) return false;
    const key = proof.chain + '/' + proof.height;
    if (!confirmed.has(key))
      confirmed.set(key, (await waitForRead(block(proof.chain, proof.height))).hash);
    return confirmed.get(key) !== proof.blockHash;
  }
  const slots = changed.map((_, i) => '$' + (i + 3)).join(',');
  const origin = jsonText(db.dialect, 'payload', 'proof', 'chain'),
    remote = jsonText(db.dialect, 'payload', 'counterpart', 'chain');
  let cursor = '';
  for (;;) {
    const rows = await db.rows(
      'SELECT id,payload,fact FROM events WHERE run=$1 AND id>$2 AND (' +
        origin +
        ' IN (' +
        slots +
        ') OR ' +
        remote +
        ' IN (' +
        slots +
        ')) ORDER BY id LIMIT 256',
      [atlas, cursor, ...changed],
    );
    for (const row of rows) {
      const e: Relation = JSON.parse(row.payload);
      if ((await divergent(e.proof)) || (await divergent(e.counterpart)))
        invalid.push({ kind: 'event', chain: e.proof.chain, key: e.id, fact: row.fact });
    }
    if (rows.length < 256) break;
    cursor = rows.at(-1)!.id;
  }
  for (const chain of changed) {
    let tx = '';
    for (;;) {
      const rows = await db.rows(
        'SELECT r.tx,r.fact,d.data FROM receipts r JOIN project_documents d ON d.id=r.fact WHERE r.run=$1 AND r.chain=$2 AND r.tx>$3 ORDER BY r.tx LIMIT 128',
        [atlas, chain, tx],
      );
      for (const row of rows)
        if (await divergent(JSON.parse(row.data).proof))
          invalid.push({ kind: 'receipt', chain, key: row.tx, fact: row.fact });
      if (rows.length < 128) break;
      tx = rows.at(-1)!.tx;
    }
  }
  return invalid;
}
export async function removeInvalidFacts(q: Conn, atlas: string, invalid: Check[]) {
  const affected = new Set<string>();
  for (const v of invalid) {
    // Match the exact observed version in case another collector has already repaired it.
    const [doc] = await q.rows('SELECT data FROM project_documents WHERE id=$1', [v.fact]);
    if (!doc) continue;
    const sources = v.kind === 'event'
      ? await q.rows('SELECT run FROM event_discoveries WHERE atlas=$1 AND id=$2', [atlas, v.key]) : [];
    const removed =
      v.kind === 'event'
        ? await q.rows('DELETE FROM events WHERE run=$1 AND id=$2 AND fact=$3 RETURNING id', [
            atlas,
            v.key,
            v.fact,
          ])
        : await q.rows(
            'DELETE FROM receipts WHERE run=$1 AND chain=$2 AND tx=$3 AND fact=$4 RETURNING tx',
            [atlas, v.chain, v.key, v.fact],
          );
    if (!removed.length) continue;
    await preserveProof(
      q,
      atlas,
      v.kind,
      v.kind === 'event' ? v.key : v.chain + ':tx:' + v.key,
      doc.data,
    );
    if (v.kind === 'event') {
      const paths = await q.rows(
        'UPDATE nodes SET parent=NULL,via=NULL WHERE project=(SELECT project FROM runs WHERE id=$1) AND via=$2 RETURNING run',
        [atlas, v.key],
      );
      for (const { run } of [...sources, ...paths]) if (run !== atlas) affected.add(run);
    }
  }
  for (const run of [...affected].sort())
    await q.rows(`UPDATE runs SET event_count=(SELECT COUNT(*) FROM event_discoveries WHERE run=$1),
      revision=revision+1,graph_revision=graph_revision+1,structure_revision=structure_revision+1 WHERE id=$1`, [run]);
  await q.rows(`UPDATE runs SET event_count=(SELECT COUNT(*) FROM events WHERE run=$1),revision=revision+1,
    graph_revision=graph_revision+1,structure_revision=structure_revision+1,evidence_epoch=evidence_epoch+1 WHERE id=$1`, [atlas]);
}
