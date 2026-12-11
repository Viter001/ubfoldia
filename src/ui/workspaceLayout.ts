import {
  MAX_FIXED_PX,
  activateLeafModule,
  addLeafModule,
  collectLeafModules,
  collectPanels,
  findPanel,
  isLabTree,
  leafActive,
  leafModules,
  normalizeSizes,
  setLeafModules,
  withoutModule,
  type LabNode,
  type LabPanel,
  type LabSplitChild,
} from './panel-lab';
import { H_REGION_ORDER, H_REGIONS, type HRegionKey } from './hFrame';
export type WorkspaceMode = 'page' | 'flow' | 'studio';
export type PanelSide = 'left' | 'right' | 'bottom';
export type PanelPlacement = PanelSide | 'hidden';

export type WorkspaceLayout = {
  regionTrees?: Partial<Record<HRegionKey, LabNode>>;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftPanels: string[];
  rightPanels: string[];
  leftTab: string;
  rightTab: string;
  /** Page editor center-bottom tab group; flow layouts never store it. */
  bottomPanels?: string[];
  bottomTab?: string;
  /** H page frame: hide the canvas (center top) without discarding its split ratio. */
  topCollapsed?: boolean;
  /** H page frame: hide the timeline (center bottom) without discarding its split ratio. */
  bottomCollapsed?: boolean;
  /** H page frame: percent of the center column given to the canvas. */
  middleSplit?: number;
  /** H page frame: percent of the width given to the left region when both center regions are hidden. */
  sideSplit?: number;
};

export type PanelDefinition = {
  id: string;
  title: string;
  modes: WorkspaceMode[];
  defaultSide: PanelSide;
  /** Region the module is anchored to; it can never be moved out of that region. */
  pinnedRegion?: HRegionKey;
};

export const PANEL_REGISTRY: PanelDefinition[] = [
  { id: 'layers', title: '图层', modes: ['page'], defaultSide: 'left' },
  { id: 'assets', title: '素材', modes: ['page'], defaultSide: 'left' },
  { id: 'tools', title: '工具', modes: ['page'], defaultSide: 'bottom' },
  {
    id: 'timeline',
    title: '时间线',
    modes: ['page'],
    defaultSide: 'bottom',
    pinnedRegion: 'bottom',
  },
  { id: 'effects', title: '效果控件', modes: ['page'], defaultSide: 'bottom' },
  { id: 'mixer', title: '音轨混合器', modes: ['page'], defaultSide: 'bottom' },
  { id: 'page', title: '页面与转场', modes: ['page', 'flow'], defaultSide: 'right' },
  { id: 'agent', title: 'Agent', modes: ['flow'], defaultSide: 'right' },
];

const MODE_PANELS: Record<WorkspaceMode, ReadonlySet<string>> = {
  page: new Set(
    PANEL_REGISTRY.filter((panel) => panel.modes.includes('page')).map((panel) => panel.id),
  ),
  flow: new Set(
    PANEL_REGISTRY.filter((panel) => panel.modes.includes('flow')).map((panel) => panel.id),
  ),
  // 「素材处理」是固定三栏工作区（工具条/处理稿/属性），不参与标签面板注册表。
  studio: new Set<string>(),
};

export function isWorkspaceMode(value: unknown): value is WorkspaceMode {
  return value === 'page' || value === 'flow' || value === 'studio';
}

const PAGE_LEFT = ['layers', 'assets'];
const PAGE_RIGHT = ['page'];
const PAGE_BOTTOM = ['timeline', 'effects', 'mixer'];
const FLOW_LEFT: string[] = [];
const FLOW_RIGHT = ['page', 'agent'];

/** Old page layouts saved the placeholder panels under these ids (and the retired tabs). */
const PANEL_ALIASES: Record<string, string> = {
  animation: 'effects',
  layer: 'layers',
  transition: 'page',
};

const aliasPanelId = (id: string): string => PANEL_ALIASES[id] ?? id;

/** Modules anchored to the center-bottom region; the page frame refuses to move them out. */
export const PINNED_BOTTOM_IDS: ReadonlySet<string> = new Set(
  PANEL_REGISTRY.filter((panel) => panel.pinnedRegion === 'bottom').map((panel) => panel.id),
);

const isPinnedBottom = (id: string): boolean => PINNED_BOTTOM_IDS.has(id);

/** Stable ids of the reusable default center-bottom split tree. */
export const PAGE_TOOLS_LEAF_ID = 'leaf-bottom-tools';
const PAGE_TOOLS_SPLIT_ID = 'split-bottom-tools';
const PAGE_TOOLS_CHILD_ID = 'child-bottom-tools';
const PAGE_CONTENT_CHILD_ID = 'child-bottom-content';

function treeIds(node: LabNode, ids = new Set<string>()): Set<string> {
  ids.add(node.id);
  if (node.type === 'split') {
    for (const child of node.children) {
      ids.add(child.id);
      treeIds(child.node, ids);
    }
  }
  return ids;
}

/** Keep the reserved ids stable unless an existing tree already uses one of them. */
function reservedSuffix(taken: Set<string>): string {
  const bases = [
    PAGE_TOOLS_SPLIT_ID,
    PAGE_TOOLS_CHILD_ID,
    PAGE_TOOLS_LEAF_ID,
    PAGE_CONTENT_CHILD_ID,
  ];
  let suffix = '';
  for (let index = 2; bases.some((base) => taken.has(base + suffix)); index += 1) {
    suffix = '-' + index;
  }
  return suffix;
}

/**
 * The page center-bottom split: a fixed 44px compact tools strip on the left, and the content
 * host (or an existing tree kept as one atomic child) on the right. Defaults, the built-in
 * edit preset, the v2 migration and `resetPageFrame` all build this same stable shape.
 */
