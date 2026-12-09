import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  PAGE_TIME_LIMIT,
  createProject,
  validateProject,
  type Layer,
  type Motion,
  type TranslationKeyframe,
} from '../src/core/project.ts';
import {
  sampleSpatialCubic,
  spatialCurveFor,
  spatialFractionAtParameter,
  type SpatialCubic,
  type SpatialPoint,
} from '../src/core/spatial-motion.ts';
import {
  appendMotionPathPoint,
  createMotionShape,
  insertMotionPathPoint,
  motionPathInsertBlocker,
  motionPathOrigin,
  motionPathPointToLocal,
  moveMotionPathHandle,
  moveMotionPathPoint,
  toggleMotionPathPoint,
} from '../src/core/motion-path-edit.ts';
import { isMotionPathTool, isPageTool, pathShapeKindForTool } from '../src/ui/page-tools.ts';
import { sampleMotionPathForEditing } from '../src/core/canvas-geometry.ts';
import {
  sampleLayerEffects,
  samplePropertyCurve,
  samplePropertyReadoutAt,
} from '../src/core/effects.ts';

const KAPPA = (4 * (Math.sqrt(2) - 1)) / 3;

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

/** Page origin of the layer pivot for the default makeLayer fixture. */
const ORIGIN = { x: 300, y: 350 };

function local(point: SpatialPoint): SpatialPoint {
  return { x: point.x - ORIGIN.x, y: point.y - ORIGIN.y };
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

function nearHandle(actual: unknown, expected: SpatialPoint, tolerance = 1e-6): void {
  assert.ok(actual && typeof actual === 'object', 'expected a handle');
  near((actual as SpatialPoint).x ?? (actual as { dx: number }).dx, expected.x, tolerance);
  near((actual as SpatialPoint).y ?? (actual as { dy: number }).dy, expected.y, tolerance);
}

function startsAt(pair: readonly TranslationKeyframe[]): SpatialCubic {
  const curve = spatialCurveFor(pair[0], pair[1]);
  assert.ok(curve, 'expected a handled curve');
  return curve;
}

test('append creates the first key at the playhead local time and keeps every other channel', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 6,
    motion: {
      delay: 0.5,
      duration: 2,
      rotation: [{ at: 0.5, angle: 10 }],
      translate: [],
      scale: [{ at: 0.4, value: 2, valueY: 3 }],
      uniformScale: false,
      staticScale: 1.5,
      staticScaleY: 1.2,
      staticAngle: 3,
    },
  });
  const motion = appendMotionPathPoint(layer, 2, { x: 430, y: 330 });
  assert.ok(motion, 'expected a motion draft');
  assert.equal(motion.translate.length, 1);
  const key = motion.translate[0];
  assert.equal(key.at, 0.5, 'page 2 - appearAt 1 - delay 0.5');
  assert.deepEqual([key.x, key.y], [130, -20]);
  assert.equal(Object.hasOwn(key, 'inHandle'), false);
  assert.equal(Object.hasOwn(key, 'outHandle'), false);
  assert.equal(motion.enabled, true);
  assert.equal(motion.delay, 0.5);
  assert.equal(motion.duration, 2);
  assert.deepEqual(motion.rotation, [{ at: 0.5, angle: 10 }]);
  assert.deepEqual(motion.scale, [{ at: 0.4, value: 2, valueY: 3 }]);
  assert.equal(motion.uniformScale, false);
  assert.equal(motion.staticScale, 1.5);
  assert.equal(motion.staticScaleY, 1.2);
  assert.equal(motion.staticAngle, 3);
  assert.equal(layer.motion!.translate.length, 0, 'the source layer is never mutated');
});

test('append falls back to the last key plus half a second and follows a later playhead', () => {
  const layer = makeLayer({
    duration: 10,
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 2, x: 10, y: 0 },
    ]),
  });
  const before = appendMotionPathPoint(layer, 1, { x: 400, y: 350 });
  assert.ok(before);
  assert.equal(before.translate.at(-1)!.at, 2.5);
  const shortlyAfter = appendMotionPathPoint(layer, 2.25, { x: 400, y: 350 });
  assert.equal(shortlyAfter?.translate.at(-1)?.at, 2.25);
  const after = appendMotionPathPoint(layer, 4, { x: 400, y: 350 });
  assert.ok(after);
  assert.equal(after.translate.at(-1)!.at, 4);
  assert.equal(after.duration, 4, 'motion.duration grows to the last frame when needed');
});

