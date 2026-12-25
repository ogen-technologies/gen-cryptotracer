import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from '../apps/server/db.ts';
import { verifyProject, verifyProjectMapContinuity } from './project-fixture.ts';
import { createRun } from '../apps/server/store.ts';
import { vertex } from '../packages/core/model.ts';
import { atlasScope } from '../apps/server/projects.ts';
import { nodeInfo } from '../apps/server/inspection.ts';
import { projectConnection } from '../apps/server/project-view.ts';
import type { Conn, Row } from '../apps/server/sql.ts';
test('Adding a second point preserves map groups, expansions and flow topology', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyProjectMapContinuity(db);
  } finally {
    await db.close();
  }
});

test('Project layers share evidence, preserve provenance and restore a selective backup', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyProject(db);
  } finally {
    await db.close();
  }
});

test('A wallet inspector only reads indexed endpoints, asset roles and matching event IDs', async () => {
  const db = await database('', ':memory:');
  try {
    const wallet = vertex('tron', 'subject');
    await db.rows("INSERT INTO projects(id,name,created) VALUES('index-check','test',1)");
    for (const point of ['first', 'second']) await createRun(db, wallet, {}, point, false, 0, 'index-check');
    const scope = await atlasScope(db, 'index-check');
    const accesses: string[] = [];
    const observed: Conn = {
      async rows<T extends Row>(sql: string, values?: unknown[]) {
        const plan = await db.rows('EXPLAIN QUERY PLAN ' + sql, values);
        for (const row of plan) if (/^(SEARCH|SCAN) events\b/.test(row.detail)) accesses.push(row.detail);
        return db.rows<T>(sql, values);
      },
    };
    const q = projectConnection(observed, 'sqlite', scope, { node: wallet.id });
    assert.ok(await nodeInfo(q, 'sqlite', scope.active, wallet.id));
    for (const role of ['a', 'b', 'asset']) assert.ok(accesses.some(s => s.includes(role + '=?')), role);
    for (const read of accesses) assert.match(read, /AND (?:id|a|b|asset)=\?/, read);
  } finally {
    await db.close();
  }
});
