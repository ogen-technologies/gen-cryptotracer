import { capacityMessage, storageError } from '../storage/capacity.ts';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ArchiveManifest } from '../../../packages/core/archive.ts';

type Entry = { name: string; file?: string; text?: string };
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const pack = (...fields: Buffer[]) => Buffer.concat(fields);
const extra = (...ns: bigint[]) => pack(u16(1), u16(8 * ns.length), ...ns.map(u64));
// Stored ZIP64 entries permit independent extraction with standard desktop archive tools.
export async function* zip64(entries: Entry[], signal: AbortSignal) {
  let offset = 0n;
  const central: Buffer[] = [];
  for (const entry of entries) {
    const name = Buffer.from(entry.name),
      start = offset;
    const z = extra(0n, 0n);
    const header = pack(
      u32(0x04034b50),
      u16(45),
      u16(0x808),
      u16(0),
      u16(0),
      u16(33),
      u32(0),
      u32(0xffffffff),
      u32(0xffffffff),
      u16(name.length),
      u16(z.length),
      name,
      z,
    );
    yield header;
    offset += BigInt(header.length);
    let sum = 0,
      size = 0n;
    for await (const bytes of entry.file
      ? createReadStream(entry.file, { highWaterMark: 1 << 20, signal })
      : [Buffer.from(entry.text ?? '')]) {
      signal.throwIfAborted();
      sum = crc32(bytes, sum);
      size += BigInt(bytes.length);
      yield bytes;
    }
    const descriptor = pack(u32(0x08074b50), u32(sum), u64(size), u64(size));
    yield descriptor;
    offset += size + BigInt(descriptor.length);
    const fields = extra(size, size, start);
    central.push(
      pack(
        u32(0x02014b50),
        u16(45),
        u16(45),
        u16(0x808),
        u16(0),
        u16(0),
        u16(33),
        u32(sum),
        u32(0xffffffff),
        u32(0xffffffff),
        u16(name.length),
        u16(fields.length),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(0xffffffff),
        name,
        fields,
      ),
    );
  }
  const bytes = Buffer.concat(central),
    size = BigInt(bytes.length),
    n = BigInt(entries.length);
  yield bytes;
  yield pack(
    u32(0x06064b50),
    u64(44n),
    u16(45),
    u16(45),
    u32(0),
    u32(0),
    u64(n),
    u64(n),
    u64(size),
    u64(offset),
    u32(0x07064b50),
    u32(0),
    u64(offset + size),
    u32(1),
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(0xffff),
    u16(0xffff),
    u32(0xffffffff),
    u32(0xffffffff),
    u16(0),
  );
}
export async function hashFile(path: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 1 << 20 }))
    hash.update(chunk);
  return hash.digest('hex');
}
const magic = 'CRYPTOTRACER-BACKUP/1\n';
export function unpackBackup(input: string, output: string, signal: AbortSignal) {
  return receiveBackup(createReadStream(input, { signal }), output, signal);
}
export async function receiveBackup(
  stream: Readable,
  output: string,
  signal: AbortSignal,
  reserve?: (bytes: number) => Promise<void>,
) {
  let received = 0;
  const header = Buffer.alloc(magic.length + 65),
    hash = createHash('sha256');
  let fill = 0,
    wanted = '';
  async function* body() {
    for await (const data of stream) {
      signal.throwIfAborted();
      let b = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (fill < header.length) {
        const used = b.copy(header, fill, 0, Math.min(b.length, header.length - fill));
        fill += used;
        b = b.subarray(used);
        if (fill === header.length) {
          const value = header.toString('ascii');
          wanted = value.slice(magic.length, -1);
          if (!value.startsWith(magic) || !value.endsWith('\n') || !/^[a-f0-9]{64}$/.test(wanted))
            throw Error('Format de sauvegarde inconnu.');
        }
      }
      if (b.length) {
        received += b.length;
        if (reserve) await reserve(received);
        hash.update(b);
        yield b;
      }
    }
    if (fill !== header.length) throw Error('Sauvegarde tronquée.');
    if (hash.digest('hex') !== wanted) throw Error('Empreinte de la sauvegarde incorrecte.');
  }
  await pipeline(Readable.from(body()), createWriteStream(output, { flags: 'wx', mode: 0o600 }), {
    signal,
  });
}
async function* htmlParts(template: string, meta: string, file?: string) {
  const [before, after] = template.replace('@@TRACER_META@@', meta).split('@@TRACER_DATA@@');
  if (after === undefined) throw Error('Le lecteur HTML doit être reconstruit.');
  yield Buffer.from(before);
  if (file) {
    let rest: Buffer = Buffer.alloc(0);
    for await (const data of createReadStream(file, { highWaterMark: 3 * 262144 })) {
      const bytes = rest.length ? Buffer.concat([rest, data]) : (data as Buffer);
      const end = bytes.length - (bytes.length % 3);
      yield Buffer.from(bytes.toString('base64', 0, end));
      rest = bytes.subarray(end);
    }
    if (rest.length) yield Buffer.from(rest.toString('base64'));
  }
  yield Buffer.from(after);
}
export async function packageSnapshot(
  file: string,
  dest: string,
  templatePath: string,
  m: ArchiveManifest,
  signal: AbortSignal,
  progress: (phase: string, bytes: number) => void,
  singleLimit = 64 * 1024 * 1024,
  maxOutput = Infinity,
) {
  const size = (await stat(file)).size;
  progress('Vérification des données', 0);
  const digest = await hashFile(file, signal),
    ext = m.kind === 'backup' ? 'ctbackup' : size <= singleLimit ? 'html' : 'zip';
  const meta = Buffer.from(JSON.stringify({ manifest: m, size, sha256: digest })).toString(
    'base64',
  );
  async function* parts() {
    if (ext === 'ctbackup') {
      yield Buffer.from(magic + digest + '\n');
      yield* createReadStream(file, { signal });
      return;
    }
    const template = await readFile(templatePath, 'utf8');
    if (ext === 'html') {
      yield* htmlParts(template, meta, file);
      return;
    }
    const html = template.replace('@@TRACER_META@@', meta).replace('@@TRACER_DATA@@', '');
    yield* zip64(
      [
        { name: 'Ouvrir.html', text: html },
        { name: 'enquete.sqlite', file },
        {
          name: 'manifeste.json',
          text: JSON.stringify({ manifest: m, size, sha256: digest }, null, 2),
        },
      ],
      signal,
    );
  }
  const hash = createHash('sha256');
  let bytes = 0;
  async function* checked() {
    for await (const b of parts()) {
      signal.throwIfAborted();
      hash.update(b);
      bytes += b.length;
      if (bytes > maxOutput) throw storageError(capacityMessage);
      progress('Écriture du fichier', bytes);
      yield b;
    }
  }
  await pipeline(Readable.from(checked()), createWriteStream(dest, { flags: 'wx', mode: 0o600 }), {
    signal,
  });
  return {
    bytes,
    sha256: hash.digest('hex'),
    name: 'enquete-' + m.run.id + '-v' + m.run.revision + '.' + ext,
  };
}
