import { type Relation } from '../../../../packages/core/model.ts';
import { type Side } from '../../../../packages/core/inspection.ts';
export type JournalRequest = { event: Relation } | { node: string; side: Side | ''; kind: string } | { search: string };

export const pageSize = 18;
