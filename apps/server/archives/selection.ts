import type { Conn, Store } from '../sql.ts';
import type { Table } from './tables.ts';
import type { Coverage } from '../../../packages/core/simulation.ts';
import type { DatabaseSync } from 'node:sqlite';

/** Project-wide camera preferences can refer to an entity outside a partial export. */
export function selectedView(db: DatabaseSync, project: string, value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const view = structuredClone(value) as Record<string, any>;
  const node = db.prepare('SELECT 1 FROM project_entities WHERE project=? AND id=?');
  const included = (id: unknown) => typeof id === 'string' && !!node.get(project, id);
  if (!included(view.selected)) delete view.selected;
  if (view.detail && typeof view.detail === 'object') {
    if (!included(view.detail.pin)) delete view.detail.pin;
    if (!included(view.detail.near)) delete view.detail.near;
  }
  if (
    view.scenario &&
    (typeof view.scenario.sim !== 'string' ||
      !db.prepare('SELECT 1 FROM simulations WHERE id=?').get(view.scenario.sim))
  )
    delete view.scenario;
  for (const [mode, camera] of Object.entries(view.cameras ?? {}) as [
    string,
    { pivotId?: string; framing?: string },
  ][]) {
    if (
      (camera?.pivotId && !included(camera.pivotId)) ||
      (typeof camera?.framing === 'string' &&
        camera.framing.split('|').some((key) => key.includes(':') && !included(key)))
    )
      delete view.cameras[mode];
  }
  return view;
}

/** Reserve the selected memberships and exactly one copy of each referenced source document. */
export async function selectionBytes(q: Conn, ids: string[]) {
  const slots = ids.map((_, i) => '$' + (i + 1)).join(',');
  const [size] = await q.rows(
    `SELECT
    (SELECT COALESCE(SUM(used),0) FROM storage_cases WHERE run IN (${slots})) +
    (SELECT COALESCE(SUM(88+octet_length(p.node)),0) FROM project_positions p WHERE EXISTS (
      SELECT 1 FROM nodes n WHERE n.project=p.project AND n.id=p.node AND n.run IN (${slots}))) +
    (SELECT COALESCE(SUM(64+octet_length(id)+octet_length(data)),0) FROM project_documents WHERE id IN (
      SELECT fact FROM events WHERE run IN (${slots}) AND fact IS NOT NULL
      UNION SELECT fact FROM receipts WHERE run IN (${slots}) AND fact IS NOT NULL)) AS bytes`,
    ids,
  );
  return Number(size.bytes);
}

export async function excludedScenarios(q: Conn, ids: string[]) {
  const slots = ids.map((_, i) => '$' + (i + 1)).join(',');
  const selected = new Set(ids);
  return (
    await q.rows(
      `SELECT s.id,s.title,v.coverage FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run IN (${slots}) ORDER BY s.created,s.id`,
      ids,
    )
  ).flatMap((row) => {
    const points = (JSON.parse(row.coverage) as Coverage).points ?? [];
    const missing = points.filter((p) => !selected.has(p.id)).map((p) => p.id);
    return missing.length ? [{ id: String(row.id), title: String(row.title), missing }] : [];
  });
}

export function annotationPredicate(table: string, slots: string, backup = false) {
  if (!['notes', 'highlights', 'node_tags', 'node_tag_records'].includes(table)) return '';
  const observed = `EXISTS (SELECT 1 FROM nodes n WHERE n.run IN (${slots}) AND n.id=${table}.node)`;
  // A working backup must retain a selected point's choices during a chain reorganization.
  const pending = `EXISTS (SELECT 1 FROM branch_pending_choices p WHERE p.run=${table}.run AND p.node=${table}.node)`;
  return ' AND (' + observed + (backup ? ' OR ' + pending : '') + ')';
}

/** Apply dependency filtering before any scenario bytes enter a portable file. */
export function scenarioPredicate(t: Table, dialect: Store['dialect'], slots: string) {
  if (!t.name.startsWith('sim')) return '';
  const depends =
    dialect === 'pg'
      ? "jsonb_array_elements(COALESCE(v.coverage::jsonb->'points','[]'::jsonb)) layer WHERE layer->>'id'"
      : "json_each(v.coverage,'$.points') layer WHERE json_extract(layer.value,'$.id')";
  const versions = `SELECT v.id FROM sim_versions v WHERE v.run IN (${slots}) AND NOT EXISTS(SELECT 1 FROM ${depends} NOT IN (${slots}))`;
  const sims = `SELECT s.id FROM simulations s WHERE s.version IN (${versions})`;
  const eligible =
    t.name === 'sim_versions'
      ? 'id IN (' + versions + ')'
      : t.owner === 'version'
        ? 'version IN (' + versions + ')'
        : t.owner === 'sim'
          ? 'sim IN (' +
            sims +
            ')' +
            (t.name === 'sim_enrichments'
              ? ' AND (derived IS NULL OR derived IN (' +
                sims +
                ')) AND version IN (' +
                versions +
                ')'
              : '')
          : t.name === 'sim_tracks'
            ? 'latest IN (' + sims + ')'
            : t.name === 'sim_leads'
              ? 'sim IN (' + sims + ')'
              : t.name === 'sim_investigations'
                ? 'id IN (SELECT investigation FROM sim_tracks WHERE latest IN (' + sims + '))'
                : '';
  return eligible ? ' AND ' + eligible : '';
}
