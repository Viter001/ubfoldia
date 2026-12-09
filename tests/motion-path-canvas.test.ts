import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CommandService,
  createProject,
  type Command,
  type Layer,
  type Motion,
  type Page,
} from '../src/core/project.ts';
import {
  MOTION_SHAPE_MIN_EXTENT,
  computeViewportTransform,
  isMeaningfulMotionShape,
  motionShapeBounds,
  nearestMotionPathInsertion,
  sampleMotionPath,
  sampleMotionPathForEditing,
} from '../src/core/canvas-geometry.ts';
import {
  appendMotionPathPoint,
  createMotionShape,
  insertMotionPathPoint,
  motionPathInsertBlocker,
  motionPathOrigin,
} from '../src/core/motion-path-edit.ts';
import { MotionPathOverlay, MotionShapeDraft } from '../src/ui/MotionPathOverlay.tsx';
import { PageCanvas } from '../src/ui/PageCanvas.tsx';
import type { PageTool } from '../src/ui/page-tools.ts';
import { pageToScreen, type Point2D } from '../src/core/canvas-geometry.ts';

const VIEW = computeViewportTransform({
  viewportWidth: 800,
  viewportHeight: 600,
  pageWidth: 1280,
  pageHeight: 720,
  zoomMode: 'fit',
  zoom: 1,
  panX: 0,
  panY: 0,
  padding: 16,
});

function motion(patch: Partial<Motion> = {}): Motion {
  return {
    delay: 0,
    duration: 5,
    rotation: [],
    translate: [],
    scale: [],
    ...patch,
  };
}

function fixture(options: { motion?: Motion | null; layerPatch?: Partial<Layer> } = {}) {
  const service = new CommandService(createProject('路径画布', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '页' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0 }).id!;
  const patch: Partial<Layer> = {
    x: 100,
    y: 200,
    width: 300,
    height: 200,
    ...(options.motion === undefined ? {} : { motion: options.motion }),
    ...options.layerPatch,
  };
  service.execute({ type: 'layer.patch', pageId, layerId, patch } as Command);
  return { service, pageId, layerId };
}

function pageOf(service: CommandService, pageId: string): Page {
  return service.project.pages.find((item) => item.id === pageId)!;
}

function layerOf(service: CommandService, pageId: string, layerId: string): Layer {
  return pageOf(service, pageId).layers.find((item) => item.id === layerId)!;
}

function playbackStub() {
  return {
    time: 0,
    duration: 6,
    playing: false,
    rate: 1,
    seek: () => {},
    togglePlay: () => {},
    pause: () => {},
    step: () => {},
    setRate: () => {},
  } as never;
}

function renderCanvas(
  fixtureValue: { service: CommandService; pageId: string; layerId: string },
  options: {
    activeTool?: PageTool;
    selectedIds?: string[];
    page?: Page;
    selectedLayerId?: string;
  } = {},
) {
  const { service, pageId, layerId } = fixtureValue;
  return renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page: options.page ?? pageOf(service, pageId),
      selectedLayerId: options.selectedLayerId ?? layerId,
      selectedLayerIds: options.selectedIds ?? [layerId],
      missing: [],
      playback: playbackStub(),
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
      ...(options.activeTool ? { activeTool: options.activeTool } : {}),
    }),
  );
}

function curvedLayer() {
  return fixture({
    motion: motion({
      translate: [
        { at: 0, x: 100, y: 80, outHandle: { dx: 120, dy: 0 } },
        { at: 1, x: 300, y: 200, inHandle: { dx: -120, dy: 0 }, outHandle: { dx: 30, dy: -60 } },
        { at: 2, x: 360, y: 120, inHandle: { dx: -40, dy: 40 } },
      ],
    }),
  });
}

