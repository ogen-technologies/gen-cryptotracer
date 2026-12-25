import { readFlowAssets, type FlowAsset, type FlowPeriod } from '../../../../packages/core/flows.ts';
import { defaultDetail, readDetail, type MapDetail, type PlanLayout } from '../../../../packages/core/map-view.ts';
import type { ProjectionMode } from '../../../../packages/core/project-layout.ts';
import { cameraZoom, type Camera, type CameraMode } from '../map/geometry.ts';
import type { Point } from '../map/layout.ts';
import { defaultMapDisplay, type MapDisplay } from '../map/map-props.ts';
import { readLinkFamily } from '../map/link-family.ts';
import { defaultPlanSpacing, readPlanSpacing } from '../map/plan-spacing.ts';
import { hiddenPrefix } from './hidden-nodes.ts';

export type { ProjectionMode } from '../../../../packages/core/project-layout.ts';
export type { CameraMode } from '../map/geometry.ts';
export interface CameraView {
  camera: Camera;
  scale: number;
  spread?: number;
  horizontal?: number;
  overviewScale?: number;
  manual: boolean;
  framing: string;
  pivot?: Point;
  pivotId?: string;
}
export interface CaseView {
  version: 1;
  scenario?: {
    sim: string;
    reading: 'whole' | 'partial';
    view: number;
    result?: string;
    pinned?: string;
  };
  detail: MapDetail;
  projection: ProjectionMode;
  planLayout: PlanLayout;
  planSpacing: number;
  planVerticalSpacing: number;
  display: MapDisplay;
  density?: MapDisplay['density'];
  flowPeriod?: FlowPeriod;
  flowAssets?: FlowAsset[];
  selected?: string;
  cameras: Partial<Record<CameraMode, CameraView>>;
}
const viewPrefix = 'tracer.atlas.v1.';
const sessionViewPrefix = 'tracer.carte.';
const key = (id: string) => viewPrefix + id;
const empty = (): CaseView => ({
  version: 1,
  detail: defaultDetail,
  projection: 'orbit',
  planLayout: 'relations',
  planSpacing: defaultPlanSpacing,
  planVerticalSpacing: defaultPlanSpacing,
  display: defaultMapDisplay,
  cameras: {},
});