function toolsStripTree(content?: LabNode): LabNode {
  const suffix = content ? reservedSuffix(treeIds(content)) : '';
  return {
    type: 'split',
    id: PAGE_TOOLS_SPLIT_ID + suffix,
    axis: 'x',
    children: [
      {
        id: PAGE_TOOLS_CHILD_ID + suffix,
        size: 44,
        fixedPx: 44,
        node: {
          type: 'panel',
          id: PAGE_TOOLS_LEAF_ID + suffix,
          title: '工具',
          tone: 2,
          panel: 'tools',
          chrome: 'compact',
        },
      },
      {
        id: PAGE_CONTENT_CHILD_ID + suffix,
        size: 56,
        node: content ?? {
          type: 'panel',
          id: 'content-bottom',
          title: H_REGIONS.bottom.title,
          tone: H_REGIONS.bottom.tone,
        },
      },
    ],
  };
}

export function pageBottomTree(): LabNode {
  return toolsStripTree();
}

export const defaults = (mode: WorkspaceMode): WorkspaceLayout => {
  const flow = mode === 'flow';
  const studio = mode === 'studio';
  const layout: WorkspaceLayout = {
    // 素材处理的左右栏宽与 studio.css 的缺省值一致；它不承载标签面板。
    leftWidth: studio ? 210 : 240,
    rightWidth: studio ? 265 : 320,
    leftCollapsed: false,
    rightCollapsed: false,
    leftPanels: studio ? [] : [...(flow ? FLOW_LEFT : PAGE_LEFT)],
    rightPanels: studio ? [] : [...(flow ? FLOW_RIGHT : PAGE_RIGHT)],
    leftTab: flow || studio ? '' : 'layers',
    rightTab: studio ? '' : 'page',
  };
  if (mode === 'page') {
    layout.bottomPanels = [...PAGE_BOTTOM];
    layout.bottomTab = 'timeline';
    layout.regionTrees = { bottom: pageBottomTree() };
  }
  return layout;
};

const bounded = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(min, Math.min(max, value)))
    : fallback;

export const DEFAULT_MIDDLE_SPLIT = 46;
export const DEFAULT_SIDE_SPLIT = 50;

/** Optional H-frame ratios survive storage/presets; an absent value means the default. */
const splitRatio = (value: unknown, min: number, max: number): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(min, Math.min(max, value)))
    : undefined;

/** Modules hosted by region-tree leaves; each module can only live in one leaf. */
export function treeModules(trees?: Partial<Record<HRegionKey, LabNode>>): Set<string> {
  const modules = new Set<string>();
  if (!trees) return modules;
  for (const region of H_REGION_ORDER) {
    const tree = trees[region];
    if (!tree) continue;
    for (const id of collectLeafModules(tree)) modules.add(id);
  }
  return modules;
}

export function regionHostsModule(layout: WorkspaceLayout, region: HRegionKey): boolean {
  const tree = layout.regionTrees?.[region];
  return !!tree && collectLeafModules(tree).length > 0;
}

/** Whether any tab group or split leaf currently hosts the module. */
export function layoutHostsModule(layout: WorkspaceLayout, id: string): boolean {
  return (
    layout.leftPanels.includes(id) ||
    layout.rightPanels.includes(id) ||
    (layout.bottomPanels ?? []).includes(id) ||
    treeModules(layout.regionTrees).has(id)
  );
}

/**
 * Empty compact leaves only come from the reserved default tools strip; an ordinary blank
 * leaf is user-created and must stay. Dropping the emptied strip hands its pixels back to
 * the content host instead of leaving a dead narrow column behind.
 */
function dropEmptyCompactLeaves(node: LabNode, promoteForeignToolsLeaf = false): LabNode | null {
  if (node.type === 'panel') {
    const modules = leafModules(node);
    if (node.chrome === 'compact' && modules.length === 0) return null;
    // The reserved default tools strip only stays compact/fixed while tools is
    // still inside it; once tools moves away and leaves another panel behind,
    // promote that leaf back to a normal pane so its tab title and menus show.
    if (
      promoteForeignToolsLeaf &&
      node.chrome === 'compact' &&
      (node.id === PAGE_TOOLS_LEAF_ID || node.id.startsWith(PAGE_TOOLS_LEAF_ID + '-')) &&
      !modules.includes('tools')
    ) {
      const { chrome: _chrome, ...plain } = node;
      return plain;
    }
    return node;
  }
  const children: LabSplitChild[] = [];
  let changed = false;
  for (const child of node.children) {
    const wasCompact = child.node.type === 'panel' && child.node.chrome === 'compact';
    const next = dropEmptyCompactLeaves(child.node, promoteForeignToolsLeaf);
    if (next !== child.node) changed = true;
    if (!next) continue;
    const promoted = wasCompact && next.type === 'panel' && next.chrome !== 'compact';
    if (promoted && child.fixedPx !== undefined) {
      const { fixedPx: _fixedPx, ...rest } = child;
      children.push({ ...rest, node: next });
      changed = true;
    } else {
      children.push(next === child.node ? child : { ...child, node: next });
    }
  }
  if (!changed) return node;
  if (!children.length) return null;
  if (children.length === 1) return children[0].node;
  return { ...node, children: normalizeSizes(children) };
}

/** Apply the compact-strip cleanup to every region; non-split leftovers are not stored. */
function releaseEmptyStrips(
  trees: Partial<Record<HRegionKey, LabNode>> | undefined,
): Partial<Record<HRegionKey, LabNode>> | undefined {
  if (!trees) return trees;
  let changed = false;
  const next: Partial<Record<HRegionKey, LabNode>> = {};
  for (const region of H_REGION_ORDER) {
    const tree = trees[region];
    if (!tree) continue;
    const cleaned = dropEmptyCompactLeaves(tree, true);
    if (cleaned !== tree) changed = true;
    if (cleaned?.type === 'split') next[region] = cleaned;
  }
  return changed ? next : trees;
}

