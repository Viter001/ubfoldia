import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayerFrame, solveStaticResize } from '../src/core/canvas-geometry.ts';
import type { Layer } from '../src/core/project.ts';

// Promoted from the independent red case
// .agent/runs/20261207-page-m2-2/audit-rotated-snap.test.ts: a 30° rotated
// layer (normal and horizontally mirrored) dragging the east handle must pick
// the priority guide over a closer grid line and keep the opposite edge pinned.
const layer: Layer = {
  id: 'rotation-probe',
  type: 'image',
  name: '旋转缩放测试',
  x: 173,
  y: 110,
  width: 100,
  height: 72,
  pivot: { x: 0.4, y: 0.65 },
  crop: null,
  motion: { delay: 0, duration: 3, translate: [], scale: [], rotation: [], staticAngle: 30 },
  opacity: null,
  appearAt: 0,
  enabled: true,
  duration: 4,
  visible: true,
  trackId: 'object',
  groupId: null,
  assetId: 'image',
  fontSize: 30,
  color: '#111111',
  align: 'left',
  effect: { type: 'none', duration: 0.5 },
};

for (const flipX of [false, true]) {
  test(`rotated east handle honors priority and pins the opposite edge (flipX=${flipX})`, () => {
    const input = { ...layer, flipX };
    const { handles } = computeLayerFrame(input, 0);
    const along = {
      x: (handles.e.x - handles.w.x) / layer.width,
      y: (handles.e.y - handles.w.y) / layer.width,
    };
    const raw = { x: handles.w.x + along.x * 116, y: handles.w.y + along.y * 116 };
    const ruledX = handles.w.x + along.x * 120;
    const result = solveStaticResize(input, 0, 'e', raw, {
      keepAspect: false,
      snapThresholdPage: 6,
      snapTargets: {
        vertical: [
          { at: raw.x + 0.1, from: 0, to: 720, source: 'grid', priority: 2 },
          { at: ruledX, from: 0, to: 720, source: 'guide', priority: 0, guideId: 'rule-x' },
        ],
        horizontal: [],
      },
    });
    assert.equal(result.patch.width, 120);
    const after = computeLayerFrame({ ...input, ...result.patch }, 0);
    assert.ok(Math.abs(after.handles.e.x - ruledX) < 0.02);
    assert.ok(Math.hypot(after.handles.w.x - handles.w.x, after.handles.w.y - handles.w.y) < 0.02);
    assert.ok(result.guides.some((guide) => guide.guideId === 'rule-x'));
  });
}

test('a freely resized rotated corner reaches both nearby guides together', () => {
  const origin = computeLayerFrame(layer, 0).handles.nw;
  const right = { x: Math.cos(Math.PI / 6), y: Math.sin(Math.PI / 6) };
  const down = { x: -right.y, y: right.x };
  const target = {
    x: origin.x + right.x * 120 + down.x * 92,
    y: origin.y + right.y * 120 + down.y * 92,
  };
  const result = solveStaticResize(
    layer,
    0,
    'se',
    { x: target.x - 3, y: target.y + 2 },
    {
      keepAspect: false,
      snapThresholdPage: 6,
      snapTargets: {
        vertical: [{ at: target.x, from: 0, to: 720, source: 'guide', priority: 0 }],
        horizontal: [{ at: target.y, from: 0, to: 1280, source: 'guide', priority: 0 }],
      },
    },
  );
  const after = computeLayerFrame({ ...layer, ...result.patch }, 0);
  assert.ok(Math.hypot(after.handles.nw.x - origin.x, after.handles.nw.y - origin.y) < 0.02);
  assert.ok(Math.hypot(after.handles.se.x - target.x, after.handles.se.y - target.y) < 0.02);
  assert.equal(result.guides.length, 2);
});
