export type LabAxis = 'x' | 'y';
export type LabSplitDirection = 'left' | 'right' | 'up' | 'down';

export type LabPanel = {
  type: 'panel';
  id: string;
  title: string;
  tone: number;
  /** First module hosted by this leaf; blank leaves leave it undefined. */
  panel?: string;
  /** Further modules hosted as tabs beside `panel`, in tab order. */
  tabs?: string[];
  /** Module the leaf shows when it is not the first tab; defaults to the first module. */
  active?: string;
};

export type LabSplitChild = {
  id: string;
  size: number;
  node: LabNode;
};

export type LabSplit = {
  type: 'split';
  id: string;
  axis: LabAxis;
  children: LabSplitChild[];
};

export type LabNode = LabPanel | LabSplit;

export type LabGrid = {
  rows: [number, number];
  columns: [number, number];
};

const MIN_SPLIT = 8;

let sequence = 0;
export function nextLabId(prefix = 'node') {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

export function makePanel(id: string, title: string, tone: number): LabPanel {
  return { type: 'panel', id, title, tone };
}

/** Modules hosted by one leaf, in tab order; older leaves only carry `panel`. */
export function leafModules(leaf: LabPanel): string[] {
  const modules: string[] = [];
  for (const id of [leaf.panel, ...(leaf.tabs ?? [])]) {
    if (id && !modules.includes(id)) modules.push(id);
  }
  return modules;
}

/** Module the leaf shows; an unknown or absent `active` falls back to the first tab. */
export function leafActive(leaf: LabPanel): string | undefined {
  const modules = leafModules(leaf);
  return leaf.active && modules.includes(leaf.active) ? leaf.active : modules[0];
}

/**
 * Rebuild one leaf around an ordered module list. A single module keeps the older
 * `panel` shape so saved layouts stay readable, extra modules become `tabs`, and
 * `active` only stores a non-default choice.
 */
export function setLeafModules(
  leaf: LabPanel,
  modules: string[],
  active?: string,
  title?: string,
): LabPanel {
  const { panel: _panel, tabs: _tabs, active: _active, ...rest } = leaf;
  const next: LabPanel = { ...rest };
  if (title !== undefined) next.title = title;
  const [first, ...others] = modules;
  if (!first) return next;
  next.panel = first;
  if (others.length) next.tabs = others;
  if (active && active !== first) next.active = active;
  return next;
}

/** Add one module to a leaf's tab group and show it; a blank leaf receives its first tab. */
export function addLeafModule(
  root: LabNode,
  leafId: string,
  panelId: string,
  title?: string,
): LabNode {
  if (root.type === 'panel') {
    if (root.id !== leafId) return root;
    const modules = leafModules(root);
    const next = modules.includes(panelId) ? modules : [...modules, panelId];
    if (next.length === modules.length && leafActive(root) === panelId) return root;
    return setLeafModules(root, next, panelId, modules.length ? undefined : title);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = addLeafModule(child.node, leafId, panelId, title);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...root, children } : root;
}

/** Show one hosted tab without moving it in the tab order. */
export function activateLeafModule(root: LabNode, leafId: string, panelId: string): LabNode {
  if (root.type === 'panel') {
    if (root.id !== leafId) return root;
    const modules = leafModules(root);
    if (!modules.includes(panelId) || leafActive(root) === panelId) return root;
    return setLeafModules(root, modules, panelId);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = activateLeafModule(child.node, leafId, panelId);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...root, children } : root;
}

export function normalizeSizes(children: LabSplitChild[]): LabSplitChild[] {
  const total = children.reduce((sum, child) => sum + Math.max(0, child.size), 0);
  if (!total) {
    const even = 100 / Math.max(1, children.length);
    return children.map((child) => ({ ...child, size: even }));
  }
  return children.map((child) => ({ ...child, size: (Math.max(0, child.size) / total) * 100 }));
}

export function createSplit(id: string, axis: LabAxis, children: LabSplitChild[]): LabSplit {
  return { type: 'split', id, axis, children: normalizeSizes(children) };
}

export function collectPanels(node: LabNode): LabPanel[] {
  if (node.type === 'panel') return [node];
  return node.children.flatMap((child) => collectPanels(child.node));
}

export function splitPanel(
  root: LabNode,
  panelId: string,
  direction: LabSplitDirection,
  newPanel: LabPanel,
  splitId: string,
): LabNode {
  if (root.type === 'panel') {
    if (root.id !== panelId) return root;
    const axis: LabAxis = direction === 'left' || direction === 'right' ? 'x' : 'y';
    const before = direction === 'left' || direction === 'up';
    return createSplit(splitId, axis, [
      { id: nextLabId('child'), size: 50, node: before ? newPanel : root },
      { id: nextLabId('child'), size: 50, node: before ? root : newPanel },
    ]);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = splitPanel(child.node, panelId, direction, newPanel, splitId);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...root, children: normalizeSizes(children) } : root;
}

export function closePanel(root: LabNode, panelId: string): LabNode | null {
  if (root.type === 'panel') return root.id === panelId ? null : root;
  const children: LabSplitChild[] = [];
  for (const child of root.children) {
    if (child.node.type === 'panel' && child.node.id === panelId) continue;
    const next = closePanel(child.node, panelId);
    if (next) children.push({ ...child, node: next });
  }
  if (children.length === 0) return null;
  if (children.length === 1) return children[0].node;
  return { ...root, children: normalizeSizes(children) };
}

/** Move one local separator. Only the two children on either side change size. */
export function resizePair(root: LabNode, splitId: string, index: number, delta: number): LabNode {
  if (root.type === 'panel') return root;
  if (root.id === splitId) {
    const children = root.children.map((child) => ({ ...child }));
    const left = children[index];
    const right = children[index + 1];
    if (!left || !right) return root;
    const amount = Math.max(
      -Math.max(0, left.size - MIN_SPLIT),
      Math.min(Math.max(0, right.size - MIN_SPLIT), delta),
    );
    left.size += amount;
    right.size -= amount;
    return { ...root, children };
  }
  return {
    ...root,
    children: root.children.map((child) => ({
      ...child,
      node: resizePair(child.node, splitId, index, delta),
    })),
  };
}

export function createLocalCross(): LabNode {
  return createSplit('local-root', 'x', [
    {
      id: 'local-left',
      size: 50,
      node: createSplit('local-left-split', 'y', [
        { id: 'local-a4', size: 50, node: makePanel('a4', 'A4 左上', 1) },
        { id: 'local-a3', size: 50, node: makePanel('a3', 'A3 左下', 2) },
      ]),
    },
    {
      id: 'local-right',
      size: 50,
      node: createSplit('local-right-split', 'y', [
        { id: 'local-a1', size: 50, node: makePanel('a1', 'A1 右上', 3) },
        { id: 'local-a2', size: 50, node: makePanel('a2', 'A2 右下', 4) },
      ]),
    },
  ]);
}

export function createGridCross(): LabGrid {
  return { rows: [50, 50], columns: [50, 50] };
}

export function resizeGrid(grid: LabGrid, boundary: 'row' | 'column', delta: number): LabGrid {
  if (boundary === 'row') {
    const amount = Math.max(
      -Math.max(0, grid.rows[0] - MIN_SPLIT),
      Math.min(Math.max(0, grid.rows[1] - MIN_SPLIT), delta),
    );
    return { ...grid, rows: [grid.rows[0] + amount, grid.rows[1] - amount] };
  }
  const amount = Math.max(
    -Math.max(0, grid.columns[0] - MIN_SPLIT),
    Math.min(Math.max(0, grid.columns[1] - MIN_SPLIT), delta),
  );
  return { ...grid, columns: [grid.columns[0] + amount, grid.columns[1] - amount] };
}

/** Assign one module to a leaf, or clear the whole group, without touching the rest of the tree. */
export function setLeafPanel(
  root: LabNode,
  leafId: string,
  panelId: string | null,
  title?: string,
): LabNode {
  if (root.type === 'panel') {
    if (root.id !== leafId) return root;
    const modules = leafModules(root);
    if (panelId === null) {
      if (!modules.length) return root;
      return setLeafModules(root, [], undefined);
    }
    if (
      modules.length === 1 &&
      modules[0] === panelId &&
      (title === undefined || root.title === title)
    )
      return root;
    return setLeafModules(root, [panelId], undefined, title);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = setLeafPanel(child.node, leafId, panelId, title);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...root, children } : root;
}

/** Remove a hosted module from every leaf, keeping the rest of its tab group. */
export function withoutModule(root: LabNode, panelId: string): LabNode {
  if (root.type === 'panel') {
    const modules = leafModules(root);
    if (!modules.includes(panelId)) return root;
    const remaining = modules.filter((id) => id !== panelId);
    const active = leafActive(root) === panelId ? remaining[0] : leafActive(root);
    return setLeafModules(root, remaining, active);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = withoutModule(child.node, panelId);
    if (next !== child.node) changed = true;
    return next === child.node ? child : { ...child, node: next };
  });
  return changed ? { ...root, children } : root;
}

