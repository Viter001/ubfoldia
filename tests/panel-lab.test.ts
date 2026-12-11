import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateLeafModule,
  addLeafModule,
  closePanel,
  collectLeafModules,
  collectPanels,
  compactChromeGrip,
  createGridCross,
  createLocalCross,
  createSplit,
  findPanel,
  fixedPxOf,
  isLabTree,
  leafActive,
  leafModules,
  makePanel,
  normalizeSizes,
  resizeGrid,
  resizePair,
  resizePairByIds,
  setLeafPanel,
  splitChildStyle,
  splitPanel,
  withoutModule,
} from '../src/ui/panel-lab.ts';
import type { LabNode, LabSplit, LabSplitChild } from '../src/ui/panel-lab.ts';
import { defaults, normalizeLayout } from '../src/ui/workspaceLayout.ts';

test('splitting a panel adds a sibling in each direction and preserves the original', () => {
  const original = makePanel('p1', 'P1', 0);
  const added = makePanel('p2', 'P2', 1);
  const right = splitPanel(original, 'p1', 'right', added, 's1');
  assert.equal(right.type, 'split');
  if (right.type !== 'split') return;
  assert.equal(right.axis, 'x');
  assert.deepEqual(
    right.children.map((child) => child.node.type === 'panel' && child.node.id),
    ['p1', 'p2'],
  );
  const left = splitPanel(original, 'p1', 'left', added, 's2');
  assert.equal(left.type, 'split');
  if (left.type !== 'split') return;
  assert.deepEqual(
    left.children.map((child) => child.node.type === 'panel' && child.node.id),
    ['p2', 'p1'],
  );
  const down = splitPanel(original, 'p1', 'down', added, 's3');
  assert.equal(down.type, 'split');
  if (down.type !== 'split') return;
  assert.equal(down.axis, 'y');
});

test('closing a panel collapses a two-panel split and renormalizes larger groups', () => {
  const root = createLocalCross();
  assert.equal(collectPanels(root).length, 4);
  const closed = closePanel(root, 'a1');
  assert.ok(closed);
  assert.equal(collectPanels(closed).length, 3);
  assert.equal(findPanel(closed, 'a1'), undefined);
  assert.ok(findPanel(closed, 'a2'));
  assert.ok(findPanel(closed, 'a3'));
  assert.ok(findPanel(closed, 'a4'));
});

test('local resize changes only the two children around one split', () => {
  const root = createLocalCross();
  assert.equal(root.type, 'split');
  if (root.type !== 'split') return;
  const beforeLeft = root.children[0].size;
  const beforeRight = root.children[1].size;
  const resized = resizePair(root, 'local-left-split', 0, 10);
  assert.equal(resized.type, 'split');
  if (resized.type !== 'split') return;
  assert.equal(resized.children[0].size, beforeLeft);
  assert.equal(resized.children[1].size, beforeRight);
  assert.notDeepEqual(resized.children[0].node, root.children[0].node);
});

test('H frame keeps left and right horizontal tracks independent', () => {
  const root = createLocalCross();
  assert.equal(root.type, 'split');
  if (root.type !== 'split') return;
  const left = root.children[0].node;
  const right = root.children[1].node;
  assert.equal(left.type, 'split');
  assert.equal(right.type, 'split');
  if (left.type !== 'split' || right.type !== 'split') return;
  const leftBefore = left.children.map((child) => child.size);
  const rightBefore = right.children.map((child) => child.size);
  const resized = resizePair(root, 'local-right-split', 0, 12);
  assert.equal(resized.type, 'split');
  if (resized.type !== 'split') return;
  const resizedLeft = resized.children[0].node;
  const resizedRight = resized.children[1].node;
  assert.equal(resizedLeft.type, 'split');
  assert.equal(resizedRight.type, 'split');
  if (resizedLeft.type !== 'split' || resizedRight.type !== 'split') return;
  assert.deepEqual(
    resizedLeft.children.map((child) => child.size),
    leftBefore,
  );
  assert.notDeepEqual(
    resizedRight.children.map((child) => child.size),
    rightBefore,
  );
});

