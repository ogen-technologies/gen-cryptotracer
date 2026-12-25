import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { openSync, closeSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import sqliteInit from '@sqlite.org/sqlite-wasm';
import { zip64 } from '../apps/server/archives/container.ts';
import { openImage } from '../apps/web/src/portable/database.ts';
const exec = promisify(execFile),
  dir = await mkdtemp(join(tmpdir(), 'atlas-zip64-'));
try {
  const file = join(dir, 'enquete.sqlite'),
    archive = join(dir, 'enquete.zip'),
    size = 4096,
    high = 2 ** 20 + 19;
  const db = new DatabaseSync(file);
  db.exec('PRAGMA page_size=4096;CREATE TABLE points(id INTEGER PRIMARY KEY,data BLOB);BEGIN');
  const stmt = db.prepare('INSERT INTO points VALUES(?,?)');
  for (let i = 1; i <= 200; i++) stmt.run(i, Buffer.alloc(500, i));
  db.exec('COMMIT');
  db.close();
  const f = await open(file, 'r+');
  const page = async (n: number) => {
    const a = Buffer.alloc(size);
    await f.read(a, 0, size, (n - 1) * size);
    return a;
  };
  const store = (n: number, b: Buffer) => f.write(b, 0, b.length, (n - 1) * size);
  try {
    // Relocate the rightmost leaf and register the intervening pages on SQLite's freelist.
    const header = await page(1),
      tree = await page(2),
      old = header.readUInt32BE(28);
    assert.equal(tree[0], 5);
    assert.equal(tree.readUInt32BE(8), old);
    await store(high, await page(old));
    tree.writeUInt32BE(high, 8);
    await store(2, tree);
    const perTrunk = size / 4 - 8,
      lockBytePage = 0x40000000 / size + 1;
    for (let n = old; n < high;) {
      const b = Buffer.alloc(size);
      let count = 0,
        next = n + 1;
      while (count < perTrunk && next < high) {
        if (next !== lockBytePage) {
          b.writeUInt32BE(next, 8 + count * 4);
          count++;
        }
        next++;
      }
      if (next === lockBytePage) next++;
      b.writeUInt32BE(next < high ? next : 0, 0);
      b.writeUInt32BE(count, 4);
      await store(n, b);
      n = next;
    }
    header.writeUInt32BE(high, 28);
    header.writeUInt32BE(old, 32);
    header.writeUInt32BE(high - old - 1, 36);
    await store(1, header);
  } finally {
    await f.close();
  }
  const valid = new DatabaseSync(file, { readOnly: true });
  assert.equal(valid.prepare('PRAGMA quick_check').get()!.quick_check, 'ok');
  valid.close();
  const fd = openSync(file, 'r');
  try {
    let max = 0;
    const sqlite = openImage(await sqliteInit(), high * size, (off, n) => {
      max = Math.max(max, off + n);
      const b = Buffer.alloc(n);
      return b.subarray(0, readSync(fd, b, 0, n, off));
    });
    try {
      assert.equal(
        (await sqlite.rows('SELECT hex(substr(data,1,1)) AS v FROM points WHERE id=200'))[0].v,
        'C8',
      );
      assert.ok(max > 2 ** 32);
    } finally {
      await sqlite.close();
    }
  } finally {
    closeSync(fd);
  }
  const out = await open(archive, 'wx'),
    zero = Buffer.alloc(1 << 20);
  let offset = 0;
  try {
    for await (const chunk of zip64(
      [
        { name: 'enquete.sqlite', file },
        { name: 'manifeste.json', text: '{"valide":true}' },
      ],
      new AbortController().signal,
    )) {
      if (chunk.length !== zero.length || !chunk.equals(zero))
        await out.write(chunk, 0, chunk.length, offset);
      offset += chunk.length;
    }
    await out.truncate(offset);
  } finally {
    await out.close();
  }
  await exec('unzip', ['-t', archive]);
  assert.equal((await exec('unzip', ['-p', archive, 'manifeste.json'])).stdout, '{"valide":true}');
  console.log(
    JSON.stringify({
      sqlite_bytes: high * size,
      zip64_bytes: (await stat(archive)).size,
      integrity: 'ok',
      last_sqlite_leaf: high,
      wasm_value: 200,
    }),
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
