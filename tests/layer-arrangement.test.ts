import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandService, createProject, type Layer } from '../src/core/project.ts';
import { buildExportWork } from '../src/core/export-work.ts';
import {
  computeLayerFrame,
  layerLocalToPage,
  pageToLayerLocal,
  solveStaticResize,
} from '../src/core/canvas-geometry.ts';
import { sampleLayerEffects } from '../src/core/effects.ts';
import {
  alignLayerPatches,
  arrangementBounds,
  distributeLayerPatches,
  fitLayerPatches,
  flipLayerPatches,
  layerVisualAabb,
  unionVisualAabb,
} from '../src/core/layer-arrangement.ts';

function makeLayer(patch: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'text',
    x: 100,
    y: 200,
    width: 200,
    height: 120,
    visible: true,
    enabled: true,
    groupId: null,
    appearAt: 0,
    duration: 5,
    trackId: '',
    crop: null,
    pivot: { x: 0.5, y: 0.5 },
    motion: null,
    opacity: null,
    text: '文字',
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...patch,
  } as Layer;
}
function motion(patch: Record<string, unknown> = {}) {
  return { delay: 0, duration: 2, rotation: [], translate: [], scale: [], ...patch } as never;
}
function apply(layer: Layer, patch: Partial<Layer>): Layer {
  return { ...layer, ...patch } as Layer;
}
function near(actual: number, expected: number, tolerance = 0.02): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} should be within ${tolerance} of ${expected}`,
  );
}

const PAGE_WIDTH = 1000;
const PAGE_HEIGHT = 600;

test('an already full-sized layer is still centred by Contain', () => {
  const layer = makeLayer({ x: 20, y: 70, width: PAGE_WIDTH, height: PAGE_HEIGHT });
  const [update] = fitLayerPatches([layer], 'contain', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.deepEqual(update.patch, { x: 0, y: 0 });
});

test('Cover preserves aspect ratio when size reaches the model limit', () => {
  const layer = makeLayer({ width: 10000, height: 200 });
  const [update] = fitLayerPatches([layer], 'cover', PAGE_WIDTH, PAGE_HEIGHT, 0);
  const after = apply(layer, update.patch);
  assert.equal(after.width, 20000);
  assert.equal(after.width / after.height, 50);
  const visual = layerVisualAabb(after, 0);
  near(visual.x + visual.width / 2, PAGE_WIDTH / 2);
  near(visual.y + visual.height / 2, PAGE_HEIGHT / 2);
});

test('align updates the playhead position key without moving the base or later key', () => {
  const layer = makeLayer({
    motion: motion({
      enabled: true,
      duration: 4,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 4, x: 100, y: 50 },
      ],
    }),
  });
  const [update] = alignLayerPatches(
    [layer],
    'left',
    { x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT },
    2,
  );
  const after = apply(layer, update.patch);
  assert.equal(after.x, layer.x);
  near(layerVisualAabb(after, 2).x, 0);
  assert.deepEqual(layerVisualAabb(after, 4), layerVisualAabb(layer, 4));
});

test('mirror is a signed local scale around the existing pivot', () => {
  const base = makeLayer({
    pivot: { x: 0.3, y: 0.6 },
    motion: motion({ staticAngle: 25 }),
    crop: { enabled: true, x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
  });
  const sampled = sampleLayerEffects(base, 0);
  const px = base.pivot.x * base.width;
  const py = base.pivot.y * base.height;
  // Independent axis combinations plus a non-centred pivot, rotation and crop.
  for (const [flipX, flipY] of [
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const mirrored = { ...base, flipX, flipY };
    for (const local of [
      { x: 0, y: 0 },
      { x: base.width, y: base.height },
      { x: 42, y: 77 },
    ]) {
      const plain = layerLocalToPage(base, sampled, local);
      const flipped = layerLocalToPage(mirrored, sampled, {
        x: flipX ? 2 * px - local.x : local.x,
        y: flipY ? 2 * py - local.y : local.y,
      });
      near(flipped.x, plain.x, 1e-6);
      near(flipped.y, plain.y, 1e-6);
    }
    const frame = computeLayerFrame(mirrored, 0);
    const back = pageToLayerLocal(mirrored, frame.sampled, frame.corners.ne);
    near(back.x, mirrored.width, 1e-6);
    near(back.y, 0, 1e-6);
  }
});

test('six-way alignment uses the real visual AABB for a rotated and mirrored layer', () => {
  const layer = makeLayer({
    pivot: { x: 0.35, y: 0.7 },
    motion: motion({ staticAngle: 30, staticScale: 1.2 }),
    flipX: true,
  });
  const bounds = { x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };
  const cases = [
    ['left', 'x', 0],
    ['horizontal-center', 'x', (PAGE_WIDTH - layerVisualAabb(layer, 0).width) / 2],
    ['right', 'x', PAGE_WIDTH - layerVisualAabb(layer, 0).width],
    ['top', 'y', 0],
    ['vertical-center', 'y', (PAGE_HEIGHT - layerVisualAabb(layer, 0).height) / 2],
    ['bottom', 'y', PAGE_HEIGHT - layerVisualAabb(layer, 0).height],
  ] as const;
  for (const [align, axis, expected] of cases) {
    const updates = alignLayerPatches([layer], align, bounds, 0);
    assert.equal(updates.length, 1, align);
    const next = apply(layer, updates[0].patch);
    near(layerVisualAabb(next, 0)[axis], expected);
  }
});

test('multi-selection aligns to the union AABB by default and to the canvas on demand', () => {
  const layers = [
    makeLayer({ id: 'a', x: 100, y: 60, width: 120, height: 80 }),
    makeLayer({ id: 'b', x: 320, y: 200, width: 180, height: 140 }),
    makeLayer({ id: 'c', x: 640, y: 420, width: 90, height: 60 }),
  ];
  const union = unionVisualAabb(layers, 0)!;
  const groupBounds = arrangementBounds(layers, 'selection', PAGE_WIDTH, PAGE_HEIGHT, 0);
  near(groupBounds.x, union.x);
  near(groupBounds.width, union.width);
  const left = alignLayerPatches(layers, 'left', groupBounds, 0);
  let next = layers.map((layer) => {
    const update = left.find((item) => item.layerId === layer.id);
    return update ? apply(layer, update.patch) : layer;
  });
  for (const layer of next) near(layerVisualAabb(layer, 0).x, union.x);
  const canvasBounds = arrangementBounds(layers, 'canvas', PAGE_WIDTH, PAGE_HEIGHT, 0);
  near(canvasBounds.x, 0);
  near(canvasBounds.width, PAGE_WIDTH);
  const centered = alignLayerPatches(layers, 'horizontal-center', canvasBounds, 0);
  next = layers.map((layer) => {
    const update = centered.find((item) => item.layerId === layer.id);
    return update ? apply(layer, update.patch) : layer;
  });
  for (const layer of next) {
    const aabb = layerVisualAabb(layer, 0);
    near(aabb.x + aabb.width / 2, PAGE_WIDTH / 2);
  }
});

test('alignment is a no-op when the layer already sits on the baseline', () => {
  const layer = makeLayer({ x: 0, y: 0 });
  const bounds = { x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT };
  const already = alignLayerPatches([layer], 'left', bounds, 0);
  assert.equal(already.length, 0);
});

test('edge-to-edge distribution keeps the first and last layer and equalises gaps', () => {
  const layers = [
    makeLayer({ id: 'one', x: 0, y: 100, width: 100, height: 80 }),
    makeLayer({ id: 'two', x: 300, y: 100, width: 140, height: 80 }),
    makeLayer({ id: 'three', x: 700, y: 100, width: 80, height: 80 }),
  ];
  const updates = distributeLayerPatches(layers, 'horizontal', 0);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].layerId, 'two');
  const next = apply(layers[1], updates[0].patch);
  near(next.x, (100 + 700 - 140) / 2);
  near(next.x - 100, 700 - (next.x + next.width));
  // First and last are untouched.
  assert.equal(layers[0].x, 0);
  assert.equal(layers[2].x, 700);
});

test('distribution ignores locked members because the caller filters them out', () => {
  const all = [
    makeLayer({ id: 'locked', x: 120, y: 100, width: 50, height: 60 }),
    makeLayer({ id: 'one', x: 0, y: 100, width: 100, height: 80 }),
    makeLayer({ id: 'two', x: 300, y: 100, width: 140, height: 80 }),
    makeLayer({ id: 'three', x: 700, y: 100, width: 80, height: 80 }),
  ];
  const writable = all.filter((layer) => layer.id !== 'locked');
  const updates = distributeLayerPatches(writable, 'horizontal', 0);
  assert.equal(updates.length, 1);
  assert.ok(!updates.some((update) => update.layerId === 'locked'));
});

test('contain fits the visual box inside the artboard and centres it', () => {
  const layer = makeLayer({
    pivot: { x: 0.3, y: 0.7 },
    motion: motion({ staticAngle: 28 }),
    flipX: true,
  });
  const updates = fitLayerPatches([layer], 'contain', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.equal(updates.length, 1);
  const next = apply(layer, updates[0].patch);
  const aabb = layerVisualAabb(next, 0);
  assert.ok(aabb.x >= -0.02 && aabb.y >= -0.02);
  assert.ok(aabb.x + aabb.width <= PAGE_WIDTH + 0.02);
  assert.ok(aabb.y + aabb.height <= PAGE_HEIGHT + 0.02);
  near(aabb.x + aabb.width / 2, PAGE_WIDTH / 2, 0.05);
  near(aabb.y + aabb.height / 2, PAGE_HEIGHT / 2, 0.05);
  near(next.width / next.height, layer.width / layer.height, 0.005);
});

test('cover fills the unrotated artboard and centres on it', () => {
  const layer = makeLayer({ pivot: { x: 0.25, y: 0.7 } });
  const updates = fitLayerPatches([layer], 'cover', PAGE_WIDTH, PAGE_HEIGHT, 0);
  const next = apply(layer, updates[0].patch);
  const aabb = layerVisualAabb(next, 0);
  near(aabb.width, PAGE_WIDTH);
  near(aabb.height, PAGE_HEIGHT);
  near(aabb.x, 0, 0.05);
  near(aabb.y, 0, 0.05);
});

test('cover of a rotated and mirrored layer contains all four artboard corners', () => {
  const layer = makeLayer({
    pivot: { x: 0.2, y: 0.75 },
    motion: motion({ staticAngle: 33 }),
    flipX: true,
    flipY: true,
  });
  const updates = fitLayerPatches([layer], 'cover', PAGE_WIDTH, PAGE_HEIGHT, 0);
  const next = apply(layer, updates[0].patch);
  const sampled = sampleLayerEffects(next, 0);
  for (const corner of [
    { x: 0, y: 0 },
    { x: PAGE_WIDTH, y: 0 },
    { x: 0, y: PAGE_HEIGHT },
    { x: PAGE_WIDTH, y: PAGE_HEIGHT },
  ]) {
    const local = pageToLayerLocal(next, sampled, corner);
    assert.ok(local.x >= -0.05 && local.x <= next.width + 0.05, JSON.stringify(local));
    assert.ok(local.y >= -0.05 && local.y <= next.height + 0.05, JSON.stringify(local));
  }
});

test('group cover keeps one common factor instead of stacking full artboards', () => {
  const layers = [
    makeLayer({ id: 'a', x: 100, y: 100, width: 120, height: 80 }),
    makeLayer({ id: 'b', x: 400, y: 300, width: 160, height: 100 }),
  ];
  const updates = fitLayerPatches(layers, 'cover', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.equal(updates.length, 2);
  const next = layers.map((layer) =>
    apply(layer, updates.find((u) => u.layerId === layer.id)!.patch),
  );
  const union = unionVisualAabb(next, 0)!;
  // Cover may overflow one axis; it must cover both and stay centred.
  assert.ok(union.width >= PAGE_WIDTH - 2);
  assert.ok(union.height >= PAGE_HEIGHT - 2);
  near(union.x + union.width / 2, PAGE_WIDTH / 2, 2);
  near(union.y + union.height / 2, PAGE_HEIGHT / 2, 2);
  // Uniform factor: both layers grew by the same ratio.
  near(next[0].width / layers[0].width, next[1].width / layers[1].width, 0.01);
});

test('flip patches toggle each axis with one explicit group semantic', () => {
  const mixed = [makeLayer({ id: 'a', flipX: true }), makeLayer({ id: 'b' })];
  assert.deepEqual(flipLayerPatches(mixed, 'horizontal'), [
    { layerId: 'a', patch: { flipX: true } },
    { layerId: 'b', patch: { flipX: true } },
  ]);
  const allOn = [makeLayer({ id: 'a', flipX: true }), makeLayer({ id: 'b', flipX: true })];
  assert.deepEqual(flipLayerPatches(allOn, 'horizontal'), [
    { layerId: 'a', patch: { flipX: false } },
    { layerId: 'b', patch: { flipX: false } },
  ]);
});

test('export carries flip flags and never leaks author locks', () => {
  const service = new CommandService(createProject('翻转导出', PAGE_WIDTH, PAGE_HEIGHT));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'start.set', pageId });
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { flipX: true, flipY: true, pivot: { x: 0.3, y: 0.7 }, locked: true },
  });
  const result = buildExportWork(service.project, '0.3.0', '2026-12-07T00:00:00.000Z');
  assert.ok(result.book, JSON.stringify(result.issues));
  const exported = result.book!.pages[0].layers.find((layer) => layer.id === layerId)!;
  assert.equal(exported.flipX, true);
  assert.equal(exported.flipY, true);
  assert.deepEqual(exported.pivot, { x: 0.3, y: 0.7 });
  assert.equal('locked' in exported, false);
  assert.doesNotMatch(JSON.stringify(result.book), /"locked"/);
});

test('mirrored static resize pins the opposite edge through the signed scale', () => {
  const layer = makeLayer({
    x: 120,
    y: 90,
    width: 160,
    height: 90,
    pivot: { x: 0.25, y: 0.6 },
    motion: motion({ staticAngle: 30 }),
    flipX: true,
  });
  const before = computeLayerFrame(layer, 0);
  const sampled = sampleLayerEffects(layer, 0);
  const pointer = layerLocalToPage(layer, sampled, { x: 220, y: 45 });
  const result = solveStaticResize(layer, 0, 'e', pointer, { keepAspect: false });
  const next = apply(layer, result.patch);
  const after = computeLayerFrame(next, 0);
  near(after.handles.w.x, before.handles.w.x, 0.03);
  near(after.handles.w.y, before.handles.w.y, 0.03);
  near(result.patch.width!, 220, 0.05);
});

test('fitLayerPatches is idempotent on rotated layers and distributeLayerPatches keeps overlapping layers inside bounds', () => {
  const rotated = makeLayer({
    x: 120,
    y: 80,
    width: 300,
    height: 180,
    motion: motion({ staticAngle: 27 }),
  });
  const first = fitLayerPatches([rotated], 'contain', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.equal(first.length, 1);
  const fitted = apply(rotated, first[0].patch);
  const second = fitLayerPatches([fitted], 'contain', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.deepEqual(second, []);

  const wide = makeLayer({ id: 'w', x: 0, y: 50, width: 500, height: 80 });
  const mid = makeLayer({ id: 'm', x: 100, y: 50, width: 50, height: 80 });
  const right = makeLayer({ id: 'r', x: 200, y: 50, width: 100, height: 80 });
  const distUpdates = distributeLayerPatches([wide, mid, right], 'horizontal', 0);
  const map = new Map(distUpdates.map((u) => [u.layerId, u.patch]));
  for (const item of [wide, mid, right]) {
    const next = apply(item, map.get(item.id) ?? {});
    assert.ok(next.x >= 0 && next.x + next.width <= 500);
  }
});

test('fitLayerPatches scales fontSize and keeps natural height in sync for point text', () => {
  const pointText = makeLayer({
    id: 'pt-text',
    type: 'text',
    text: '林间来信',
    fontSize: 40,
    x: 100,
    y: 100,
    width: 200,
    height: 58,
    textStyle: { writingMode: 'horizontal', frameMode: 'point' },
  });
  const updates = fitLayerPatches([pointText], 'contain', PAGE_WIDTH, PAGE_HEIGHT, 0);
  assert.equal(updates.length, 1);
  const patch = updates[0].patch;
  assert.ok((patch.fontSize ?? 0) > pointText.fontSize, 'fontSize scales with contain factor');
  // Natural single-line height tracks the scaled fontSize (1.5 * fontSize) rather than staying at 58 or stretching to 720.
  assert.ok(
    Math.abs((patch.height ?? 0) - (patch.fontSize ?? 0) * 1.5) < 4,
    `point-text height ${patch.height} should track scaled fontSize ${patch.fontSize}`,
  );
});
