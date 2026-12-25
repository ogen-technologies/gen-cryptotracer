import type { ArchiveManifest } from '../../../../packages/core/archive.ts';

export function contents(id: string) {
  const element = document.getElementById(id);
  if (!element) throw Error('Cette copie est incomplète.');
  return element.textContent.trim();
}

export function decode(text: string) {
  const bytes = new Uint8Array((text.length * 3) / 4);
  let length = 0;
  for (let i = 0; i < text.length; i += 262144) {
    const piece = atob(text.slice(i, i + 262144));
    for (let j = 0; j < piece.length; j++) bytes[length++] = piece.charCodeAt(j);
  }
  return bytes.subarray(0, length);
}

export function embedded() {
  const data = contents('archive-data');
  if (!data) return;
  const chunks: BlobPart[] = [];
  for (let i = 0; i < data.length; i += 1048576) chunks.push(decode(data.slice(i, i + 1048576)));
  return new Blob(chunks);
}

export type Meta = { manifest: ArchiveManifest; size: number; sha256: string };

export function readArchiveMeta(): Meta {
  try {
    const meta = JSON.parse(new TextDecoder().decode(decode(contents('archive-meta'))));
    if (
      Number.isSafeInteger(meta?.size) &&
      meta.size > 0 &&
      typeof meta.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(meta.sha256) &&
      meta.manifest?.format === 'gen-cryptotracer' &&
      [1,2,3].includes(meta.manifest.version) &&
      meta.manifest.kind === 'transmission' &&
      typeof meta.manifest.run?.name === 'string'
    )
      return meta;
  } catch {
    // Missing, truncated and invalid manifests share the same recovery message.
  }
  throw Error('Le manifeste de cette copie est illisible. Demandez un nouvel export.');
}
