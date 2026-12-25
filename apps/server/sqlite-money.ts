import type { DatabaseSync } from 'node:sqlite';

// Raw token units can exceed both SQLite INTEGER and IEEE 754.
export function registerUnitSum(db: DatabaseSync) {
  db.aggregate<bigint>('sum_units', {
    start: 0n,
    step: (sum, amount) => sum + BigInt(String(amount ?? 0)),
    result: (sum) => sum.toString(),
  });
}
