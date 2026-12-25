import { createHash } from 'node:crypto';
import {
  vertex,
  relation,
  nativeAsset,
  ONDO,
  type Relation,
  type Vertex,
  type Chain,
} from '../../packages/core/model.ts';
import { base58 } from '@scure/base';
import { insertEvent, insertNode } from './store.ts';
import type { Store } from './db.ts';
import { defaults } from '../../packages/core/model.ts';
import { AccountReading } from './adapters/account-reading.ts';
import { writeAccountSnapshot } from './profile-snapshots.ts';
import type { Conn } from './sql.ts';

async function exampleHoldings(q: Conn, root: Vertex, at: number) {
  const [present] = await q.rows(
    "SELECT n.id FROM nodes n JOIN runs r ON r.id=n.run WHERE n.run=$1 AND n.id=$2 AND r.example=1 AND r.status<>'deleting' " +
      "AND NOT EXISTS (SELECT 1 FROM profile_snapshots s WHERE s.run=n.run AND s.node=n.id AND s.part='assets')",
    [exampleId, root.id],
  );
  if (!present) return;
  const reading = new AccountReading();
  reading.snapshot.observedAt = at;
  const coverage = {
    label: 'ETH et ONDO', source: 'Exemple synthétique local', state: 'covered' as const,
  };
  reading.snapshot.coverage.push(coverage);
  reading.holding(coverage, nativeAsset('eth'), '250000000000000000', 'native', 'ETH');
  reading.holding(
    coverage, { id: 'eth:' + ONDO, symbol: 'ONDO', decimals: 18 },
    '47000000000000000000', 'token', 'ERC-20', 'Ondo',
  );
  await writeAccountSnapshot(q, exampleId, root.id, 'assets', reading);
}
export const exampleId = 'atlas-local';
const digest = (s: string) =>
  createHash('sha256')
    .update('GEN CryptoTracer exemple ' + s)
    .digest();
export async function seedExample(db: Store) {
  const root = vertex(
    'eth',
    '0x' + digest('racine').toString('hex').slice(-40),
    'address',
    'Adresse racine',
  );
  const at = Date.UTC(2025, 9, 16, 15, 32);
  await db.atomic(async (q) => {
    const first = await q.rows(
      'INSERT INTO seeded_examples(id) VALUES($1) ON CONFLICT DO NOTHING RETURNING id',
      [exampleId],
    );
    if (!first.length) return exampleHoldings(q, root, at);
    await q.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',['atlas-example','Atlas de démonstration',at]);
    const created = await q.rows(
      "INSERT INTO runs(id,name,root,settings,status,created,example,anchors,project) VALUES($1,$2,$3,$4,$5,$6,1,$7,'atlas-example') ON CONFLICT DO NOTHING RETURNING id",
      [
        exampleId,
        'Circulations multichaînes',
        JSON.stringify(root),
        JSON.stringify(defaults),
        'complete',
        at,
        JSON.stringify({
          eth: { height: 21648531, hash: 'exemple-eth', time: at },
          sol: { height: 320000000, hash: 'exemple-sol', time: at },
          bsc: { height: 44000000, hash: 'exemple-bsc', time: at },
        }),
      ],
    );
    if (!created.length) return;
    const nodes: Vertex[] = [root],
      depths = [0];
    await insertNode(q, exampleId, root, 0);
    await exampleHoldings(q, root, at);
    const parents = [
      0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18,
      19, 4, 4, 32, 32, 33, 33, 35, 3, 39, 39, 40,
    ];
    for (const [j, parent] of parents.entries()) {
      const i = j + 1,
        chain: Chain = i >= 39 ? 'bsc' : i >= 32 ? 'sol' : 'eth',
        other = nodes[parent],
        isBridge = chain !== other.chain;
      const val =
        chain === 'sol'
          ? base58.encode(digest('sol' + i))
          : '0x' +
            digest(chain + i)
              .toString('hex')
              .slice(-40);
      const n = vertex(
        chain,
        val,
        i % 6 === 0 ? 'contract' : 'address',
        i === 4 ? 'Relais interchaînes' : i === 2 ? 'Contrat de dépôt' : undefined,
      );
      const depth = depths[parent] + 1;
      nodes.push(n);
      depths.push(depth);
      const incoming = !isBridge && i % 3 === 0,
        kind = isBridge ? 'bridge' : i % 9 === 0 ? 'approval' : i % 7 === 0 ? 'call' : 'transfer';
      const asset =
        i % 5 === 1 && chain === 'eth'
          ? { id: 'eth:' + ONDO, symbol: 'ONDO', decimals: 18 }
          : nativeAsset(chain);
      const time = at - (parents.length - i) * 370000,
        txHash = (c: Chain) =>
          c === 'sol'
            ? base58.encode(Buffer.concat([digest('tx' + i), digest('sig' + i)]))
            : '0x' + digest(c + 'tx' + i).toString('hex');
      const proof = {
        chain: other.chain,
        tx: txHash(other.chain),
        height: 21648000 + i,
        blockHash: 'exemple-' + i,
        time,
        index: 0,
        source: 'Exemple local simulé',
        position: 'log/0',
        raw: { exemple: true, operation: i },
      };
      const e: Relation = relation(
        proof,
        incoming ? n : other,
        incoming ? other : n,
        kind,
        kind === 'transfer' ? asset : undefined,
        kind === 'transfer'
          ? String(BigInt(5 + i) * 10n ** BigInt(Math.max(0, asset.decimals! - 1)))
          : undefined,
      );
      if (isBridge) {
        e.protocol = 'Wormhole WTT · exemple';
        e.counterpart = { ...proof, chain, tx: txHash(chain), time: time + 8000 };
      }
      await insertNode(q, exampleId, n, depth, other.id, e.id);
      await insertEvent(q, exampleId, e);
    }
    for (const [i, j] of [
      [8, 10],
      [11, 12],
      [13, 15],
      [17, 19],
      [2, 5],
      [6, 3],
      [34, 36],
    ]) {
      const a = nodes[i],
        b = nodes[j];
      const e = relation(
        {
          chain: a.chain,
          tx: '0x' + digest('cycle' + i).toString('hex'),
          height: 21648500 + i,
          blockHash: 'exemple-cycle',
          time: at + i,
          index: 1,
          source: 'Exemple local simulé',
          position: 'appel',
          raw: { exemple: true },
        },
        a,
        b,
        'call',
      );
      await insertEvent(q, exampleId, e);
    }
  });
}
