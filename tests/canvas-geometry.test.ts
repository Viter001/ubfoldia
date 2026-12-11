import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateProject,
  type Asset,
  type Layer,
  type Motion,
  type Page,
} from '../src/core/project.ts';
import { sampleLayerEffects } from '../src/core/effects.ts';
import {
  clampPan,
  collectSnapTargets,
  computeFitScale,
  computeLayerFrame,
  computeRotationHandlePage,
  computeViewportTransform,
  layerLocalToPage,
  pageToLayerLocal,
  pageToScreen,
  sampleMotionPath,
  screenToPage,
  SNAP_PRIORITY,
  snapThresholdPage,
  solveAnimatedScale,
  solveCropDrag,
  solvePinnedResizeOrigin,
  solvePivotDrag,
  solvePointSnap,
  solvePositionSnap,
  solveRotationDrag,
  solveStaticResize,
  zoomAroundPoint,
  type CanvasViewportTransform,
  type Point2D,
  type Rect2D,
  type ResizeHandleId,
  type SnapTargets,
} from '../src/core/canvas-geometry.ts';

const imageAsset: Asset = {
  id: 'image-1',
  name: '画面',
  kind: 'image',
  path: 'assets/image-1.png',
  mime: 'image/png',
  width: 1000,
  height: 800,
};

function makeLayer(patch: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'image',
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
    assetId: 'image-1',
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...patch,
  } as Layer;
}

function makeMotion(patch: Partial<Motion> = {}): Motion {
  return {
    delay: 0,
    duration: 2,
    rotation: [],
    translate: [],
    scale: [],
    ...patch,
  };
}

function apply(layer: Layer, patch: Partial<Layer>): Layer {
  return { ...layer, ...patch } as Layer;
}

function pageWith(layers: Layer[], objectTracks?: Page['objectTracks']): Page {
  const project = validateProject({
    schemaVersion: 1,
    id: 'project-1',
    name: '测试',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers,
        objectTracks,
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [imageAsset],
  });
  return project.pages[0];
}

function near(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, 'expected ' + expected + ', got ' + actual);
}

function nearPoint(actual: Point2D, expected: Point2D, epsilon = 1e-6): void {
  near(actual.x, expected.x, epsilon);
  near(actual.y, expected.y, epsilon);
}

function view(overrides: Partial<CanvasViewportTransform> = {}): CanvasViewportTransform {
  return {
    viewportWidth: 1000,
    viewportHeight: 800,
    pageWidth: 1280,
    pageHeight: 720,
    effectiveScale: 1,
    originX: -140,
    originY: 40,
    panX: 0,
    panY: 0,
    ...overrides,
  };
}

test('computeFitScale fits the page inside the padded viewport', () => {
  near(computeFitScale(1000, 800, 1280, 720), 0.75625);
  near(computeFitScale(1000, 800, 1280, 720, 0), 0.78125);
  assert.equal(computeFitScale(50, 50, 1280, 720), 0.05);
});

test('computeFitScale survives zero and non-finite viewport sizes', () => {
  assert.equal(computeFitScale(0, 0, 1280, 720), 0.05);
  assert.equal(computeFitScale(Number.NaN, 800, 1280, 720), 0.05);
  assert.equal(computeFitScale(1000, Number.POSITIVE_INFINITY, 1280, 720), 0.05);
});

test('clampPan keeps an 80px overlap and honors the half-page minimum', () => {
  const big = clampPan(10000, 10000, 1000, 800, 1280, 720, 1);
  near(big.x, 1060);
  near(big.y, 680);

  const small = clampPan(10000, 10000, 1000, 800, 100, 100, 1);
  near(small.x, 500);
  near(small.y, 400);

  assert.deepEqual(clampPan(30, -40, 1000, 800, 1280, 720, 1), { x: 30, y: -40 });
});

test('computeViewportTransform centers fit and clamps custom zoom and pan', () => {
  const fit = computeViewportTransform({
    viewportWidth: 1000,
    viewportHeight: 800,
    pageWidth: 1280,
    pageHeight: 720,
    zoomMode: 'fit',
    zoom: 3,
    panX: 500,
    panY: 500,
  });
  near(fit.effectiveScale, 0.75625);
  near(fit.originX, 16);
  near(fit.originY, 127.75);
  assert.equal(fit.panX, 0);
  assert.equal(fit.panY, 0);

  const custom = computeViewportTransform({
    viewportWidth: 1000,
    viewportHeight: 800,
    pageWidth: 1280,
    pageHeight: 720,
    zoomMode: 'custom',
    zoom: 10,
    panX: 99999,
    panY: -99999,
  });
  assert.equal(custom.effectiveScale, 4);
  near(custom.panX, 2980);
  near(custom.panY, -1760);
  near(custom.originX, 920);
  near(custom.originY, -2800);
});

test('computeViewportTransform keeps custom zoom inside its legal range', () => {
  const transform = (zoom: number) =>
    computeViewportTransform({
      viewportWidth: 1000,
      viewportHeight: 800,
      pageWidth: 1280,
      pageHeight: 720,
      zoomMode: 'custom',
      zoom,
      panX: 0,
      panY: 0,
    }).effectiveScale;
  assert.equal(transform(0.001), 0.1);
  assert.equal(transform(99), 4);
  assert.equal(transform(Number.NaN), 1);
});

test('zoomAroundPoint keeps the page point under the anchor stationary', () => {
  const current = view({ effectiveScale: 1.5, panX: 30, panY: -20, originX: -430, originY: -160 });
  const anchor = { x: 400, y: 300 };
  const pagePt = screenToPage(current, anchor);
  const result = zoomAroundPoint(current, 2.4, anchor);
  near(result.zoom, 2.4);
  near(result.panX, 108);
  near(result.panY, 28);

  const next = view({
    effectiveScale: result.zoom,
    panX: result.panX,
    panY: result.panY,
    originX: (current.viewportWidth - current.pageWidth * result.zoom) / 2 + result.panX,
    originY: (current.viewportHeight - current.pageHeight * result.zoom) / 2 + result.panY,
  });
  nearPoint(screenToPage(next, anchor), pagePt, 1e-6);
});

