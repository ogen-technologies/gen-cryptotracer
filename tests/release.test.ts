import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8');

test('la version publiée correspond aux paquets, à Docker et aux deux interfaces', async () => {
  const { name, version } = JSON.parse(await read('package.json'));
  const tag = 'v' + version;
  if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, tag);

  const lock = JSON.parse(await read('package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
  for (const dir of ['apps/server', 'apps/web', 'packages/core']) {
    assert.equal(JSON.parse(await read(dir + '/package.json')).version, version, dir);
    assert.equal(lock.packages[dir].version, version, 'package-lock.json ' + dir);
  }

  const dockerfile = await read('Dockerfile');
  const node = (await read('.nvmrc')).trim();
  assert.ok(dockerfile.includes('FROM node:' + node + '-'));
  assert.ok(dockerfile.includes('org.opencontainers.image.version="' + version + '"'));
  assert.ok((await read('compose.yaml')).includes('image: ' + name + ':' + tag + '\n'));

  for (const file of ['index.html', 'portable.html', 'demo.html']) {
    const html = await read('dist/web/' + file);
    assert.ok(html.includes('name="generator" content="GEN CryptoTracer ' + tag + '"'), file);
  }
});