export function panelTitleFor(id: string): string {
  return PANEL_REGISTRY.find((panel) => panel.id === id)?.title ?? id;
}

/**
 * A hand-edited tree can carry invalid values of the new split metadata. Dropping just the bad
 * field degrades to the plain proportional leaf instead of rejecting the whole saved tree and
 * losing its modules.
 */
function cleanLabMeta(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.type === 'panel') {
    if (record.chrome === undefined || record.chrome === 'compact') return record;
    const { chrome: _chrome, ...rest } = record;
    return rest;
  }
  if (record.type !== 'split' || !Array.isArray(record.children)) return record;
  return {
    ...record,
    children: record.children.map((child) => {
      if (!child || typeof child !== 'object') return child;
      const entry = child as Record<string, unknown>;
      const { fixedPx, node, ...rest } = entry;
      const legal =
        typeof fixedPx === 'number' &&
        Number.isFinite(fixedPx) &&
        fixedPx > 0 &&
        fixedPx <= MAX_FIXED_PX;
      return { ...rest, ...(legal ? { fixedPx } : {}), node: cleanLabMeta(node) };
    }),
  };
}

/**
 * Drop unknown or repeated leaf modules so old or hand-edited layouts stay unique.
 * The content leaf hosts the canvas/timeline/tab group and never a migrated module.
 */
function sanitizeTree(
  node: LabNode,
  allowed: ReadonlySet<string>,
  seen: Set<string>,
  contentId: string,
  blocked: ReadonlySet<string>,
): LabNode {
  if (node.type === 'panel') {
    const modules = leafModules(node);
    if (!modules.length) return node;
    const kept: string[] = [];
    for (const id of modules) {
      if (node.id === contentId || !allowed.has(id) || seen.has(id) || blocked.has(id)) continue;
      seen.add(id);
      kept.push(id);
    }
    const active = leafActive(node);
    const tabsMatch =
      node.tabs === undefined
        ? kept.length <= 1
        : node.tabs.length === Math.max(0, kept.length - 1) &&
          node.tabs.every((id, index) => id === kept[index + 1]);
    const unchanged =
      kept.length === modules.length &&
      kept.every((id, index) => id === modules[index]) &&
      (!node.active || kept.includes(node.active)) &&
      tabsMatch;
    if (unchanged) return node;
    return setLeafModules(node, kept, active && kept.includes(active) ? active : undefined);
  }
  let changed = false;
  const children = node.children.map((child) => {
    const next = sanitizeTree(child.node, allowed, seen, contentId, blocked);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...node, children } : node;
}

/** Clear one module from every region tree while keeping the leaves in place. */
export function clearTreeModule(
  trees: Partial<Record<HRegionKey, LabNode>> | undefined,
  id: string,
): Partial<Record<HRegionKey, LabNode>> | undefined {
  if (!trees) return trees;
  let changed = false;
  const next: Partial<Record<HRegionKey, LabNode>> = {};
  for (const region of H_REGION_ORDER) {
    const tree = trees[region];
    if (!tree) continue;
    const cleared = withoutModule(tree, id);
    if (cleared !== tree) changed = true;
    next[region] = cleared;
  }
  return changed ? next : trees;
}

function aliasPanelList(source: unknown[]): string[] {
  const panels: string[] = [];
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const id = aliasPanelId(item);
    if (!panels.includes(id)) panels.push(id);
  }
  return panels;
}

function aliasLeaf(leaf: LabPanel): LabPanel {
  const modules = aliasPanelList([leaf.panel ?? '', ...(leaf.tabs ?? [])]).filter(Boolean);
  const active = leaf.active ? aliasPanelId(leaf.active) : undefined;
  const original = leafModules(leaf);
  const unchanged =
    modules.length === original.length &&
    modules.every((id, index) => id === original[index]) &&
    active === leaf.active;
  if (unchanged) return leaf;
  return setLeafModules(leaf, modules, active && modules.includes(active) ? active : undefined);
}

