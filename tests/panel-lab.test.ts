import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateLeafModule,
  addLeafModule,
  closePanel,
  collectLeafModules,
  collectPanels,
  createGridCross,
  createLocalCross,
  findPanel,
  isLabTree,
  leafActive,
  leafModules,
  makePanel,
  resizeGrid,
  resizePair,
  setLeafPanel,
  splitPanel,
  withoutModule,
} from '../src/ui/panel-lab.ts';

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
