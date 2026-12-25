import { token2022 } from '../../packages/core/money.ts';
export type Row = Record<string, any>;
export type RecordKey = { node: string } | { event: string } | { chain: string; tx: string };
export interface Conn {
  /** Offline readers use SQLite. */
  dialect?: 'pg' | 'sqlite';
  /** Only the live database can refresh its disk measurement inside a write transaction. */
  refreshStorageProbe?: (q: Conn) => Promise<boolean>;
  durableAtlas?: boolean;
  projectMap?: boolean;
  /** The canonical atlas can read its only point directly from the indexed run tables. */
  atlasPoint?: string;
  forRecord?: (key: RecordKey) => Conn;
  recordRevision?: () => Promise<number>;
  scopeRun?: () => Promise<import('../../packages/core/model.ts').Run | undefined>;
  rows<T extends Row = Row>(sql: string, values?: any[]): Promise<T[]>;
}
export interface Store extends Conn {
  inspection?: Store;
  source?: { url: string; file: string };
  dialect: 'pg' | 'sqlite';
  atomic<T>(fn: (q: Conn) => Promise<T>): Promise<T>;
  snapshot<T>(fn: (q: Conn) => Promise<T>): Promise<T>;
  isolatedSnapshot?<T>(fn: (q: Conn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export function receivedTransaction(dialect: Store['dialect']) {
  return dialect === 'pg'
    ? "((payload::jsonb->'counterpart'->>'chain') || ':tx:' || (payload::jsonb->'counterpart'->>'tx'))"
    : "(json_extract(payload,'$.counterpart.chain') || ':tx:' || json_extract(payload,'$.counterpart.tx'))";
}
export function jsonText(dialect: Store['dialect'], column: string, ...keys: string[]) {
  return dialect === 'pg'
    ? '(' +
        column +
        '::jsonb' +
        keys.map((k, i) => (i === keys.length - 1 ? '->>' : '->') + "'" + k + "'").join('') +
        ')'
    : 'CAST(json_extract(' + column + ",'$." + keys.join('.') + "') AS TEXT)";
}
export function sqliteBindings(sql: string, values: unknown[] = []) {
  const bind: any[] = [];
  const query = sql.replace(/\$(\d+)/g, (_, n) => {
    bind.push(values[Number(n) - 1] ?? null);
    return '?';
  });
  return { query, bind };
}

export function creditSQL(dialect: Store['dialect'], prefix = '') {
  const field = (...keys: string[]) => jsonText(dialect, prefix + 'payload', ...keys);
  const credit = field('credited'),
    gross = prefix + 'amount';
  const digits = (value: string) =>
    dialect === 'pg'
      ? `${value} ~ '^[0-9]+$'`
      : `(${value} <> '' AND ${value} NOT GLOB '*[^0-9]*')`;
  const net = `ltrim(${credit},'0')`,
    debit = `ltrim(${gross},'0')`;
  const collate = dialect === 'pg' ? '"C"' : 'BINARY';
  // Compare integer strings at full token precision in native SQLite, PostgreSQL and WASM.
  return `CASE WHEN ${credit} IS NOT NULL THEN CASE WHEN ${digits(credit)} AND
    (${gross} IS NULL OR (${digits(gross)} AND (length(${net}) < length(${debit})
    OR (length(${net}) = length(${debit}) AND ${net} COLLATE ${collate} <= ${debit})))) THEN ${credit} END
    WHEN ${prefix}a LIKE 'sol:%' AND (${field('proof', 'raw', 'programId')}='${token2022}'
    OR ${field('proof', 'raw', 'parsed', 'type')}='transferCheckedWithFee') THEN NULL
    WHEN ${digits(gross)} THEN ${gross} END`;
}
// The index and the bounded lookup must use exactly the same expressions in SQLite.
export function transferRanking(dialect: Store['dialect'], endpoint: 'a' | 'b') {
  const units = "ltrim(" + (endpoint === 'b' ? creditSQL(dialect) : 'amount') + ",'0')";
  const collation = dialect === 'pg' ? '"C"' : 'BINARY';
  return {
    filter: `kind='transfer' AND asset IS NOT NULL AND amount IS NOT NULL AND ${jsonText(dialect, 'payload', 'asset', 'tokenId')} IS NULL`,
    units,
    order: `length(${units}) DESC, (${units}) COLLATE ${collation} DESC, id`,
  };
}
export function sumUnits(dialect: Store['dialect'], column: string) {
  return dialect === 'pg' ? 'SUM(CAST(' + column + ' AS NUMERIC))' : 'sum_units(' + column + ')';
}
