import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type Layer,
  type Motion,
  type Page,
  type TranslationKeyframe,
} from '../src/core/project.ts';
import {
  hasSpatialHandle,
  nearestSpatialParameter,
  sampleSpatialCubic,
  spatialCurveFor,
  spatialCurveLength,
  spatialFractionAtParameter,
  spatialParameterAtFraction,
  splitSpatialCurve,
  type SpatialCubic,
  type SpatialPoint,
} from '../src/core/spatial-motion.ts';
import {
  moveKeyframes,
  normalizeLegacyMotionDelay,
  sampleLayerEffects,
  setPropertyValueAt,
} from '../src/core/effects.ts';
import { captureClipboard } from '../src/core/timeline-clipboard.ts';
import { buildExportWork } from '../src/core/export-work.ts';
import { sampleMotion, setMotionTranslationAt } from '../src/core/timeline.ts';

function makeLayer(patch: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'text',
    x: 100,
    y: 200,
    width: 400,
    height: 300,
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
    text: '路径',
    assetId: undefined,
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...patch,
  } as Layer;
}

function makeMotion(translate: TranslationKeyframe[], patch: Partial<Motion> = {}): Motion {
  return { delay: 0, duration: 2, rotation: [], translate, scale: [], ...patch };
}

function apply(layer: Layer, patch: Partial<Layer>): Layer {
  return { ...layer, ...patch } as Layer;
}

