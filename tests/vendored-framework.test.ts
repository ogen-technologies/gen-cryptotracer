import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('npm résout gen-vue depuis l’archive du dépôt et vérifie son intégrité', async () => {
  const root = new URL('../', import.meta.url);
  const [project, web, lock] = await Promise.all(
    ['package.json', 'apps/web/package.json', 'package-lock.json'].map(async (file) =>
      JSON.parse(await readFile(new URL(file, root), 'utf8')),
    ),
  );
  const name = '@ogen-technologies/gen-vue';
  const source = project.devDependencies[name];
  assert.match(source, /^file:vendor\/gen-vue\/[^/]+\.tgz$/);
  const installations = Object.keys(lock.packages).filter((key) =>
    key.endsWith('node_modules/' + name),
  );
  assert.deepEqual(installations, ['node_modules/' + name]);
  const locked = lock.packages[installations[0]];
  assert.equal(locked.version, web.dependencies[name]);
  assert.equal(locked.resolved, source);
  const archive = new URL(source.slice('file:'.length), root);
  const digest = createHash('sha512')
    .update(await readFile(archive))
    .digest('base64');
  assert.equal(locked.integrity, 'sha512-' + digest);
});