test('append clamps to a finite clip, respects the page tail and stops at 64 frames', () => {
  const finite = makeLayer({
    duration: 2,
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 1.999, x: 10, y: 0 },
    ]),
  });
  const clamped = appendMotionPathPoint(finite, 5, { x: 400, y: 350 });
  assert.ok(clamped);
  assert.equal(clamped.translate.at(-1)!.at, 2);
  const full = appendMotionPathPoint(
    { ...finite, motion: { ...finite.motion!, translate: clamped.translate } },
    6,
    { x: 400, y: 350 },
  );
  assert.equal(full, null, 'no millisecond left before the clip end');

  const open = makeLayer({
    duration: null,
    motion: makeMotion(
      [
        { at: 0, x: 0, y: 0 },
        { at: PAGE_TIME_LIMIT - 1, x: 10, y: 0 },
      ],
      { duration: PAGE_TIME_LIMIT - 1 },
    ),
  });
  const tail = appendMotionPathPoint(open, PAGE_TIME_LIMIT, { x: 400, y: 350 });
  assert.ok(tail);
  assert.equal(tail.translate.at(-1)!.at, PAGE_TIME_LIMIT);
  assert.equal(
    appendMotionPathPoint({ ...open, motion: tail }, PAGE_TIME_LIMIT + 10, { x: 400, y: 350 }),
    null,
  );

  const capped = makeLayer({
    motion: makeMotion(
      Array.from({ length: 64 }, (_, index) => ({ at: index * 0.05, x: 0, y: 0 })),
      { duration: 3.2 },
    ),
  });
  assert.equal(appendMotionPathPoint(capped, 20, { x: 400, y: 350 }), null);
  assert.equal(motionPathInsertBlocker(capped, 0), 'no-space');
  assert.equal(insertMotionPathPoint(capped, 0, 0.5), null);
  assert.equal(capped.motion!.translate.length, 64, 'the old frames are never silently dropped');
});

test('append turns a drag vector into mirrored handles inside the symmetric limit', () => {
  const layer = makeLayer();
  const dragged = appendMotionPathPoint(layer, 0, { x: 400, y: 350 }, { dx: 50, dy: -30 });
  assert.ok(dragged);
  assert.deepEqual(dragged.translate[0].outHandle, { dx: 50, dy: -30 });
  assert.deepEqual(dragged.translate[0].inHandle, { dx: -50, dy: 30 });

  const clamped = appendMotionPathPoint(layer, 0, { x: 400, y: 350 }, { dx: 20000, dy: -20000 });
  assert.ok(clamped);
  assert.deepEqual(clamped.translate[0].outHandle, { dx: 10000, dy: -10000 });
  assert.deepEqual(clamped.translate[0].inHandle, { dx: -10000, dy: 10000 });

  const sharp = appendMotionPathPoint(layer, 0, { x: 400, y: 350 }, { dx: 0, dy: 0 });
  assert.ok(sharp);
  assert.equal(Object.hasOwn(sharp.translate[0], 'outHandle'), false);
});

test('move keeps the moved key time and its relative handles', () => {
  const layer = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 200 } },
      {
        at: 2,
        x: 200,
        y: 0,
        inHandle: { dx: 0, dy: 200 },
        outHandle: { dx: 100, dy: 0 },
      },
    ]),
  });
  const moved = moveMotionPathPoint(layer, 1, { x: 450, y: 250 });
  assert.ok(moved);
  assert.deepEqual([moved.translate[1].x, moved.translate[1].y], [150, -100]);
  assert.equal(moved.translate[1].at, 2);
  assert.deepEqual(moved.translate[1].inHandle, { dx: 0, dy: 200 });
  assert.deepEqual(moved.translate[1].outHandle, { dx: 100, dy: 0 });
  assert.equal(moveMotionPathPoint(layer, 9, { x: 0, y: 0 }), null);
  assert.equal(moveMotionPathPoint(layer, 1, { x: 500, y: 350 }), null, 'same place, no diff');
});

