import { nodeAnnotations } from '../../../server/project-annotations.ts';
import { ProjectScope } from '../../../../packages/core/projects.ts';
import { projectView } from '../../../server/project-view.ts';
import sqliteInit from '@sqlite.org/sqlite-wasm';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { openImage } from './database.ts';
import { caseReads } from '../../../server/case-reads.ts';
import {
  listEnrichments,
  listSimulations,
  simulation,
  folderScenario,
  archived,
  readSimulationPage,
  rangeWitness,
  caseScenario,
} from '../../../server/simulation/reads.ts';
import { scenarioRecord, scenarioCsv } from '../../../server/simulation/report.ts';
import type { Store } from '../../../server/sql.ts';
import type { ArchiveManifest } from '../../../../packages/core/archive.ts';
declare const FileReaderSync: { new (): { readAsArrayBuffer(blob: Blob): ArrayBuffer } };
let db: Store, manifest: ArchiveManifest, reads: ReturnType<typeof caseReads>;
let allowedIds: Set<string>, atlasIds: string[];
let lastView: { key: string; reads: ReturnType<typeof caseReads> } | undefined;
async function verify(file: Blob, wanted: string) {
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += 2 ** 20)
    hash.update(new Uint8Array(await file.slice(offset, offset + 2 ** 20).arrayBuffer()));
  if (bytesToHex(hash.digest()) !== wanted)
    throw Error('Empreinte incorrecte. Les données diffèrent de la copie annoncée.');
  self.postMessage({ verified: true });
}
async function initialize(msg: any) {
  const { file, meta } = msg;
  if (file.size !== meta.size)
    throw Error('La taille de cette base ne correspond pas au manifeste.');
  const sqlite = await (sqliteInit as any)({
    wasmBinary: msg.wasm,
    locateFile: () => 'sqlite3.wasm',
    print: () => {},
  });
  const reader = new FileReaderSync();
  db = openImage(
    sqlite,
    file.size,
    (offset, n) => new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + n))),
  );
  const [info] = await db.rows('SELECT manifest FROM archive_info');
  manifest = JSON.parse(info.manifest);
  if (
    ![1, 2, 3].includes(manifest.version) ||
    manifest.format !== 'gen-cryptotracer' ||
    manifest.kind !== 'transmission' ||
    manifest.snapshot !== meta.manifest.snapshot
  )
    throw Error('Le fichier choisi appartient à un autre export.');
  const all = manifest.points ?? [manifest.run];
  allowedIds = new Set([manifest.run, ...all, ...(manifest.folders ?? []), ...(manifest.retiredNodes ?? [])].map(p => p.id));
  atlasIds = manifest.version === 3 ? [manifest.run.id] : [...all].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)).map(p => p.id);
  lastView = undefined;
  reads = caseReads(db, manifest.counts.profile_snapshots !== undefined, !!manifest.counts.node_tags);
  void verify(file, meta.sha256).catch((e) => self.postMessage({ fatal: e.message }));
  return manifest;
}
async function request(path: string) {
  const url = new URL(path, 'https://archive.invalid'),
    q = Object.fromEntries(url.searchParams);
  const all = manifest.points ?? [manifest.run];
  const parts = url.pathname.split('/');
  const atlas=parts[1]==='projects' && parts[2]===manifest.project?.id && parts[3]==='atlas';
  if(atlas && parts[4]==='positions') return {revision:0,positions:manifest.counts.project_positions ?
    await db.rows('SELECT node,mode,x,y,z FROM project_positions WHERE project=$1',[parts[2]]) : []};
  if(atlas && parts[4]==='annotations') return nodeAnnotations(db,parts[2],q.node,!!manifest.counts.node_tags,manifest.version===3);
  const layers =
    parts[1] === 'projects' && parts[2] === manifest.project?.id && parts[3] === 'views'
      ? parts[4].split(',')
      : undefined;
  const ids = atlas ? atlasIds : layers ?? (parts[1] === 'runs' ? [parts[2]] : []);
  if (!ids.length || ids.some(id => !allowedIds.has(id)))
    throw Error('Point absent du projet.');
  const id = ids[0],
    suffix = '/' + parts.slice(atlas ? 4 : layers ? 5 : 3).join('/');
  if (suffix === '/') return all.find((p) => p.id === id);
  let handlers = reads;
  if (layers || atlas) {
    const scope = new ProjectScope(manifest.project!.id, id, ids, atlas);
    const key = (atlas ? 'atlas/' : 'view/') + scope.path;
    if (lastView?.key !== key) {
      lastView = { key, reads: caseReads(projectView(db, scope), manifest.counts.profile_snapshots !== undefined, !!manifest.counts.node_tags, atlas) };
    }
    handlers = lastView.reads;
  }
  const handler = handlers.get(suffix);
  if (suffix === '/highlights' && !manifest.counts.highlights) return [];
  if (handler) return handler({ params: { id }, query: q });
  const [, type, key, action, result, exp, format] = suffix.split('/');
  if (type === 'simulations') {
    if (!key) return listSimulations(db, id);
    if (action === 'enrichments')
      return manifest.counts.sim_enrichments ? listEnrichments(db, id, key) : [];
    if (action === 'witness')
      return rangeWitness(
        db,
        id,
        key,
        q.reading === 'partial' ? 'partial' : 'whole',
        q.node,
        q.bound,
      );
    if (action === 'proof') {
      const owner = atlas && manifest.version === 3 ? await folderScenario(db, id, key) : await simulation(db, id, key);
      return archived(db, owner.version, q.event);
    }
    if (action === 'results' && exp === 'export') {
      const data = await scenarioRecord(db, id, key, result);
      return format === 'csv' ? scenarioCsv(data) : data;
    }
    if (action === 'results' && !exp) return caseScenario(db, id, key, result);
    if (!action)
      return readSimulationPage(
        db,
        id,
        key,
        q.reading === 'partial' ? 'partial' : 'whole',
        Number(q.offset) || 0,
        Number(q.rangeOffset) || 0,
        q.fragmented === '1',
        q.view,
        q.family,
      );
  }
  throw Error('Lecture indisponible dans cette copie.');
}
self.onmessage = async ({ data }) => {
  try {
    const result = data.file ? await initialize(data) : await request(data.path);
    self.postMessage({ id: data.id, result });
  } catch (e) {
    self.postMessage({
      id: data.id,
      error: (e as Error).message,
      status: (e as { statusCode?: number }).statusCode,
    });
  }
};
