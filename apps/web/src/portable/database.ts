import { sqliteBindings, type Store, type Row } from '../../../server/sql.ts';

// File offsets remain 64-bit in SQLite. Map only individual windows into WASM32 memory.
export function openImage(
  sqlite: any,
  size: number,
  read: (offset: number, length: number) => Uint8Array,
): Store {
  const { capi, wasm } = sqlite,
    io = new capi.sqlite3_io_methods(),
    vfs = new capi.sqlite3_vfs();
  const base = new capi.sqlite3_vfs(capi.sqlite3_vfs_find(null));
  vfs.$iVersion = 1;
  vfs.$szOsFile = capi.sqlite3_file.structInfo.sizeof;
  vfs.$mxPathname = 128;
  vfs.$zName = wasm.allocCString('case-file');
  vfs.$xRandomness = base.$xRandomness;
  vfs.$xCurrentTime = base.$xCurrentTime;
  vfs.$xSleep = base.$xSleep;
  io.$iVersion = 1;
  const windows = new Map<number, Uint8Array>(),
    blockSize = 65536;
  function xRead(_file: number, ptr: number, n: number, at: bigint) {
    const offset = Number(at),
      heap = wasm.heap8u();
    let done = 0;
    try {
      while (done < n && offset + done < size) {
        const index = Math.floor((offset + done) / blockSize),
          begin = index * blockSize;
        let page = windows.get(index);
        if (!page) {
          page = read(begin, Math.min(blockSize, size - begin));
          if (!page.length) return capi.SQLITE_IOERR_READ;
          if (windows.size >= 128) windows.delete(windows.keys().next().value!);
          windows.set(index, page);
        }
        const start = offset + done - begin,
          len = Math.min(n - done, page.length - start);
        if (len <= 0) return capi.SQLITE_IOERR_READ;
        heap.set(page.subarray(start, start + len), Number(ptr) + done);
        done += len;
      }
      if (done < n) {
        heap.fill(0, Number(ptr) + done, Number(ptr) + n);
        return capi.SQLITE_IOERR_SHORT_READ;
      }
      return 0;
    } catch {
      return capi.SQLITE_IOERR_READ;
    }
  }
  sqlite.vfs.installVfs({
    io: {
      struct: io,
      methods: {
        xRead,
        xClose: () => 0,
        xLock: () => 0,
        xUnlock: () => 0,
        xCheckReservedLock: (_f: number, out: number) => {
          wasm.poke32(out, 0);
          return 0;
        },
        xFileSize: (_f: number, out: number) => {
          wasm.poke(out, BigInt(size), 'i64');
          return 0;
        },
        xSectorSize: () => 4096,
        xDeviceCharacteristics: () => capi.SQLITE_IOCAP_IMMUTABLE,
        xFileControl: () => capi.SQLITE_NOTFOUND,
        xSync: () => 0,
        xWrite: () => capi.SQLITE_READONLY,
        xTruncate: () => capi.SQLITE_READONLY,
      },
    },
    vfs: {
      struct: vfs,
      methods: {
        xOpen: (_v: number, path: number, file: number, flags: number, out: number) => {
          if (
            !(flags & capi.SQLITE_OPEN_MAIN_DB) ||
            !path ||
            !/^\/?enquete\.sqlite$/.test(wasm.cstrToJs(path))
          )
            return capi.SQLITE_CANTOPEN;
          const f = new capi.sqlite3_file(file);
          f.$pMethods = io.pointer;
          f.dispose();
          if (out) wasm.poke32(out, capi.SQLITE_OPEN_READONLY);
          return 0;
        },
        xAccess: (_v: number, path: number, _flags: number, out: number) => {
          wasm.poke32(out, /^\/?enquete\.sqlite$/.test(wasm.cstrToJs(path)) ? 1 : 0);
          return 0;
        },
        xFullPathname: (_v: number, path: number, n: number, out: number) =>
          wasm.cstrncpy(out, path, n) < n ? 0 : capi.SQLITE_CANTOPEN,
        xDelete: () => capi.SQLITE_READONLY,
      },
    },
  });
  const conn = new sqlite.oo1.DB('enquete.sqlite', 'r', 'case-file'),
    sums = new Map<number, bigint>();
  conn.exec(
    'PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-8192; PRAGMA query_only=ON;',
  );
  conn.createFunction({
    name: 'sum_units',
    arity: 1,
    xStep: (ctx: number, val: string | null) => {
      const key = capi.sqlite3_aggregate_context(ctx, 1);
      sums.set(key, (sums.get(key) ?? 0n) + BigInt(val ?? 0));
    },
    xFinal: (ctx: number) => {
      const key = capi.sqlite3_aggregate_context(ctx, 0),
        v = sums.get(key) ?? 0n;
      sums.delete(key);
      return v.toString();
    },
  });
  const legacyFacts = !conn.selectValue("SELECT 1 FROM sqlite_schema WHERE name='event_records'");
  const legacyTables: Record<string, string> = { node_records: 'nodes', event_records: 'events', receipt_records: 'receipts' };
  const db: Store = {
    dialect: 'sqlite',
    rows: async <T extends Row>(sql: string, args: unknown[] = []) => {
      const source = legacyFacts ? sql.replace(/\b(node_records|event_records|receipt_records)\b/g, name => legacyTables[name]) : sql;
      const { query, bind } = sqliteBindings(source, args);
      return conn.exec({ sql: query, bind, rowMode: 'object', returnValue: 'resultRows' }) as T[];
    },
    snapshot: (fn) => fn(db),
    atomic: async () => {
      throw Error('Copie en lecture seule.');
    },
    close: async () => {
      conn.close();
      capi.sqlite3_vfs_unregister(vfs.pointer);
      wasm.dealloc(vfs.$zName);
      vfs.dispose();
      base.dispose();
      io.dispose();
      windows.clear();
    },
  };
  return db;
}