test('pageToScreen and screenToPage are inverses', () => {
  const current = view({ effectiveScale: 0.5, originX: 180, originY: 220 });
  nearPoint(pageToScreen(current, { x: 0, y: 0 }), { x: 180, y: 220 });
  nearPoint(pageToScreen(current, { x: 1280, y: 720 }), { x: 820, y: 580 });
  nearPoint(screenToPage(current, { x: 333, y: 444 }), { x: 306, y: 448 });
});

test('layerLocalToPage matches the Scene transform for pivot, scale and rotation', () => {
  const base = makeLayer();
  nearPoint(layerLocalToPage(base, sampleLayerEffects(base, 0), { x: 0, y: 0 }), {
    x: 100,
    y: 200,
  });
  nearPoint(layerLocalToPage(base, sampleLayerEffects(base, 0), { x: 400, y: 300 }), {
    x: 500,
    y: 500,
  });

  const scaled = makeLayer({ motion: makeMotion({ staticScale: 2 }) });
  const scaledSample = sampleLayerEffects(scaled, 0);
  nearPoint(layerLocalToPage(scaled, scaledSample, { x: 200, y: 150 }), { x: 300, y: 350 });
  nearPoint(layerLocalToPage(scaled, scaledSample, { x: 0, y: 0 }), { x: -100, y: 50 });

  const rotated = makeLayer({ motion: makeMotion({ staticAngle: 90 }) });
  const rotatedSample = sampleLayerEffects(rotated, 0);
  nearPoint(layerLocalToPage(rotated, rotatedSample, { x: 0, y: 0 }), { x: 450, y: 150 });
  nearPoint(layerLocalToPage(rotated, rotatedSample, { x: 200, y: 150 }), { x: 300, y: 350 });
});

test('pageToLayerLocal inverts layerLocalToPage with rotation and non-uniform scale', () => {
  const layer = makeLayer({
    pivot: { x: 0.25, y: 0.75 },
    motion: makeMotion({
      uniformScale: false,
      staticScale: 1.5,
      staticScaleY: 0.75,
      staticAngle: 30,
    }),
  });
  const sampled = sampleLayerEffects(layer, 0);
  const local = { x: 123, y: 456 };
  const page = layerLocalToPage(layer, sampled, local);
  nearPoint(pageToLayerLocal(layer, sampled, page), local, 1e-9);
});

test('pageToLayerLocal stays finite for a near-zero scale', () => {
  const layer = makeLayer();
  const sampled = { ...sampleLayerEffects(layer, 0), scaleX: 0, scaleY: -1e-5 };
  const local = pageToLayerLocal(layer, sampled, { x: 123, y: 456 });
  assert.ok(Number.isFinite(local.x));
  assert.ok(Number.isFinite(local.y));
});

test('computeLayerFrame exposes corners, handles, pivot and AABB', () => {
  const frame = computeLayerFrame(makeLayer(), 0);
  nearPoint(frame.pivotPage, { x: 300, y: 350 });
  nearPoint(frame.corners.nw, { x: 100, y: 200 });
  nearPoint(frame.corners.ne, { x: 500, y: 200 });
  nearPoint(frame.corners.se, { x: 500, y: 500 });
  nearPoint(frame.corners.sw, { x: 100, y: 500 });
  nearPoint(frame.handles.n, { x: 300, y: 200 });
  nearPoint(frame.handles.e, { x: 500, y: 350 });
  nearPoint(frame.handles.s, { x: 300, y: 500 });
  nearPoint(frame.handles.w, { x: 100, y: 350 });
  assert.deepEqual(frame.aabb, { x: 100, y: 200, width: 400, height: 300 });
});

test('computeLayerFrame swaps the AABB for a 90 degree rotation', () => {
  const layer = makeLayer({ motion: makeMotion({ staticAngle: 90 }) });
  const frame = computeLayerFrame(layer, 0);
  nearPoint(frame.corners.nw, { x: 450, y: 150 });
  nearPoint(frame.corners.ne, { x: 450, y: 550 });
  nearPoint(frame.corners.se, { x: 150, y: 550 });
  nearPoint(frame.corners.sw, { x: 150, y: 150 });
  nearPoint(frame.handles.n, { x: 450, y: 350 });
  near(frame.aabb.x, 150);
  near(frame.aabb.y, 150);
  near(frame.aabb.width, 300);
  near(frame.aabb.height, 400);
});

test('computeRotationHandlePage pushes the n handle along the rotated -Y axis', () => {
  const base = computeLayerFrame(makeLayer(), 0);
  nearPoint(computeRotationHandlePage(base, 1), { x: 300, y: 176 });
  nearPoint(computeRotationHandlePage(base, 2), { x: 300, y: 188 });

  const rotated = computeLayerFrame(makeLayer({ motion: makeMotion({ staticAngle: 90 }) }), 0);
  nearPoint(computeRotationHandlePage(rotated, 1), { x: 474, y: 350 });
});

