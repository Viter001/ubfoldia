import {
  DEFAULT_BARS,
  DEFAULT_SIDE_SPLIT,
  H_REGION_ORDER,
  H_REGIONS,
  type HRegionKey,
} from './hFrame';
import { defaults, type WorkspaceLayout, type WorkspaceMode } from './workspaceLayout';

export type PageRegionVisibility = Record<HRegionKey, boolean>;

/** The page editor pins real modules to four H regions: canvas, timeline and both groups. */
export function pageRegionVisibility(layout: WorkspaceLayout): PageRegionVisibility {
  return {
    left: layout.leftPanels.length > 0 && !layout.leftCollapsed,
    top: !layout.topCollapsed,
    bottom: !layout.bottomCollapsed,
    right: layout.rightPanels.length > 0 && !layout.rightCollapsed,
  };
}

export function pageRegionTitle(region: HRegionKey): string {
  return H_REGIONS[region].title;
}

export function pageRegionOpenCount(layout: WorkspaceLayout): number {
  return H_REGION_ORDER.filter((region) => pageRegionVisibility(layout)[region]).length;
}

function fillEmptySide(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  side: 'left' | 'right',
): Partial<WorkspaceLayout> {
  const panels = side === 'left' ? 'leftPanels' : 'rightPanels';
  if (layout[panels].length) return {};
  const other = side === 'left' ? 'rightPanels' : 'leftPanels';
  const candidates = defaults(mode)[panels];
  const hidden = candidates.filter((id) => !layout[other].includes(id));
  if (hidden.length) return { [panels]: hidden };
  const first = candidates[0];
  if (!first) return {};
  return { [panels]: [first], [other]: layout[other].filter((id) => id !== first) };
}

/** Restoring a region only unhides it; its internal split, tabs and ratios stay untouched. */
export function restorePageRegion(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  region: HRegionKey,
): Partial<WorkspaceLayout> {
  if (region === 'left') return { leftCollapsed: false, ...fillEmptySide(layout, mode, 'left') };
  if (region === 'right') return { rightCollapsed: false, ...fillEmptySide(layout, mode, 'right') };
  if (region === 'top') return { topCollapsed: false };
  return { bottomCollapsed: false };
}

export function togglePageRegion(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  region: HRegionKey,
): Partial<WorkspaceLayout> {
  const visible = pageRegionVisibility(layout);
  if (!visible[region]) return restorePageRegion(layout, mode, region);
  if (region === 'left') return { leftCollapsed: true };
  if (region === 'right') return { rightCollapsed: true };
  if (region === 'top') return { topCollapsed: true };
  return { bottomCollapsed: true };
}

export function restoreAllPageRegions(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
): Partial<WorkspaceLayout> {
  const left = fillEmptySide(layout, mode, 'left');
  const right = fillEmptySide({ ...layout, ...left }, mode, 'right');
  return {
    leftCollapsed: false,
    rightCollapsed: false,
    topCollapsed: false,
    bottomCollapsed: false,
    ...left,
    ...right,
  };
}

/** Reset only the H frame geometry/visibility; side widths and panel placement are kept. */
export function resetPageFrame(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
): Partial<WorkspaceLayout> {
  return {
    ...restoreAllPageRegions(layout, mode),
    regionTrees: undefined,
    middleSplit: DEFAULT_BARS.middle,
    sideSplit: DEFAULT_SIDE_SPLIT,
  };
}