test('shared grid resize clamps and keeps opposite tracks complementary', () => {
  const grid = createGridCross();
  const rows = resizeGrid(grid, 'row', 20);
  assert.deepEqual(rows.rows, [70, 30]);
  assert.deepEqual(rows.columns, [50, 50]);
  const clamped = resizeGrid(rows, 'row', 100);
  assert.deepEqual(clamped.rows, [92, 8]);
  const columns = resizeGrid(clamped, 'column', -20);
  assert.deepEqual(columns.columns, [30, 70]);
});

test('findPanel and collectPanels walk nested local splits', () => {
  const root = createLocalCross();
  assert.equal(findPanel(root, 'a2')?.title, 'A2 右下');
  assert.deepEqual(
    collectPanels(root).map((panel) => panel.id),
    ['a4', 'a3', 'a1', 'a2'],
  );
});

test('a leaf can receive one module and clear it again without touching other leaves', () => {
  const root = createLocalCross();
  const assigned = setLeafPanel(root, 'a2', 'animation', '效果');
  assert.equal(findPanel(assigned, 'a2')?.panel, 'animation');
  assert.equal(findPanel(assigned, 'a2')?.title, '效果');
  assert.deepEqual(collectLeafModules(assigned), ['animation']);
  assert.equal(findPanel(assigned, 'a1')?.panel, undefined);
  assert.equal(setLeafPanel(root, 'missing', 'audio'), root);

  const cleared = setLeafPanel(assigned, 'a2', null);
  assert.equal(findPanel(cleared, 'a2')?.title, '效果');
  assert.equal('panel' in (findPanel(cleared, 'a2') as object), false);
  assert.deepEqual(collectLeafModules(cleared), []);
  assert.equal(setLeafPanel(cleared, 'a2', null), cleared);

  const removed = withoutModule(assigned, 'animation');
  assert.deepEqual(collectLeafModules(removed), []);
  assert.equal(withoutModule(removed, 'animation'), removed);
  assert.equal(withoutModule(removed, 'audio'), removed);
});

test('a migrated leaf becomes a tab group that receives a second module', () => {
  const root = createLocalCross();
  const one = addLeafModule(root, 'a2', 'animation', '效果');
  const first = findPanel(one, 'a2');
  assert.deepEqual(leafModules(first!), ['animation']);
  assert.equal(leafActive(first!), 'animation');
  assert.equal(first?.panel, 'animation');
  assert.equal(first?.title, '效果');

  const two = addLeafModule(one, 'a2', 'audio');
  const group = findPanel(two, 'a2');
  assert.deepEqual(leafModules(group!), ['animation', 'audio']);
  assert.deepEqual(group?.tabs, ['audio']);
  assert.equal(group?.title, '效果');
  assert.equal(leafActive(group!), 'audio');
  assert.deepEqual(collectLeafModules(two), ['animation', 'audio']);
  assert.equal(addLeafModule(two, 'a2', 'audio'), two);

  const switched = activateLeafModule(two, 'a2', 'animation');
  assert.deepEqual(leafModules(findPanel(switched, 'a2')!), ['animation', 'audio']);
  assert.equal(leafActive(findPanel(switched, 'a2')!), 'animation');
  assert.equal('active' in (findPanel(switched, 'a2') as object), false);
  assert.equal(activateLeafModule(switched, 'a2', 'animation'), switched);
  assert.equal(activateLeafModule(switched, 'a2', 'missing'), switched);

  const returnedAudio = withoutModule(two, 'audio');
  assert.deepEqual(leafModules(findPanel(returnedAudio, 'a2')!), ['animation']);
  assert.equal(leafActive(findPanel(returnedAudio, 'a2')!), 'animation');
  assert.equal('tabs' in (findPanel(returnedAudio, 'a2') as object), false);
  assert.equal(withoutModule(two, 'missing'), two);

  const returnedActive = withoutModule(two, 'animation');
  const remaining = findPanel(returnedActive, 'a2')!;
  assert.deepEqual(leafModules(remaining), ['audio']);
  assert.equal(remaining.panel, 'audio');
  assert.equal(leafActive(remaining), 'audio');
  assert.equal('tabs' in remaining, false);

  const emptied = withoutModule(two, 'audio');
  const emptied2 = withoutModule(emptied, 'animation');
  assert.deepEqual(leafModules(findPanel(emptied2, 'a2')!), []);
  assert.equal(findPanel(emptied2, 'a2')?.title, '效果');
});