/** Rename legacy module ids throughout a saved split tree before sanitizing it. */
function aliasTree(node: LabNode): LabNode {
  if (node.type === 'panel') return aliasLeaf(node);
  let changed = false;
  const children = node.children.map((child) => {
    const next = aliasTree(child.node);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...node, children } : node;
}

function validTab(raw: unknown, panels: string[]): string {
  const id = typeof raw === 'string' ? aliasPanelId(raw) : '';
  return id && panels.includes(id) ? id : (panels[0] ?? '');
}

export function normalizeLayout(raw: unknown, mode: WorkspaceMode): WorkspaceLayout {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const d = defaults(safeMode);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const value = raw as Record<string, unknown>;
  const page = safeMode === 'page';
  const allowed = MODE_PANELS[safeMode];
  // Leaf modules claim their id before the tab groups, so a stale group entry can never
  // make the same module appear twice after a reload or an old saved layout.
  const hosted = new Set<string>();
  const regionTrees: Partial<Record<HRegionKey, LabNode>> = {};
  if (page && value.regionTrees && typeof value.regionTrees === 'object') {
    const trees = value.regionTrees as Record<string, unknown>;
    for (const region of H_REGION_ORDER) {
      const tree = cleanLabMeta(trees[region]);
      if (!isLabTree(tree) || tree.type !== 'split') continue;
      const clean = dropEmptyCompactLeaves(
        sanitizeTree(aliasTree(tree), allowed, hosted, 'content-' + region, PINNED_BOTTOM_IDS),
      );
      if (clean?.type === 'split') regionTrees[region] = clean;
    }
  }
  const rawLeft = Array.isArray(value.leftPanels) ? value.leftPanels : null;
  const rawRight = Array.isArray(value.rightPanels) ? value.rightPanels : null;
  const leftSource = rawLeft ? aliasPanelList(rawLeft) : [...d.leftPanels];
  const rightSource = rawRight ? aliasPanelList(rawRight) : [...d.rightPanels];

  // The center-bottom tab group only exists in the page editor. Legacy v2 layouts saved
  // the placeholder effect module as "animation" in the right group and had no
  // bottomPanels field at all, so a missing field seeds the new [timeline, effects] group.
  let bottomPanels: string[] = [];
  if (page) {
    const rawBottom = Array.isArray(value.bottomPanels) ? value.bottomPanels : null;
    if (rawBottom) {
      bottomPanels = aliasPanelList(rawBottom).filter((id) => allowed.has(id) && !hosted.has(id));
    } else {
      // A v1 layout (or a partial preset) never carried panel arrays and gets the new
      // default; a saved v2 layout only migrates the tab the user actually kept. The tools
      // strip and the mixer are docked by the one-time store migration, never by a reload.
      const defaultShape = !rawLeft && !rawRight;
      bottomPanels = defaultShape ? [...(d.bottomPanels ?? [])] : ['timeline'];
      const claimedByLeafOrLeft = hosted.has('effects') || leftSource.includes('effects');
      if (claimedByLeafOrLeft) bottomPanels = bottomPanels.filter((id) => id !== 'effects');
      else if (rightSource.includes('effects') && !bottomPanels.includes('effects'))
        bottomPanels.push('effects');
      bottomPanels = bottomPanels.filter((id) => !hosted.has(id));
    }
    if (!bottomPanels.includes('timeline')) bottomPanels.unshift('timeline');
  }

  const claimed = new Set<string>([...hosted, ...bottomPanels]);
  const takePanels = (source: string[], target: string[]) => {
    for (const id of source) {
      if (!allowed.has(id) || claimed.has(id)) continue;
      claimed.add(id);
      target.push(id);
    }
  };
  const leftPanels: string[] = [];
  const rightPanels: string[] = [];
  takePanels(leftSource, leftPanels);
  takePanels(rightSource, rightPanels);
  const leftTab = validTab(value.leftTab, leftPanels);
  const rightTab = validTab(value.rightTab, rightPanels);
  const layout: WorkspaceLayout = {
    leftWidth: bounded(value.leftWidth, d.leftWidth, 180, 480),
    rightWidth: bounded(value.rightWidth, d.rightWidth, 240, 520),
    leftCollapsed: value.leftCollapsed === true,
    rightCollapsed: value.rightCollapsed === true,
    leftPanels,
    rightPanels,
    leftTab,
    rightTab,
  };
  if (page) {
    layout.bottomPanels = bottomPanels;
    layout.bottomTab = validTab(value.bottomTab, bottomPanels);
  }
  // Only store non-default frame state so defaults() stays the plain P1--P3 shape.
  if (value.topCollapsed === true) layout.topCollapsed = true;
  if (value.bottomCollapsed === true) layout.bottomCollapsed = true;
  const middleSplit = splitRatio(value.middleSplit, 10, 90);
  if (middleSplit !== undefined) layout.middleSplit = middleSplit;
  const sideSplit = splitRatio(value.sideSplit, 12, 88);
  if (sideSplit !== undefined) layout.sideSplit = sideSplit;
  if (Object.keys(regionTrees).length) layout.regionTrees = regionTrees;
  return layout;
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

export function layoutsEqual(a: WorkspaceLayout, b: WorkspaceLayout): boolean {
  return (
    JSON.stringify(a.regionTrees) === JSON.stringify(b.regionTrees) &&
    a.leftWidth === b.leftWidth &&
    a.rightWidth === b.rightWidth &&
    a.leftCollapsed === b.leftCollapsed &&
    a.rightCollapsed === b.rightCollapsed &&
    a.leftTab === b.leftTab &&
    a.rightTab === b.rightTab &&
    sameList(a.leftPanels, b.leftPanels) &&
    sameList(a.rightPanels, b.rightPanels) &&
    sameList(a.bottomPanels ?? [], b.bottomPanels ?? []) &&
    (a.bottomTab ?? '') === (b.bottomTab ?? '') &&
    !!a.topCollapsed === !!b.topCollapsed &&
    !!a.bottomCollapsed === !!b.bottomCollapsed &&
    (a.middleSplit ?? DEFAULT_MIDDLE_SPLIT) === (b.middleSplit ?? DEFAULT_MIDDLE_SPLIT) &&
    (a.sideSplit ?? DEFAULT_SIDE_SPLIT) === (b.sideSplit ?? DEFAULT_SIDE_SPLIT)
  );
}

function inferMode(layout: Partial<WorkspaceLayout>): WorkspaceMode {
  // Split region trees only exist in the page editor, even when every panel moved into a leaf.
  if (layout.regionTrees && Object.keys(layout.regionTrees).length) return 'page';
  const ids = [
    ...(layout.leftPanels ?? []),
    ...(layout.rightPanels ?? []),
    ...(layout.bottomPanels ?? []),
  ];
  if (ids.includes('agent')) return 'flow';
  if (ids.some((id) => MODE_PANELS.page.has(id) && !MODE_PANELS.flow.has(id))) return 'page';
  if (layout.rightTab === 'agent') return 'flow';
  return 'page';
}

export type LayoutAction =
  | { type: 'patch'; patch: Partial<WorkspaceLayout>; mode?: WorkspaceMode }
  | { type: 'reset'; mode: WorkspaceMode }
  | { type: 'place'; mode: WorkspaceMode; id: string; side: PanelPlacement }
  | { type: 'activate'; mode: WorkspaceMode; id: string };

export function layoutReducer(state: WorkspaceLayout, action: LayoutAction): WorkspaceLayout {
  if (action.type === 'reset') return defaults(action.mode);
  if (action.type === 'place') return placePanel(state, action.mode, action.id, action.side);
  if (action.type === 'activate') return activatePanel(state, action.mode, action.id);
  const mode =
    action.mode && isWorkspaceMode(action.mode)
      ? action.mode
      : inferMode({ ...state, ...action.patch });
  return normalizeLayout({ ...state, ...action.patch }, mode);
}

export function placePanel(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  id: string,
  side: PanelPlacement,
): WorkspaceLayout {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const base = normalizeLayout(layout, safeMode);
  if (!MODE_PANELS[safeMode].has(id)) return base;
  if (side !== 'left' && side !== 'right' && side !== 'bottom' && side !== 'hidden') return base;
  if (side === 'bottom' && safeMode !== 'page') return base;
  // The timeline is anchored to the center-bottom group: it cannot be closed or moved away.
  if (isPinnedBottom(id)) return side === 'bottom' ? activatePanel(base, safeMode, id) : base;

  const inLeft = base.leftPanels.includes(id);
  const inRight = base.rightPanels.includes(id);
  const inBottom = (base.bottomPanels ?? []).includes(id);

  if (side === 'hidden') {
    const inTree = treeModules(base.regionTrees).has(id);
    if (!inLeft && !inRight && !inBottom && !inTree) return base;
    // A module that lives in a split leaf is really removed from the tree, and the reserved
    // tools strip gives its pixels back once it lost its last module.
    const regionTrees = inTree
      ? releaseEmptyStrips(clearTreeModule(base.regionTrees, id))
      : base.regionTrees;
    return normalizeLayout(
      {
        ...base,
        regionTrees,
        leftPanels: base.leftPanels.filter((panel) => panel !== id),
        rightPanels: base.rightPanels.filter((panel) => panel !== id),
        ...(base.bottomPanels
          ? { bottomPanels: base.bottomPanels.filter((panel) => panel !== id) }
          : {}),
      },
      safeMode,
    );
  }

  const regionTrees = releaseEmptyStrips(clearTreeModule(base.regionTrees, id));
  const leftPanels = base.leftPanels.filter((panel) => panel !== id);
  const rightPanels = base.rightPanels.filter((panel) => panel !== id);
  const bottomPanels = (base.bottomPanels ?? []).filter((panel) => panel !== id);
  if (side === 'left') leftPanels.push(id);
  else if (side === 'right') rightPanels.push(id);
  else bottomPanels.push(id);
  return normalizeLayout(
    {
      ...base,
      ...(regionTrees ? { regionTrees } : {}),
      leftPanels,
      rightPanels,
      ...(base.bottomPanels ? { bottomPanels } : {}),
      ...(side === 'left' ? { leftTab: id } : {}),
      ...(side === 'right' ? { rightTab: id } : {}),
      ...(side === 'bottom' ? { bottomTab: id, bottomCollapsed: false } : {}),
      leftCollapsed: side === 'left' ? false : base.leftCollapsed,
      rightCollapsed: side === 'right' ? false : base.rightCollapsed,
    },
    safeMode,
  );
}

/**
 * Re-open one page module in its default dock from the top 「面板」 menu: the mixer returns
 * to the center-bottom tab group and the tools module rebuilds the 44px compact strip to the
 * left of the existing bottom tree. Every other module keeps its current placement.
 */
export function revealPageModule(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const base = normalizeLayout(layout, 'page');
  if (layoutHostsModule(base, id)) return activatePanel(base, 'page', id);
  if (id === 'mixer') {
    const bottomPanels = [...(base.bottomPanels ?? [])];
    if (!bottomPanels.includes('mixer')) bottomPanels.push('mixer');
    return normalizeLayout(
      { ...base, bottomPanels, bottomTab: 'mixer', bottomCollapsed: false },
      'page',
    );
  }
  if (id !== 'tools') return base;
  const regionTrees = {
    ...base.regionTrees,
    bottom: toolsStripTree(base.regionTrees?.bottom),
  };
  return normalizeLayout({ ...base, regionTrees, bottomCollapsed: false }, 'page');
}

export function activatePanel(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  id: string,
): WorkspaceLayout {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const base = normalizeLayout(layout, safeMode);
  if (base.leftPanels.includes(id)) return base.leftTab === id ? base : { ...base, leftTab: id };
  if (base.rightPanels.includes(id)) return base.rightTab === id ? base : { ...base, rightTab: id };
  if ((base.bottomPanels ?? []).includes(id)) {
    return base.bottomTab === id && !base.bottomCollapsed
      ? base
      : { ...base, bottomTab: id, bottomCollapsed: false };
  }
  // Modules docked inside H-frame split leaves live in regionTrees; activate
  // the owning leaf tab and uncollapse its region without relocating it.
  if (base.regionTrees) {
    for (const region of H_REGION_ORDER) {
      const tree = base.regionTrees[region];
      if (!tree) continue;
      const leaf = collectPanels(tree).find((panel) => leafModules(panel).includes(id));
      if (!leaf) continue;
      const nextTree = activateLeafModule(tree, leaf.id, id);
      const next: WorkspaceLayout = {
        ...base,
        regionTrees: { ...base.regionTrees, [region]: nextTree },
      };
      if (region === 'left') next.leftCollapsed = false;
      else if (region === 'right') next.rightCollapsed = false;
      else if (region === 'top') next.topCollapsed = false;
      else if (region === 'bottom') next.bottomCollapsed = false;
      return next;
    }
  }
  return base;
}

/**
 * Move a module tab to a side group or the center-bottom group. A module that lived in a
 * split leaf leaves that leaf blank so the same module never appears in two places.
 */
export function movePanelToSide(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  id: string,
  side: PanelSide,
): WorkspaceLayout {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const base = normalizeLayout(layout, safeMode);
  if (
    !MODE_PANELS[safeMode].has(id) ||
    (side !== 'left' && side !== 'right' && side !== 'bottom')
  ) {
    return base;
  }
  if (side === 'bottom' && safeMode !== 'page') return base;
  if (isPinnedBottom(id) && side !== 'bottom') return base;
  const current =
    side === 'left'
      ? base.leftPanels
      : side === 'right'
        ? base.rightPanels
        : (base.bottomPanels ?? []);
  if (current.includes(id)) return activatePanel(base, safeMode, id);
  const regionTrees = clearTreeModule(base.regionTrees, id);
  return placePanel(regionTrees ? { ...base, regionTrees } : base, safeMode, id, side);
}

/**
 * Drop one module into a split leaf. A blank leaf receives its first tab; an occupied leaf
 * receives another tab and shows it. The module leaves both tab groups and any other leaf,
 * so the target leaf becomes its only host and a reload restores the same owner.
 */
export function movePanelToLeaf(
  layout: WorkspaceLayout,
  mode: WorkspaceMode,
  region: HRegionKey,
  leafId: string,
  id: string,
): WorkspaceLayout {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const base = normalizeLayout(layout, safeMode);
  if (safeMode !== 'page' || !MODE_PANELS[safeMode].has(id)) return base;
  // The timeline is anchored to the center-bottom group, never to an arbitrary leaf.
  if (isPinnedBottom(id)) return base;
  const tree = base.regionTrees?.[region];
  if (!tree) return base;
  const target = findPanel(tree, leafId);
  if (!target || target.id === 'content-' + region) return base;
  if (leafModules(target).includes(id)) {
    const activated = activateLeafModule(tree, leafId, id);
    if (activated === tree) return base;
    return normalizeLayout(
      { ...base, regionTrees: { ...base.regionTrees, [region]: activated } },
      safeMode,
    );
  }
  const regionTrees: Partial<Record<HRegionKey, LabNode>> = {};
  for (const key of H_REGION_ORDER) {
    const current = base.regionTrees?.[key];
    if (!current) continue;
    const cleared = dropEmptyCompactLeaves(withoutModule(current, id), true);
    if (cleared?.type === 'split') regionTrees[key] = cleared;
  }
  const nextTree = regionTrees[region];
  if (!nextTree) return base;
  regionTrees[region] = addLeafModule(nextTree, leafId, id, panelTitleFor(id));
  return normalizeLayout(
    {
      ...base,
      regionTrees,
      leftPanels: base.leftPanels.filter((panel) => panel !== id),
      rightPanels: base.rightPanels.filter((panel) => panel !== id),
      ...(base.bottomPanels
        ? { bottomPanels: base.bottomPanels.filter((panel) => panel !== id) }
        : {}),
    },
    safeMode,
  );
}

export type Preset = {
  id: string;
  name: string;
  mode: WorkspaceMode;
  layout: WorkspaceLayout;
  builtin: boolean;
};

export type WorkspaceStore = {
  version: 3;
  page: WorkspaceLayout;
  flow: WorkspaceLayout;
  /** 「素材处理」独立布局；旧配置缺失时回退到 defaults('studio')。 */
  studio: WorkspaceLayout;
  presets: Preset[];
  /** 内置预设只覆盖 page/flow；studio 没有默认预设。 */
  activePreset: Partial<Record<WorkspaceMode, string>>;
  lastMode: WorkspaceMode;
};

export type Layouts = WorkspaceStore;

export const MAX_USER_PRESETS = 20;
/** Current layout store; only this key is written. */
export const STORAGE_KEY = 'ubfoldia.workspace-layout.v3';
/** The v2 store is migrated once and then left untouched. */
export const V2_STORAGE_KEY = 'ubfoldia.workspace-layout.v2';
export const LEGACY_STORAGE_KEY = 'ubfoldia.workspace-layout.v1';

const reviewLayout = (): WorkspaceLayout => ({
  ...defaults('page'),
  leftCollapsed: true,
  rightCollapsed: true,
  // Review keeps only the canvas: the H sides and the center-bottom tab group are collapsed.
  bottomCollapsed: true,
});

const BUILTIN_DEFINITIONS: Array<{
  id: string;
  name: string;
  mode: WorkspaceMode;
  layout: () => WorkspaceLayout;
}> = [
  { id: 'edit', name: '编辑', mode: 'page', layout: () => defaults('page') },
  { id: 'flow', name: '流程', mode: 'flow', layout: () => defaults('flow') },
  { id: 'review', name: '审查', mode: 'page', layout: reviewLayout },
];

const BUILTIN_BY_ID = new Map(BUILTIN_DEFINITIONS.map((definition) => [definition.id, definition]));

export function builtinPresets(): Preset[] {
  return BUILTIN_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    mode: definition.mode,
    layout: definition.layout(),
    builtin: true,
  }));
}