test('handle drags mirror by default, keep the other side when broken and clamp at 10000', () => {
  const layer = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, inHandle: { dx: -10, dy: 0 }, outHandle: { dx: 10, dy: 0 } },
    ]),
  });
  const mirrored = moveMotionPathHandle(layer, 0, 'out', { dx: 30, dy: 40 });
  assert.ok(mirrored);
  assert.deepEqual(mirrored.translate[0].outHandle, { dx: 30, dy: 40 });
  assert.deepEqual(mirrored.translate[0].inHandle, { dx: -30, dy: -40 });

  const broken = moveMotionPathHandle(layer, 0, 'out', { dx: -5, dy: 7 }, true);
  assert.ok(broken);
  assert.deepEqual(broken.translate[0].outHandle, { dx: -5, dy: 7 });
  assert.deepEqual(broken.translate[0].inHandle, { dx: -10, dy: 0 }, 'Alt keeps the other side');

  const absolute = moveMotionPathHandle(layer, 0, 'out', { x: ORIGIN.x + 30, y: ORIGIN.y + 40 });
  assert.ok(absolute);
  assert.deepEqual(absolute.translate[0].outHandle, { dx: 30, dy: 40 });

  const clamped = moveMotionPathHandle(layer, 0, 'out', { dx: 50000, dy: -50000 });
  assert.ok(clamped);
  assert.deepEqual(clamped.translate[0].outHandle, { dx: 10000, dy: -10000 });
  assert.deepEqual(clamped.translate[0].inHandle, { dx: -10000, dy: 10000 });

  assert.equal(moveMotionPathHandle(layer, 0, 'out', { dx: 10, dy: 0 }), null);
  assert.ok(moveMotionPathHandle(layer, 0, 'out', { dx: 30, dy: 40 }, true));
});

test('toggle turns a smooth key sharp and rebuilds a smooth key from the neighbour trend', () => {
  const smooth = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 1, x: 100, y: 50, inHandle: { dx: -20, dy: -10 }, outHandle: { dx: 20, dy: 10 } },
      { at: 2, x: 200, y: 0 },
    ]),
  });
  const sharpened = toggleMotionPathPoint(smooth, 1);
  assert.ok(sharpened);
  assert.equal(sharpened.translate[1].inHandle, null);
  assert.equal(sharpened.translate[1].outHandle, null);

  const corner = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 1, x: 50, y: 0 },
      { at: 2, x: 100, y: 0 },
    ]),
  });
  const smoothed = toggleMotionPathPoint(corner, 1);
  assert.ok(smoothed);
  const out = smoothed.translate[1].outHandle!;
  const inward = smoothed.translate[1].inHandle!;
  near(out.dx, 50 / 3, 1e-6);
  near(out.dy, 0, 1e-6);
  near(inward.dx, -50 / 3, 1e-6);
  near(inward.dy, 0, 1e-6);

  const first = toggleMotionPathPoint(corner, 0);
  assert.ok(first);
  assert.ok(first.translate[0].outHandle && first.translate[0].inHandle);
  near(first.translate[0].inHandle!.dx, -first.translate[0].outHandle!.dx);
  near(first.translate[0].inHandle!.dy, -first.translate[0].outHandle!.dy);

  const single = toggleMotionPathPoint(
    makeLayer({ motion: makeMotion([{ at: 0, x: 10, y: 20 }]) }),
    0,
  );
  assert.ok(single);
  assert.deepEqual(single.translate[0].outHandle, { dx: 50, dy: 0 });
  assert.deepEqual(single.translate[0].inHandle, { dx: -50, dy: 0 });
});

