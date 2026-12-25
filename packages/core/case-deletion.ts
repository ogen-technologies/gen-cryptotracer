export interface CaseDeletion {
  project?: string;
  id: string;
  name: string;
  example: boolean;
  phase: 'queued' | 'data' | 'evidence' | 'jobs' | 'scenarios' | 'map' | 'nodes' | 'files' | 'retrying' | 'failed';
  section?: 'results' | 'examples';
  removed: number;
  tablePercent?: number;
}