function distance(a: SpatialPoint, b: SpatialPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Polyline estimate of the arc length between two raw parameters. */
function arcBetween(curve: SpatialCubic, from: number, to: number, steps = 200): number {
  let total = 0;
  let previous = sampleSpatialCubic(curve, from);
  for (let step = 1; step <= steps; step += 1) {
    const point = sampleSpatialCubic(curve, from + ((to - from) * step) / steps);
    total += distance(previous, point);
    previous = point;
  }
  return total;
}

function near(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${expected} ± ${tolerance}, received ${actual}`,
  );
}

function nearPoint(actual: SpatialPoint, expected: SpatialPoint, tolerance = 1e-6): void {
  near(actual.x, expected.x, tolerance);
  near(actual.y, expected.y, tolerance);
}

/** Symmetric arch: P0 (0,0) -> P1 (0,200) -> P2 (200,200) -> P3 (200,0). */
const ARCH_KEYS: TranslationKeyframe[] = [
  { at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 200 } },
  { at: 2, x: 200, y: 0, inHandle: { dx: 0, dy: 200 } },
];
const ARCH: SpatialCubic = [
  { x: 0, y: 0 },
  { x: 0, y: 200 },
  { x: 200, y: 200 },
  { x: 200, y: 0 },
];

test('spatialCurveFor treats absent, null and zero handles as a straight segment', () => {
  assert.equal(spatialCurveFor({ at: 0, x: 0, y: 0 }, { at: 1, x: 10, y: 10 }), null);
  assert.equal(
    spatialCurveFor(
      { at: 0, x: 0, y: 0, outHandle: null },
      { at: 1, x: 10, y: 10, inHandle: null },
    ),
    null,
  );
  assert.equal(
    spatialCurveFor(
      { at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 0 } },
      { at: 1, x: 10, y: 10, inHandle: { dx: 0, dy: 0 } },
    ),
    null,
  );
  assert.equal(hasSpatialHandle({ at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 0 } }), false);
  assert.equal(hasSpatialHandle({ at: 0, x: 0, y: 0, outHandle: null }), false);
  assert.equal(hasSpatialHandle({ at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 1 } }), true);
});

test('spatialCurveFor pins control points to the key plus its own handle', () => {
  const left: TranslationKeyframe = { at: 0, x: 10, y: 20, outHandle: { dx: 30, dy: -40 } };
  const right: TranslationKeyframe = { at: 1, x: 100, y: 200, inHandle: { dx: -50, dy: 60 } };
  assert.deepEqual(spatialCurveFor(left, right), [
    { x: 10, y: 20 },
    { x: 40, y: -20 },
    { x: 50, y: 260 },
    { x: 100, y: 200 },
  ]);
});

test('legacy straight sampling keeps the original easing, hold and delay behaviour', () => {
  const linear = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 2, x: 200, y: 100 },
    ]),
  });
  assert.deepEqual([sampleLayerEffects(linear, 1).x, sampleLayerEffects(linear, 1).y], [100, 50]);
  assert.deepEqual([sampleLayerEffects(linear, 0).x, sampleLayerEffects(linear, 0).y], [0, 0]);
  assert.deepEqual([sampleLayerEffects(linear, 2).x, sampleLayerEffects(linear, 2).y], [200, 100]);
  assert.deepEqual([sampleLayerEffects(linear, 9).x, sampleLayerEffects(linear, 9).y], [200, 100]);

  const eased = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'ease-out' },
      { at: 2, x: 200, y: 100 },
    ]),
  });
  // ease-out(0.5) = 1 - (1 - 0.5)^3 = 0.875.
  near(sampleLayerEffects(eased, 1).x, 175);
  near(sampleLayerEffects(eased, 1).y, 87.5);

  const held = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'hold' },
      { at: 2, x: 200, y: 100 },
    ]),
  });
  near(sampleLayerEffects(held, 1.999).x, 0);
  near(sampleLayerEffects(held, 1.999).y, 0);
  near(sampleLayerEffects(held, 2).x, 200);
  near(sampleLayerEffects(held, 2).y, 100);

  const delayed = makeLayer({
    motion: makeMotion(
      [
        { at: 0, x: 0, y: 0 },
        { at: 2, x: 200, y: 100 },
      ],
      { delay: 0.5 },
    ),
  });
  near(sampleLayerEffects(delayed, 0.25).x, 0);
  near(sampleLayerEffects(delayed, 1.5).x, 100);
});

test('null and zero handles sample exactly like a handle-less track', () => {
  const plain = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'ease-in-out' },
      { at: 2, x: 200, y: 100 },
    ]),
  });
  const zeroed = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'ease-in-out', outHandle: { dx: 0, dy: 0 }, inHandle: null },
      { at: 2, x: 200, y: 100, inHandle: { dx: 0, dy: 0 }, outHandle: null },
    ]),
  });
  for (const at of [0, 0.25, 0.7, 1, 1.5, 2]) {
    const left = sampleLayerEffects(plain, at);
    const right = sampleLayerEffects(zeroed, at);
    assert.equal(right.x, left.x, `x at ${at}`);
    assert.equal(right.y, left.y, `y at ${at}`);
  }
});

test('handled segment follows the arc-length eased cubic without endpoint drift', () => {
  const layer = makeLayer({ motion: makeMotion(ARCH_KEYS) });
  const start = sampleLayerEffects(layer, 0);
  assert.deepEqual([start.x, start.y], [0, 0]);
  const half = sampleLayerEffects(layer, 1);
  nearPoint(half, { x: 100, y: 150 }, 1e-6);
  const end = sampleLayerEffects(layer, 2);
  assert.deepEqual([end.x, end.y], [200, 0]);
  // Before the first and after the last key the end pose is held exactly.
  const before = sampleLayerEffects(layer, -0.5);
  assert.deepEqual([before.x, before.y], [0, 0]);
  const after = sampleLayerEffects(layer, 4);
  assert.deepEqual([after.x, after.y], [200, 0]);

  const quarter = sampleLayerEffects(layer, 0.5);
  assert.notEqual(quarter.y, 0);
  assert.ok(quarter.y < 150);
});

test('hold easing with handles keeps the start pose then jumps to the end pose', () => {
  const layer = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'hold', outHandle: { dx: 0, dy: 200 } },
      { at: 2, x: 200, y: 0, inHandle: { dx: 0, dy: 200 } },
    ]),
  });
  near(sampleLayerEffects(layer, 1.999).x, 0);
  near(sampleLayerEffects(layer, 1.999).y, 0);
  near(sampleLayerEffects(layer, 2).x, 200);
  near(sampleLayerEffects(layer, 2).y, 0);
});

test('arc-length samples keep near-equal spacing on a curved segment', () => {
  const total = spatialCurveLength(ARCH);
  assert.ok(total > 200 && total < 400, `unexpected arch length ${total}`);
  const points: SpatialPoint[] = [];
  for (let step = 0; step <= 10; step += 1) {
    const parameter = spatialParameterAtFraction(ARCH, step / 10);
    assert.ok(parameter >= 0 && parameter <= 1);
    points.push(sampleSpatialCubic(ARCH, parameter));
  }
  const spacing = points.slice(1).map((point, index) => distance(point, points[index]));
  const expected = total / 10;
  for (const gap of spacing) near(gap, expected, expected * 0.05);
  // The samples must cut equal ARC lengths, not merely equal chords.
  const parameters = points.map((_, index) => spatialParameterAtFraction(ARCH, index / 10));
  for (let index = 1; index < parameters.length; index += 1) {
    near(arcBetween(ARCH, parameters[index - 1], parameters[index]), expected, expected * 0.005);
  }
  // Raw parameter sampling is deliberately non-uniform on the same curve.
  const raw = [0, 0.25, 0.5, 0.75, 1].map((parameter) => sampleSpatialCubic(ARCH, parameter));
  const rawSpacing = raw.slice(1).map((point, index) => distance(point, raw[index]));
  assert.ok(Math.max(...rawSpacing) - Math.min(...rawSpacing) > expected * 0.05);
});

test('arc-length fraction and parameter inversion are consistent and bounded', () => {
  for (let step = 0; step <= 8; step += 1) {
    const parameter = step / 8;
    const fraction = spatialFractionAtParameter(ARCH, parameter);
    assert.ok(fraction >= 0 && fraction <= 1);
    near(spatialParameterAtFraction(ARCH, fraction), parameter, 1e-3);
  }
  assert.equal(spatialFractionAtParameter(ARCH, -1), 0);
  assert.equal(spatialFractionAtParameter(ARCH, 2), 1);
  assert.equal(spatialParameterAtFraction(ARCH, -1), 0);
  assert.equal(spatialParameterAtFraction(ARCH, 2), 1);
});

test('high-curvature and reversed loops stay finite, monotone and deterministic', () => {
  const loop: SpatialCubic = [
    { x: 0, y: 0 },
    { x: 600, y: -400 },
    { x: -600, y: 400 },
    { x: 0, y: 0 },
  ];
  const reversed: SpatialCubic = [
    { x: 0, y: 0 },
    { x: -600, y: 400 },
    { x: 600, y: -400 },
    { x: 0, y: 0 },
  ];
  for (const curve of [loop, reversed]) {
    nearPoint(sampleSpatialCubic(curve, 0), curve[0]);
    nearPoint(sampleSpatialCubic(curve, 1), curve[3]);
    let previous = -1;
    for (let step = 0; step <= 20; step += 1) {
      const fraction = step / 20;
      const parameter = spatialParameterAtFraction(curve, fraction);
      assert.ok(Number.isFinite(parameter) && parameter >= 0 && parameter <= 1);
      const point = sampleSpatialCubic(curve, parameter);
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
      const measured = spatialFractionAtParameter(curve, parameter);
      assert.ok(measured >= previous - 1e-9, 'fraction must not run backwards');
      previous = measured;
      const repeat = spatialParameterAtFraction(curve, fraction);
      assert.equal(repeat, parameter);
    }
    // The loop is symmetric, so its half parameter sits at half its length.
    near(spatialFractionAtParameter(curve, 0.5), 0.5, 1e-6);
  }
});

test('collinear back-tracking curves still measure their real travel', () => {
  const outAndBack: SpatialCubic = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: -200, y: 0 },
    { x: 0, y: 0 },
  ];
  const travel = spatialCurveLength(outAndBack);
  // The x excursion peaks around ±57.7 px, so the real travel is ~231 px rather
  // than the zero-length chord a purely geometric flatness test would report.
  assert.ok(travel > 200 && travel < 300, `unexpected travel ${travel}`);
  near(spatialFractionAtParameter(outAndBack, 0.5), 0.5, 1e-6);
  near(spatialParameterAtFraction(outAndBack, 0.5), 0.5, 1e-3);
});

test('uneven straight parameterization keeps arc-length speed', () => {
  const uneven: SpatialCubic = [
    { x: 0, y: 0 },
    { x: 90, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 0 },
  ];
  near(spatialCurveLength(uneven), 100, 1e-6);
  // B(0.5).x = 83.75, so half of the parameter is far past half of the travel.
  near(spatialFractionAtParameter(uneven, 0.5), 0.8375, 1e-6);
  nearPoint(
    sampleSpatialCubic(uneven, spatialParameterAtFraction(uneven, 0.5)),
    { x: 50, y: 0 },
    0.05,
  );
});

test('zero-length curves answer finitely instead of NaN', () => {
  const dot: SpatialCubic = [
    { x: 100, y: 100 },
    { x: 100, y: 100 },
    { x: 100, y: 100 },
    { x: 100, y: 100 },
  ];
  assert.ok(spatialCurveLength(dot) <= 1e-9);
  nearPoint(sampleSpatialCubic(dot, 0.4), { x: 100, y: 100 });
  assert.ok(Number.isFinite(spatialFractionAtParameter(dot, 0.4)));
  assert.ok(Number.isFinite(spatialParameterAtFraction(dot, 0.4)));
  assert.ok(Number.isFinite(nearestSpatialParameter(dot, { x: 100, y: 100 })));

  const sliver: SpatialCubic = [
    { x: 0, y: 0 },
    { x: 1e-9, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  for (const fraction of [0, 0.5, 1]) {
    const parameter = spatialParameterAtFraction(sliver, fraction);
    assert.ok(Number.isFinite(parameter) && parameter >= 0 && parameter <= 1);
  }
});

test('splitSpatialCurve is an exact de Casteljau shape split', () => {
  const { left, right } = splitSpatialCurve(ARCH, 0.37);
  nearPoint(left[0], ARCH[0], 1e-9);
  nearPoint(right[3], ARCH[3], 1e-9);
  nearPoint(left[3], right[0], 1e-9);
  nearPoint(left[3], sampleSpatialCubic(ARCH, 0.37), 1e-9);
  for (let step = 0; step <= 10; step += 1) {
    const local = step / 10;
    nearPoint(sampleSpatialCubic(left, local), sampleSpatialCubic(ARCH, 0.37 * local), 1e-9);
    nearPoint(
      sampleSpatialCubic(right, local),
      sampleSpatialCubic(ARCH, 0.37 + (1 - 0.37) * local),
      1e-9,
    );
  }
  near(spatialCurveLength(left) + spatialCurveLength(right), spatialCurveLength(ARCH), 1);
});

test('nearestSpatialParameter finds one closest parameter on multi-bend curves', () => {
  const target = sampleSpatialCubic(ARCH, 0.42);
  near(nearestSpatialParameter(ARCH, target), 0.42, 2e-3);
  // A point just off the first endpoint stays at the start of the curve.
  const start = nearestSpatialParameter(ARCH, { x: -2, y: 0 });
  assert.ok(start < 0.02, `expected the start parameter, received ${start}`);
  // A loop visits the origin three times; any answer must be a real closest point.
  const loop: SpatialCubic = [
    { x: 0, y: 0 },
    { x: 300, y: -300 },
    { x: -300, y: 300 },
    { x: 0, y: 0 },
  ];
  const parameter = nearestSpatialParameter(loop, { x: 1, y: 1 });
  assert.ok(parameter >= 0 && parameter <= 1);
  assert.ok(distance(sampleSpatialCubic(loop, parameter), { x: 1, y: 1 }) < 2);
});

test('ellipse quarters built with the 0.55228 handle stay on the ellipse', () => {
  const kappa = 0.5522847498307936;
  const rx = 200;
  const ry = 100;
  const quarters: SpatialCubic[] = [
    [
      { x: rx, y: 0 },
      { x: rx, y: ry * kappa },
      { x: rx * kappa, y: ry },
      { x: 0, y: ry },
    ],
    [
      { x: 0, y: ry },
      { x: -rx * kappa, y: ry },
      { x: -rx, y: ry * kappa },
      { x: -rx, y: 0 },
    ],
    [
      { x: -rx, y: 0 },
      { x: -rx, y: -ry * kappa },
      { x: -rx * kappa, y: -ry },
      { x: 0, y: -ry },
    ],
    [
      { x: 0, y: -ry },
      { x: rx * kappa, y: -ry },
      { x: rx, y: -ry * kappa },
      { x: rx, y: 0 },
    ],
  ];
  let total = 0;
  for (const curve of quarters) {
    total += spatialCurveLength(curve);
    for (let step = 0; step <= 8; step += 1) {
      const point = sampleSpatialCubic(curve, spatialParameterAtFraction(curve, step / 8));
      const radius = (point.x / rx) ** 2 + (point.y / ry) ** 2;
      near(radius, 1, 1e-3);
    }
  }
  // Ramanujan's ellipse perimeter sits within 0.1% of the four-quarter sum.
  const h = ((rx - ry) / (rx + ry)) ** 2;
  const perimeter = Math.PI * (rx + ry) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
  near(total, perimeter, perimeter * 0.001);
});

test('layer.patch, undo, save and export keep the spatial handles', () => {
  const service = new CommandService(createProject('空间轨道', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '轨道页' }).id!;
  service.execute({ type: 'start.set', pageId });
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const revision = service.project.revision;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { motion: makeMotion(ARCH_KEYS), duration: 2 },
  });
  assert.equal(service.project.revision, revision + 1, 'one patch, one revision');

  const layer = () =>
    service.project.pages.flatMap((page) => page.layers).find((item) => item.id === layerId)!;
  nearPoint(sampleLayerEffects(layer(), 1), { x: 100, y: 150 }, 1e-6);

  // Out-of-schema handles are refused before they can be stored.
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: {
          motion: makeMotion([
            { at: 0, x: 0, y: 0, outHandle: { dx: 10001, dy: 0 } },
            { at: 2, x: 200, y: 0 },
          ]),
        },
      }),
    /INVALID_COMMAND/,
  );

  // Save (schema round-trip) keeps the exact handle payload.
  const saved = validateProject(JSON.parse(JSON.stringify(service.project)));
  const savedLayer = saved.pages
    .flatMap((page) => page.layers)
    .find((item) => item.id === layerId)!;
  assert.deepEqual(savedLayer.motion!.translate, ARCH_KEYS);
  nearPoint(sampleLayerEffects(savedLayer, 1), { x: 100, y: 150 }, 1e-6);

  // Export passes the whole motion through untouched.
  const work = buildExportWork(service.project, '0.3.0', '2026-12-08T00:00:00.000Z');
  assert.equal(work.issues.filter((issue) => issue.severity === 'error').length, 0);
  const exported = work.book!.pages[0].layers.find((item) => item.id === layerId)!;
  assert.deepEqual(exported.motion!.translate, ARCH_KEYS);

  // One undo restores the pre-patch motion, handles included.
  service.undo();
  assert.equal(layer().motion, null);
  service.redo();
  assert.deepEqual(layer().motion!.translate, ARCH_KEYS);
});

test('existing position edits and delayed migration preserve the handles', () => {
  const layer = makeLayer({ motion: makeMotion(ARCH_KEYS) });
  // Editing the value of an existing key keeps both of its handles.
  const edited = apply(layer, setPropertyValueAt(layer, 'position', { x: 150, y: 40 }, 0));
  const editedKeys = edited.motion!.translate;
  assert.deepEqual(editedKeys[0].outHandle, { dx: 0, dy: 200 });
  assert.deepEqual(editedKeys[1].inHandle, { dx: 0, dy: 200 });
  assert.deepEqual([editedKeys[0].x, editedKeys[0].y], [150 - layer.x, 40 - layer.y]);

  const moved = apply(layer, moveKeyframes(layer, [{ property: 'position', at: 2 }], -0.5));
  assert.deepEqual(moved.motion!.translate[1].inHandle, { dx: 0, dy: 200 });
  assert.equal(moved.motion!.translate[1].at, 1.5);

  const delayed = makeLayer({
    motion: makeMotion(ARCH_KEYS, { delay: 0.5 }),
  });
  const migrated = apply(delayed, normalizeLegacyMotionDelay(delayed));
  assert.equal(migrated.motion!.delay, 0);
  const shifted = migrated.motion!.translate;
  assert.deepEqual(shifted.find((key) => key.at === 0.5)!.outHandle, { dx: 0, dy: 200 });
  assert.deepEqual(shifted.find((key) => key.at === 2.5)!.inHandle, { dx: 0, dy: 200 });
  // The delay migration only shifts time; the same page time keeps the same pose.
  nearPoint(sampleLayerEffects(migrated, 1.5), { x: 100, y: 150 }, 1e-6);
  nearPoint(sampleLayerEffects(migrated, 2.5), { x: 200, y: 0 }, 1e-6);
});

test('clipboard capture and paste keep the spatial handles', () => {
  const service = new CommandService(createProject('剪贴板轨道', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '轨道页' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { motion: makeMotion(ARCH_KEYS), duration: 2 },
  });
  const page = (): Page => service.project.pages.find((item) => item.id === pageId)!;
  const clipboard = captureClipboard(page(), service.project.id, [{ kind: 'layer', id: layerId }])!;
  const entry = clipboard.entries[0];
  assert.equal(entry.kind, 'layer');
  if (entry.kind !== 'layer') return;
  assert.deepEqual(entry.layer.motion!.translate, ARCH_KEYS);

  service.execute({ type: 'clips.paste', pageId, at: 8, clipboard });
  const pasted = page().layers.find((item) => item.id !== layerId)!;
  assert.deepEqual(pasted.motion!.translate, ARCH_KEYS);
  nearPoint(sampleLayerEffects(pasted, 9), { x: 100, y: 150 }, 1e-6);
});

test('core/timeline sampleMotion honors spatial bezier handles and setMotionTranslationAt preserves them', () => {
  const motion = makeMotion(ARCH_KEYS);
  const mid = sampleMotion(motion, 1);
  nearPoint({ x: mid.x, y: mid.y }, { x: 100, y: 150 }, 1e-6);
  const updated = setMotionTranslationAt(motion, 0, 12, 24);
  assert.deepEqual(updated.translate[0].outHandle, ARCH_KEYS[0].outHandle);
  assert.equal(updated.translate[0].x, 12);
  assert.equal(updated.translate[0].y, 24);
});
