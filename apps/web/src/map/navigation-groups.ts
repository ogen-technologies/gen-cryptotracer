import { translate } from '../locales/messages.ts';
import { chains } from '../../../../packages/core/model.ts';
import {
  nodeNames,
  type MapGroup,
  type MapMode,
  type MapDetail,
} from '../../../../packages/core/map-view.ts';
export function groupTitle(g: MapGroup) {
  return (
    (g.pointName ? g.pointName + ' · ' : '') + chains[g.chain].name +
    ' · ' +
    translate(nodeNames[g.type][1]) +
    translate(' · niveau ') +
    g.depth +
    (g.depth === 6 ? '+' : '')
  );
}

export type NavigatorSection = 'groups' | 'hidden';

export interface Props {
  section: NavigatorSection;
  hiddenCount: number;
  onGroupTable: (id: string) => void;
  hasPrevious: boolean;
  hasNext: boolean;
  onMove: (step: number) => void;
  detail: MapDetail;
  groups: MapGroup[];
  busy: boolean;
  pathView: boolean;
  active: string;
  onClose: () => void;
  onMode: (mode: MapMode) => void;
  onGroup: (group: MapGroup, shown: number) => void;
}
