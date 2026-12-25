import { parentPort } from 'node:worker_threads';
import { Dataset, type Packed, type Parameters } from './index.ts';
import { search, type Task } from './solver.ts';
let data: Dataset | undefined,
  key = '';
parentPort!.on(
  'message',
  (m: { key: string; data?: Packed; parameters: Parameters; abort: Int32Array; task: Task }) => {
    try {
      if (m.data) {
        data = new Dataset(m.data);
        key = m.key;
      }
      if (key !== m.key || !data) throw Error('Index de calcul indisponible.');
      data.abort = m.abort;
      parentPort!.postMessage({ batch: search(data, m.parameters, m.task) });
    } catch (e) {
      parentPort!.postMessage({ error: (e as Error).message });
    }
  },
);