test('collectSnapTargets adds page guides plus visible non-excluded layer edges', () => {
  const moving = makeLayer({ id: 'moving', x: 100, y: 200 });
  const other = makeLayer({ id: 'other', x: 600, y: 100, width: 200, height: 100 });
  const hidden = makeLayer({ id: 'hidden', visible: false, x: 50, y: 50 });
  const targets = collectSnapTargets(pageWith([moving, other, hidden]), 1280, 720, 'moving', 0);

  assert.equal(targets.vertical.length, 6);
  assert.equal(targets.horizontal.length, 6);
  const verticals = targets.vertical.map((line) => line.at);
  const horizontals = targets.horizontal.map((line) => line.at);
  assert.deepEqual(verticals.slice(0, 3), [0, 640, 1280]);
  assert.deepEqual(horizontals.slice(0, 3), [0, 360, 720]);
  assert.ok(verticals.includes(600));
  assert.ok(verticals.includes(700));
  assert.ok(verticals.includes(800));
  assert.ok(horizontals.includes(100));
  assert.ok(horizontals.includes(150));
  assert.ok(horizontals.includes(200));
  assert.ok(!verticals.includes(300));
});

test('collectSnapTargets skips layers on a hidden object track', () => {
  const moving = makeLayer({ id: 'moving' });
  const tracked = makeLayer({ id: 'tracked', trackId: 'hidden-track', x: 600, y: 100 });
  const page = pageWith(
    [moving, tracked],
    [{ id: 'hidden-track', name: '隐藏轨', locked: false, visible: false }],
  );
  const targets = collectSnapTargets(page, 1280, 720, 'moving', 0);
  assert.equal(targets.vertical.length, 3);
  assert.equal(targets.horizontal.length, 3);
});

test('solvePositionSnap snaps to the closest line and merges guide spans', () => {
  const targets: SnapTargets = {
    vertical: [
      { at: 600, from: 100, to: 200 },
      { at: 700, from: 0, to: 720 },
    ],
    horizontal: [{ at: 150, from: 600, to: 800 }],
  };
  const moving: Rect2D = { x: 195, y: 195, width: 400, height: 300 };
  const result = solvePositionSnap(moving, { x: 0, y: 0 }, targets, 10);
  near(result.dx, 5);
  near(result.dy, 0);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].orientation, 'vertical');
  near(result.guides[0].at, 600);
  near(result.guides[0].from, 100);
  near(result.guides[0].to, 495);
});

test('solvePositionSnap ignores lines outside the threshold', () => {
  const targets: SnapTargets = {
    vertical: [{ at: 600, from: 0, to: 720 }],
    horizontal: [{ at: 150, from: 0, to: 1280 }],
  };
  const moving: Rect2D = { x: 195, y: 195, width: 400, height: 300 };
  const result = solvePositionSnap(moving, { x: 3, y: 4 }, targets, 1);
  near(result.dx, 3);
  near(result.dy, 4);
  assert.equal(result.guides.length, 0);
});

test('solveStaticResize pins the opposite edge for e, w and n handles', () => {
  const layer = makeLayer();

  const east = solveStaticResize(layer, 0, 'e', { x: 600, y: 350 }, { keepAspect: false });
  near(east.patch.x!, 100);
  near(east.patch.y!, 200);
  near(east.patch.width!, 500);
  near(east.patch.height!, 300);

  const west = solveStaticResize(layer, 0, 'w', { x: 150, y: 350 }, { keepAspect: false });
  near(west.patch.x!, 150);
  near(west.patch.y!, 200);
  near(west.patch.width!, 350);
  near(west.patch.height!, 300);

  const north = solveStaticResize(layer, 0, 'n', { x: 300, y: 230 }, { keepAspect: false });
  near(north.patch.x!, 100);
  near(north.patch.y!, 230);
  near(north.patch.width!, 400);
  near(north.patch.height!, 270);
});

test('solveStaticResize pins every opposite anchor for a transformed layer', () => {
  const layer = makeLayer({
    pivot: { x: 0.3, y: 0.7 },
    motion: makeMotion({
      uniformScale: false,
      staticScale: 0.8,
      staticScaleY: 1.3,
      staticAngle: 25,
    }),
  });
  const before = computeLayerFrame(layer, 0);
  const opposite: Record<string, ResizeHandleId> = {
    nw: 'se',
    n: 's',
    ne: 'sw',
    e: 'w',
    se: 'nw',
    s: 'n',
    sw: 'ne',
    w: 'e',
  };
  const handles: ResizeHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  for (const handle of handles) {
    const pointer = {
      x: before.handles[handle].x + 15,
      y: before.handles[handle].y - 10,
    };
    const result = solveStaticResize(layer, 0, handle, pointer, { keepAspect: false });
    const next = apply(layer, result.patch);
    const after = computeLayerFrame(next, 0);
    nearPoint(after.handles[opposite[handle]], before.handles[opposite[handle]], 0.03);
  }
});

test('solveStaticResize snaps a horizontal moving edge and reports a guide', () => {
  const targets: SnapTargets = {
    vertical: [],
    horizontal: [{ at: 240, from: 0, to: 1280 }],
  };
  const result = solveStaticResize(
    makeLayer(),
    0,
    'n',
    { x: 300, y: 230 },
    { keepAspect: false, snapTargets: targets, snapThresholdPage: 20 },
  );
  near(result.patch.height!, 260);
  near(result.patch.y!, 240);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].orientation, 'horizontal');
  near(result.guides[0].at, 240);
  near(result.guides[0].from, 0);
  near(result.guides[0].to, 1280);
});

test('solveStaticResize enforces the 20px minimum size', () => {
  const result = solveStaticResize(makeLayer(), 0, 'e', { x: 105, y: 350 }, { keepAspect: false });
  near(result.patch.width!, 20);
  near(result.patch.x!, 100);
});

test('solveStaticResize preserves the aspect ratio for corner drags', () => {
  const result = solveStaticResize(makeLayer(), 0, 'se', { x: 700, y: 600 }, { keepAspect: true });
  near(result.patch.width!, 600);
  near(result.patch.height!, 450);
  near(result.patch.x!, 100);
  near(result.patch.y!, 200);
  near(result.patch.width! / result.patch.height!, 400 / 300);
});

