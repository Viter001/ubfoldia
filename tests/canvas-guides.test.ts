import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCanvasGuide,
  canvasGuidePageKey,
  centerCanvasGuides,
  compositionGuideLines,
  DEFAULT_CANVAS_GUIDE_PREFERENCES,
  effectiveGridStep,
  gridLinePositions,
  loadCanvasGuidePreferences,
  loadCanvasGuides,
  MAX_GUIDES_PER_PAGE,
  mergeCanvasGuides,
  nextGuideId,
  rulerTickPositions,
  rulerTickStep,
  sanitizeCanvasGuidePreferences,
  sanitizeCanvasGuides,
  saveCanvasGuidePreferences,
  saveCanvasGuides,
  snapGuidePosition,
  thirdsCanvasGuides,
  type CanvasGuide,
  type CanvasGuideStorage,
} from '../src/core/canvas-guides.ts';

const PREFERENCES_KEY = 'ubfoldia.canvasGuides.preferences.v1';

class FakeStorage implements CanvasGuideStorage {
  readonly data = new Map<string, string>();
  failReads = false;
  failWrites = false;

  getItem(key: string): string | null {
    if (this.failReads) throw new Error('storage blocked');
    const value = this.data.get(key);
    return value === undefined ? null : value;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('storage full');
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function near(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, 'expected ' + expected + ', got ' + actual);
}

test('canvas guide preferences default to ruler/grid/composition off and guides shown', () => {
  assert.deepEqual(DEFAULT_CANVAS_GUIDE_PREFERENCES, {
    rulerVisible: false,
    guidesVisible: true,
    guidesLocked: false,
    gridVisible: false,
    gridSize: 40,
    gridSnap: false,
    compositionMode: 'off',
  });
  assert.deepEqual(loadCanvasGuidePreferences(new FakeStorage()), DEFAULT_CANVAS_GUIDE_PREFERENCES);
  assert.deepEqual(loadCanvasGuidePreferences(null), DEFAULT_CANVAS_GUIDE_PREFERENCES);
});

test('corrupted preference JSON and values silently fall back to safe defaults', () => {
  const storage = new FakeStorage();
  storage.data.set(PREFERENCES_KEY, '{not json');
  assert.deepEqual(loadCanvasGuidePreferences(storage), DEFAULT_CANVAS_GUIDE_PREFERENCES);

  storage.data.set(
    PREFERENCES_KEY,
    JSON.stringify({
      rulerVisible: false,
      guidesVisible: 'yes',
      guidesLocked: 1,
      gridVisible: true,
      gridSize: 9999,
      gridSnap: 'on',
      compositionMode: 'nope',
    }),
  );
  assert.deepEqual(loadCanvasGuidePreferences(storage), {
    rulerVisible: false,
    guidesVisible: true,
    guidesLocked: false,
    gridVisible: true,
    gridSize: 400,
    gridSnap: false,
    compositionMode: 'off',
  });

  assert.deepEqual(sanitizeCanvasGuidePreferences({ gridSize: -5, compositionMode: 'safe' }), {
    ...DEFAULT_CANVAS_GUIDE_PREFERENCES,
    gridSize: 4,
    compositionMode: 'safe',
  });
  assert.deepEqual(sanitizeCanvasGuidePreferences(null), DEFAULT_CANVAS_GUIDE_PREFERENCES);
});

test('blocked storage never throws for preference reads or writes', () => {
  const storage = new FakeStorage();
  storage.failWrites = true;
  const saved = saveCanvasGuidePreferences(
    { ...DEFAULT_CANVAS_GUIDE_PREFERENCES, rulerVisible: true, gridSize: 32 },
    storage,
  );
  assert.equal(saved.rulerVisible, true);
  assert.equal(saved.gridSize, 32);
  assert.equal(storage.data.size, 0);

  storage.failReads = true;
  assert.deepEqual(loadCanvasGuidePreferences(storage), DEFAULT_CANVAS_GUIDE_PREFERENCES);
});

test('sanitizeCanvasGuides drops bad axes, non-finite values, empty ids and duplicates', () => {
  const cleaned = sanitizeCanvasGuides([
    { id: 'a', axis: 'x', position: 100 },
    { id: 'a', axis: 'y', position: 200 },
    { id: 'b', axis: 'x', position: 100 },
    { id: 'c', axis: 'z', position: 10 },
    { id: 'd', axis: 'y', position: Number.NaN },
    { id: 'e', axis: 'y', position: Number.POSITIVE_INFINITY },
    { id: '', axis: 'y', position: 5 },
    { id: '  ', axis: 'x', position: 5 },
    { id: 'f', axis: 'y', position: -80 },
    { id: 'g', axis: 'x', position: 100.004 },
    'nope',
    null,
    [],
  ]);
  assert.deepEqual(cleaned, [
    { id: 'a', axis: 'x', position: 100 },
    { id: 'f', axis: 'y', position: -80 },
  ]);
  assert.deepEqual(sanitizeCanvasGuides(null), []);
});

test('sanitizeCanvasGuides caps a page at 64 guides', () => {
  const many = Array.from({ length: 80 }, (_, index) => ({
    id: 'g' + index,
    axis: index % 2 === 0 ? 'x' : 'y',
    position: index,
  }));
  const capped = sanitizeCanvasGuides(many);
  assert.equal(capped.length, MAX_GUIDES_PER_PAGE);
  assert.equal(capped[0].id, 'g0');
  assert.equal(capped[MAX_GUIDES_PER_PAGE - 1].id, 'g63');
});

test('canvasGuidePageKey keeps project and page scopes isolated', () => {
  assert.notEqual(
    canvasGuidePageKey('project-1', 'page-1'),
    canvasGuidePageKey('project-1', 'page-2'),
  );
  assert.notEqual(
    canvasGuidePageKey('project-1', 'page-1'),
    canvasGuidePageKey('project-2', 'page-1'),
  );
  assert.equal(canvasGuidePageKey('a:b', 'c'), canvasGuidePageKey('a:b', 'c'));

  const storage = new FakeStorage();
  saveCanvasGuides(
    'project-1',
    'page-1',
    [
      { id: 'a', axis: 'x', position: 100 },
      { id: 'b', axis: 'y', position: 50 },
    ],
    storage,
  );
  saveCanvasGuides('project-1', 'page-2', [{ id: 'c', axis: 'x', position: 10 }], storage);
  saveCanvasGuides('project-2', 'page-1', [], storage);

  assert.equal(loadCanvasGuides('project-1', 'page-1', storage).length, 2);
  assert.deepEqual(loadCanvasGuides('project-1', 'page-2', storage), [
    { id: 'c', axis: 'x', position: 10 },
  ]);
  assert.deepEqual(loadCanvasGuides('project-2', 'page-1', storage), []);
});

test('corrupted or blocked per-page guide storage yields an empty page', () => {
  const storage = new FakeStorage();
  storage.data.set(
    canvasGuidePageKey('project-1', 'broken'),
    '[{"id":"a","axis":"x","position":"12"}]',
  );
  assert.deepEqual(loadCanvasGuides('project-1', 'broken', storage), []);
  storage.data.set(canvasGuidePageKey('project-1', 'broken'), 'not json');
  assert.deepEqual(loadCanvasGuides('project-1', 'broken', storage), []);
  storage.failReads = true;
  assert.deepEqual(loadCanvasGuides('project-1', 'page-1', storage), []);
  storage.failWrites = true;
  assert.deepEqual(
    saveCanvasGuides('project-1', 'page-1', [{ id: 'a', axis: 'x', position: 1 }], storage),
    [{ id: 'a', axis: 'x', position: 1 }],
  );
});

test('addCanvasGuide ignores duplicate positions and generates stable ids', () => {
  const base: CanvasGuide[] = [{ id: 'guide-1', axis: 'x', position: 100 }];
  assert.deepEqual(addCanvasGuide(base, 'x', 100), base);
  assert.deepEqual(addCanvasGuide(base, 'x', 100, 'other'), base);

  const added = addCanvasGuide(base, 'y', -40);
  assert.equal(added.length, 2);
  assert.equal(added[1].id, 'guide-2');
  assert.equal(added[1].position, -40);
  assert.equal(
    nextGuideId([
      { id: 'guide-1', axis: 'x', position: 0 },
      { id: 'guide-3', axis: 'y', position: 1 },
    ]),
    'guide-2',
  );
});

test('mergeCanvasGuides deduplicates positions and respects the 64 cap', () => {
  const base: CanvasGuide[] = [{ id: 'guide-1', axis: 'x', position: 100 }];
  const merged = mergeCanvasGuides(base, [
    { id: 'other', axis: 'x', position: 100 },
    { id: 'guide-2', axis: 'y', position: 10 },
  ]);
  assert.deepEqual(merged, [
    { id: 'guide-1', axis: 'x', position: 100 },
    { id: 'guide-2', axis: 'y', position: 10 },
  ]);
  const many: CanvasGuide[] = Array.from({ length: 70 }, (_, index) => ({
    id: 'm' + index,
    axis: index % 2 === 0 ? 'x' : 'y',
    position: index,
  }));
  assert.equal(mergeCanvasGuides([], many).length, MAX_GUIDES_PER_PAGE);
});

test('rulerTickStep chooses a 10/25/50/100/200 tier that stays readable', () => {
  assert.equal(rulerTickStep(4), 10);
  assert.equal(rulerTickStep(2), 25);
  assert.equal(rulerTickStep(1), 50);
  assert.equal(rulerTickStep(0.5), 100);
  assert.equal(rulerTickStep(0.25), 200);
  assert.equal(rulerTickStep(0.1), 200);
  assert.equal(rulerTickStep(Number.NaN), 200);
  assert.equal(rulerTickStep(0), 200);
  assert.equal(rulerTickStep(1, 20), 25);
  assert.equal(rulerTickStep(1, 10), 10);
});

test('rulerTickPositions stops at the span and rejects invalid steps', () => {
  assert.deepEqual(rulerTickPositions(100, 25), [0, 25, 50, 75, 100]);
  assert.deepEqual(rulerTickPositions(100, 0), []);
  assert.deepEqual(rulerTickPositions(0, 10), []);
  assert.deepEqual(rulerTickPositions(-5, 10), []);
});

test('snapGuidePosition snaps Shift drags to step, center and thirds', () => {
  const base = { axis: 'x' as const, pageWidth: 1280, pageHeight: 720 };
  near(snapGuidePosition({ ...base, position: 23.456, shift: false }), 23.46);
  near(snapGuidePosition({ ...base, position: -40.5, shift: false }), -40.5);

  near(snapGuidePosition({ ...base, position: 23, shift: true }), 20);
  near(snapGuidePosition({ ...base, position: 27, shift: true }), 30);
  near(snapGuidePosition({ ...base, position: -13, shift: true }), -10);

  // 1280 wide: center 640, thirds 426.67 / 853.33.
  near(snapGuidePosition({ ...base, position: 426, shift: true }), 427);
  near(snapGuidePosition({ ...base, position: 852, shift: true }), 853);
  near(snapGuidePosition({ ...base, pageWidth: 1281, position: 641, shift: true }), 641);

  const vertical = { axis: 'y' as const, pageWidth: 1280, pageHeight: 721 };
  near(snapGuidePosition({ ...vertical, position: 361, shift: true }), 361);
  near(snapGuidePosition({ ...vertical, position: 238, shift: true }), 240);
});

test('center and thirds presets produce stable guide ids and rounded positions', () => {
  assert.deepEqual(centerCanvasGuides(1280, 720), [
    { id: 'center-x', axis: 'x', position: 640 },
    { id: 'center-y', axis: 'y', position: 360 },
  ]);
  assert.deepEqual(thirdsCanvasGuides(1280, 720), [
    { id: 'third-x-1', axis: 'x', position: 426.67 },
    { id: 'third-x-2', axis: 'x', position: 853.33 },
    { id: 'third-y-1', axis: 'y', position: 240 },
    { id: 'third-y-2', axis: 'y', position: 480 },
  ]);
  assert.deepEqual(centerCanvasGuides(0, -5), [
    { id: 'center-x', axis: 'x', position: 640 },
    { id: 'center-y', axis: 'y', position: 360 },
  ]);
});

test('compositionGuideLines covers off, thirds and safe modes', () => {
  assert.deepEqual(compositionGuideLines('off', 1280, 720), { vertical: [], horizontal: [] });
  assert.deepEqual(compositionGuideLines('thirds', 1280, 720), {
    vertical: [426.67, 853.33],
    horizontal: [240, 480],
  });
  assert.deepEqual(compositionGuideLines('safe', 1280, 720), {
    vertical: [64, 1216],
    horizontal: [36, 684],
  });
});

test('gridLinePositions includes edges and refuses tiny or unbounded grids', () => {
  assert.deepEqual(gridLinePositions(100, 40), [0, 40, 80, 100]);
  assert.deepEqual(gridLinePositions(100, 10), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(gridLinePositions(1280, 0), []);
  assert.deepEqual(gridLinePositions(1280, 2), []);
  assert.deepEqual(gridLinePositions(1280, 1), []);
  assert.deepEqual(gridLinePositions(0, 40), []);
});

test('the densest grid fits the largest supported artboard and still honors a smaller cap', () => {
  const grid = gridLinePositions(4096, 4);
  assert.equal(grid.length, 1025);
  assert.deepEqual(grid.slice(-3), [4088, 4092, 4096]);
  assert.deepEqual(gridLinePositions(99, 20, 5), []);
});

test('mergeCanvasGuides re-adds presets after a preset guide was moved and saveCanvasGuides removes empty keys', () => {
  const moved = [{ id: 'center-x', axis: 'x' as const, position: 100 }];
  const merged = mergeCanvasGuides(moved, centerCanvasGuides(1280, 720));
  assert.equal(merged.length, 3);
  assert.ok(merged.some((g) => g.axis === 'x' && g.position === 100));
  assert.ok(merged.some((g) => g.axis === 'x' && g.position === 640 && g.id !== 'center-x'));
  assert.ok(merged.some((g) => g.axis === 'y' && g.position === 360));

  const storage = new FakeStorage();
  saveCanvasGuides('p1', 'page-1', merged, storage);
  assert.equal(storage.data.has(canvasGuidePageKey('p1', 'page-1')), true);
  saveCanvasGuides('p1', 'page-1', [], storage);
  assert.equal(storage.data.has(canvasGuidePageKey('p1', 'page-1')), false);
  assert.deepEqual(loadCanvasGuides('p1', 'page-1', storage), []);
});

test('effectiveGridStep doubles low-zoom grids until adjacent lines stay >= 6 screen px apart', () => {
  assert.equal(effectiveGridStep(8, 0.5, 1280, 720), 16);
  assert.equal(effectiveGridStep(8, 0.25, 1280, 720), 32);
  assert.equal(effectiveGridStep(40, 0.5, 1280, 720), 40);
});
