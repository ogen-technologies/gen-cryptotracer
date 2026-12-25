import type { Run } from './model.ts';
export type ArchiveKind = 'transmission' | 'backup';
export interface ArchiveManifest {
  format: 'gen-cryptotracer';
  version: 1 | 2 | 3;
  folders?: import('./projects.ts').InvestigationFolder[];
  retiredNodes?: Run[];
  project?: import('./projects.ts').Project;
  points?: Run[];
  unique?: { nodes: number; events: number; receipts: number };
  kind: ArchiveKind;
  snapshot: string;
  run: Run;
  created: number;
  notes: boolean;
  view?: unknown;
  counts: Record<string, number>;
  missingReceipts: number;
  sources: { chain: string; source: string }[];
}
export interface ExportJob {
  id: string;
  run: string;
  kind: ArchiveKind;
  points?: string[];
  state: 'preparing' | 'ready' | 'cancelled' | 'failed';
  phase: string;
  rows: number;
  bytes: number;
  sha256?: string;
  name?: string;
  error?: string;
}
