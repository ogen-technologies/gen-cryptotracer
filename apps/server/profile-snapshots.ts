import { collectionAtlas } from './atlas-storage.ts';
import {
  rankedNames,
  nameVersionFor,
  type ProfileSnapshot,
  type ProfilePart,
} from '../../packages/core/account-profile.ts';
import { accountIdentity } from '../../packages/core/labels.ts';
import type { AccountReading } from './adapters/account-reading.ts';
import type { Conn } from './sql.ts';

/** Call inside the transaction publishing the complete replacement. */
export async function writeAccountSnapshot(
  q: Conn,
  run: string,
  node: string,
  part: ProfilePart,
  reading: AccountReading,
  previous?: ProfileSnapshot | null,
) {
  run = await collectionAtlas(q,run) ?? run;
  if (part === 'identity') {
    reading.snapshot.nameLookupVersion = nameVersionFor(node);
    if (previous === undefined) {
      const [old] = await q.rows(
        "SELECT data FROM profile_snapshots WHERE run=$1 AND node=$2 AND part='identity'",
        [run, node],
      );
      previous = old ? JSON.parse(old.data) : null;
    }
    reading.snapshot.names = rankedNames(reading.snapshot.names);
    const before = accountIdentity(node, rankedNames(previous?.names ?? [])[0], previous?.observedAt);
    const after = accountIdentity(node, reading.snapshot.names[0], reading.snapshot.observedAt);
    if (before.name !== after.name)
      await q.rows(
        `UPDATE runs SET revision=revision+1,graph_revision=graph_revision+1,structure_revision=structure_revision+1,
        marks_revision=marks_revision+CASE WHEN EXISTS (SELECT 1 FROM highlights WHERE run=$1 AND node=$2) THEN 1 ELSE 0 END
        WHERE id=$1 AND EXISTS (SELECT 1 FROM nodes WHERE run=$1 AND id=$2 AND COALESCE(label,'')='')`,
        [run, node],
      );
    else if (before.attribution?.asOf !== after.attribution?.asOf ||
             before.attribution?.role !== after.attribution?.role)
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [run]);
  }
  await q.rows(
    'INSERT INTO profile_snapshots(run,node,part,observed,data) VALUES($1,$2,$3,$4,$5) ' +
      'ON CONFLICT(run,node,part) DO UPDATE SET observed=excluded.observed,data=excluded.data',
    [run, node, part, reading.snapshot.observedAt, JSON.stringify(reading.snapshot)],
  );
  if (part !== 'assets') return;
  await q.rows('UPDATE runs SET revision=revision+1,graph_revision=graph_revision+1 WHERE id=$1', [run]);
  await q.rows('DELETE FROM profile_assets WHERE run=$1 AND node=$2', [run, node]);
  const entries = [...reading.assets.entries()];
  for (let i = 0; i < entries.length; i += 100) {
    const args: (string | number)[] = [run, node];
    const values = entries.slice(i, i + 100).map(([id, h]) => {
      const lookup = [h.symbol, h.name, h.id, h.tokenId, h.standard]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const last = args.push(
        id,
        { native: 0, staked: 1, token: 2, nft: 3 }[h.category],
        lookup,
        JSON.stringify(h),
      );
      return '($1,$2,$' + (last - 3) + ',$' + (last - 2) + ',$' + (last - 1) + ',$' + last + ')';
    });
    await q.rows(
      'INSERT INTO profile_assets(run,node,id,priority,lookup,data) VALUES ' + values.join(','),
      args,
    );
  }
}
