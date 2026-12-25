import {
  emptySection,
  profilePageSize,
  rankedNames,
  type AccountSection,
  type ProfilePart,
} from '../../packages/core/account-profile.ts';
import type { Conn } from './sql.ts';

export async function readAccountSection(
  q: Conn,
  run: string,
  node: string,
  part: ProfilePart,
  search = '',
  offset = 0,
  all = false,
): Promise<AccountSection> {
  const [snapshot] = await q.rows(
    'SELECT data FROM profile_snapshots WHERE run=$1 AND node=$2 AND part=$3',
    [run, node, part],
  );
  const [job] = await q.rows(
    'SELECT state,finished,retry_at,issues FROM profile_requests WHERE run=$1 AND node=$2 AND part=$3',
    [run, node, part],
  );
  const result = emptySection();
  result.state = job?.state ?? (snapshot ? 'done' : 'idle');
  if (snapshot) {
    result.snapshot = JSON.parse(snapshot.data);
    if (part === 'identity' && result.snapshot) result.snapshot.names = rankedNames(result.snapshot.names);
  }
  if (job?.finished)
    result.attempt = {
      at: Number(job.finished),
      issues: JSON.parse(job.issues),
      retryAt: Number(job.retry_at),
    };
  if (part !== 'assets' || !snapshot) return result;
  const args: (string | number)[] = [run, node];
  let where = ' FROM profile_assets WHERE run=$1 AND node=$2';
  if (search) {
    where += " AND lookup LIKE $3 ESCAPE '!'";
    args.push('%' + search.toLowerCase().replace(/[!%_]/g, (c) => '!' + c) + '%');
  }
  const [count] = await q.rows('SELECT COUNT(*) AS n' + where, args);
  result.total = Number(count.n);
  const page = all ? '' : ' LIMIT ' + profilePageSize + ' OFFSET $' + args.push(offset);
  const items = await q.rows('SELECT data' + where + ' ORDER BY priority,lookup,id' + page, args);
  result.items = items.map((r) => JSON.parse(r.data));
  return result;
}
