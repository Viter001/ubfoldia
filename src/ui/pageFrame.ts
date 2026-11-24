import {
  DEFAULT_BARS,
  DEFAULT_SIDE_SPLIT,
  H_REGION_ORDER,
  H_REGIONS,
  type HRegionKey,
} from './hFrame';
import {
  PANEL_REGISTRY,
  defaults,
  regionHostsModule,
  treeModules,
  type WorkspaceLayout,
  type WorkspaceMode,
} from './workspaceLayout';

export type PageRegionVisibility = Record<HRegionKey, boolean>;

/** The page editor pins real modules to four H regions: canvas, timeline and both groups. */
export function pageRegionVisibility(layout: WorkspaceLayout): PageRegionVisibility {
  return {
    // A side with no tabs can still hold modules migrated into its split leaves.
    left:
      (layout.leftPanels.length > 0 || regionHostsModule(layout, 'left')) && !layout.leftCollapsed,
    top: !layout.topCollapsed,
    bottom: !layout.bottomCollapsed,
    right:
      (layout.rightPanels.length > 0 || regionHostsModule(layout, 'right')) &&
      !layout.rightCollapsed,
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
  // Modules already living in this side's split leaves already keep the region usable.
  if (regionHostsModule(layout, side)) return {};
  const other = side === 'left' ? 'rightPanels' : 'leftPanels';
  const hosted = treeModules(layout.regionTrees);
  const candidates = defaults(mode)[panels].filter((id) => !hosted.has(id));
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

/** Return modules hosted by split leaves to their default tab group before a reset. */
function rehomeLeafModules(layout: WorkspaceLayout): Partial<WorkspaceLayout> {
  const hosted = treeModules(layout.regionTrees);
  if (!hosted.size) return {};
  const leftPanels = [...layout.leftPanels];
  const rightPanels = [...layout.rightPanels];
  for (const id of hosted) {
    if (leftPanels.includes(id) || rightPanels.includes(id)) continue;
    const side = PANEL_REGISTRY.find((panel) => panel.id === id)?.defaultSide ?? 'right';
    (side === 'left' ? leftPanels : rightPanels).push(id);
  }
  return { leftPanels, rightPanels };
}

/** Reset only the H frame geometry/visibility; side widths and panel placement are kept. */
export function resetPageFrame(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
): Partial<WorkspaceLayout> {
  const placement = rehomeLeafModules(layout);
  const base = { ...layout, ...placement };
  return {
    ...restoreAllPageRegions(base, mode),
    ...placement,
    regionTrees: undefined,
    middleSplit: DEFAULT_BARS.middle,
    sideSplit: DEFAULT_SIDE_SPLIT,
  };
}
