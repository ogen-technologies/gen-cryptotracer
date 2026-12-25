import { database } from './db.ts';
import { pauseRunning } from './store.ts';

const db = await database();
try {
  const count = await pauseRunning(db);
  console.log(
    count === 0
      ? 'Aucune exploration active.'
      : count === 1
        ? '1 exploration mise en pause.'
        : count + ' explorations mises en pause.',
  );
} finally {
  await db.close();
}