/** Hosted module ids in reading order; blank leaves contribute nothing. */
export function collectLeafModules(root: LabNode): string[] {
  return collectPanels(root).flatMap((leaf) => leafModules(leaf));
}

/** Find a panel in a tree, used by the test UI for stable titles. */
export function findPanel(node: LabNode, id: string): LabPanel | undefined {
  if (node.type === 'panel') return node.id === id ? node : undefined;
  for (const child of node.children) {
    const found = findPanel(child.node, id);
    if (found) return found;
  }
  return undefined;
}

/** Validate recursive layout data when restoring a local workspace or preset. */
export function isLabTree(value: unknown): value is LabNode {
  if (!value || typeof value !== 'object') return false;
  const n = value as Record<string, unknown>;
  if (typeof n.id !== 'string') return false;
  if (n.type === 'panel') {
    const validId = (value: unknown) => typeof value === 'string' && value.length > 0;
    return (
      typeof n.title === 'string' &&
      typeof n.tone === 'number' &&
      (n.panel === undefined || validId(n.panel)) &&
      (n.tabs === undefined || (Array.isArray(n.tabs) && n.tabs.every(validId))) &&
      (n.active === undefined || validId(n.active))
    );
  }
  return (
    n.type === 'split' &&
    (n.axis === 'x' || n.axis === 'y') &&
    Array.isArray(n.children) &&
    n.children.length >= 2 &&
    n.children.every(
      (child) =>
        child &&
        typeof child.id === 'string' &&
        Number.isFinite(child.size) &&
        child.size > 0 &&
        isLabTree(child.node),
    )
  );
}
