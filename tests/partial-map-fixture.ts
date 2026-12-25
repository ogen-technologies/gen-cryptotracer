import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import type { Store } from '../apps/server/db.ts';
import { createRun, insertNode, insertEvent } from '../apps/server/store.ts';
import type { FlowMap } from '../packages/core/flows.ts';
import { relation, vertex, type Graph, type GraphCounts } from '../packages/core/model.ts';
import { mapGroupId, overviewLinkBudget } from '../packages/core/map-view.ts';

// Both endpoints of a projected transfer have their own row number within the
// bucket. Neither is the transfer's rank within its asset.
export async function verifyPartialMap(db: Store) {
  const api = app(db);
  try {
    const root = vertex('tron', 'dense-root');
    const id = await createRun(db, root, {}, 'Carte partiellement dépliée', true);
    const shown = overviewLinkBudget + 10, total = shown + 20;
    const leaves = Array.from({ length: total }, (_, i) => vertex('tron', 'recipient-' + i));
    const group = mapGroupId({ ...leaves[0], depth: 1 });
    await db.atomic(async q => {
      for (const [i, node] of leaves.entries()) {
        const token = i < shown ? 'A' : 'B';
        const proof = { chain: 'tron' as const, tx: 'receipt-' + i, index: 0, position: 'log/0',
          source: 'Exemple', raw: {}, height: i + 1, time: i + 1, blockHash: 'block' };
        const edge = relation(proof, root, node, 'transfer',
          { id: 'tron:' + token, symbol: token, decimals: 0 }, String(total - i));
        await insertNode(q, id, node, 1, root.id, edge.id);
        await insertEvent(q, id, edge);
      }
    });
    const params = new URLSearchParams({ mode: 'compact', groups: JSON.stringify({ [group]: shown }) });
    async function read<T>(path: string) {
      const response = await api.inject('/api/v1/runs/' + id + path + '?' + params);
      assert.equal(response.statusCode, 200, response.body.slice(0, 160));
      return response.json<T>();
    }
    const expected = [...leaves.slice(0, 5).map(node => node.id), group].sort();
    const graph = await read<Graph>('/graph');
    assert.equal(graph.nodes.find(n => n.id === group)?.count, total - shown);
    assert.equal(graph.edges.length, shown + 1);
    assert.deepEqual(graph.edges.filter(e => e.majorTransfer).map(e => e.to).sort(), expected);
    params.set('structureRevision', String(graph.structureRevision));
    const delta = await read<GraphCounts>('/graph');
    assert.deepEqual(delta.counts.filter(c => c[5]).map(c => c[1]).sort(), expected);
    params.delete('structureRevision');
    const flows = await read<FlowMap>('/flows');
    assert.deepEqual(flows.pairs.filter(p => p.majorTransfer).map(p => p.a === root.id ? p.b : p.a).sort(), expected);
    assert.equal(flows.pairs.reduce((sum, p) => sum + p.events, 0), total);
    params.delete('groups');
    params.set('mode', 'full');
    const full = await read<Graph>('/graph');
    assert.equal(full.edges.length, total);
    assert.equal(full.edges.filter(e => e.majorTransfer).length, 10);
  } finally {
    await api.close();
  }
}
