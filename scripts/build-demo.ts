import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepare } from '../apps/server/archives/prepare.ts';
import { database } from '../apps/server/db.ts';
import { exampleId, seedExample } from '../apps/server/example.ts';

// Explicit arguments keep DATABASE_URL, TRACER_SQLITE and real projects out of the build.
const dir = await mkdtemp(join(tmpdir(), 'cryptotracer-demo-'));
try {
  const db = await database('', ':memory:');
  try {
    await seedExample(db);
    const result = await prepare(db, {
      run: exampleId,
      kind: 'transmission',
      notes: false,
      view: { version: 1, projection: 'plan' },
      dir,
      template: 'dist/web/portable.html',
    }, new AbortController().signal, () => {});
    if (!result.name.endsWith('.html')) throw Error('The example must fit in a single HTML file.');
    await copyFile(join(dir, 'download'), 'dist/web/demo.html');
  } finally {
    await db.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
