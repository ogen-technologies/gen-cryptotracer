import { makeSnapshot } from './snapshot.ts';
import { packageSnapshot } from './container.ts';
import { join } from 'node:path';
import type { Store } from '../sql.ts';
import type { ArchiveKind } from '../../../packages/core/archive.ts';
export interface Work {
  run: string;
  points?: string[];
  selection?: import('./project-selection.ts').ExportScope;
  kind: ArchiveKind;
  notes: boolean;
  view?: unknown;
  dir: string;
  maxSnapshot?: number;
  maxOutput?: number;
  template: string;
}
export async function prepare(
  db: Store,
  w: Work,
  signal: AbortSignal,
  progress: (phase: string, rows: number, bytes: number) => void,
) {
  const file = join(w.dir, 'capture.sqlite');
  let count = 0;
  const m = await makeSnapshot(
    db,
    w.run,
    file,
    w.kind,
    w.notes,
    w.view,
    signal,
    (phase, n) => {
      count = n;
      progress(phase, n, 0);
    },
    w.maxSnapshot,
    w.points,w.selection,
  );
  return packageSnapshot(
    file,
    join(w.dir, 'download'),
    w.template,
    m,
    signal,
    (phase, bytes) => progress(phase, count, bytes),
    undefined,
    w.maxOutput,
  );
}