test('insert splits a spatial curve with exact de Casteljau geometry and arc-length time', () => {
  const arch: TranslationKeyframe[] = [
    { at: 0, x: 0, y: 0, outHandle: { dx: 0, dy: 200 } },
    { at: 2, x: 200, y: 0, inHandle: { dx: 0, dy: 200 } },
  ];
  const layer = makeLayer({
    motion: makeMotion(arch, { rotation: [{ at: 0, angle: 4 }], scale: [{ at: 0, value: 2 }] }),
  });
  const original = startsAt(arch);
  const motion = insertMotionPathPoint(layer, 0, 0.4);
  assert.ok(motion);
  assert.equal(motion.translate.length, 3);
  const [left, inserted, right] = motion.translate;
  const split = sampleSpatialCubic(original, 0.4);
  nearPoint({ x: inserted.x, y: inserted.y }, split, 1e-9);
  near(inserted.at, 2 * spatialFractionAtParameter(original, 0.4), 0.0011);
  assert.ok(inserted.at > left.at && inserted.at < right.at);

  nearHandle(left.outHandle, { x: 0, y: 80 }, 1e-9);
  nearHandle(right.inHandle, { x: 0, y: 120 }, 1e-9);
  nearHandle(inserted.inHandle, { x: -38.4, y: -16 }, 1e-9);
  nearHandle(inserted.outHandle, { x: 57.6, y: 24 }, 1e-9);
  assert.equal(inserted.easing, undefined);

  const leftCurve = startsAt([left, inserted]);
  const rightCurve = startsAt([inserted, right]);
  for (let step = 0; step <= 10; step += 1) {
    const part = step / 10;
    nearPoint(sampleSpatialCubic(leftCurve, part), sampleSpatialCubic(original, part * 0.4), 1e-9);
    nearPoint(
      sampleSpatialCubic(rightCurve, part),
      sampleSpatialCubic(original, 0.4 + 0.6 * part),
      1e-9,
    );
  }
  assert.deepEqual(motion.rotation, layer.motion!.rotation);
  assert.deepEqual(motion.scale, layer.motion!.scale);
});

test('insert keeps a legacy straight line straight and reports hold or missing segments', () => {
  const line = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 4, x: 100, y: 0 },
    ]),
  });
  const inserted = insertMotionPathPoint(line, 0, 0.25);
  assert.ok(inserted);
  assert.equal(inserted.translate.length, 3);
  assert.deepEqual([inserted.translate[1].x, inserted.translate[1].y], [25, 0]);
  assert.equal(inserted.translate[1].at, 1);
  assert.equal(inserted.translate[1].inHandle ?? null, null);
  assert.equal(inserted.translate[1].outHandle ?? null, null);
  assert.equal(inserted.translate[0].outHandle ?? null, null);
  assert.equal(inserted.translate[2].inHandle ?? null, null);

  const hold = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0, easing: 'hold' },
      { at: 4, x: 100, y: 0 },
    ]),
  });
  assert.equal(motionPathInsertBlocker(hold, 0), 'hold');
  assert.equal(insertMotionPathPoint(hold, 0, 0.5), null);

  const tight = makeLayer({
    motion: makeMotion([
      { at: 0, x: 0, y: 0 },
      { at: 0.001, x: 100, y: 0 },
    ]),
  });
  assert.equal(motionPathInsertBlocker(tight, 0), 'no-space');
  assert.equal(insertMotionPathPoint(tight, 0, 0.5), null);
  const twoMilliseconds = makeLayer({
    motion: makeMotion([
      { at: 2, x: 0, y: 0 },
      { at: 2.002, x: 100, y: 0 },
    ]),
  });
  assert.equal(motionPathInsertBlocker(twoMilliseconds, 0), null);
  assert.equal(insertMotionPathPoint(twoMilliseconds, 0, 0.5)?.translate[1].at, 2.001);
  assert.equal(motionPathInsertBlocker(line, 3), 'missing');
  assert.equal(insertMotionPathPoint(line, 3, 0.5), null);
  assert.equal(insertMotionPathPoint(line, 0, 0), null);
  assert.equal(insertMotionPathPoint(line, 0, 1), null);
});