export function factoryLayouts(): WorkspaceStore {
  return {
    version: 3,
    page: defaults('page'),
    flow: defaults('flow'),
    studio: defaults('studio'),
    presets: builtinPresets(),
    activePreset: { page: 'edit', flow: 'flow' },
    lastMode: 'flow',
  };
}

function normalizeStoredPreset(raw: unknown): Preset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || value.id.trim() === '' || value.id.length > 80) return null;
  const builtin = BUILTIN_BY_ID.get(value.id);
  if (builtin) {
    return {
      id: builtin.id,
      name: builtin.name,
      mode: builtin.mode,
      layout: normalizeLayout(value.layout, builtin.mode),
      builtin: true,
    };
  }
  if (!isWorkspaceMode(value.mode)) return null;
  if (typeof value.name !== 'string') return null;
  const name = value.name.trim();
  if (name.length < 1 || name.length > 40) return null;
  return {
    id: value.id,
    name,
    mode: value.mode,
    layout: normalizeLayout(value.layout, value.mode),
    builtin: false,
  };
}

function normalizePresets(raw: unknown): Preset[] {
  const stored = Array.isArray(raw) ? raw : [];
  const storedBuiltins = new Map<string, Preset>();
  const seenIds = new Set<string>(BUILTIN_DEFINITIONS.map((item) => item.id));
  const seenNames = new Set<string>(BUILTIN_DEFINITIONS.map((item) => item.name));
  for (const item of stored) {
    const preset = normalizeStoredPreset(item);
    if (!preset || !preset.builtin || storedBuiltins.has(preset.id)) continue;
    storedBuiltins.set(preset.id, preset);
    seenIds.add(preset.id);
    seenNames.add(preset.name);
  }
  const builtins = BUILTIN_DEFINITIONS.map((definition) => {
    const found = storedBuiltins.get(definition.id);
    return found
      ? {
          ...found,
          name: definition.name,
          mode: definition.mode,
          layout: normalizeLayout(found.layout, definition.mode),
        }
      : {
          id: definition.id,
          name: definition.name,
          mode: definition.mode,
          layout: definition.layout(),
          builtin: true,
        };
  });
  const custom: Preset[] = [];
  for (const item of stored) {
    const preset = normalizeStoredPreset(item);
    if (!preset || preset.builtin) continue;
    if (seenIds.has(preset.id) || seenNames.has(preset.name)) continue;
    if (custom.length >= MAX_USER_PRESETS) break;
    seenIds.add(preset.id);
    seenNames.add(preset.name);
    custom.push(preset);
  }
  return [...builtins, ...custom];
}