test('pen sampling keeps a base marker at zero frames and one frame at a time', () => {
  const empty = fixture();
  const emptyLayer = layerOf(empty.service, empty.pageId, empty.layerId);
  const emptySample = sampleMotionPathForEditing(emptyLayer, 0);
  assert.equal(emptySample.empty, true);
  assert.equal(emptySample.keyframes.length, 1);
  assert.deepEqual(emptySample.keyframes[0].point, motionPathOrigin(emptyLayer));
  assert.equal(emptySample.segments.length, 0);
  assert.equal(emptySample.handles.length, 0);
  assert.equal(sampleMotionPath(emptyLayer, 0), null, 'legacy V contract is unchanged');

  const single = fixture({ motion: motion({ translate: [{ at: 1, x: 50, y: 60 }] }) });
  const singleLayer = layerOf(single.service, single.pageId, single.layerId);
  const singleSample = sampleMotionPathForEditing(singleLayer, 1);
  assert.equal(singleSample.empty, false);
  assert.equal(singleSample.keyframes.length, 1);
  const origin = motionPathOrigin(singleLayer);
  assert.deepEqual(singleSample.keyframes[0].point, { x: origin.x + 50, y: origin.y + 60 });
  assert.equal(singleSample.keyframes[0].pageAt, 1);
  assert.equal(sampleMotionPath(singleLayer, 1), null);
});

test('pen sampling matches the player curve and exposes tangent handles', () => {
  const f = curvedLayer();
  const layer = layerOf(f.service, f.pageId, f.layerId);
  const editing = sampleMotionPathForEditing(layer, 1);
  const legacy = sampleMotionPath(layer, 1);
  assert.ok(legacy);
  assert.equal(editing.segments.length, 2);
  for (let segment = 0; segment < editing.segments.length; segment += 1) {
    const a: Point2D[] = editing.segments[segment].points;
    const b: Point2D[] = legacy.segments[segment].points;
    assert.equal(a.length, b.length);
    for (let index = 0; index < a.length; index += 1) {
      assert.ok(Math.abs(a[index].x - b[index].x) < 1e-6, 'x matches the player sampling');
      assert.ok(Math.abs(a[index].y - b[index].y) < 1e-6, 'y matches the player sampling');
    }
  }
  // Segment 0 bows away from its chord: at least one sampled point is well
  // off the straight line, so the drawn path really follows the cubic.
  const points = editing.segments[0].points;
  const chord = { x: points.at(-1)!.x - points[0].x, y: points.at(-1)!.y - points[0].y };
  const chordLength = Math.hypot(chord.x, chord.y);
  let maxOffset = 0;
  for (const point of points) {
    const dx = point.x - points[0].x;
    const dy = point.y - points[0].y;
    maxOffset = Math.max(maxOffset, Math.abs(dx * chord.y - dy * chord.x) / chordLength);
  }
  assert.ok(maxOffset > 5, 'spatial handles bend the drawn path');

  assert.equal(editing.handles.length, 4);
  const out0 = editing.handles.find((item) => item.index === 0 && item.side === 'out')!;
  assert.deepEqual(out0.point, { x: out0.anchor.x + 120, y: out0.anchor.y });
  const curves = editing.curves;
  assert.ok(curves[0].cubic, 'segment 0 carries an exact cubic');
  assert.equal(curves[0].hold, false);
});