test('solveStaticResize keeps the anchor fixed for a rotated layer', () => {
  const layer = makeLayer({ motion: makeMotion({ staticAngle: 45 }) });
  const sampled = sampleLayerEffects(layer, 0);
  const startAnchor = layerLocalToPage(layer, sampled, { x: 0, y: 150 });
  const pointer = layerLocalToPage(layer, sampled, { x: 500, y: 150 });
  const result = solveStaticResize(layer, 0, 'e', pointer, { keepAspect: false });
  const next = apply(layer, result.patch);
  const nextSample = sampleLayerEffects(next, 0);
  nearPoint(
    layerLocalToPage(next, nextSample, { x: 0, y: result.patch.height! / 2 }),
    startAnchor,
    0.02,
  );
});

test('solveStaticResize snaps an axis-aligned moving edge and reports a guide', () => {
  const targets: SnapTargets = {
    vertical: [{ at: 700, from: 0, to: 720 }],
    horizontal: [],
  };
  const result = solveStaticResize(
    makeLayer(),
    0,
    'e',
    { x: 690, y: 350 },
    { keepAspect: false, snapTargets: targets, snapThresholdPage: 20 },
  );
  near(result.patch.width!, 600);
  near(result.patch.x!, 100);
  assert.equal(result.guides.length, 1);
  near(result.guides[0].at, 700);
  near(result.guides[0].from, 0);
  near(result.guides[0].to, 720);
});

test('solveStaticResize snaps a rotated moving edge through the projected handle', () => {
  // M2.2: the old rotated-layer short-circuit is gone; a rotated edge now
  // projects its handle onto the same priority/distance snap engine.
  const layer = makeLayer({ motion: makeMotion({ staticAngle: 1 }) });
  const sampled = sampleLayerEffects(layer, 0);
  const pointer = layerLocalToPage(layer, sampled, { x: 590, y: 150 });
  const result = solveStaticResize(layer, 0, 'e', pointer, {
    keepAspect: false,
    snapTargets: {
      vertical: [{ at: 700, from: 0, to: 720, priority: 0, source: 'guide', guideId: 'edge' }],
      horizontal: [],
    },
    snapThresholdPage: 20,
  });
  const after = computeLayerFrame(apply(layer, result.patch), 0);
  near(after.handles.e.x, 700, 0.02);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].guideId, 'edge');
});

test('solveStaticResize keeps a rotated fixed corner when a proportional snap wins', () => {
  const layer = makeLayer({ motion: makeMotion({ staticAngle: 20 }) });
  const sampled = sampleLayerEffects(layer, 0);
  const pointer = layerLocalToPage(layer, sampled, { x: 520, y: 340 });
  const unsnapped = solveStaticResize(layer, 0, 'se', pointer, { keepAspect: true });
  const before = computeLayerFrame(layer, 0);
  const target = computeLayerFrame(apply(layer, unsnapped.patch), 0);
  const lineAt = target.handles.se.y + 2;
  const result = solveStaticResize(layer, 0, 'se', pointer, {
    keepAspect: true,
    snapTargets: {
      vertical: [],
      horizontal: [{ at: lineAt, from: 0, to: 1280, priority: 0, source: 'guide', guideId: 'h' }],
    },
    snapThresholdPage: 20,
  });
  const after = computeLayerFrame(apply(layer, result.patch), 0);
  nearPoint(after.handles.nw, before.handles.nw, 0.03);
  near(after.handles.se.y, lineAt, 0.02);
  assert.ok(result.guides.some((guide) => guide.guideId === 'h'));
});

test('solveAnimatedScale applies uniform scaling for edge and corner handles', () => {
  const layer = makeLayer();

  const east = apply(
    layer,
    solveAnimatedScale(layer, 0, 'e', { x: 500, y: 350 }, { x: 700, y: 350 }),
  );
  const eastSample = sampleLayerEffects(east, 0);
  near(eastSample.scaleX, 2);
  near(eastSample.scaleY, 2);

  const north = apply(
    layer,
    solveAnimatedScale(layer, 0, 'n', { x: 300, y: 200 }, { x: 300, y: 50 }),
  );
  const northSample = sampleLayerEffects(north, 0);
  near(northSample.scaleX, 2);
  near(northSample.scaleY, 2);

  const corner = apply(
    layer,
    solveAnimatedScale(layer, 0, 'se', { x: 500, y: 500 }, { x: 700, y: 500 }),
  );
  const cornerSample = sampleLayerEffects(corner, 0);
  near(cornerSample.scaleX, 2);
  near(cornerSample.scaleY, 2);
});

test('solveAnimatedScale writes non-uniform factors when uniformScale is false', () => {
  const layer = makeLayer({ motion: makeMotion({ uniformScale: false }) });
  const eastPatch = solveAnimatedScale(layer, 0, 'e', { x: 500, y: 350 }, { x: 700, y: 350 });
  const east = apply(layer, eastPatch);
  const eastSample = sampleLayerEffects(east, 0);
  near(eastSample.scaleX, 2);
  near(eastSample.scaleY, 1);

  const northPatch = solveAnimatedScale(layer, 0, 'n', { x: 300, y: 200 }, { x: 300, y: 50 });
  const north = apply(layer, northPatch);
  const northSample = sampleLayerEffects(north, 0);
  near(northSample.scaleX, 1);
  near(northSample.scaleY, 2);

  const cornerPatch = solveAnimatedScale(layer, 0, 'se', { x: 500, y: 500 }, { x: 700, y: 650 });
  const corner = apply(layer, cornerPatch);
  const cornerSample = sampleLayerEffects(corner, 0);
  near(cornerSample.scaleX, 2);
  near(cornerSample.scaleY, 2);
});

