import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  StudioDocument,
  StudioImageLayer,
  StudioLayer,
  StudioShapeLayer,
} from '../src/core/studio-model.ts';
import { defaultAdjustments } from '../src/core/studio-model.ts';
import {
  adjustmentsFilter,
  collectStudioSnapTargets,
  hitStudioLayer,
  solveStudioResize,
  solveStudioRotation,
  studioDocToSourcePoint,
  studioDocToSourceTransform,
  studioLayerAabb,
  studioLayerDocToLocal,
  studioLayerLocalToDoc,
  studioLayerMatrix,
  studioSourceRect,
  studioSourceScale,
  studioSourceToDocTransform,
  StudioRenderer,
  type StudioRenderSource,
} from '../src/ui/studio-render.ts';

type Call = { op: string; args: unknown[]; state: Record<string, unknown> };

class FakeContext {
  calls: Call[] = [];
  filter = 'none';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  fillStyle: unknown = '#000000';
  strokeStyle: unknown = '#000000';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  font = '10px sans-serif';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  shadowColor = '';
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  letterSpacing = '0px';
  private record(op: string, args: unknown[]): void {
    this.calls.push({
      op,
      args,
      state: {
        filter: this.filter,
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        fillStyle: this.fillStyle,
      },
    });
  }
  save(): void {
    this.record('save', []);
  }
  restore(): void {
    this.record('restore', []);
  }
  transform(...args: number[]): void {
    this.record('transform', args);
  }
  setTransform(...args: number[]): void {
    this.record('setTransform', args);
  }
  translate(...args: number[]): void {
    this.record('translate', args);
  }
  rotate(...args: number[]): void {
    this.record('rotate', args);
  }
  scale(...args: number[]): void {
    this.record('scale', args);
  }
  drawImage(...args: unknown[]): void {
    this.record('drawImage', args);
  }
  fillRect(...args: number[]): void {
    this.record('fillRect', args);
  }
  clearRect(...args: number[]): void {
    this.record('clearRect', args);
  }
  beginPath(): void {
    this.record('beginPath', []);
  }
  closePath(): void {
    this.record('closePath', []);
  }
  moveTo(...args: number[]): void {
    this.record('moveTo', args);
  }
  lineTo(...args: number[]): void {
    this.record('lineTo', args);
  }
  rect(...args: number[]): void {
    this.record('rect', args);
  }
  roundRect(...args: number[]): void {
    this.record('roundRect', args);
  }
  ellipse(...args: number[]): void {
    this.record('ellipse', args);
  }
  fill(): void {
    this.record('fill', []);
  }
  stroke(): void {
    this.record('stroke', []);
  }
  fillText(...args: unknown[]): void {
    this.record('fillText', args);
  }
  strokeText(...args: unknown[]): void {
    this.record('strokeText', args);
  }
  setLineDash(...args: unknown[]): void {
    this.record('setLineDash', args);
  }
  strokeRect(...args: number[]): void {
    this.record('strokeRect', args);
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 8 };
  }
}

function context(): CanvasRenderingContext2D {
  return new FakeContext() as unknown as CanvasRenderingContext2D;
}

function recorder(ctx: CanvasRenderingContext2D): FakeContext {
  return ctx as unknown as FakeContext;
}

function base(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): Omit<StudioImageLayer, 'type' | 'assetId' | 'crop' | 'hasMask'> {
  return {
    id,
    name: id,
    visible: true,
    locked: false,
    x,
    y,
    width,
    height,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: defaultAdjustments(),
  };
}

function imageLayer(
  id: string,
  assetId: string,
  x: number,
  y: number,
  width: number,
  height: number,
): StudioImageLayer {
  return { ...base(id, x, y, width, height), type: 'image', assetId, crop: null, hasMask: false };
}

function shapeLayer(): StudioShapeLayer {
  return {
    ...base('shape', 10, 10, 40, 30),
    type: 'shape',
    shape: 'ellipse',
    fill: '#ff0000',
    stroke: null,
    strokeWidth: 0,
    cornerRadius: 0,
  };
}

function makeDoc(layers: StudioLayer[]): StudioDocument {
  return {
    version: 1,
    id: 'doc',
    name: '稿',
    width: 200,
    height: 200,
    background: 'transparent',
    linkedAssetId: null,
    defaultTargetBinId: null,
    layers,
    updatedAt: '2026-12-02T00:00:00.000Z',
  };
}

const FAKE_IMAGE = { width: 100, height: 100 } as unknown as CanvasImageSource;