test('nearest insertion resolves straight and curved segments', () => {
  const straight = fixture({
    motion: motion({
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 200, y: 100 },
      ],
    }),
  });
  const straightLayer = layerOf(straight.service, straight.pageId, straight.layerId);
  const straightOrigin = motionPathOrigin(straightLayer);
  const hit = nearestMotionPathInsertion(
    straightLayer,
    { x: straightOrigin.x + 100, y: straightOrigin.y + 50 },
    5,
    0,
  );
  assert.ok(hit);
  assert.equal(hit.segmentIndex, 0);
  assert.ok(Math.abs(hit.parameter - 0.5) < 1e-6);
  assert.ok(Math.abs(hit.point.x - (straightOrigin.x + 100)) < 1e-6);

  const f = curvedLayer();
  const layer = layerOf(f.service, f.pageId, f.layerId);
  const sample = sampleMotionPathForEditing(layer, 0);
  const target = sample.segments[0].points[8];
  const curved = nearestMotionPathInsertion(layer, target, 5, 0);
  assert.ok(curved);
  assert.ok(curved.parameter > 0.1 && curved.parameter < 0.9);
  assert.ok(Math.hypot(curved.point.x - target.x, curved.point.y - target.y) < 1);

  // No hit beyond the hit radius, and hold segments are never insertable.
  assert.equal(nearestMotionPathInsertion(straightLayer, { x: 5000, y: 5000 }, 10, 0), null);
  const hold = fixture({
    motion: motion({
      translate: [
        { at: 0, x: 0, y: 0, easing: 'hold' },
        { at: 1, x: 200, y: 100 },
      ],
    }),
  });
  assert.equal(
    nearestMotionPathInsertion(
      layerOf(hold.service, hold.pageId, hold.layerId),
      { x: 300, y: 300 },
      1000,
      0,
    ),
    null,
  );
});

test('motion shape bounds normalise reverse drags, Shift squares and clicks', () => {
  assert.deepEqual(motionShapeBounds({ x: 400, y: 300 }, { x: 100, y: 50 }), {
    x: 100,
    y: 50,
    width: 300,
    height: 250,
  });
  const square = motionShapeBounds({ x: 400, y: 300 }, { x: 100, y: 350 }, { square: true });
  assert.equal(square.width, 300);
  assert.equal(square.height, 300);
  assert.equal(MOTION_SHAPE_MIN_EXTENT, 8);
  assert.equal(isMeaningfulMotionShape({ x: 0, y: 0, width: 7, height: 100 }), false);
  assert.equal(isMeaningfulMotionShape({ x: 0, y: 0, width: 8, height: 8 }), true);
  assert.equal(isMeaningfulMotionShape(motionShapeBounds({ x: 5, y: 5 }, { x: 5, y: 5 })), false);

  // Reverse drag + square still feeds a real ellipse group through one helper.
  const f = fixture();
  const layer = layerOf(f.service, f.pageId, f.layerId);
  const motionDraft = createMotionShape(layer, 'ellipse', square);
  assert.ok(motionDraft);
  assert.equal(motionDraft.translate.length, 5);
});

test('shape draft renders a dashed box at scaled screen coordinates', () => {
  const bounds = { x: 100, y: 200, width: 300, height: 200 };
  const markup = renderToStaticMarkup(
    React.createElement(MotionShapeDraft, { bounds, view: VIEW }),
  );
  const topLeft = pageToScreen(VIEW, { x: 100, y: 200 });
  assert.match(markup, /data-testid="canvas-motion-shape-draft"/);
  assert.match(markup, new RegExp('left:' + topLeft.x + 'px'));
  assert.match(markup, new RegExp('width:' + 300 * VIEW.effectiveScale + 'px'));
});