test('solveAnimatedScale writes a scale keyframe at the playhead', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 2,
      scale: [
        { at: 0, value: 1 },
        { at: 2, value: 2 },
      ],
    }),
  });
  const sampled = sampleLayerEffects(layer, 1);
  near(sampled.scaleX, 1.5);
  const start = layerLocalToPage(layer, sampled, { x: 400, y: 150 });
  const current = { x: 900, y: 350 };
  const patch = solveAnimatedScale(layer, 1, 'e', start, current);
  const key = patch.motion?.scale?.find((item) => item.at === 1);
  assert.ok(key);
  near(key.value, 3);
});

test('solveAnimatedScale falls back near the pivot instead of exploding', () => {
  const layer = makeLayer();
  const patch = solveAnimatedScale(layer, 0, 'e', { x: 300, y: 350 }, { x: 310, y: 350 });
  const next = apply(layer, patch);
  const sampled = sampleLayerEffects(next, 0);
  assert.ok(Number.isFinite(sampled.scaleX));
  assert.ok(sampled.scaleX >= 0.01);
  near(sampled.scaleX, 0.05);
});

test('solveRotationDrag applies signed shortest deltas and 15 degree snapping', () => {
  const layer = makeLayer();
  const plain = solveRotationDrag(layer, 0, 0, { x: 400, y: 350 }, { x: 300, y: 250 }, false);
  near(plain.angle, -90);
  assert.equal(plain.patch.motion?.staticAngle, -90);

  const snapped = solveRotationDrag(layer, 0, 10, { x: 400, y: 350 }, { x: 300, y: 250 }, true);
  near(snapped.angle, -75);

  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const start = { x: 300 + 100 * Math.cos(rad(170)), y: 350 + 100 * Math.sin(rad(170)) };
  const current = { x: 300 + 100 * Math.cos(rad(-170)), y: 350 + 100 * Math.sin(rad(-170)) };
  const wrapped = solveRotationDrag(layer, 0, 10, start, current, false);
  near(wrapped.angle, 30);
});

test('solveRotationDrag clamps and writes animated rotation', () => {
  const layer = makeLayer();
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const current = { x: 300 + 100 * Math.cos(rad(10)), y: 350 + 100 * Math.sin(rad(10)) };
  const clamped = solveRotationDrag(layer, 0, 3595, { x: 400, y: 350 }, current, false);
  assert.equal(clamped.angle, 3600);

  const animated = makeLayer({
    motion: makeMotion({
      duration: 2,
      rotation: [
        { at: 0, angle: 0 },
        { at: 2, angle: 90 },
      ],
    }),
  });
  const patch = solveRotationDrag(animated, 1, 45, { x: 400, y: 350 }, { x: 300, y: 250 }, false);
  const key = patch.patch.motion?.rotation?.find((item) => item.at === 1);
  assert.ok(key);
  near(key.angle, -45);
});

test('solvePivotDrag normalizes, snaps and keeps content stationary', () => {
  const layer = makeLayer({
    motion: makeMotion({ uniformScale: false, staticScale: 2, staticScaleY: 1.5, staticAngle: 30 }),
  });
  const sampled = sampleLayerEffects(layer, 0);
  const pointer = layerLocalToPage(layer, sampled, { x: 100, y: 75 });
  const result = solvePivotDrag(layer, 0, pointer);
  near(result.pivot.x, 0.25);
  near(result.pivot.y, 0.25);

  const next = apply(layer, result.patch);
  const nextSample = sampleLayerEffects(next, 0);
  for (const local of [
    { x: 0, y: 0 },
    { x: 400, y: 300 },
    { x: 80, y: 260 },
  ]) {
    nearPoint(
      layerLocalToPage(next, nextSample, local),
      layerLocalToPage(layer, sampled, local),
      0.02,
    );
  }
});

test('solvePivotDrag snaps to half and full anchors and clamps to the frame', () => {
  const layer = makeLayer();
  const snapped = solvePivotDrag(layer, 0, { x: 304, y: 350 }, { snapThresholdPage: 6 });
  nearPoint(snapped.pivot, { x: 0.5, y: 0.5 });
  nearPoint({ x: snapped.patch.x!, y: snapped.patch.y! }, { x: 100, y: 200 });

  const clamped = solvePivotDrag(layer, 0, { x: -100, y: -100 });
  nearPoint(clamped.pivot, { x: 0, y: 0 });
  nearPoint({ x: clamped.patch.x!, y: clamped.patch.y! }, { x: 100, y: 200 });
});

test('solveCropDrag pans the source image inside the crop window', () => {
  const layer = makeLayer({ crop: { enabled: true, x: 0.2, y: 0.1, width: 0.6, height: 0.5 } });
  const result = solveCropDrag(layer, 0, 'move', { x: 100, y: 200 }, { x: 90, y: 190 });
  assert.equal(result.animatedMode, false);
  assert.ok(result.patch.crop);
  near(result.patch.crop.x, 0.215);
  near(result.patch.crop.y, 0.116667);
  near(result.patch.crop.width, 0.6);
  near(result.patch.crop.height, 0.5);
  assert.equal(result.patch.x, undefined);
});

test('solveCropDrag statically peels a left edge and pins the source pixels', () => {
  const layer = makeLayer({ crop: { enabled: true, x: 0.2, y: 0.1, width: 0.6, height: 0.5 } });
  const sampled = sampleLayerEffects(layer, 0);
  const fullW = layer.width / 0.6;
  const fullH = layer.height / 0.5;
  const imageLeft = layerLocalToPage(layer, sampled, { x: -0.2 * fullW, y: -0.1 * fullH });

  const result = solveCropDrag(layer, 0, 'w', { x: 100, y: 200 }, { x: 110, y: 200 });
  assert.equal(result.animatedMode, false);
  assert.ok(result.patch.crop);
  near(result.patch.x!, 110);
  near(result.patch.y!, 200);
  near(result.patch.width!, 390);
  near(result.patch.height!, 300);
  near(result.patch.crop.x, 0.215);
  near(result.patch.crop.width, 0.585);

  const next = apply(layer, result.patch);
  const nextSample = sampleLayerEffects(next, 0);
  const nextFullW = next.width / result.patch.crop.width;
  const nextFullH = next.height / result.patch.crop.height;
  nearPoint(
    layerLocalToPage(next, nextSample, {
      x: -result.patch.crop.x * nextFullW,
      y: -result.patch.crop.y * nextFullH,
    }),
    imageLeft,
    1e-4,
  );
});

