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
  pageBottomTree,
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

/**
 * The center-bottom keeps its host while any module besides the detached timeline lives
 * there; only a bare timeline (or nothing at all) collapses with the detached window.
 */
export function bottomKeepsHost(layout: WorkspaceLayout): boolean {
  const remaining = (layout.bottomPanels ?? []).filter((id) => id !== 'timeline');
  return remaining.length > 0 || !!layout.regionTrees?.bottom;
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
  for (const id of layout.bottomPanels ?? []) hosted.add(id);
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

/** Modules docked by the default split tree; an explicit reset restores their own docks. */
const RESERVED_PAGE_IDS: ReadonlySet<string> = new Set(['tools', 'mixer']);

/**
 * Reset the H frame geometry/visibility and rebuild the default center-bottom split tree.
 * Side widths and every ordinary module placement survive; leaf-hosted modules return to
 * their default tab group (anchored modules to their pinned region), and tools/mixer go back
 * to their default docks because this is an explicit reset.
 */
export function resetPageFrame(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
): Partial<WorkspaceLayout> {
  if (mode !== 'page') {
    return {
      ...restoreAllPageRegions(layout, mode),
      regionTrees: undefined,
      middleSplit: DEFAULT_BARS.middle,
      sideSplit: DEFAULT_SIDE_SPLIT,
    };
  }
  const hosted = treeModules(layout.regionTrees);
  const leftPanels = layout.leftPanels.filter((id) => !RESERVED_PAGE_IDS.has(id));
  const rightPanels = layout.rightPanels.filter((id) => !RESERVED_PAGE_IDS.has(id));
  const bottomPanels = (layout.bottomPanels ?? []).filter((id) => !RESERVED_PAGE_IDS.has(id));
  for (const id of hosted) {
    if (RESERVED_PAGE_IDS.has(id)) continue;
    if (leftPanels.includes(id) || rightPanels.includes(id) || bottomPanels.includes(id)) continue;
    const panel = PANEL_REGISTRY.find((item) => item.id === id);
    const side = panel?.pinnedRegion ?? panel?.defaultSide ?? 'right';
    if (side === 'left') leftPanels.push(id);
    else if (side === 'bottom') bottomPanels.push(id);
    else rightPanels.push(id);
  }
  if (!bottomPanels.includes('mixer')) bottomPanels.push('mixer');
  if (!bottomPanels.includes('timeline')) bottomPanels.unshift('timeline');
  const cleared: WorkspaceLayout = {
    ...layout,
    regionTrees: undefined,
    leftPanels,
    rightPanels,
    bottomPanels,
  };
  const restored = restoreAllPageRegions(cleared, mode);
  return {
    ...restored,
    leftPanels: restored.leftPanels ?? leftPanels,
    rightPanels: restored.rightPanels ?? rightPanels,
    bottomPanels: restored.bottomPanels ?? bottomPanels,
    regionTrees: { bottom: pageBottomTree() },
    middleSplit: DEFAULT_BARS.middle,
    sideSplit: DEFAULT_SIDE_SPLIT,
  };
}