test('no-space hides insert targets for a full 64-frame track and a 1 ms window', () => {
  const fullKeys = Array.from({ length: 64 }, (_, index) => ({
    at: Math.round(index * 20) / 1000,
    x: index * 4,
    y: 0,
  }));
  const full = fixture({ motion: motion({ duration: 2, translate: fullKeys }) });
  const fullLayer = layerOf(full.service, full.pageId, full.layerId);
  assert.equal(motionPathInsertBlocker(fullLayer, 0), 'no-space');
  assert.equal(insertMotionPathPoint(fullLayer, 0, 0.5), null);
  const fullMarkup = renderCanvas(full, { activeTool: 'pen' });
  assert.doesNotMatch(fullMarkup, /data-testid="canvas-motion-insert-0"/);
  assert.match(fullMarkup, /data-testid="canvas-motion-node-63"/);

  const gap = fixture({
    motion: motion({
      duration: 2,
      translate: [
        { at: 1, x: 0, y: 0 },
        { at: 1.001, x: 100, y: 0 },
      ],
    }),
  });
  const gapLayer = layerOf(gap.service, gap.pageId, gap.layerId);
  assert.equal(motionPathInsertBlocker(gapLayer, 0), 'no-space');
  const gapPoint = { x: motionPathOrigin(gapLayer).x + 50, y: motionPathOrigin(gapLayer).y };
  const gapHit = nearestMotionPathInsertion(gapLayer, gapPoint, 5, 0);
  assert.ok(gapHit, 'the geometry still resolves a nearest point');
  assert.equal(insertMotionPathPoint(gapLayer, 0, gapHit.parameter), null);
  const gapMarkup = renderCanvas(gap, { activeTool: 'pen' });
  assert.doesNotMatch(gapMarkup, /data-testid="canvas-motion-insert-0"/);

  // The 2 ms window is still insertable, so the gate above is not over-eager.
  const roomy = fixture({
    motion: motion({
      duration: 2,
      translate: [
        { at: 1, x: 0, y: 0 },
        { at: 1.002, x: 100, y: 0 },
      ],
    }),
  });
  const roomyLayer = layerOf(roomy.service, roomy.pageId, roomy.layerId);
  assert.equal(motionPathInsertBlocker(roomyLayer, 0), null);
  const draft = insertMotionPathPoint(roomyLayer, 0, 0.5);
  assert.ok(draft);
  assert.equal(draft.translate.length, 3);
});

test('extreme splits that cannot keep their shape resolve to null (no write)', () => {
  const f = fixture({
    motion: motion({
      duration: 2,
      translate: [
        { at: 0, x: 20000, y: 0, outHandle: { dx: 10000, dy: 0 } },
        { at: 1, x: 20000, y: 10, inHandle: { dx: 10000, dy: 0 } },
      ],
    }),
  });
  const layer = layerOf(f.service, f.pageId, f.layerId);
  assert.equal(motionPathInsertBlocker(layer, 0), null, 'the interval itself has room');
  const target = { x: motionPathOrigin(layer).x + 27500, y: motionPathOrigin(layer).y + 5 };
  const hit = nearestMotionPathInsertion(layer, target, 50, 0);
  assert.ok(hit, 'the curve still has a nearest parameter');
  assert.equal(
    insertMotionPathPoint(layer, hit.segmentIndex, hit.parameter),
    null,
    'out-of-schema split returns null instead of a distorted track',
  );
});

test('P shows nodes, handles and insert hits while V keeps the old anchors', () => {
  const f = curvedLayer();
  const pen = renderCanvas(f, { activeTool: 'pen' });
  assert.match(pen, /data-testid="canvas-motion-node-0"/);
  assert.match(pen, /data-testid="canvas-motion-node-2"/);
  assert.match(pen, /data-testid="canvas-motion-handle-out-0"/);
  assert.match(pen, /data-testid="canvas-motion-handle-in-1"/);
  assert.match(pen, /data-testid="canvas-motion-handle-out-1"/);
  assert.match(pen, /data-testid="canvas-motion-insert-0"/);
  assert.match(pen, /data-testid="canvas-motion-insert-1"/);
  assert.match(pen, /page-canvas-motion-line/);
  assert.match(
    pen,
    /data-testid="canvas-toggle-path"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-testid="canvas-toggle-path"/,
  );

  const select = renderCanvas(f);
  assert.match(select, /data-testid="canvas-motion-node-0"/);
  assert.match(select, /page-canvas-motion-line/);
  assert.doesNotMatch(select, /data-testid="canvas-motion-handle-out-0"/);
  assert.doesNotMatch(select, /data-testid="canvas-motion-insert-0"/);
});