test('solveCropDrag only updates normalized crop in animated mode', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 2,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 2, x: 50, y: 0 },
      ],
    }),
  });
  const sampled = sampleLayerEffects(layer, 1);
  const start = layerLocalToPage(layer, sampled, { x: 400, y: 150 });
  const current = layerLocalToPage(layer, sampled, { x: 300, y: 150 });
  const result = solveCropDrag(layer, 1, 'e', start, current);
  assert.equal(result.animatedMode, true);
  assert.equal(result.patch.x, undefined);
  assert.equal(result.patch.width, undefined);
  assert.equal(result.patch.height, undefined);
  assert.ok(result.patch.crop);
  near(result.patch.crop.x, 0);
  near(result.patch.crop.width, 0.75);
});

test('solveCropDrag enforces the normalized minimum and starts from a disabled crop', () => {
  const layer = makeLayer({ crop: { enabled: true, x: 0.2, y: 0.1, width: 0.6, height: 0.5 } });
  const clamped = solveCropDrag(layer, 0, 'w', { x: 100, y: 200 }, { x: 500, y: 200 });
  assert.ok(clamped.patch.crop);
  near(clamped.patch.crop.x, 0.75);
  near(clamped.patch.crop.width, 0.05);
  near(clamped.patch.width!, 33.33);

  const disabled = makeLayer({
    crop: { enabled: false, x: 0.3, y: 0.3, width: 0.4, height: 0.4 },
  });
  const fromFull = solveCropDrag(disabled, 0, 'e', { x: 500, y: 200 }, { x: 460, y: 200 });
  assert.ok(fromFull.patch.crop);
  assert.equal(fromFull.patch.crop.enabled, true);
  near(fromFull.patch.crop.x, 0);
  near(fromFull.patch.crop.width, 0.9);
  near(fromFull.patch.width!, 360);

  const narrow = makeLayer({
    width: 200,
    crop: { enabled: true, x: 0, y: 0, width: 1, height: 1 },
  });
  const minPixel = solveCropDrag(narrow, 0, 'e', { x: 300, y: 200 }, { x: 100, y: 200 });
  assert.ok(minPixel.patch.crop);
  near(minPixel.patch.crop.width, 0.1);
  near(minPixel.patch.width!, 20);
});

test('sampleMotionPath returns null without an enabled multi-key path', () => {
  assert.equal(sampleMotionPath(makeLayer(), 0), null);
  assert.equal(sampleMotionPath(makeLayer({ motion: makeMotion({ enabled: false }) }), 0), null);
  const single = makeLayer({
    motion: makeMotion({ translate: [{ at: 0, x: 10, y: 20 }] }),
  });
  assert.equal(sampleMotionPath(single, 0), null);
});

test('sampleMotionPath builds nodes, hold segments and eased ticks', () => {
  const layer = makeLayer({
    appearAt: 1,
    motion: makeMotion({
      delay: 0.5,
      duration: 4,
      translate: [
        { at: 0, x: 0, y: 0, easing: 'hold' },
        { at: 1, x: 100, y: 0 },
        { at: 3, x: 100, y: 100 },
      ],
    }),
  });
  const sample = sampleMotionPath(layer, 2.5);
  assert.ok(sample);
  assert.equal(sample.keyframes.length, 3);
  nearPoint(sample.keyframes[0].point, { x: 300, y: 350 });
  nearPoint(sample.keyframes[1].point, { x: 400, y: 350 });
  nearPoint(sample.keyframes[2].point, { x: 400, y: 450 });
  near(sample.keyframes[0].pageAt, 1.5);
  near(sample.keyframes[2].pageAt, 4.5);
  assert.deepEqual(
    sample.keyframes.map((node) => node.active),
    [false, true, false],
  );

  assert.equal(sample.segments.length, 2);
  assert.equal(sample.segments[0].hold, true);
  assert.equal(sample.segments[0].ticks.length, 0);
  assert.equal(sample.segments[1].hold, false);
  assert.equal(sample.segments[1].points.length, 17);
  nearPoint(sample.segments[1].points[8], { x: 400, y: 400 });
  assert.equal(sample.segments[1].ticks.length, 10);
  near(sample.segments[1].ticks[0].y, 350 + 100 / 11);
  near(sample.segments[1].ticks[9].y, 350 + 1000 / 11);
});

test('sampleMotionPath caps ticks across segments at 160', () => {
  const translate = Array.from({ length: 21 }, (_, index) => ({
    at: index,
    x: index * 10,
    y: 0,
  }));
  const layer = makeLayer({ motion: makeMotion({ duration: 20, translate }) });
  const sample = sampleMotionPath(layer, 0);
  assert.ok(sample);
  assert.equal(sample.segments.length, 20);
  const ticks = sample.segments.reduce((sum, segment) => sum + segment.ticks.length, 0);
  assert.equal(ticks, 160);
});

