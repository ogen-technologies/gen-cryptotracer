import { storageStatus, type StorageUsage } from '../../../packages/core/storage.ts';
import type { Conn, Row } from '../sql.ts';

export const probeLifetime = 60_000;

// The point writes both its own queue and the shared atlas. All joins use
// primary keys. The uncorrelated reservation and inventory checks run once.
export const storageFields = `
  r.role AS storage_role, c.used, c.blocked, COALESCE(c.cap,p.case_cap) AS case_limit,
  budget.run AS budget_id, budget.used AS project_used, budget.blocked AS project_blocked,
  COALESCE(budget.cap,p.case_cap) AS project_limit,
  shared_map.run AS atlas_id, shared_map.used AS atlas_used, shared_map.blocked AS atlas_blocked,
  COALESCE(shared_map.cap,p.case_cap) AS atlas_limit,
  p.used+p.files AS instance_used, p.cap AS instance_limit, p.db_free, p.reserve,
  p.probe_required, p.measured, p.used-p.baseline AS growth,
  (SELECT COALESCE(SUM(bytes),0) FROM storage_files WHERE updated>0) AS reserved_files,
  EXISTS(SELECT 1 FROM storage_scan) AS scanning`;
export const storageJoins = `
  JOIN storage_cases c ON c.run=r.id
  JOIN storage_policy p ON p.id=1
  LEFT JOIN storage_cases budget ON budget.run=r.project
  LEFT JOIN storage_cases shared_map ON r.role='primary' AND shared_map.run='map-'||r.project`;

export function readStorageUsage(row: Row): StorageUsage {
  const role = row.storage_role;
  const probeUnavailable = !!row.probe_required &&
    (row.db_free == null || Date.now() - row.measured > probeLifetime);
  return {
    scope: role === 'primary' ? 'point' : role === 'atlas' ? 'atlas' : 'case',
    used: row.used, limit: row.case_limit, blocked: row.blocked,
    ...(row.budget_id && {
      projectUsed: row.project_used, projectLimit: row.project_limit, projectBlocked: row.project_blocked,
    }),
    ...(row.atlas_id && {
      atlasUsed: row.atlas_used, atlasLimit: row.atlas_limit, atlasBlocked: row.atlas_blocked,
    }),
    instanceUsed: row.instance_used, instanceLimit: row.instance_limit,
    free: probeUnavailable ? null : row.db_free, reserve: row.reserve, probeUnavailable,
    diskPending: Math.max(0, row.growth) + Number(row.reserved_files),
    inventory: Number(row.scanning),
  };
}
export function readStorageStatus(row: Row) {
  return storageStatus(readStorageUsage(row));
}
export async function storageRow(q: Conn, id: string) {
  const [row] = await q.rows(
    `SELECT r.id,r.project,r.reason,c.scenario_used,${storageFields}
     FROM runs r ${storageJoins} WHERE r.id=$1 AND r.status<>'deleting'`, [id],
  );
  return row;
}