function source(overrides: Partial<StudioRenderSource> = {}): StudioRenderSource {
  return {
    asset: () => ({ image: FAKE_IMAGE, width: 100, height: 100, version: 1 }),
    mask: () => null,
    paint: () => null,
    ...overrides,
  };
}

function close(actual: number, expected: number, tolerance = 0.01): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' !~ ' + expected);
}

test('layer matrix maps local corners and round-trips through docToLocal', () => {
  const layer = imageLayer('a', 'asset', 100, 50, 200, 100);
  assert.deepEqual(studioLayerLocalToDoc(layer, { x: 0, y: 0 }), { x: 100, y: 50 });
  const center = studioLayerLocalToDoc(layer, { x: 100, y: 50 });
  assert.deepEqual(center, { x: 200, y: 100 });
  const back = studioLayerDocToLocal(layer, { x: 150, y: 75 });
  close(back.x, 50);
  close(back.y, 25);
  const rotated: StudioLayer = { ...layer, rotation: 90 };
  const corner = studioLayerLocalToDoc(rotated, { x: 0, y: 0 });
  close(corner.x, 250);
  close(corner.y, 0);
  const flipped: StudioLayer = { ...layer, flipX: true };
  const flippedCorner = studioLayerLocalToDoc(flipped, { x: 0, y: 0 });
  close(flippedCorner.x, 300);
  const inverse = studioLayerDocToLocal(flipped, flippedCorner);
  close(inverse.x, 0);
  const matrix = studioLayerMatrix(rotated);
  close(matrix.a, 0, 1e-9);
  close(matrix.b, 1, 1e-9);
});

test('source geometry respects non-destructive crop', () => {
  const layer: StudioImageLayer = {
    ...imageLayer('a', 'asset', 0, 0, 100, 100),
    crop: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  };
  const asset = { width: 200, height: 100 };
  assert.deepEqual(studioSourceRect(layer, asset), { x: 50, y: 25, width: 100, height: 50 });
  assert.deepEqual(studioDocToSourcePoint(layer, asset, { x: 50, y: 50 }), { x: 100, y: 50 });
  assert.deepEqual(studioDocToSourcePoint(layer, asset, { x: 0, y: 0 }), { x: 50, y: 25 });
  assert.equal(studioSourceScale(layer, asset), 0.75);
  const transform = studioDocToSourceTransform(layer, asset);
  for (const point of [
    { x: 0, y: 0 },
    { x: 30, y: 70 },
    { x: 100, y: 100 },
  ]) {
    const mapped = studioDocToSourcePoint(layer, asset, point);
    close(transform.a * point.x + transform.c * point.y + transform.e, mapped.x);
    close(transform.b * point.x + transform.d * point.y + transform.f, mapped.y);
  }
  const inverse = studioSourceToDocTransform(layer, asset);
  const sourcePoint = { x: 70, y: 40 };
  const doc = {
    x: inverse.a * sourcePoint.x + inverse.c * sourcePoint.y + inverse.e,
    y: inverse.b * sourcePoint.x + inverse.d * sourcePoint.y + inverse.f,
  };
  const roundTrip = studioDocToSourcePoint(layer, asset, doc);
  close(roundTrip.x, sourcePoint.x, 0.01);
  close(roundTrip.y, sourcePoint.y, 0.01);
});

test('rotated and flipped crop maps document coordinates to source pixels', () => {
  const image: StudioImageLayer = {
    ...imageLayer('rotated', 'asset', 15, 35, 100, 50),
    rotation: 90,
    flipX: true,
    crop: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  };
  const asset = { width: 400, height: 100 };
  const transform = studioDocToSourceTransform(image, asset);
  // The layer's top-left maps to (90, 110) and its centre to (65, 60).
  close(transform.a * 90 + transform.c * 110 + transform.e, 100);
  close(transform.b * 90 + transform.d * 110 + transform.f, 25);
  close(transform.a * 65 + transform.c * 60 + transform.e, 200);
  close(transform.b * 65 + transform.d * 60 + transform.f, 50);
});

test('rotated layer bounds follow the centre transform', () => {
  const layer: StudioLayer = { ...imageLayer('a', 'asset', 0, 0, 100, 50), rotation: 90 };
  const aabb = studioLayerAabb(layer);
  close(aabb.x, 25);
  close(aabb.y, -25);
  close(aabb.width, 50);
  close(aabb.height, 100);
});