function normalizeActivePreset(
  raw: unknown,
  presets: Preset[],
): Partial<Record<WorkspaceMode, string>> {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pick = (mode: WorkspaceMode): string => {
    const id = value[mode];
    if (
      typeof id === 'string' &&
      presets.some((preset) => preset.id === id && preset.mode === mode)
    ) {
      return id;
    }
    return presets.find((preset) => preset.builtin && preset.mode === mode)?.id ?? '';
  };
  const studio = pick('studio');
  return { page: pick('page'), flow: pick('flow'), ...(studio ? { studio } : {}) };
}

function normalizeStore(raw: Record<string, unknown>): WorkspaceStore {
  const presets = normalizePresets(raw.presets);
  return {
    version: 3,
    page: normalizeLayout(raw.page, 'page'),
    flow: normalizeLayout(raw.flow, 'flow'),
    studio: normalizeLayout(raw.studio, 'studio'),
    presets,
    activePreset: normalizeActivePreset(raw.activePreset, presets),
    lastMode: isWorkspaceMode(raw.lastMode) ? raw.lastMode : 'flow',
  };
}

/**
 * One-time v1/v2 → v3 migration of one page layout: a layout that never carried the new page
 * modules receives them exactly once. The mixer joins the center-bottom tab group, while the
 * tools module takes the reserved 44px compact strip; an existing bottom tree is wrapped
 * atomically inside that split so every planned position survives. Later reads and every
 * normalizeLayout call never add them back.
 */
