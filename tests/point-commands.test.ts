import test from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, shallowRef } from 'vue';
import type { Run } from '../packages/core/model.ts';
import { usePointCommands } from '../apps/web/src/activities/atlas/use-point-commands.ts';

const point = (id: string, revision = 1, explorationMode = 'manual') =>
  ({ id, project: 'p', status: 'paused', revision, options: { explorationMode } }) as Run;
const automatic = { action: 'mode', mode: 'auto' } as const;

test('one stalled point does not lock another, a live revision confirms the change and a late error is ignored', async (t) => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const points = shallowRef([point('a'), point('b')]);
  let rejectWrite!: (cause: Error) => void;
  const write = new Promise<Run>((_, reject) => {
    rejectWrite = reject;
  });
  let calls = 0;
  const publish = (next: Run) => {
    points.value = points.value.map((p) => (p.id === next.id ? next : p));
  };
  const { commands, send } = scope.run(() =>
    usePointCommands(
      {
        setMode: async () => {
          calls++;
          return write;
        },
        control: async () => ({ ...point('b', 2), status: 'running' }),
        load: async () => assert.fail('Unexpected read'),
      },
      () => points.value,
      publish,
    ),
  )!;
  const pending = send(points.value[0], automatic);
  assert.equal(commands.get('a')?.pending, true);
  assert.equal(await send(points.value[0], automatic), false);
  assert.equal(calls, 1);
  assert.ok(await send(points.value[1], { action: 'resume' }));
  assert.equal(points.value[1].status, 'running');
  publish(point('a', 2, 'auto'));
  await nextTick();
  assert.equal(commands.get('a')?.pending, false);
  assert.equal(commands.get('a')?.message, 'Mode enregistré');
  rejectWrite(Error('Late error'));
  await pending;
  assert.equal(commands.get('a')?.error, undefined);
  publish(point('a', 3));
  await nextTick();
  assert.equal(commands.has('a'), false);
});

test('lost response performs one bounded read, no second POST, no disabled control after an outage', async (t) => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const points = shallowRef([point('a'), point('b')]);
  let writes = 0,
    reads = 0;
  const never = () => new Promise<Run>(() => {});
  const { commands, send } = scope.run(() =>
    usePointCommands(
      {
        setMode: () => {
          writes++;
          return never();
        },
        control: never,
        load: async (path) => {
          reads++;
          return path.endsWith('/a') ? point('a', 2, 'auto') : never();
        },
      },
      () => points.value,
      (next) => {
        points.value = [next, points.value[1]];
      },
      { write: 20, read: 20 },
    ),
  )!;
  const results = await Promise.all(points.value.map((p) => send(p, automatic)));
  assert.deepEqual(results, [true, false]);
  assert.equal(points.value[0].options.explorationMode, 'auto');
  assert.equal(commands.get('b')?.pending, false);
  assert.equal(commands.get('b')?.error, true);
  assert.equal(writes, 2);
  assert.equal(reads, 2);
  points.value = [];
  await nextTick();
  assert.equal(commands.size, 0);
});
