import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closePanel,
  collectPanels,
  createGridCross,
  createLocalCross,
  findPanel,
  makePanel,
  resizeGrid,
  resizePair,
  splitPanel,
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