test('P reveals the base path with one frame where V shows nothing', () => {
  const f = fixture({ motion: motion({ translate: [{ at: 1, x: 50, y: 60 }] }) });
  const pen = renderCanvas(f, { activeTool: 'pen' });
  assert.match(pen, /data-testid="canvas-motion-node-0"/);
  assert.doesNotMatch(pen, /data-testid="canvas-motion-insert-0"/);

  const select = renderCanvas(f);
  assert.doesNotMatch(select, /data-testid="canvas-motion-node-0"/);
});

test('pen-convert exposes the same frame nodes for corner conversion', () => {
  const f = curvedLayer();
  const markup = renderCanvas(f, { activeTool: 'pen-convert' });
  assert.match(markup, /data-testid="canvas-motion-node-1"/);
  assert.match(markup, /data-testid="canvas-motion-handle-in-1"/);
  assert.doesNotMatch(markup, /data-testid="canvas-motion-insert-0"/);
});

test('locking, multi-selection or a locked track removes the pen hit targets', () => {
  const f = curvedLayer();
  const locked = fixture({
    motion: motion({
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 100, y: 100 },
      ],
    }),
    layerPatch: { locked: true },
  });
  const lockedMarkup = renderCanvas(locked, { activeTool: 'pen' });
  assert.doesNotMatch(lockedMarkup, /data-testid="canvas-motion-node-0"/);
  assert.doesNotMatch(lockedMarkup, /data-testid="canvas-motion-insert-0"/);
  assert.match(lockedMarkup, /page-canvas-motion-line/);

  const second = f.service.execute({
    type: 'layer.add',
    pageId: f.pageId,
    kind: 'text',
    at: 0,
  }).id!;
  const multiMarkup = renderCanvas(f, {
    activeTool: 'pen',
    selectedIds: [f.layerId, second],
    selectedLayerId: f.layerId,
  });
  assert.doesNotMatch(multiMarkup, /data-testid="canvas-motion-node-0"/);
  assert.doesNotMatch(multiMarkup, /data-testid="canvas-motion-insert-0"/);

  const page = pageOf(f.service, f.pageId);
  const layer = page.layers.find((item) => item.id === f.layerId)!;
  const trackLockedPage: Page = {
    ...page,
    objectTracks: page.objectTracks.map((track) =>
      track.id === layer.trackId ? { ...track, locked: true } : track,
    ),
  };
  const trackMarkup = renderCanvas(f, { activeTool: 'pen', page: trackLockedPage });
  assert.doesNotMatch(trackMarkup, /data-testid="canvas-motion-node-0"/);
});

test('U keeps the single tool state and only draws a draft while dragging', () => {
  const f = curvedLayer();
  const markup = renderCanvas(f, { activeTool: 'path-shape' });
  assert.match(markup, /data-active-tool="path-shape"/);
  assert.doesNotMatch(markup, /data-testid="canvas-motion-shape-draft"/);
  // The shape tool reads the same selected layer and shows its path for context.
  assert.match(markup, /page-canvas-motion-line/);
  assert.doesNotMatch(markup, /data-testid="canvas-motion-(node|handle)-/);

  const straight = fixture();
  const draft = appendMotionPathPoint(
    layerOf(straight.service, straight.pageId, straight.layerId),
    1,
    { x: 400, y: 300 },
  );
  assert.ok(draft, 'the pen append helper stays available to the shape flow');
});

test('MotionPathOverlay stays inert when the layer is not editable', () => {
  const f = curvedLayer();
  const layer = layerOf(f.service, f.pageId, f.layerId);
  const sample = sampleMotionPathForEditing(layer, 0);
  const markup = renderToStaticMarkup(
    React.createElement(MotionPathOverlay, {
      sample,
      view: VIEW,
      editable: false,
      showInsert: true,
      insertBlockers: [],
      hover: null,
      onKeyframePointerDown: () => {},
      onHandlePointerDown: () => {},
      onInsertPointerDown: () => {},
      onInsertPointerMove: () => {},
      onInsertPointerLeave: () => {},
    }),
  );
  assert.equal(markup, '');
  assert.ok(sample.keyframes.length >= 2);
});