test('insert refuses any exact split that would exceed the position or handle range', () => {
  const outside = makeLayer({
    motion: makeMotion([
      { at: 0, x: 20000, y: 0, outHandle: { dx: 10000, dy: 300 } },
      { at: 2, x: 20000, y: 100, inHandle: { dx: 10000, dy: 300 } },
    ]),
  });
  const stretched = makeLayer({
    motion: makeMotion([
      { at: 0, x: -20000, y: 0, outHandle: { dx: -10000, dy: 300 } },
      { at: 2, x: 20000, y: 100, inHandle: { dx: 10000, dy: 300 } },
    ]),
  });
  assert.equal(insertMotionPathPoint(outside, 0, 0.5), null);
  assert.equal(insertMotionPathPoint(stretched, 0, 0.5), null);
});

test('ellipse template closes on the right point with kappa handles and equal quarter timing', () => {
  const layer = makeLayer({ duration: 5 });
  const motion = createMotionShape(layer, 'ellipse', { x: 300, y: 350, width: 200, height: 100 });
  assert.ok(motion);
  assert.equal(motion.translate.length, 5);
  const hx = 100 * KAPPA;
  const hy = 50 * KAPPA;
  const points = [
    [200, 50],
    [100, 100],
    [0, 50],
    [100, 0],
    [200, 50],
  ];
  motion.translate.forEach((key, index) => {
    near(key.x, points[index][0], 1e-9);
    near(key.y, points[index][1], 1e-9);
    near(key.at, index * 1.25, 1e-6);
  });
  nearHandle(motion.translate[0].outHandle, { x: 0, y: hy });
  nearHandle(motion.translate[0].inHandle, { x: 0, y: -hy });
  nearHandle(motion.translate[1].inHandle, { x: hx, y: 0 });
  nearHandle(motion.translate[1].outHandle, { x: -hx, y: 0 });
  nearHandle(motion.translate[2].inHandle, { x: 0, y: hy });
  nearHandle(motion.translate[3].inHandle, { x: -hx, y: 0 });
  nearHandle(motion.translate[4].inHandle, { x: 0, y: -hy });
  assert.equal(motion.enabled, true);
  assert.equal(motion.duration, 5);
  assert.deepEqual(motion.rotation, []);
  assert.deepEqual(motion.scale, []);
});

test('rectangle template patrols right-angled corners from the top-left and closes', () => {
  const layer = makeLayer({ duration: 5 });
  const motion = createMotionShape(layer, 'rectangle', { x: 300, y: 350, width: 200, height: 100 });
  assert.ok(motion);
  assert.equal(motion.translate.length, 5);
  const points = [
    [0, 0],
    [200, 0],
    [200, 100],
    [0, 100],
    [0, 0],
  ];
  motion.translate.forEach((key, index) => {
    near(key.x, points[index][0], 1e-9);
    near(key.y, points[index][1], 1e-9);
    assert.equal(key.inHandle ?? null, null);
    assert.equal(key.outHandle ?? null, null);
  });
  near(motion.translate[1].at, 5 / 3, 0.001);
  near(motion.translate[2].at, 2.5, 0.001);
  near(motion.translate[3].at, 25 / 6, 0.001);
  assert.equal(motion.translate[4].at, 5);
});

test('arc template sweeps the upper half ellipse from the left point to the right point', () => {
  const layer = makeLayer({ duration: 5 });
  const motion = createMotionShape(layer, 'arc', { x: 300, y: 350, width: 200, height: 100 });
  assert.ok(motion);
  assert.equal(motion.translate.length, 3);
  const points = [
    [0, 50],
    [100, 0],
    [200, 50],
  ];
  motion.translate.forEach((key, index) => {
    near(key.x, points[index][0], 1e-9);
    near(key.y, points[index][1], 1e-9);
    near(key.at, index * 2.5, 1e-6);
  });
  const hx = 100 * KAPPA;
  const hy = 50 * KAPPA;
  nearHandle(motion.translate[0].outHandle, { x: 0, y: -hy });
  nearHandle(motion.translate[1].inHandle, { x: -hx, y: 0 });
  nearHandle(motion.translate[1].outHandle, { x: hx, y: 0 });
  nearHandle(motion.translate[2].inHandle, { x: 0, y: -hy });
});