test('collectSnapTargets layers guide, layer and grid priorities with group exclusions', () => {
  const moving = makeLayer({ id: 'moving', x: 100, y: 200 });
  const other = makeLayer({ id: 'other', x: 600, y: 100, width: 200, height: 100 });
  const selected = makeLayer({ id: 'selected', x: 800, y: 300, width: 100, height: 100 });
  const targets = collectSnapTargets(pageWith([moving, other, selected]), 1280, 720, 'moving', 0, {
    excludeLayerIds: ['selected'],
    guides: [
      { id: 'guide-x', axis: 'x', position: 300 },
      { id: 'guide-y', axis: 'y', position: 500 },
    ],
    grid: { size: 400 },
  });

  assert.equal(targets.vertical[0].source, 'guide');
  assert.equal(targets.vertical[0].guideId, 'guide-x');
  assert.equal(targets.vertical[0].priority, SNAP_PRIORITY.guide);
  assert.ok(targets.vertical.every((line) => line.at !== 850));
  assert.ok(targets.vertical.some((line) => line.at === 600 && line.source === 'layer'));
  assert.ok(targets.vertical.some((line) => line.at === 400 && line.source === 'grid'));
  assert.ok(!targets.horizontal.some((line) => line.guideId === 'guide-x'));
  assert.ok(targets.horizontal.some((line) => line.guideId === 'guide-y'));
  assert.equal(targets.vertical.filter((line) => line.source === 'grid').length, 5);
});

test('solvePositionSnap prefers a guide over closer layer and grid lines', () => {
  const targets: SnapTargets = {
    vertical: [
      { at: 620, from: 0, to: 720, priority: 0, source: 'guide', guideId: 'guide-1' },
      { at: 610, from: 0, to: 720, priority: 1, source: 'layer' },
      { at: 600, from: 0, to: 720, priority: 2, source: 'grid' },
    ],
    horizontal: [],
  };
  const moving: Rect2D = { x: 600, y: 100, width: 100, height: 100 };
  const result = solvePositionSnap(moving, { x: 5, y: 0 }, targets, 25);
  near(result.dx, 20);
  near(result.dy, 0);
  assert.equal(result.vertical?.at, 620);
  assert.equal(result.vertical?.guideId, 'guide-1');
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].source, 'guide');
});

test('solvePositionSnap snaps at the threshold boundary but not past it', () => {
  const targets: SnapTargets = {
    vertical: [{ at: 500, from: 0, to: 720 }],
    horizontal: [{ at: 400, from: 0, to: 1280 }],
  };
  const moving: Rect2D = { x: 399, y: 299, width: 100, height: 100 };
  const inside = solvePositionSnap(moving, { x: 0, y: 0 }, targets, 1);
  near(inside.dx, 1);
  near(inside.dy, 1);
  assert.equal(inside.guides.length, 2);

  const outside = solvePositionSnap(moving, { x: 0, y: 0 }, targets, 0.999);
  near(outside.dx, 0);
  near(outside.dy, 0);
  assert.equal(outside.guides.length, 0);
  assert.equal(outside.vertical, null);
  assert.equal(outside.horizontal, null);
});

test('legacy SnapLines without priority still snap to the closest line', () => {
  const targets: SnapTargets = {
    vertical: [
      { at: 600, from: 0, to: 720 },
      { at: 604, from: 0, to: 720 },
    ],
    horizontal: [],
  };
  const moving: Rect2D = { x: 505, y: 100, width: 100, height: 100 };
  const result = solvePositionSnap(moving, { x: 0, y: 0 }, targets, 10);
  near(result.dx, -1);
  assert.equal(result.vertical?.at, 604);
});

test('solvePointSnap snaps points by priority and reports highlight lines', () => {
  const targets: SnapTargets = {
    vertical: [
      { at: 320, from: 0, to: 720, priority: 2, source: 'grid' },
      { at: 316, from: 0, to: 720, priority: 0, source: 'guide', guideId: 'guide-v' },
    ],
    horizontal: [{ at: 200, from: 0, to: 1280, priority: 1, source: 'layer' }],
  };
  const result = solvePointSnap({ x: 320, y: 202 }, targets, 6);
  nearPoint(result.point, { x: 316, y: 200 });
  assert.equal(result.guides.length, 2);
  assert.equal(result.guides[0].guideId, 'guide-v');
  assert.equal(result.vertical?.source, 'guide');
  assert.equal(result.horizontal?.source, 'layer');

  const off = solvePointSnap({ x: 320, y: 202 }, targets, 0);
  nearPoint(off.point, { x: 320, y: 202 });
  assert.equal(off.guides.length, 0);
  assert.equal(off.vertical, null);
  assert.equal(off.horizontal, null);
});

test('snapThresholdPage keeps the snap distance at 6 screen pixels', () => {
  near(snapThresholdPage(1), 6);
  near(snapThresholdPage(0.5), 12);
  near(snapThresholdPage(2), 3);
  assert.ok(snapThresholdPage(0) > 0);
  assert.equal(snapThresholdPage(1, -4), 0);
});

test('solveStaticResize honors priority over distance on one axis', () => {
  const targets: SnapTargets = {
    vertical: [
      { at: 700, from: 0, to: 720, priority: 0, source: 'guide', guideId: 'guide-v' },
      { at: 690, from: 0, to: 720, priority: 1, source: 'layer' },
    ],
    horizontal: [],
  };
  const result = solveStaticResize(
    makeLayer(),
    0,
    'e',
    { x: 685, y: 350 },
    {
      keepAspect: false,
      snapTargets: targets,
      snapThresholdPage: 20,
    },
  );
  near(result.patch.width!, 600);
  near(result.patch.x!, 100);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].guideId, 'guide-v');
});