test('resize keeps the opposite corner anchored, including rotated layers', () => {
  const layer = imageLayer('a', 'asset', 10, 10, 100, 100);
  const result = solveStudioResize(layer, 'se', { x: 120, y: 115 }, { keepAspect: false });
  assert.deepEqual(result.patch, { x: 10, y: 10, width: 110, height: 105 });
  const northWest = solveStudioResize(layer, 'nw', { x: 20, y: 20 }, { keepAspect: false });
  assert.deepEqual(northWest.patch, { x: 20, y: 20, width: 90, height: 90 });
  const kept = solveStudioResize(layer, 'se', { x: 210, y: 110 }, { keepAspect: true });
  assert.equal(kept.patch.width, 200);
  assert.equal(kept.patch.height, 200);
  const rotated: StudioLayer = { ...layer, rotation: 37, x: 40, y: 60 };
  const anchorBefore = studioLayerLocalToDoc(rotated, { x: 0, y: 0 });
  const resized = solveStudioResize(rotated, 'se', { x: 200, y: 200 }, { keepAspect: false });
  const next = { ...rotated, ...resized.patch } as StudioLayer;
  const anchorAfter = studioLayerLocalToDoc(next, { x: 0, y: 0 });
  close(anchorAfter.x, anchorBefore.x, 0.05);
  close(anchorAfter.y, anchorBefore.y, 0.05);
});

test('rotation snaps to 15 degrees when requested', () => {
  const layer = imageLayer('a', 'asset', 0, 0, 100, 100);
  const center = { x: 50, y: 50 };
  const start = { x: 100, y: 50 };
  const below = { x: 50, y: 120 };
  const free = solveStudioRotation(layer, 0, start, below, false);
  close(free.angle, 90);
  const snapped = solveStudioRotation(layer, 0, start, { x: 100, y: 60 }, true);
  assert.equal(snapped.angle % 15, 0);
});

test('snap targets include canvas guides and sibling edges but not hidden layers', () => {
  const doc = makeDoc([
    imageLayer('a', 'asset', 0, 0, 50, 50),
    { ...imageLayer('b', 'asset', 100, 100, 50, 50), visible: false },
  ]);
  const targets = collectStudioSnapTargets(doc, 'a');
  assert.ok(targets.vertical.some((line) => line.at === doc.width / 2));
  assert.ok(targets.horizontal.some((line) => line.at === doc.height));
  assert.ok(!targets.vertical.some((line) => line.at === 125), 'hidden layer edges stay out');
});

test('hit testing walks top-most first and skips locked or hidden layers', () => {
  const doc = makeDoc([
    imageLayer('bottom', 'asset', 0, 0, 100, 100),
    imageLayer('top', 'asset', 50, 50, 100, 100),
  ]);
  assert.equal(hitStudioLayer(doc, { x: 75, y: 75 })?.id, 'top');
  const lockedDoc = makeDoc([
    imageLayer('bottom', 'asset', 0, 0, 100, 100),
    { ...imageLayer('top', 'asset', 50, 50, 100, 100), locked: true },
  ]);
  assert.equal(hitStudioLayer(lockedDoc, { x: 75, y: 75 })?.id, 'bottom');
  assert.equal(hitStudioLayer(lockedDoc, { x: 75, y: 75 }, { skipLocked: false })?.id, 'top');
  assert.equal(hitStudioLayer(doc, { x: 400, y: 400 }), null);
});

test('renderer draws layers bottom-up with opacity, blend and adjustments', () => {
  const doc = makeDoc([
    imageLayer('a', 'asset', 0, 0, 100, 100),
    { ...imageLayer('b', 'asset2', 10, 10, 50, 50), opacity: 0.5, blendMode: 'multiply' },
    { ...shapeLayer(), adjustments: { ...defaultAdjustments(), brightness: 50 } },
  ]);
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source());
  const calls = recorder(ctx).calls;
  const draws = calls.filter((call) => call.op === 'drawImage');
  assert.equal(draws.length, 2);
  assert.equal(draws[0].state.globalAlpha, 1);
  assert.equal(draws[1].state.globalAlpha, 0.5);
  assert.equal(draws[1].state.globalCompositeOperation, 'multiply');
  const filters = calls.filter((call) => call.op === 'transform').length;
  assert.equal(filters, 3);
  assert.ok(calls.some((call) => call.state.filter !== 'none'));
  assert.ok(adjustmentsFilter(defaultAdjustments()) === 'none');
  assert.match(
    adjustmentsFilter({ brightness: 50, contrast: 0, saturation: 0, temperature: 0 }),
    /brightness/,
  );
  assert.match(
    adjustmentsFilter({ brightness: 0, contrast: 0, saturation: 0, temperature: 40 }),
    /sepia/,
  );
});