test('setLeafPanel still replaces or clears a whole tab group', () => {
  const group = addLeafModule(
    addLeafModule(createLocalCross(), 'a2', 'animation', '效果'),
    'a2',
    'audio',
  );
  const replaced = setLeafPanel(group, 'a2', 'audio', '音频');
  assert.deepEqual(leafModules(findPanel(replaced, 'a2')!), ['audio']);
  assert.equal(findPanel(replaced, 'a2')?.title, '音频');
  assert.equal('tabs' in (findPanel(replaced, 'a2') as object), false);

  const cleared = setLeafPanel(group, 'a2', null);
  assert.deepEqual(leafModules(findPanel(cleared, 'a2')!), []);
  assert.equal(findPanel(cleared, 'a2')?.title, '效果');
  assert.equal(setLeafPanel(cleared, 'a2', null), cleared);
});

test('isLabTree only accepts well-formed hosted module ids for compatibility', () => {
  assert.equal(isLabTree(makePanel('p', 'P', 0)), true);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), panel: 'animation' }), true);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), panel: 4 }), false);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), panel: '' }), false);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), tabs: ['audio'], active: 'audio' }), true);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), tabs: 'audio' }), false);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), tabs: [''] }), false);
  assert.equal(isLabTree({ ...makePanel('p', 'P', 0), tabs: ['audio'], active: 3 }), false);
});

const leaf = (id: string, title = id) => makePanel(id, title, 0);

const childrenOf = (node: LabNode): LabSplitChild[] => {
  assert.equal(node.type, 'split');
  return (node as LabSplit).children;
};

const fixedPair = () =>
  createSplit('pair-root', 'x', [
    { id: 'ch-tools', size: 50, fixedPx: 44, node: leaf('tools-leaf') },
    { id: 'ch-body', size: 50, node: leaf('body-leaf') },
  ]);

test('fixed split and compact chrome metadata survive validation, construction and tree edits', () => {
  const tree = fixedPair();
  assert.equal(tree.children[0].fixedPx, 44);
  assert.equal('fixedPx' in tree.children[1], false);
  assert.equal('chrome' in leaf('plain'), false);

  const first = leaf('leaf-a');
  const second = leaf('leaf-b');
  const split = (firstExtra: Record<string, unknown>, secondExtra: Record<string, unknown>) => ({
    type: 'split',
    id: 'split-root',
    axis: 'x',
    children: [
      { id: 'child-a', size: 50, node: first, ...firstExtra },
      { id: 'child-b', size: 50, node: second, ...secondExtra },
    ],
  });
  assert.equal(isLabTree(split({ fixedPx: 44 }, {})), true);
  assert.equal(isLabTree(split({ fixedPx: 38 }, {})), true);
  for (const bad of ['44', 0, -8, Number.NaN, Number.POSITIVE_INFINITY, 481]) {
    assert.equal(isLabTree(split({ fixedPx: bad }, {})), false, `fixedPx ${String(bad)}`);
  }
  assert.equal(isLabTree(split({}, { fixedPx: 96 })), true);
  assert.equal(isLabTree({ ...first, chrome: 'compact' }), true);
  assert.equal(isLabTree({ ...first, chrome: 'full' }), false);

  // Tree helpers keep the new metadata instead of rebuilding leaves and children.
  const compactTree = createSplit('compact-root', 'x', [
    {
      id: 'child-tools',
      size: 20,
      fixedPx: 44,
      node: { ...leaf('tools', '工具'), chrome: 'compact' as const },
    },
    { id: 'child-side', size: 40, node: leaf('side') },
    { id: 'child-main', size: 40, node: leaf('main') },
  ]);
  const withModule = addLeafModule(compactTree, 'tools', 'effects', '效果');
  assert.equal(findPanel(withModule, 'tools')?.chrome, 'compact');
  assert.equal(
    findPanel(activateLeafModule(withModule, 'tools', 'effects'), 'tools')?.chrome,
    'compact',
  );
  assert.equal(findPanel(withoutModule(withModule, 'effects'), 'tools')?.chrome, 'compact');

  const normalized = normalizeSizes(compactTree.children);
  assert.equal(normalized[0].fixedPx, 44);
  assert.equal(
    normalized.reduce((sum, child) => sum + child.size, 0),
    100,
  );

  const closed = closePanel(compactTree, 'side');
  assert.ok(closed && closed.type === 'split');
  const survivor = childrenOf(closed).find((child) => child.id === 'child-tools');
  assert.equal(survivor?.fixedPx, 44);
  assert.equal(survivor ? (survivor.node as { chrome?: string }).chrome : undefined, 'compact');

  const splitTree = splitPanel(compactTree, 'main', 'right', leaf('new-leaf'), 'split-main');
  assert.ok(splitTree.type === 'split');
  const toolsChild = splitTree.children.find((child) => child.id === 'child-tools');
  assert.equal(toolsChild?.fixedPx, 44);
});