test('shape templates fill a finite clip, keep a meaningful open tail or default to 3s', () => {
  const finite = createMotionShape(makeLayer({ duration: 5 }), 'ellipse', {
    x: 300,
    y: 350,
    width: 200,
    height: 100,
  });
  assert.ok(finite);
  assert.equal(finite.translate.at(-1)!.at, 5);

  const open = createMotionShape(makeLayer({ duration: null }), 'rectangle', {
    x: 300,
    y: 350,
    width: 200,
    height: 100,
  });
  assert.ok(open);
  assert.equal(open.translate.at(-1)!.at, 3);
  assert.equal(open.duration, 3);

  const kept = createMotionShape(
    makeLayer({
      duration: null,
      motion: makeMotion(
        [
          { at: 0, x: 0, y: 0 },
          { at: 1, x: 10, y: 0 },
        ],
        { duration: 4.2 },
      ),
    }),
    'arc',
    { x: 300, y: 350, width: 200, height: 100 },
  );
  assert.ok(kept);
  assert.equal(kept.translate.at(-1)!.at, 4.2);
  assert.equal(kept.duration, 4.2);

  const defaultDuration = createMotionShape(
    makeLayer({ duration: null, motion: makeMotion([{ at: 0, x: 0, y: 0 }], { duration: 0.1 }) }),
    'arc',
    { x: 300, y: 350, width: 200, height: 100 },
  );
  assert.ok(defaultDuration);
  assert.equal(defaultDuration.translate.at(-1)!.at, 3);

  assert.equal(
    createMotionShape(makeLayer(), 'rectangle', { x: 0, y: 0, width: 0, height: 10 }),
    null,
  );
  assert.equal(
    createMotionShape(makeLayer(), 'arc', { x: Number.NaN, y: 0, width: 10, height: 10 }),
    null,
  );
});

test('shape templates invert negative drag bounds and preserve the other motion tracks', () => {
  const layer = makeLayer({
    duration: 5,
    motion: makeMotion([], {
      rotation: [{ at: 0, angle: 9 }],
      scale: [{ at: 0, value: 1.5 }],
      staticAngle: 3,
      staticScale: 0.8,
    }),
  });
  const motion = createMotionShape(layer, 'rectangle', {
    x: 500,
    y: 450,
    width: -200,
    height: -100,
  });
  assert.ok(motion);
  assert.deepEqual(
    motion.translate.map((key) => [key.x, key.y]),
    [
      [0, 0],
      [200, 0],
      [200, 100],
      [0, 100],
      [0, 0],
    ],
  );
  assert.deepEqual(motion.rotation, [{ at: 0, angle: 9 }]);
  assert.deepEqual(motion.scale, [{ at: 0, value: 1.5 }]);
  assert.equal(motion.staticAngle, 3);
  assert.equal(motion.staticScale, 0.8);
  assert.equal(motion.translate.length, 5, 'replaces only the position track');
});

test('motion path drafts apply through layer.patch, undo and the project schema', () => {
  const service = new CommandService(createProject('路径编辑', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '轨道页' }).id!;
  service.execute({ type: 'start.set', pageId });
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const layer = () =>
    service.project.pages
      .find((page) => page.id === pageId)!
      .layers.find((item) => item.id === layerId)!;

  const origin = motionPathOrigin(layer());
  assert.deepEqual(motionPathPointToLocal(layer(), { x: origin.x + 12, y: origin.y + 8 }), {
    x: 12,
    y: 8,
  });

  const revision = service.project.revision;
  const first = appendMotionPathPoint(layer(), layer().appearAt, {
    x: origin.x + 10,
    y: origin.y + 20,
  });
  assert.ok(first);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion: first } });
  assert.equal(service.project.revision, revision + 1, 'one draft, one revision');
  const patched = layer();
  assert.equal(patched.motion!.translate.length, 1);
  assert.deepEqual([patched.motion!.translate[0].x, patched.motion!.translate[0].y], [10, 20]);

  const ellipse = createMotionShape(layer(), 'ellipse', {
    x: origin.x - 40,
    y: origin.y - 30,
    width: 80,
    height: 60,
  });
  assert.ok(ellipse);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion: ellipse } });
  assert.equal(service.project.revision, revision + 2);
  assert.equal(layer().motion!.translate.length, 5);
  service.undo();
  assert.deepEqual(layer().motion!.translate, first.translate, 'one undo restores the draft');
  service.redo();
  assert.deepEqual(layer().motion!.translate, ellipse.translate);

  const saved = validateProject(JSON.parse(JSON.stringify(service.project)));
  const savedLayer = saved.pages
    .flatMap((page) => page.layers)
    .find((item) => item.id === layerId)!;
  assert.deepEqual(savedLayer.motion!.translate, ellipse.translate);
});

