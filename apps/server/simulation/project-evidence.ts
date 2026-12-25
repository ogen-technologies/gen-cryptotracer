import { atlasId } from '../../../packages/core/projects.ts';
import { vertex, type Relation } from '../../../packages/core/model.ts';
import type { Decoded } from '../adapters/base.ts';
import { preserveProof } from '../project-forks.ts';
import { admitted, excluded } from '../storage/exclusions.ts';
import { storeReceipt } from '../project-storage.ts';
import { insertEvent, insertNode } from '../store.ts';
import type { Conn } from '../sql.ts';

/** Publish validated public facts in the same commit as the investigator's private calculation. */
export async function publishScenarioReceipt(
  q: Conn,
  project: string,
  receipt: Decoded,
  events: Relation[],
) {
  const atlas = atlasId(project),
    proof = receipt.proof;
  const blocked = await excluded(q, atlas);
  if (
    blocked.has(vertex(proof.chain, proof.tx, 'transaction').id) ||
    (events.length && events.every((e) => !admitted(e, blocked)))
  )
    return;
  if (!(await storeReceipt(q, atlas, proof.chain, proof.tx, JSON.stringify(receipt), project))) {
    for (const event of events)
      if (admitted(event, blocked))
        await preserveProof(q, atlas, 'event', event.id, JSON.stringify(event));
    return;
  }
  const transaction = vertex(proof.chain, proof.tx, 'transaction');
  await insertNode(q, atlas, transaction, 0);
  for (const event of events) {
    if (!admitted(event, blocked)) continue;
    await insertNode(q, atlas, event.from, 1, transaction.id, event.id);
    await insertNode(q, atlas, event.to, 1, transaction.id, event.id);
    await insertEvent(q, atlas, event, project);
  }
}
