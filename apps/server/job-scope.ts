import { jsonText, type Conn } from './sql.ts';

// "held" used to be written to every job outside the manual frontier. Older
// backups keep that value. The mode and frontier now decide eligibility at read time.
export const openStates = "('ready','leased','held')";
export const technicalTasks = "('verify','repair','refresh')";

export function manualMode(q: Conn, alias = 'r') {
  return jsonText(q.dialect ?? 'sqlite', alias + '.settings', 'explorationMode') + "='manual'";
}

// A targeted retry is temporary. Do not expand the manual frontier for it.
function manualNodes(run: string) {
  return `SELECT node FROM exploration_frontier WHERE run=${run}
    UNION ALL SELECT retry_node FROM runs WHERE id=${run} AND retry_node IS NOT NULL`;
}

export function manualScope(alias: 'j' | 'jobs' = 'j') {
  return `(${alias}.task IN ${technicalTasks} OR ${alias}.node IN (${manualNodes('$1')}))`;
}

export function pendingScope(manual: boolean) {
  return 'j.state IN ' + openStates + (manual ? ' AND ' + manualScope() : '');
}

export function jobStage(manual: boolean, alias: 'j' | 'jobs' = 'j') {
  const state = alias + '.state';
  return `CASE ${manual ? `WHEN ${state} IN ${openStates} AND NOT ${manualScope(alias)} THEN 'held'` : ''}
    WHEN ${state}='held' THEN 'ready' ELSE ${state} END`;
}

// Use disjoint indexed reads for manual counts. With no grant, there is
// nothing to scan beyond technical tasks, regardless of the dormant backlog.
function manualJobs(run: string) {
  return `SELECT 1 FROM jobs j WHERE j.run=${run} AND j.state IN ${openStates} AND j.task IN ${technicalTasks}
    UNION ALL SELECT 1 FROM jobs j WHERE j.run=${run} AND j.state IN ${openStates}
    AND j.task NOT IN ${technicalTasks} AND j.node IN (${manualNodes(run)})`;
}

export function pendingJobs(q: Conn) {
  return `CASE WHEN ${manualMode(q)}
    THEN (SELECT COUNT(*) FROM (${manualJobs('r.id')}) authorized)
    ELSE (SELECT COUNT(*) FROM jobs j WHERE j.run=r.id AND ${pendingScope(false)}) END`;
}

export async function hasPending(q: Conn, id: string, manual: boolean) {
  const source = manual
    ? manualJobs('$1')
    : `SELECT 1 FROM jobs j WHERE j.run=$1 AND ${pendingScope(false)}`;
  return (await q.rows(source + ' LIMIT 1', [id])).length > 0;
}