test('saved layouts keep fixed splits and compact chrome through normalization', () => {
  const tree = {
    type: 'split' as const,
    id: 'bottom-root',
    axis: 'x' as const,
    children: [
      {
        id: 'bottom-tools',
        size: 12,
        fixedPx: 44,
        node: {
          ...makePanel('tools-leaf', '工具', 0),
          panel: 'effects',
          chrome: 'compact' as const,
        },
      },
      {
        id: 'bottom-main',
        size: 88,
        node: createSplit('bottom-main-split', 'y', [
          { id: 'bottom-a', size: 50, node: leaf('bottom-a') },
          { id: 'bottom-b', size: 50, node: leaf('bottom-b') },
        ]),
      },
    ],
  };
  const layout = normalizeLayout({ ...defaults('page'), regionTrees: { bottom: tree } }, 'page');
  const stored = JSON.stringify(layout.regionTrees);
  assert.match(stored, /"fixedPx":44/);
  assert.match(stored, /"chrome":"compact"/);
  const roundTrip = normalizeLayout(
    { ...defaults('page'), regionTrees: JSON.parse(stored) },
    'page',
  );
  assert.deepEqual(roundTrip.regionTrees, layout.regionTrees);
});

test('a fixed split moves in pixels for pointer and keyboard and keeps the 38px floor', () => {
  const grown = childrenOf(
    resizePair(fixedPair(), 'pair-root', 0, 40, { unit: 'px', spanPx: 400 }),
  );
  assert.equal(grown[0].fixedPx, 84);
  assert.equal(grown[1].size, 50);
  assert.equal('fixedPx' in grown[1], false);

  const floored = childrenOf(
    resizePair(fixedPair(), 'pair-root', 0, -100, { unit: 'px', spanPx: 400 }),
  );
  assert.equal(floored[0].fixedPx, 38);

  // Pointer pixels and keyboard percentages run through the same numeric path.
  assert.deepEqual(
    childrenOf(resizePair(fixedPair(), 'pair-root', 0, 10, { spanPx: 400 })),
    childrenOf(resizePair(fixedPair(), 'pair-root', 0, 40, { unit: 'px', spanPx: 400 })),
  );

  // Growth stops before the proportional partner loses its own minimum share.
  const squeezed = childrenOf(
    resizePair(fixedPair(), 'pair-root', 0, 400, { unit: 'px', spanPx: 400 }),
  );
  assert.equal(squeezed[0].fixedPx, 362, 'the partner keeps 32px apart from the divider');

  // An unmeasured split never invents pixels; the tree stays untouched.
  const unmetred = fixedPair();
  assert.equal(resizePair(unmetred, 'pair-root', 0, 10), unmetred);

  const mirrored = createSplit('mirror-root', 'x', [
    { id: 'ch-a', size: 50, node: leaf('a') },
    { id: 'ch-b', size: 50, fixedPx: 44, node: leaf('b') },
  ]);
  assert.equal(
    childrenOf(resizePair(mirrored, 'mirror-root', 0, -20, { unit: 'px', spanPx: 400 }))[1].fixedPx,
    64,
  );
  assert.equal(
    childrenOf(resizePair(mirrored, 'mirror-root', 0, 20, { unit: 'px', spanPx: 400 }))[1].fixedPx,
    38,
  );

  const bothFixed = createSplit('both-root', 'x', [
    { id: 'ch-a', size: 50, fixedPx: 44, node: leaf('a') },
    { id: 'ch-b', size: 50, fixedPx: 120, node: leaf('b') },
  ]);
  const moved = childrenOf(resizePair(bothFixed, 'both-root', 0, 30, { unit: 'px', spanPx: 400 }));
  assert.equal(moved[0].fixedPx, 74);
  assert.equal(moved[1].fixedPx, 90);
});

