import { type GraphNode, type Run, type Relation, type Vertex } from '../../../../packages/core/model.ts';
import type { TraceDirection } from '../../../../packages/core/simulation.ts';
import type { ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { type ActivityFilters } from './activity-filters.ts';
export type Section = 'summary' | 'assets' | 'activity' | 'peers';

export interface ProfileView {
  section: Section;
  activity: ActivityFilters;
  peerOffset: number;
  holdingSearch?: string;
  holdingOffset?: number;
}

export const initialView: ProfileView = {
  section: 'summary',
  activity: { side: '', kind: '', offset: 0 },
  peerOffset: 0,
};

export interface Props {
  editable?: boolean;
  hasBranch?: boolean;
  projectTrail?: { point?: string };
  preview?: Vertex;
  recordRevision?: number;
  evidenceRevision?: number;
  anchorNames?: string[];
  note?: string;
  noteKey?: string;
  saveNote?: (node:string,body:string)=>Promise<void>;
  readBase?: string;
  live?: boolean;
  drafts: Map<string, string>;
  view: ProfileView;
  run: Run;
  node: string;
  onSelect: (n: GraphNode) => void;
  onPath: () => void;
  onEvents: (filters: ActivityFilters) => void;
  onSimulate?: (event: Relation, direction?: TraceDirection) => void;
  onScenarioAddress?: (address: Vertex) => void;
  onEvidence: (id: string) => void;
  onReplayFrom: (origin: ReplayOrigin) => void;
}
