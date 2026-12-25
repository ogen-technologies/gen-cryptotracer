import { type Side } from '../../../../packages/core/inspection.ts';
export interface ActivityFilters {
  side: Side | '';
  kind: string;
  offset: number;
}