function injectPageModules(layout: WorkspaceLayout): WorkspaceLayout {
  const hasTools = layoutHostsModule(layout, 'tools');
  const hasMixer = layoutHostsModule(layout, 'mixer');
  if (hasTools && hasMixer) return layout;
  const bottomPanels = [...(layout.bottomPanels ?? [])];
  if (!hasMixer && !bottomPanels.includes('mixer')) bottomPanels.push('mixer');
  const regionTrees = hasTools
    ? layout.regionTrees
    : { ...layout.regionTrees, bottom: toolsStripTree(layout.regionTrees?.bottom) };
  return normalizeLayout({ ...layout, regionTrees, bottomPanels }, 'page');
}

function migrateV2(raw: Record<string, unknown>): WorkspaceStore {
  const presets = normalizePresets(raw.presets).map((preset) =>
    preset.mode === 'page' ? { ...preset, layout: injectPageModules(preset.layout) } : preset,
  );
  return {
    version: 3,
    page: injectPageModules(normalizeLayout(raw.page, 'page')),
    flow: normalizeLayout(raw.flow, 'flow'),
    studio: normalizeLayout(raw.studio, 'studio'),
    presets,
    activePreset: normalizeActivePreset(raw.activePreset, presets),
    lastMode: isWorkspaceMode(raw.lastMode) ? raw.lastMode : 'flow',
  };
}