test('solveStaticResize keeps one aspect candidate and lets a guide win', () => {
  const targets: SnapTargets = {
    vertical: [{ at: 597, from: 0, to: 720, priority: 1, source: 'layer' }],
    horizontal: [{ at: 570, from: 0, to: 1280, priority: 0, source: 'guide', guideId: 'guide-h' }],
  };
  const result = solveStaticResize(
    makeLayer(),
    0,
    'se',
    { x: 595, y: 505 },
    {
      keepAspect: true,
      snapTargets: targets,
      snapThresholdPage: 20,
    },
  );
  near(result.patch.width!, 493.33);
  near(result.patch.height!, 370);
  near(result.patch.width! / result.patch.height!, 4 / 3, 1e-3);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].orientation, 'horizontal');
  assert.equal(result.guides[0].guideId, 'guide-h');
  near(result.guides[0].at, 570);
});

test('solveStaticResize prefers the dominant axis when aspect candidates tie on priority', () => {
  const targets: SnapTargets = {
    vertical: [{ at: 597, from: 0, to: 720, priority: 1, source: 'layer' }],
    horizontal: [{ at: 571.25, from: 0, to: 1280, priority: 1, source: 'layer' }],
  };
  const result = solveStaticResize(
    makeLayer(),
    0,
    'se',
    { x: 595, y: 505 },
    {
      keepAspect: true,
      snapTargets: targets,
      snapThresholdPage: 20,
    },
  );
  near(result.patch.width!, 497);
  near(result.patch.height!, 372.75);
  assert.equal(result.guides.length, 1);
  assert.equal(result.guides[0].orientation, 'vertical');
  near(result.guides[0].at, 597);
});

test('solveStaticResize rejects cross-axis projections that jump a slightly rotated handle far past threshold', () => {
  const layer = makeLayer({
    x: 100,
    y: 210,
    width: 400,
    height: 300,
    motion: {
      enabled: true,
      delay: 0,
      duration: 1,
      staticAngle: 1,
      translate: [],
      scale: [],
      rotation: [],
    },
  });
  const frame = computeLayerFrame(layer, 0);
  // Horizontal page center line y=360 sits within 4px of the slightly rotated east handle.
  const targets: SnapTargets = {
    vertical: [],
    horizontal: [{ at: 360, from: 0, to: 1280, priority: 0, source: 'page' }],
  };
  const result = solveStaticResize(layer, 0, 'e', frame.handles.e, {
    keepAspect: false,
    snapTargets: targets,
    snapThresholdPage: 12,
  });
  near(result.patch.width!, 400, 0.5);
  assert.equal(result.guides.length, 0);
});

test('solveStaticResize keepAspect preserves an exact distance=0 high-priority guide and breaks non-zero ties by dominant axis', () => {
  const exactTargets: SnapTargets = {
    vertical: [{ at: 597, from: 0, to: 720, priority: 1, source: 'layer' }],
    horizontal: [
      { at: 571.25, from: 0, to: 1280, priority: 0, source: 'guide', guideId: 'g-exact' },
    ],
  };
  const exact = solveStaticResize(
    makeLayer(),
    0,
    'se',
    { x: 595, y: 505 },
    { keepAspect: true, snapTargets: exactTargets, snapThresholdPage: 20 },
  );
  near(exact.patch.width!, 495);
  near(exact.patch.height!, 371.25);
  assert.equal(exact.guides.length, 1);
  assert.equal(exact.guides[0].guideId, 'g-exact');

  const tieTargets: SnapTargets = {
    vertical: [{ at: 597, from: 0, to: 720, priority: 1, source: 'layer' }],
    horizontal: [{ at: 571.5, from: 0, to: 1280, priority: 1, source: 'layer' }],
  };
  const tie = solveStaticResize(
    makeLayer(),
    0,
    'se',
    { x: 595, y: 505 },
    { keepAspect: true, snapTargets: tieTargets, snapThresholdPage: 20 },
  );
  near(tie.patch.width!, 497);
  assert.equal(tie.guides[0].orientation, 'vertical');
});

test('computeRotationHandlePage stays outside a flipY layer and resize snap spans remain ordered', () => {
  const flipped = makeLayer({ flipY: true });
  const frame = computeLayerFrame(flipped, 0);
  const rotatePt = computeRotationHandlePage(frame, 1, 24);
  // flipY puts handles.n at the bottom edge (y=500); the handle must extend downward outside (y=524).
  near(frame.handles.n.y, 500);
  near(rotatePt.y, 524);

  const targets: SnapTargets = {
    vertical: [{ at: 500, from: 400, to: 450, priority: 1, source: 'layer' }],
    horizontal: [],
  };
  const resized = solveStaticResize(
    flipped,
    0,
    'e',
    { x: 498, y: 350 },
    { keepAspect: false, snapTargets: targets, snapThresholdPage: 10 },
  );
  assert.equal(resized.guides.length, 1);
  assert.ok(resized.guides[0].from <= 200);
  assert.ok(resized.guides[0].to >= 500);
});

test('solvePinnedResizeOrigin keeps opposite anchor pinned under rotation, flipY and scale', () => {
  const layer = makeLayer({
    x: 200,
    y: 150,
    width: 240,
    height: 80,
    flipY: true,
    pivot: { x: 0.5, y: 0.5 },
    motion: {
      delay: 0,
      duration: 2,
      staticAngle: 35,
      staticScale: 1.5,
      rotation: [],
      translate: [],
      scale: [],
    },
  });
  const before = computeLayerFrame(layer, 0);
  for (const [handle, anchorKey] of [
    ['n', 's'],
    ['nw', 'se'],
    ['ne', 'sw'],
    ['s', 'n'],
  ] as const) {
    const nextW = 160;
    const nextH = 140;
    const origin = solvePinnedResizeOrigin(layer, 0, handle, nextW, nextH);
    const after = computeLayerFrame(
      { ...layer, x: origin.x, y: origin.y, width: nextW, height: nextH },
      0,
    );
    near(after.handles[anchorKey].x, before.handles[anchorKey].x, 0.05);
    near(after.handles[anchorKey].y, before.handles[anchorKey].y, 0.05);
  }
});