function validCamera(value: CameraView | undefined) {
  const c = value?.camera;
  return !!(
    value &&
    c &&
    typeof value.framing === 'string' &&
    typeof value.manual === 'boolean' &&
    [value.scale, c.zoom, c.dx, c.dy, c.yaw, c.pitch].every(Number.isFinite) &&
    (value.spread === undefined || (Number.isFinite(value.spread) && value.spread > 0)) &&
    (value.horizontal === undefined || (Number.isFinite(value.horizontal) && value.horizontal > 0)) &&
    (value.overviewScale === undefined || (Number.isFinite(value.overviewScale) && value.overviewScale > 0)) &&
    value.scale > 0 &&
    cameraZoom(c.zoom) === c.zoom &&
    (!value.pivot || [value.pivot.x, value.pivot.y, value.pivot.z].every(Number.isFinite))
  );
}
export function createViewPreferences(offline: boolean) {
  let portable: { id: string; view: unknown } | undefined;
  function openPortableView(id: string, view: unknown) {
    portable = { id, view };
  }
  function readCaseView(id: string): CaseView {
    const view = empty();
    try {
      const saved =
        portable?.id === id
          ? (portable.view as CaseView)
          : offline
            ? undefined
            : JSON.parse(localStorage.getItem(key(id)) ?? 'null');
      if (saved?.version === 1) {
        view.projection = saved.projection === 'plan' ? 'plan' : 'orbit';
        view.planLayout = saved.planLayout === 'chronology' ? 'chronology' : 'relations';
        view.planSpacing = readPlanSpacing(saved.planSpacing);
        view.planVerticalSpacing = readPlanSpacing(saved.planVerticalSpacing);
        if (saved.display || saved.density) {
          // Previous readers stored the choice next to display, some early
          // views only have the binary allLinks switch. An absent choice is Auto.
          const legacy = saved.display as (Partial<MapDisplay> & { allLinks?: boolean; orbitGroupCounts?: boolean }) | undefined;
          const choice = saved.density ?? legacy?.density ??
            (typeof legacy?.allLinks === 'boolean' ? legacy.allLinks ? 'all' : 'essential' : undefined);
          const density = choice === 'essential' || choice === 'all' ? choice : 'auto';
          view.density = density;
          view.display = {
            nodes: legacy?.nodes !== false,
            links: legacy?.links !== false,
            linkFamily: readLinkFamily(legacy?.linkFamily),
            labels: legacy?.labels !== false,
            groupCounts: (legacy?.groupCounts ?? legacy?.orbitGroupCounts) === true,
            density,
          };
        }
        if (saved.flowAssets) {
          try { view.flowAssets = readFlowAssets(saved.flowAssets); } catch { /* Older or invalid selection. */ }
        }
        const period = saved.flowPeriod;
        if (period && Number.isSafeInteger(period.from) && Number.isSafeInteger(period.to) &&
            period.from >= 0 && period.from <= period.to && period.to <= 8640000000000000) view.flowPeriod = period;
        const scenario = saved.scenario;
        if (
          scenario &&
          typeof scenario.sim === 'string' &&
          scenario.sim.length <= 80 &&
          ['whole', 'partial'].includes(scenario.reading) &&
          [0, 1, 2].includes(scenario.view)
        )
          view.scenario = {
            sim: scenario.sim,
            reading: scenario.reading,
            view: scenario.view,
            ...Object.fromEntries(
              ['result', 'pinned'].flatMap((k) => {
                const v = scenario[k as 'result' | 'pinned'];
                return typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) ? [[k, v]] : [];
              }),
            ),
          };
        if (typeof saved.selected === 'string' && saved.selected.length <= 8192)
          view.selected = saved.selected;
        for (const mode of ['orbit', 'plan', 'chronology'] as const)
          if (validCamera(saved.cameras?.[mode])) view.cameras[mode] = saved.cameras[mode];
        if (saved.detail)
          view.detail = readDetail(
            saved.detail.mode,
            saved.detail.groups,
            saved.detail.pin,
            saved.detail.near,
          );
      } else if (!offline) {
        const legacy = JSON.parse(sessionStorage.getItem(sessionViewPrefix + id) ?? 'null');
        if (legacy) {
          view.detail = readDetail(legacy.mode, legacy.groups, legacy.pin);
          view.selected = view.detail.pin;
          localStorage.setItem(key(id), JSON.stringify(view));
        }
      }
    } catch {
      /* Storage is optional in private browsing. */
    }
    return view;
  }
  function rememberCase(id: string, patch: Partial<Omit<CaseView, 'version'>>) {
    if (patch.display) patch = { ...patch, density: patch.display.density };
    if (portable?.id === id) {
      portable.view = { ...readCaseView(id), ...patch };
      return;
    }
    if (offline) return;
    try {
      localStorage.setItem(key(id), JSON.stringify({ ...readCaseView(id), ...patch }));
    } catch {
      /* The live workspace continues when storage is full. */
    }
  }
  function forgetCaseView(id: string) {
    if (offline) return;
    try {
      localStorage.removeItem(key(id));
      localStorage.removeItem(hiddenPrefix + id);
      sessionStorage.removeItem(sessionViewPrefix + id);
    } catch {}
  }

  function forgetAllCaseViews() {
    if (offline) return;
    try {
      for (const [storage, prefix] of [[localStorage, viewPrefix], [localStorage, hiddenPrefix], [sessionStorage, sessionViewPrefix]] as const) {
        for (let i = storage.length - 1; i >= 0; i--) {
          const item = storage.key(i);
          if (item?.startsWith(prefix)) storage.removeItem(item);
        }
      }
    } catch {}
  }
  return { readCaseView, rememberCase, forgetCaseView, forgetAllCaseViews, openPortableView };
}
export type ViewPreferences = ReturnType<typeof createViewPreferences>;
