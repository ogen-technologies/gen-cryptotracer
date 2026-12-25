import type { Run } from './model.ts';

export const atlasId = (project: string) => 'map-' + project;
export interface InvestigationFolder {
  id: string;
  name: string;
  visible: boolean;
  nodes: string[];
  revision: number;
}
export interface Project {
  id: string;
  name: string;
  created: number;
}
export type PrimarySource = Pick<Run, 'id' | 'name' | 'root'>;
export interface ProjectDetail extends Project {
  layoutRevision?: number;
  membershipRevision?: number;
  points: Run[];
  primaryNodes?: Run[];
  retiredNodes?: PrimarySource[];
  atlas?: Run;
  folders?: InvestigationFolder[];
}

/** An evidence scope uses one stable query context and deduplicates all included memberships. */
export class ProjectScope {
  readonly ids: string[];
  readonly project: string;
  readonly active: string;
  readonly whole: boolean;
  constructor(project: string, active: string, visible: readonly string[], whole = false) {
    this.project = project;
    this.active = active;
    this.whole = whole;
    this.ids = [
      active,
      ...Array.from(new Set(visible))
        .filter((id) => id !== active)
        .sort(),
    ];
    if (!active || this.ids.some((id) => !/^[a-zA-Z0-9_-]{1,120}$/.test(id)))
      throw new Error('Sélection de points invalide.');
  }
  get path() {
    return (
      '/projects/' +
      encodeURIComponent(this.project) +
      '/views/' +
      this.ids.map(encodeURIComponent).join(',')
    );
  }
}
