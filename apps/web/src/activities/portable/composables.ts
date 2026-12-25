import { onMounted, shallowRef, watch } from 'vue';
import type { ArchiveManifest } from '../../../../../packages/core/archive.ts';
import {
  contents,
  decode,
  embedded,
  readArchiveMeta,
  type Meta,
} from '../../portable/archive-input.ts';
import { createReaderQueue } from '../../portable/reader-queue.ts';
import { inlineWorker } from '../../portable/transport.ts';
import { useAtlasServices } from '../../providers/composables.ts';
export { useLabels } from '../../providers/composables.ts';

export function useArchiveReader() {
  const { attachArchive, views } = useAtlasServices();
  const file = shallowRef<Blob>();
  const manifest = shallowRef<ArchiveManifest>();
  const error = shallowRef('');
  const verified = shallowRef(false);
  let meta: Meta | undefined;
  try {
    meta = readArchiveMeta();
    file.value = embedded();
  } catch (cause) {
    error.value = (cause as Error).message;
  }

  onMounted(() =>
    watch(
      file,
      (source, _previous, onCleanup) => {
        manifest.value = undefined;
        verified.value = false;
        if (!source || !meta) return;

        let worker: Worker;
        let wasm: Uint8Array<ArrayBuffer>;
        try {
          wasm = decode(contents('archive-wasm'));
          worker = inlineWorker('archive-worker');
        } catch (cause) {
          error.value = (cause as Error).message;
          return;
        }

        error.value = '';
        let stopped = false;
        const queue = createReaderQueue(message => worker.postMessage(message));
        function stop(reason: string) {
          if (stopped) return;
          stopped = true;
          worker.terminate();
          attachArchive(undefined);
          queue.close(reason);
        }
        function fatal(reason: string) {
          if (stopped) return;
          error.value = reason;
          manifest.value = undefined;
          verified.value = false;
          stop(reason);
        }
        onCleanup(() => stop('Lecteur fermé.'));
        worker.onmessage = ({ data }) => {
          if (stopped) return;
          if (data.fatal) return fatal(data.fatal);
          if (data.verified) {
            verified.value = true;
            return;
          }
          const failure = data.error
            ? Object.assign(Error(data.error), { status: data.status })
            : undefined;
          queue.complete(data.id, failure, data.result);
        };
        worker.onerror = (event) => fatal(event.message || 'Le lecteur local n’a pas pu démarrer.');
        queue.read<ArchiveManifest>({ file: source, meta, wasm }).then(
          (snapshot) => {
            if (stopped) return;
            attachArchive((path, signal) => queue.read({ path }, signal));
            views.openPortableView(snapshot.project?.id ?? snapshot.run.id, snapshot.view);
            manifest.value = snapshot;
          },
          (cause: Error) => fatal(cause.message),
        );
      },
      { immediate: true, flush: 'post' },
    ),
  );
  function chooseFile(event: Event) {
    const field = event.target as HTMLInputElement;
    if (field.files?.[0]) file.value = field.files[0];
    field.value = '';
  }
  return { file, meta, manifest, verified, error, chooseFile };
}