function migrateV1(raw: Record<string, unknown>): WorkspaceStore {
  return {
    ...factoryLayouts(),
    page: injectPageModules(normalizeLayout(raw.page, 'page')),
    flow: normalizeLayout(raw.flow, 'flow'),
    studio: defaults('studio'),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readRaw(storage: Pick<Storage, 'getItem'>, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function readLayouts(storage: Pick<Storage, 'getItem'>): WorkspaceStore {
  // v3 first; an older build may also have left a v2 payload under the current key.
  const current = readRaw(storage, STORAGE_KEY);
  if (current !== null) {
    const parsed = parseJson(current);
    if (isRecord(parsed) && parsed.version === 3) return normalizeStore(parsed);
    if (isRecord(parsed) && parsed.version === 2) return migrateV2(parsed);
    return factoryLayouts();
  }
  const previous = readRaw(storage, V2_STORAGE_KEY);
  if (previous !== null) {
    const parsed = parseJson(previous);
    if (isRecord(parsed) && parsed.version === 2) return migrateV2(parsed);
    return factoryLayouts();
  }
  const legacy = readRaw(storage, LEGACY_STORAGE_KEY);
  if (legacy !== null) {
    const parsed = parseJson(legacy);
    if (isRecord(parsed) && parsed.version === 1) return migrateV1(parsed);
  }
  return factoryLayouts();
}

export function writeLayouts(storage: Pick<Storage, 'setItem'>, layouts: Layouts): void {
  try {
    const payload: WorkspaceStore = {
      ...layouts,
      version: 3,
      page: normalizeLayout(layouts.page, 'page'),
      flow: normalizeLayout(layouts.flow, 'flow'),
      studio: normalizeLayout(layouts.studio, 'studio'),
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* Preferences are optional when storage is unavailable or full. */
  }
}

export function patchLayout(
  store: WorkspaceStore,
  mode: WorkspaceMode,
  patch: Partial<WorkspaceLayout>,
): WorkspaceStore {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const layout = normalizeLayout({ ...store[safeMode], ...patch }, safeMode);
  return { ...store, [safeMode]: layout };
}

export function placePanelInStore(
  store: WorkspaceStore,
  mode: WorkspaceMode,
  id: string,
  side: PanelPlacement,
): WorkspaceStore {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  return { ...store, [safeMode]: placePanel(store[safeMode], safeMode, id, side) };
}

export function activatePanelInStore(
  store: WorkspaceStore,
  mode: WorkspaceMode,
  id: string,
): WorkspaceStore {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  return { ...store, [safeMode]: activatePanel(store[safeMode], safeMode, id) };
}

export function resetLayoutInStore(store: WorkspaceStore, mode: WorkspaceMode): WorkspaceStore {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const activeId = store.activePreset?.[safeMode] ?? '';
  const index = store.presets.findIndex(
    (preset) => preset.id === activeId && preset.mode === safeMode,
  );
  if (index < 0) return { ...store, [safeMode]: defaults(safeMode) };
  const preset = store.presets[index];
  const definition = preset.builtin ? BUILTIN_BY_ID.get(preset.id) : undefined;
  const layout = definition ? definition.layout() : normalizeLayout(preset.layout, safeMode);
  const presets = definition
    ? store.presets.map((item, itemIndex) => (itemIndex === index ? { ...item, layout } : item))
    : store.presets;
  return { ...store, [safeMode]: layout, presets };
}

export type ApplyPresetResult = { store: WorkspaceStore; mode: WorkspaceMode };

export function applyPresetToStore(store: WorkspaceStore, id: string): ApplyPresetResult | null {
  if (typeof id !== 'string') return null;
  const preset = store.presets.find((item) => item.id === id);
  if (!preset) return null;
  return {
    mode: preset.mode,
    store: {
      ...store,
      [preset.mode]: normalizeLayout(preset.layout, preset.mode),
      activePreset: { ...store.activePreset, [preset.mode]: preset.id },
    },
  };
}

export function savePresetToStore(store: WorkspaceStore, mode: WorkspaceMode): WorkspaceStore {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const activeId = store.activePreset?.[safeMode] ?? '';
  const index = store.presets.findIndex(
    (preset) => preset.id === activeId && preset.mode === safeMode,
  );
  if (index < 0) return store;
  const layout = normalizeLayout(store[safeMode], safeMode);
  return {
    ...store,
    presets: store.presets.map((preset, presetIndex) =>
      presetIndex === index ? { ...preset, layout } : preset,
    ),
  };
}

export type SavePresetResult = { store: WorkspaceStore; id: string };

function nextPresetId(store: WorkspaceStore): string {
  const stamp = Date.now().toString(36);
  let index = 0;
  let id = '';
  do {
    id = `custom-${stamp}-${index}`;
    index += 1;
  } while (store.presets.some((preset) => preset.id === id));
  return id;
}

export function savePresetAsToStore(
  store: WorkspaceStore,
  mode: WorkspaceMode,
  rawName: string,
): SavePresetResult | null {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length < 1 || name.length > 40) return null;
  if (store.presets.some((preset) => preset.name === name)) return null;
  if (store.presets.filter((preset) => !preset.builtin).length >= MAX_USER_PRESETS) return null;
  const id = nextPresetId(store);
  const preset: Preset = {
    id,
    name,
    mode: safeMode,
    layout: normalizeLayout(store[safeMode], safeMode),
    builtin: false,
  };
  return {
    id,
    store: {
      ...store,
      presets: [...store.presets, preset],
      activePreset: { ...store.activePreset, [safeMode]: id },
    },
  };
}

export function isLayoutModified(store: WorkspaceStore, mode: WorkspaceMode): boolean {
  const safeMode: WorkspaceMode = isWorkspaceMode(mode) ? mode : 'page';
  const activeId = store.activePreset?.[safeMode] ?? '';
  const preset = store.presets.find((item) => item.id === activeId && item.mode === safeMode);
  if (!preset) return false;
  return !layoutsEqual(store[safeMode], normalizeLayout(preset.layout, safeMode));
}

export function rememberModeInStore(store: WorkspaceStore, mode: WorkspaceMode): WorkspaceStore {
  if (!isWorkspaceMode(mode) || store.lastMode === mode) return store;
  return { ...store, lastMode: mode };
}