test('motion path tool ids and shape kinds stay explicit for the canvas consumer', () => {
  for (const tool of ['pen', 'pen-convert', 'path-shape', 'path-rectangle', 'path-arc'] as const) {
    assert.equal(isMotionPathTool(tool), true, tool);
  }
  assert.equal(pathShapeKindForTool('pen'), null);
  assert.equal(pathShapeKindForTool('pen-convert'), null);
  assert.equal(isMotionPathTool('select'), false);
  assert.equal(isPageTool('pen'), true);
  assert.equal(pathShapeKindForTool('path-shape'), 'ellipse');
  assert.equal(pathShapeKindForTool('path-rectangle'), 'rectangle');
  assert.equal(pathShapeKindForTool('path-arc'), 'arc');
  assert.equal(pathShapeKindForTool('pen'), null);
  assert.equal(pathShapeKindForTool('select'), null);
});

test('insertMotionPathPoint preserves cubic bezier easing as a real 4-tuple and passes Zod', () => {
  const service = new CommandService(createProject('贝塞尔插点', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const bezier: [number, number, number, number] = [0.25, 0.1, 0.25, 1];
  const initial: Motion = {
    enabled: true,
    delay: 0,
    duration: 2,
    translate: [
      { at: 0, x: 0, y: 0, easing: 'bezier', bezier, outHandle: { dx: 0, dy: 120 } },
      { at: 2, x: 200, y: 0, inHandle: { dx: 0, dy: 120 } },
    ],
    scale: [],
    rotation: [],
  };
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion: initial } });
  const layer = service.project.pages[0].layers.find((item) => item.id === layerId)!;
  const inserted = insertMotionPathPoint(layer, 0, 0.5);
  assert.ok(inserted);
  assert.equal(Array.isArray(inserted.translate[1].bezier), true);
  assert.deepEqual(inserted.translate[1].bezier, bezier);
  assert.doesNotThrow(() =>
    service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion: inserted } }),
  );
});

test('closed ellipse omits dead seam out-4 handle and curve readout follows spatial bezier', () => {
  const layer = makeLayer({ duration: 4 });
  const ellipse = createMotionShape(layer, 'ellipse', { x: 300, y: 350, width: 200, height: 100 })!;
  assert.equal(Object.hasOwn(ellipse.translate[4], 'outHandle'), false);

  const animatedLayer: Layer = { ...layer, motion: ellipse };
  const path = sampleMotionPathForEditing(animatedLayer, 0);
  assert.ok(path);
  assert.equal(
    path.handles.some((h) => h.side === 'out' && h.index === 4),
    false,
    'dead terminal out-4 handle must not render over active out-0',
  );
  assert.equal(
    path.handles.some((h) => h.side === 'in' && h.index === 0),
    false,
    'dead terminal in-0 handle must not render',
  );
  assert.equal(
    path.handles.some((h) => h.side === 'out' && h.index === 0),
    true,
  );

  // Position readout and speed curve follow the spatial curve instead of linear chords.
  const sampled = sampleLayerEffects(animatedLayer, 0.5);
  const readout = samplePropertyReadoutAt(animatedLayer, 'position', 0.5, 'value');
  assert.ok(Math.abs(readout.value - (animatedLayer.x + sampled.x)) < 1e-4);
  assert.ok(Math.abs((readout.secondaryValue ?? 0) - (animatedLayer.y + sampled.y)) < 1e-4);

  const speedCurve = samplePropertyCurve(animatedLayer, 'position', 'speed', 8);
  assert.ok(speedCurve.segments[0].averageSpeed > 100);
});