test('hidden and transparent layers are skipped', () => {
  const doc = makeDoc([
    { ...imageLayer('hidden', 'asset', 0, 0, 100, 100), visible: false },
    { ...imageLayer('clear', 'asset', 0, 0, 100, 100), opacity: 0 },
    imageLayer('shown', 'asset', 0, 0, 100, 100),
  ]);
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source());
  assert.equal(recorder(ctx).calls.filter((call) => call.op === 'drawImage').length, 1);
});

test('small negative temperatures do not rotate the original hues by 180 degrees', () => {
  const cold = (temperature: number) =>
    adjustmentsFilter({
      ...defaultAdjustments(),
      temperature,
    });
  assert.doesNotMatch(cold(-1), /hue-rotate\(180deg\)/);
  assert.notEqual(cold(-1), cold(-80));
});

test('missing assets render a labelled placeholder', () => {
  const doc = makeDoc([imageLayer('a', 'gone', 0, 0, 100, 100)]);
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source({ asset: () => null }));
  const texts = recorder(ctx).calls.filter((call) => call.op === 'fillText');
  assert.equal(texts.length, 1);
  assert.equal(texts[0].args[0], '源图缺失');
});

test('masked images composite image and mask into an offscreen surface', () => {
  const layer: StudioImageLayer = {
    ...imageLayer('a', 'asset', 0, 0, 100, 100),
    hasMask: true,
    crop: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
  };
  const doc = makeDoc([layer]);
  const inner = context();
  const factory = (width: number, height: number) =>
    ({
      width,
      height,
      getContext: () => inner,
    }) as unknown as HTMLCanvasElement;
  const maskCanvas = { width: 100, height: 100 } as unknown as CanvasImageSource;
  const renderer = new StudioRenderer(factory);
  const ctx = context();
  renderer.draw(
    ctx,
    doc,
    source({
      mask: () => ({ canvas: maskCanvas, width: 100, height: 100, revision: 1 }),
    }),
  );
  const innerCalls = recorder(inner).calls;
  assert.ok(
    innerCalls.some(
      (call) => call.op === 'drawImage' && call.state.globalCompositeOperation === 'destination-in',
    ),
  );
  assert.deepEqual(
    innerCalls.find(
      (call) => call.op === 'drawImage' && call.state.globalCompositeOperation === 'destination-in',
    )?.args,
    [maskCanvas, 25, 25, 50, 50, 0, 0, 50, 50],
  );
  assert.ok(recorder(ctx).calls.some((call) => call.op === 'drawImage'));
});

test('text layers are laid out through the shared text kernel', () => {
  const doc = makeDoc([
    {
      ...base('text', 10, 10, 180, 60),
      type: 'text',
      style: {
        text: '绘本文字',
        fontFamily: 'sans-serif',
        fontSize: 24,
        fontWeight: 'normal',
        color: '#222222',
        align: 'left',
        lineHeight: 1.35,
        letterSpacing: 0,
        strokeColor: null,
        strokeWidth: 0,
        shadow: null,
        box: null,
      },
    },
  ]);
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source());
  const texts = recorder(ctx).calls.filter((call) => call.op === 'fillText');
  assert.equal(texts[0].args[0], '绘本文字');
});

test('background fills before layers in draw()', () => {
  const doc = { ...makeDoc([imageLayer('a', 'asset', 0, 0, 10, 10)]), background: '#123456' };
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source());
  const calls = recorder(ctx).calls;
  const firstFill = calls.findIndex((call) => call.op === 'fillRect');
  const firstImage = calls.findIndex((call) => call.op === 'drawImage');
  assert.ok(firstFill >= 0 && firstFill < firstImage);
  assert.equal(calls[firstFill].state.fillStyle, '#123456');
});

test('transparent layer export can skip the canvas background', () => {
  const doc = { ...makeDoc([imageLayer('a', 'asset', 0, 0, 10, 10)]), background: '#123456' };
  const ctx = context();
  new StudioRenderer().draw(ctx, doc, source(), { background: false });
  assert.equal(
    recorder(ctx).calls.some((call) => call.op === 'fillRect'),
    false,
    'no background fill for a single-layer export',
  );
});