test('two fixed panes share the same total after either pane hits a size limit', () => {
  const bothFixed = createSplit('fixed-pair', 'x', [
    { id: 'a', size: 50, fixedPx: 44, node: leaf('a') },
    { id: 'b', size: 50, fixedPx: 120, node: leaf('b') },
  ]);
  const widths = (delta: number) =>
    childrenOf(resizePair(bothFixed, 'fixed-pair', 0, delta, { unit: 'px', spanPx: 400 })).map(
      (child) => child.fixedPx,
    );
  assert.deepEqual(widths(180), [126, 38]);
  assert.deepEqual(widths(-180), [38, 126]);
});

test('fixed children keep a pixel flex basis instead of a viewport share', () => {
  assert.deepEqual(splitChildStyle({ id: 'a', size: 50, fixedPx: 44, node: leaf('a') }), {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: '44px',
  });
  assert.deepEqual(splitChildStyle({ id: 'b', size: 35, node: leaf('b') }), {
    flexGrow: 35,
    flexShrink: 1,
    flexBasis: 0,
  });
  assert.equal(
    splitChildStyle({ id: 'c', size: 90, fixedPx: 4, node: leaf('c') }).flexBasis,
    '38px',
  );
  assert.equal(
    splitChildStyle({ id: 'd', size: 20, fixedPx: 5000, node: leaf('d') }).flexBasis,
    '480px',
  );
  // The separator lives inside its left child, so the basis covers it and the leaf keeps 44px.
  assert.deepEqual(splitChildStyle({ id: 'a', size: 50, fixedPx: 44, node: leaf('a') }, 6), {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: '50px',
  });
  assert.equal(
    splitChildStyle({ id: 'e', size: 50, fixedPx: 38, node: leaf('e') }, 6).flexBasis,
    '44px',
  );
  assert.equal(fixedPxOf({ fixedPx: Number.NaN }), undefined);
  assert.equal(fixedPxOf({ fixedPx: '44px' }), undefined);
  assert.equal(fixedPxOf({ fixedPx: 44 }), 44);
});

test('compact chrome only uses the 10px grip below 72 measured CSS pixels', () => {
  assert.equal(compactChromeGrip(44, true), true);
  assert.equal(compactChromeGrip(71.9, true), true);
  assert.equal(compactChromeGrip(72, true), false);
  assert.equal(compactChromeGrip(120, true), false);
  assert.equal(compactChromeGrip(44, false), false);
  assert.equal(compactChromeGrip(undefined, true), false);
  assert.equal(compactChromeGrip(Number.NaN, true), false);
});

test('resizePairByIds resizes the two visible neighbours even when a hidden child sits between them', () => {
  const split = createSplit('s1', 'x', [
    { id: 'a', size: 30, node: leaf('a') },
    { id: 'content-bottom', size: 40, node: leaf('content-bottom') },
    { id: 'b', size: 30, node: leaf('b') },
  ]);
  const next = resizePairByIds(split, 's1', 'a', 'b', 10);
  assert.equal(next.type, 'split');
  if (next.type !== 'split') return;
  assert.equal(next.children[0].size, 40);
  assert.equal(next.children[1].size, 40, 'hidden middle child stays untouched');
  assert.equal(next.children[2].size, 20);
});
