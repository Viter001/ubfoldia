import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateProject,
  type Asset,
  type CubicBezier,
  type Layer,
  type Motion,
  type Page,
} from '../src/core/project.ts';
import { layerPlaybackEnd } from '../src/core/timeline.ts';
import { pageExtent } from '../src/core/timeline-model.ts';
import {
  cropToEdges,
  deleteKeyframes,
  edgesToCrop,
  evaluateCubicBezier,
  evaluateEasing,
  evaluateEasingDerivative,
  findAdjacentKeyframe,
  listLayerKeyframeTimes,
  moveKeyframes,
  normalizeLegacyMotionDelay,
  PRESET_BEZIER,
  resetEffectGroup,
  resetEffectProperty,
  sampleLayerEffects,
  samplePropertyCurve,
  samplePropertyReadoutAt,
  setKeyframeBezier,
  setKeyframeValueAndTime,
  setKeyframesEasing,
  setPropertyValueAt,
  toggleKeyframeAt,
  togglePropertyAnimation,
} from '../src/core/effects.ts';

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

function pageWith(layers: Layer[], minimumDuration?: number): Page {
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
        minimumDuration,
        layers,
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

test('five easing presets clamp progress and implement hold', () => {
  assert.equal(evaluateEasing(undefined, 0.25), 0.25);
  assert.equal(evaluateEasing('linear', -1), 0);
  assert.equal(evaluateEasing('linear', 2), 1);
  assert.equal(evaluateEasing('ease-in', 0.5), 0.125);
  assert.equal(evaluateEasing('ease-out', 0.5), 0.875);
  assert.equal(evaluateEasing('ease-in-out', 0.25), 0.0625);
  assert.equal(evaluateEasing('ease-in-out', 0.75), 0.9375);
  assert.equal(evaluateEasing('hold', 0.999), 0);
  assert.equal(evaluateEasing('hold', 1), 1);
  assert.equal(evaluateEasing('ease-in', Number.NaN), 0);
});

test('sampleLayerEffects applies static motion values from appearAt', () => {
  const layer = makeLayer({
    appearAt: 2,
    motion: makeMotion({
      delay: 0.5,
      duration: 10,
      uniformScale: false,
      staticScale: 1.5,
      staticScaleY: 2,
      staticAngle: 10,
      translate: [
        { at: 0, x: 0, y: 0, easing: 'ease-in' },
        { at: 2, x: 100, y: 50 },
      ],
      rotation: [
        { at: 0, angle: 10, easing: 'ease-in' },
        { at: 2, angle: 90 },
      ],
      scale: [
        { at: 0, value: 1, valueY: 2, easing: 'ease-in' },
        { at: 2, value: 2, valueY: 4 },
      ],
    }),
  });
  const before = sampleLayerEffects(layer, 2);
  assert.equal(before.motionEnabled, true);
  assert.equal(before.x, 0);
  assert.equal(before.y, 0);
  assert.equal(before.scaleX, 1.5);
  assert.equal(before.scaleY, 2);
  assert.equal(before.angle, 10);
  assert.equal(before.motionDelay, 0.5);

  const firstFrame = sampleLayerEffects(layer, 2.5);
  assert.equal(firstFrame.x, 0);
  assert.equal(firstFrame.angle, 10);
  assert.equal(firstFrame.scaleX, 1);
  assert.equal(firstFrame.scaleY, 2);

  const middle = sampleLayerEffects(layer, 3.5);
  assert.equal(middle.x, 12.5);
  assert.equal(middle.y, 6.25);
  assert.equal(middle.angle, 20);
  assert.equal(middle.scaleX, 1.125);
  assert.equal(middle.scaleY, 2.25);

  const last = sampleLayerEffects(layer, 4.5);
  assert.equal(last.x, 100);
  assert.equal(last.y, 50);
  assert.equal(last.angle, 90);
  assert.equal(last.scaleX, 2);
  assert.equal(last.scaleY, 4);
});

test('uniform scale ignores valueY and disabled motion returns identity', () => {
  const layer = makeLayer({
    motion: makeMotion({
      enabled: false,
      staticScale: 4,
      staticAngle: 45,
      translate: [{ at: 0, x: 10, y: 20 }],
      rotation: [{ at: 0, angle: 30 }],
      scale: [{ at: 0, value: 2, valueY: 3 }],
    }),
  });
  const disabled = sampleLayerEffects(layer, 1);
  assert.equal(disabled.x, 0);
  assert.equal(disabled.y, 0);
  assert.equal(disabled.scaleX, 1);
  assert.equal(disabled.scaleY, 1);
  assert.equal(disabled.angle, 0);
  assert.equal(disabled.motionEnabled, false);
  assert.equal(disabled.hasPositionAnimation, false);

  const uniform = sampleLayerEffects(
    { ...layer, motion: makeMotion({ ...layer.motion!, enabled: true, uniformScale: true }) },
    1,
  );
  assert.equal(uniform.scaleX, 2);
  assert.equal(uniform.scaleY, 2);
});

test('opacity keyframes respect easing and can be bypassed', () => {
  const layer = makeLayer({
    appearAt: 1,
    opacity: {
      value: 0.4,
      keyframes: [
        { at: 0, value: 1, easing: 'hold' },
        { at: 2, value: 0 },
      ],
    },
  });
  assert.equal(sampleLayerEffects(layer, 2).opacity, 1);
  assert.equal(sampleLayerEffects(layer, 2.5).opacity, 1);
  assert.equal(sampleLayerEffects(layer, 3).opacity, 0);
  assert.equal(sampleLayerEffects(layer, 3).hasOpacityAnimation, true);
  const bypassed = apply(layer, {
    opacity: { ...layer.opacity!, enabled: false },
  });
  assert.equal(sampleLayerEffects(bypassed, 2.5).opacity, 1);
  assert.equal(sampleLayerEffects(bypassed, 2.5).opacityEnabled, false);
  assert.equal(sampleLayerEffects(bypassed, 2.5).hasOpacityAnimation, false);
});

test('fade samples deterministically and multiplies with opacity', () => {
  const layer = makeLayer({
    appearAt: 1,
    opacity: { value: 0.5 },
    effect: { type: 'fade', duration: 2 },
  });
  const half = sampleLayerEffects(layer, 2);
  assert.equal(half.fadeEnabled, true);
  assert.equal(half.fadeAlpha, 0.5);
  assert.equal(half.effectiveOpacity, 0.25);
  assert.equal(sampleLayerEffects(layer, 1).fadeAlpha, 0);
  assert.equal(sampleLayerEffects(layer, 5).fadeAlpha, 1);
  const bypassed = apply(layer, { effect: { ...layer.effect, enabled: false } });
  assert.equal(sampleLayerEffects(bypassed, 2).fadeAlpha, 1);
  assert.equal(sampleLayerEffects(bypassed, 2).effectiveOpacity, 0.5);
  const removed = apply(layer, { effect: { type: 'none', duration: 0.5 } });
  assert.equal(sampleLayerEffects(removed, 2).fadeEnabled, false);
  assert.equal(sampleLayerEffects(removed, 2).fadeAlpha, 1);
});

test('crop frame is only sampled for enabled image crops', () => {
  const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.5 };
  const layer = makeLayer({ crop });
  const frame = sampleLayerEffects(layer, 0).cropFrame;
  assert.deepEqual(frame, { width: 800, height: 600, left: -80, top: -120 });
  assert.equal(
    sampleLayerEffects(apply(layer, { crop: { ...crop, enabled: false } }), 0).cropFrame,
    null,
  );
  assert.equal(sampleLayerEffects(apply(layer, { type: 'text', crop: null }), 0).cropFrame, null);
});

test('crop edges round-trip losslessly and clamp to schema limits', () => {
  const crop = { x: 0.1, y: 0.2, width: 0.8, height: 0.5 };
  const edges = cropToEdges(crop);
  assert.deepEqual(edges, { left: 10, top: 20, right: 10, bottom: 30 });
  assert.deepEqual(edgesToCrop(edges), crop);
  assert.deepEqual(cropToEdges(null), { left: 0, top: 0, right: 0, bottom: 0 });
  assert.deepEqual(edgesToCrop({ left: 0, top: 0, right: 0, bottom: 0 }, false), {
    enabled: false,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  const extreme = edgesToCrop({ left: 60, top: 60, right: 60, bottom: 60 });
  assert.ok(extreme.width >= 0.001);
  assert.ok(extreme.height >= 0.001);
  assert.ok((extreme.x ?? 0) + extreme.width <= 1 + 1e-12);
  assert.ok((extreme.y ?? 0) + extreme.height <= 1 + 1e-12);
});

test('position stopwatch inserts the first frame and bakes the sample on exit', () => {
  const layer = makeLayer({ appearAt: 2, duration: 3, x: 100, y: 200 });
  const started = togglePropertyAnimation(layer, 'position', 3);
  assert.ok(started.motion);
  assert.equal(started.motion!.enabled, true);
  assert.deepEqual(started.motion!.translate, [{ at: 1, x: 0, y: 0 }]);
  assert.equal(started.motion!.duration, 1);

  const animated = apply(layer, {
    motion: makeMotion({
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 2, x: 50, y: 25 },
      ],
    }),
  });
  const stopped = togglePropertyAnimation(animated, 'position', 3.5);
  assert.equal(stopped.x, 137.5);
  assert.equal(stopped.y, 218.75);
  assert.deepEqual(stopped.motion!.translate, []);
});

test('scale stopwatch preserves non-uniform height through off/on cycles', () => {
  const layer = makeLayer({
    motion: makeMotion({
      uniformScale: false,
      staticScale: 1,
      staticScaleY: 3,
      scale: [
        { at: 0, value: 1, valueY: 3 },
        { at: 2, value: 2, valueY: 4 },
      ],
    }),
  });
  const stopped = togglePropertyAnimation(layer, 'scale', 1);
  assert.deepEqual(stopped.motion!.scale, []);
  assert.equal(stopped.motion!.staticScale, 1.5);
  assert.equal(stopped.motion!.staticScaleY, 3.5);
  const restarted = togglePropertyAnimation(apply(layer, stopped), 'scale', 1);
  assert.deepEqual(restarted.motion!.scale, [{ at: 1, value: 1.5, valueY: 3.5 }]);
});

test('opacity stopwatch inserts and clears keyframes', () => {
  const layer = makeLayer({ opacity: { value: 0.25 } });
  const started = togglePropertyAnimation(layer, 'opacity', 2);
  assert.deepEqual(started.opacity!.keyframes, [{ at: 2, value: 0.25 }]);
  assert.equal(started.opacity!.value, 0.25);
  const animated = apply(layer, {
    opacity: {
      value: 0.25,
      keyframes: [
        { at: 0, value: 1 },
        { at: 2, value: 0 },
      ],
    },
  });
  const stopped = togglePropertyAnimation(animated, 'opacity', 1);
  assert.equal(stopped.opacity!.value, 0.5);
  assert.deepEqual(stopped.opacity!.keyframes, []);
});

test('setPropertyValueAt writes static rows without creating keyframes', () => {
  const layer = makeLayer();
  assert.deepEqual(setPropertyValueAt(layer, 'position', { x: 30, y: 40 }, 2), { x: 30, y: 40 });
  const scaled = setPropertyValueAt(layer, 'scale', { x: 2, y: 3 }, 2);
  assert.equal(scaled.motion!.staticScale, 2);
  assert.equal(scaled.motion!.staticScaleY, 3);
  const rotated = setPropertyValueAt(layer, 'rotation', 45, 2);
  assert.equal(rotated.motion!.staticAngle, 45);
  const opaque = setPropertyValueAt(layer, 'opacity', 0.4, 2);
  assert.equal(opaque.opacity!.value, 0.4);
});

test('setPropertyValueAt uses page coordinates and offsets for position animation', () => {
  const layer = makeLayer({
    x: 100,
    y: 200,
    appearAt: 2,
    duration: 4,
    motion: makeMotion({
      translate: [{ at: 0, x: 0, y: 0 }],
    }),
  });
  const patch = setPropertyValueAt(layer, 'position', { x: 400, y: 300 }, 3.5);
  assert.deepEqual(patch.motion!.translate, [
    { at: 0, x: 0, y: 0 },
    { at: 1.5, x: 300, y: 100 },
  ]);
  const clamped = setPropertyValueAt(layer, 'position', { x: 500, y: 500 }, 99);
  assert.deepEqual(clamped.motion!.translate!.at(-1), { at: 4, x: 400, y: 300 });
});

test('setPropertyValueAt extends open-ended motion and respects non-uniform scale', () => {
  const open = makeLayer({
    duration: null,
    motion: makeMotion({ duration: 1, translate: [{ at: 0, x: 0, y: 0 }] }),
  });
  const extended = setPropertyValueAt(open, 'position', { x: 150, y: 250 }, 10);
  assert.equal(extended.motion!.duration, 10);
  assert.deepEqual(extended.motion!.translate!.at(-1), { at: 10, x: 50, y: 50 });

  const nonUniform = makeLayer({
    motion: makeMotion({
      uniformScale: false,
      scale: [{ at: 0, value: 1, valueY: 2 }],
    }),
  });
  const scaled = setPropertyValueAt(nonUniform, 'scale', { x: 3 }, 0);
  assert.deepEqual(scaled.motion!.scale, [{ at: 0, value: 3, valueY: 2 }]);
  const uniform = makeLayer({
    motion: makeMotion({
      uniformScale: true,
      scale: [{ at: 0, value: 1, valueY: 9 }],
    }),
  });
  const uniformScale = setPropertyValueAt(uniform, 'scale', { x: 2 }, 0);
  assert.equal(uniformScale.motion!.scale![0].value, 2);
  assert.equal(uniformScale.motion!.scale![0].valueY, 9);
});

test('animated rotation and opacity write keyframes at the playhead', () => {
  const layer = makeLayer({
    motion: makeMotion({ rotation: [{ at: 0, angle: 0 }] }),
    opacity: { value: 1, keyframes: [{ at: 0, value: 1 }] },
  });
  const rotated = setPropertyValueAt(layer, 'rotation', 90, 1);
  assert.deepEqual(rotated.motion!.rotation!.at(-1), { at: 1, angle: 90 });
  const faded = setPropertyValueAt(layer, 'opacity', 0.2, 1);
  assert.deepEqual(faded.opacity!.keyframes!.at(-1), { at: 1, value: 0.2 });
});

test('toggleKeyframeAt inserts, deletes and restarts an animation', () => {
  let layer = makeLayer({ appearAt: 1, duration: 4 });
  const inserted = toggleKeyframeAt(layer, 'position', 2);
  layer = apply(layer, inserted);
  assert.deepEqual(layer.motion!.translate, [{ at: 1, x: 0, y: 0 }]);
  const removed = toggleKeyframeAt(layer, 'position', 2);
  layer = apply(layer, removed);
  assert.deepEqual(layer.motion!.translate, []);
  const restarted = toggleKeyframeAt(layer, 'position', 3);
  assert.deepEqual(restarted.motion!.translate, [{ at: 2, x: 0, y: 0 }]);
});

test('findAdjacentKeyframe honours strict neighbours and 1 ms matching', () => {
  const layer = makeLayer({
    appearAt: 5,
    motion: makeMotion({
      delay: 1,
      duration: 10,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 10, y: 0 },
        { at: 2, x: 20, y: 0 },
      ],
    }),
    opacity: { value: 1, keyframes: [{ at: 0.5, value: 0.5 }] },
  });
  assert.equal(findAdjacentKeyframe(layer, 'position', 7, 'prev'), 6);
  assert.equal(findAdjacentKeyframe(layer, 'position', 7, 'next'), 8);
  assert.equal(findAdjacentKeyframe(layer, 'position', 7.0004, 'prev'), 6);
  assert.equal(findAdjacentKeyframe(layer, 'position', 5, 'prev'), null);
  assert.equal(findAdjacentKeyframe(layer, 'opacity', 5.5, 'next'), null);
  assert.equal(findAdjacentKeyframe(layer, 'opacity', 5, 'next'), 5.5);
});

test('moveKeyframes shifts multiple properties and overwrites same-ms frames', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 10,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 10, y: 0 },
        { at: 2, x: 20, y: 0 },
      ],
      rotation: [{ at: 1, angle: 45 }],
    }),
    opacity: { value: 1, keyframes: [{ at: 1, value: 0.5 }] },
  });
  const shifted = moveKeyframes(
    layer,
    [
      { property: 'position', at: 1 },
      { property: 'rotation', at: 1 },
      { property: 'opacity', at: 1 },
    ],
    0.5,
  );
  assert.deepEqual(shifted.motion!.translate, [
    { at: 0, x: 0, y: 0 },
    { at: 1.5, x: 10, y: 0 },
    { at: 2, x: 20, y: 0 },
  ]);
  assert.deepEqual(shifted.motion!.rotation, [{ at: 1.5, angle: 45 }]);
  assert.deepEqual(shifted.opacity!.keyframes, [{ at: 1.5, value: 0.5 }]);

  const overwritten = moveKeyframes(layer, [{ property: 'position', at: 1 }], 1);
  assert.deepEqual(overwritten.motion!.translate, [
    { at: 0, x: 0, y: 0 },
    { at: 2, x: 10, y: 0 },
  ]);
});

test('moveKeyframes clamps to the clip and rounds to whole milliseconds', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 2,
    motion: makeMotion({
      duration: 2,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 10, y: 0 },
      ],
    }),
  });
  const clamped = moveKeyframes(layer, [{ property: 'position', at: 2 }], -5);
  assert.deepEqual(clamped.motion!.translate, [{ at: 0, x: 10, y: 0 }]);
  const rounded = moveKeyframes(layer, [{ property: 'position', at: 2 }], 0.0014);
  assert.deepEqual(rounded.motion!.translate, [
    { at: 0, x: 0, y: 0 },
    { at: 1.001, x: 10, y: 0 },
  ]);
});

test('setKeyframesEasing and deleteKeyframes handle cross-property selections', () => {
  const layer = makeLayer({
    motion: makeMotion({
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1, x: 10, y: 0 },
      ],
      rotation: [{ at: 1, angle: 45 }],
    }),
    opacity: { value: 1, keyframes: [{ at: 1, value: 0.5 }] },
  });
  const eased = setKeyframesEasing(
    layer,
    [
      { property: 'position', at: 1 },
      { property: 'opacity', at: 1 },
    ],
    'ease-in-out',
  );
  assert.equal(eased.motion!.translate![1].easing, 'ease-in-out');
  assert.equal(eased.opacity!.keyframes![0].easing, 'ease-in-out');
  assert.equal(eased.motion!.rotation![0].easing, undefined);

  const deleted = deleteKeyframes(layer, [
    { property: 'position', at: 1 },
    { property: 'rotation', at: 1 },
    { property: 'opacity', at: 1 },
  ]);
  assert.deepEqual(deleted.motion!.translate, [{ at: 0, x: 0, y: 0 }]);
  assert.deepEqual(deleted.motion!.rotation, []);
  assert.deepEqual(deleted.opacity!.keyframes, []);
});

test('resetEffectProperty restores defaults without moving base position', () => {
  const layer = makeLayer({
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    motion: makeMotion({
      translate: [{ at: 0, x: 10, y: 20 }],
      scale: [{ at: 0, value: 2, valueY: 3 }],
      rotation: [{ at: 0, angle: 30 }],
      staticScale: 2,
      staticScaleY: 3,
      staticAngle: 30,
      uniformScale: false,
    }),
    opacity: { value: 0.5, keyframes: [{ at: 0, value: 0.5 }] },
    effect: { type: 'fade', duration: 2 },
  });
  assert.equal(resetEffectProperty(layer, 'position').x, undefined);
  assert.deepEqual(resetEffectProperty(layer, 'position').motion!.translate, []);
  assert.equal(layer.x, 100);
  const scale = resetEffectProperty(layer, 'scale');
  assert.equal(scale.motion!.staticScale, 1);
  assert.equal(scale.motion!.staticScaleY, 1);
  assert.equal(scale.motion!.uniformScale, true);
  assert.deepEqual(scale.motion!.scale, []);
  assert.equal(resetEffectProperty(layer, 'rotation').motion!.staticAngle, 0);
  assert.deepEqual(resetEffectProperty(layer, 'pivot'), { pivot: { x: 0.5, y: 0.5 } });
  assert.deepEqual(resetEffectProperty(layer, 'crop'), {
    crop: { enabled: true, x: 0, y: 0, width: 1, height: 1 },
  });
  assert.equal(resetEffectProperty(layer, 'opacity').opacity!.value, 1);
  assert.deepEqual(resetEffectProperty(layer, 'fade'), {
    effect: { type: 'fade', duration: 0.5 },
  });
});

test('resetEffectGroup resets all motion tracks in one patch', () => {
  const layer = makeLayer({
    motion: makeMotion({
      translate: [{ at: 0, x: 10, y: 20 }],
      rotation: [{ at: 0, angle: 30 }],
      scale: [{ at: 0, value: 2 }],
      staticScale: 2,
      staticAngle: 30,
    }),
  });
  const reset = resetEffectGroup(layer, 'motion');
  assert.deepEqual(reset.motion!.translate, []);
  assert.deepEqual(reset.motion!.rotation, []);
  assert.deepEqual(reset.motion!.scale, []);
  assert.equal(reset.motion!.staticScale, 1);
  assert.equal(reset.motion!.staticAngle, 0);
  assert.deepEqual(resetEffectGroup(layer, 'opacity').opacity!.keyframes, []);
  assert.equal(resetEffectGroup(layer, 'fade').effect!.duration, 0.5);
});

test('normalizeLegacyMotionDelay shifts frames and preserves the pre-delay pose', () => {
  const layer = makeLayer({
    motion: makeMotion({
      delay: 1,
      duration: 2,
      rotation: [{ at: 0, angle: 45 }],
      translate: [{ at: 0, x: 10, y: 0 }],
      scale: [{ at: 0, value: 2 }],
    }),
  });
  const normalized = normalizeLegacyMotionDelay(layer);
  assert.equal(normalized.motion!.delay, 0);
  assert.equal(normalized.motion!.duration, 3);
  assert.deepEqual(normalized.motion!.rotation, [
    { at: 0.999, angle: 0 },
    { at: 1, angle: 45 },
  ]);
  assert.deepEqual(normalized.motion!.translate, [
    { at: 0.999, x: 0, y: 0 },
    { at: 1, x: 10, y: 0 },
  ]);
  assert.deepEqual(normalized.motion!.scale, [
    { at: 0.999, value: 1 },
    { at: 1, value: 2 },
  ]);
  const restored = apply(layer, normalized);
  const before = sampleLayerEffects(restored, 0.5);
  assert.equal(before.angle, 0);
  assert.equal(before.x, 0);
  assert.equal(before.scaleX, 1);
  const after = sampleLayerEffects(restored, 1);
  assert.equal(after.angle, 45);
  assert.equal(after.x, 10);
  assert.equal(after.scaleX, 2);
  assert.deepEqual(normalizeLegacyMotionDelay(makeLayer()), {});
});

test('listLayerKeyframeTimes dedupes enabled effects only', () => {
  const layer = makeLayer({
    appearAt: 2,
    motion: makeMotion({
      delay: 1,
      duration: 5,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 1.5, x: 10, y: 0 },
      ],
    }),
    opacity: {
      value: 1,
      keyframes: [
        { at: 0.25, value: 1 },
        { at: 1.5, value: 0.5 },
      ],
    },
  });
  assert.deepEqual(listLayerKeyframeTimes(layer), [2.25, 3, 3.5, 4.5]);
  const disabled = apply(layer, {
    motion: { ...layer.motion!, enabled: false },
    opacity: { ...layer.opacity!, enabled: false },
  });
  assert.deepEqual(listLayerKeyframeTimes(disabled), []);
});

test('fixed clips never stretch for static or animated effects', () => {
  const base = makeLayer({ appearAt: 2, duration: 1 });
  assert.equal(layerPlaybackEnd(base), 3);
  const staticMotion = apply(base, {
    motion: makeMotion({ duration: 5, staticScale: 2, staticAngle: 30 }),
  });
  assert.equal(layerPlaybackEnd(staticMotion), 3);
  assert.equal(pageExtent(pageWith([staticMotion])), 3);
  const animated = apply(base, {
    motion: makeMotion({ duration: 5, translate: [{ at: 4, x: 10, y: 0 }] }),
  });
  assert.equal(layerPlaybackEnd(animated), 3);
  assert.equal(pageExtent(pageWith([animated])), 3);
  const faded = apply(base, {
    opacity: { value: 1, keyframes: [{ at: 4, value: 0 }] },
    effect: { type: 'fade', duration: 3 },
  });
  assert.equal(layerPlaybackEnd(faded), 3);
  assert.equal(pageExtent(pageWith([faded])), 3);
});

test('open-ended clips only count enabled animated effects', () => {
  const base = makeLayer({ appearAt: 1, duration: null });
  assert.equal(layerPlaybackEnd(base), 1);
  assert.equal(pageExtent(pageWith([base])), 1);
  const staticMotion = apply(base, {
    motion: makeMotion({ duration: 5, staticScale: 2 }),
  });
  assert.equal(layerPlaybackEnd(staticMotion), 1);
  const animated = apply(base, {
    motion: makeMotion({ delay: 0.5, duration: 5, translate: [{ at: 2, x: 10, y: 0 }] }),
  });
  assert.equal(layerPlaybackEnd(animated), 6.5);
  const bypassed = apply(animated, { motion: { ...animated.motion!, enabled: false } });
  assert.equal(layerPlaybackEnd(bypassed), 1);
  const faded = apply(base, {
    opacity: { value: 1, keyframes: [{ at: 1.25, value: 0 }] },
    effect: { type: 'fade', duration: 0.75 },
  });
  assert.equal(layerPlaybackEnd(faded), 2.25);
  assert.equal(pageExtent(pageWith([faded])), 2.25);
  const fadeOnly = apply(base, { effect: { type: 'fade', duration: 0.75 } });
  assert.equal(layerPlaybackEnd(fadeOnly), 1.75);
  const bypassedFade = apply(fadeOnly, {
    effect: { type: 'fade', duration: 0.75, enabled: false },
  });
  assert.equal(layerPlaybackEnd(bypassedFade), 1);
  const removedFade = apply(faded, { effect: { type: 'none', duration: 0.75 } });
  assert.equal(layerPlaybackEnd(removedFade), 2.25);
});

test('schema keeps schemaVersion 1 compatibility and validates new fields', () => {
  const legacy = pageWith([makeLayer()]);
  assert.equal(legacy.layers[0].motion, null);
  assert.equal(legacy.layers[0].opacity, null);

  const emptyMotion = pageWith([
    makeLayer({ motion: makeMotion({ staticScale: 2, staticAngle: 15 }) }),
  ]);
  assert.deepEqual(emptyMotion.layers[0].motion!.rotation, []);
  assert.deepEqual(emptyMotion.layers[0].motion!.translate, []);
  assert.deepEqual(emptyMotion.layers[0].motion!.scale, []);

  const eased = pageWith([
    makeLayer({
      motion: makeMotion({
        translate: [{ at: 0, x: 0, y: 0, easing: 'ease-out' }],
      }),
      opacity: {
        value: 1,
        keyframes: [
          { at: 0, value: 1, easing: 'hold' },
          { at: 1, value: 0 },
        ],
      },
      crop: { enabled: false, x: 0, y: 0, width: 1, height: 1 },
      effect: { type: 'fade', duration: 1, enabled: false },
    }),
  ]);
  assert.equal(eased.layers[0].motion!.translate[0].easing, 'ease-out');
  assert.equal(eased.layers[0].opacity!.keyframes![1].value, 0);

  assert.throws(
    () =>
      pageWith([
        makeLayer({
          opacity: {
            value: 1,
            keyframes: [
              { at: 1, value: 1 },
              { at: 1, value: 0 },
            ],
          },
        }),
      ]),
    /KEYFRAME_ORDER/,
  );
});

test('schema still rejects out-of-range motion keyframes', () => {
  assert.throws(
    () =>
      pageWith([
        makeLayer({
          motion: makeMotion({
            duration: 1,
            rotation: [{ at: 2, angle: 10 }],
          }),
        }),
      ]),
    /KEYFRAME_OUT_OF_RANGE/,
  );
});

test('evaluateCubicBezier clamps time and reproduces the linear preset exactly', () => {
  const linear = PRESET_BEZIER.linear;
  for (let step = 0; step <= 20; step += 1) {
    const t = step / 20;
    assert.ok(Math.abs(evaluateCubicBezier(linear, t) - t) <= 1e-12);
  }
  assert.equal(evaluateCubicBezier(linear, 0), 0);
  assert.equal(evaluateCubicBezier(linear, 1), 1);
  assert.equal(evaluateCubicBezier(linear, -3), 0);
  assert.equal(evaluateCubicBezier(linear, 4), 1);
  assert.equal(evaluateCubicBezier(linear, Number.NaN), 0);
  // CSS ease-in-out reference value at the first quarter.
  const easeInOut = evaluateCubicBezier(PRESET_BEZIER['ease-in-out'], 0.25);
  assert.ok(Math.abs(easeInOut - 0.1291619005687877) <= 1e-9);
  assert.deepEqual(PRESET_BEZIER['ease-in'], [0.67, 0, 0.8, 0.4]);
  assert.deepEqual(PRESET_BEZIER['ease-out'], [0.2, 0.6, 0.33, 1]);
});

test('evaluateCubicBezier converges on extreme control points', () => {
  const axis = (first: number, second: number, u: number) => {
    const inverse = 1 - u;
    return 3 * inverse * inverse * u * first + 3 * inverse * u * u * second + u ** 3;
  };
  const reference = (bezier: CubicBezier, t: number) => {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 80; step += 1) {
      const middle = (low + high) / 2;
      if (axis(bezier[0], bezier[2], middle) < t) low = middle;
      else high = middle;
    }
    const u = (low + high) / 2;
    return axis(bezier[1], bezier[3], u);
  };
  const extremes: CubicBezier[] = [
    [1, 3, 0, -2],
    [0, 3, 1, -2],
    [0.001, 2, 0.999, -1],
    [1, -2, 0, 3],
  ];
  for (const bezier of extremes) {
    for (let step = 0; step <= 20; step += 1) {
      const t = step / 20;
      const diff = Math.abs(evaluateCubicBezier(bezier, t) - reference(bezier, t));
      assert.ok(diff <= 1e-5, `${bezier.join(',')} @ ${t} drifted ${diff}`);
    }
  }
  // Overshooting handles really do leave the 0..1 band.
  const sweep = (bezier: CubicBezier) =>
    Array.from({ length: 101 }, (_, step) => evaluateCubicBezier(bezier, step / 100));
  assert.ok(Math.max(...sweep([0.2, 3, 0.8, 1])) > 1.05);
  assert.ok(Math.min(...sweep([0.2, 0, 0.8, -2])) < -0.05);
});

test('bezier easing plugs into evaluateEasing without moving the presets', () => {
  const samples = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  const handle: CubicBezier = [0.1, 2, 0.9, -1];
  for (const easing of ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'] as const) {
    assert.deepEqual(
      samples.map((t) => evaluateEasing(easing, t, handle)),
      samples.map((t) => evaluateEasing(easing, t)),
    );
  }
  const custom: CubicBezier = [0.25, 0.1, 0.25, 1];
  assert.equal(evaluateEasing('bezier', 0.4, custom), evaluateCubicBezier(custom, 0.4));
  assert.equal(
    evaluateEasing('bezier', 0.4),
    evaluateCubicBezier(PRESET_BEZIER['ease-in-out'], 0.4),
  );
  assert.equal(evaluateEasing('bezier', -1, custom), 0);
  assert.equal(evaluateEasing('bezier', 2, custom), 1);

  const sweepTrack = (bezier: CubicBezier) => {
    const layer = makeLayer({
      motion: makeMotion({
        duration: 2,
        translate: [
          { at: 0, x: 0, y: 0, easing: 'bezier', bezier },
          { at: 2, x: 100, y: 0 },
        ],
      }),
    });
    return Array.from({ length: 101 }, (_, step) => sampleLayerEffects(layer, (step / 100) * 2).x);
  };
  assert.ok(Math.max(...sweepTrack([0.2, 3, 0.8, 1])) > 100);
  assert.ok(Math.min(...sweepTrack([0.2, 0, 0.8, -2])) < 0);
});

test('evaluateEasingDerivative mirrors the presets and protects bezier endpoints', () => {
  assert.equal(evaluateEasingDerivative(undefined, 0.3), 1);
  assert.equal(evaluateEasingDerivative('linear', 0.3), 1);
  assert.equal(evaluateEasingDerivative('hold', 0.3), 0);
  assert.equal(evaluateEasingDerivative('ease-in', 0.5), 0.75);
  assert.equal(evaluateEasingDerivative('ease-out', 0.5), 0.75);
  assert.equal(evaluateEasingDerivative('ease-in-out', 0.25), 0.75);
  assert.equal(evaluateEasingDerivative('ease-in-out', 0.75), 0.75);
  assert.equal(evaluateEasingDerivative('ease-in-out', 0), 0);

  const easeOut: CubicBezier = PRESET_BEZIER['ease-out'];
  assert.ok(Math.abs(evaluateEasingDerivative('bezier', 0, easeOut) - 3) <= 1e-6);
  assert.ok(Math.abs(evaluateEasingDerivative('bezier', 1, easeOut)) <= 1e-6);

  // Hand-written [0, 0, 1, 1] handles must not report a fake zero at the ends.
  assert.ok(evaluateEasingDerivative('bezier', 0, [0, 0, 1, 1]) >= 0.5);
  assert.ok(evaluateEasingDerivative('bezier', 1, [0, 0, 1, 1]) >= 0.5);
  assert.ok(Math.abs(evaluateEasingDerivative('bezier', 0.5, [0, 0, 1, 1]) - 1) <= 1e-6);

  const steep: CubicBezier = [0, 3, 1, 3];
  for (const t of [0, 0.05, 0.5, 0.95, 1]) {
    const slope = evaluateEasingDerivative('bezier', t, steep);
    assert.ok(slope >= -50 && slope <= 50);
  }
  assert.equal(
    evaluateEasingDerivative('bezier', Number.NaN),
    evaluateEasingDerivative('bezier', 0),
  );
});

test('sampleLayerEffects clamps overshoot into the legal value domain', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 2,
      translate: [
        { at: 0, x: 0, y: 0, easing: 'bezier', bezier: [0.3, -2, 0.7, 3] },
        { at: 2, x: 100, y: 0 },
      ],
      rotation: [
        { at: 0, angle: -3600, easing: 'bezier', bezier: [0.4, 3, 0.6, -2] },
        { at: 2, angle: 3600 },
      ],
      scale: [
        { at: 0, value: 1, easing: 'bezier', bezier: [0.3, 3, 0.7, -2] },
        { at: 2, value: 100 },
      ],
    }),
    opacity: {
      value: 1,
      keyframes: [
        { at: 0, value: 1, easing: 'bezier', bezier: [0.3, -2, 0.7, 3] },
        { at: 2, value: 0 },
      ],
    },
  });
  let hitFloor = false;
  let hitCeiling = false;
  let scalePeak = false;
  for (let step = 0; step <= 200; step += 1) {
    const sample = sampleLayerEffects(layer, (step / 200) * 2);
    assert.ok(sample.opacity >= 0 && sample.opacity <= 1);
    assert.ok(sample.scaleX >= 0.01 && sample.scaleX <= 100);
    assert.ok(sample.scaleY >= 0.01 && sample.scaleY <= 100);
    assert.ok(sample.angle >= -3600 && sample.angle <= 3600);
    if (sample.opacity === 0) hitFloor = true;
    if (sample.opacity === 1) hitCeiling = true;
    if (sample.scaleX === 100) scalePeak = true;
  }
  assert.ok(hitFloor && hitCeiling && scalePeak);
});

test('samplePropertyCurve splits segments and parks speed nodes on the axis', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 4,
      translate: [
        { at: 0, x: 0, y: 0, easing: 'linear' },
        { at: 1, x: 30, y: 40, easing: 'hold' },
        { at: 3, x: 30, y: 40, easing: 'ease-in-out' },
        { at: 4, x: 30, y: 140 },
      ],
    }),
  });
  const speed = samplePropertyCurve(layer, 'position', 'speed', 4);
  assert.equal(speed.property, 'position');
  assert.equal(speed.mode, 'speed');
  assert.equal(speed.unit, 'px/s');
  assert.equal(speed.minY, 0);
  assert.equal(speed.nodes.length, 4);
  assert.ok(speed.nodes.every((node) => node.value === 0));
  assert.equal(speed.segments.length, 3);
  assert.deepEqual(
    speed.segments.map((segment) => segment.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    speed.segments.map((segment) => [segment.startPageAt, segment.endPageAt]),
    [
      [0, 1],
      [1, 3],
      [3, 4],
    ],
  );
  // 50 px over 1 s with linear easing: a flat 50 px/s plateau.
  assert.equal(speed.segments[0].averageSpeed, 50);
  assert.equal(speed.segments[0].points.length, 5);
  assert.ok(speed.segments[0].points.every((point) => Math.abs(point.value - 50) <= 1e-9));
  assert.deepEqual(speed.segments[0].bezier, PRESET_BEZIER.linear);
  // Hold steps never expose handles.
  assert.equal(speed.segments[1].easing, 'hold');
  assert.equal(speed.segments[1].bezier, null);
  assert.equal(speed.segments[1].averageSpeed, 0);
  assert.equal(speed.segments[1].startSpeed, 0);
  // 100 px over 1 s with ease-in-out: the mid tangent is three times the average.
  assert.equal(speed.segments[2].averageSpeed, 100);
  assert.equal(speed.segments[2].startSpeed, 0);
  assert.equal(speed.segments[2].endSpeed, 0);
  assert.ok(Math.abs(speed.segments[2].points[2].value - 300) <= 1e-9);
  assert.ok(Math.abs(speed.maxY - 345) <= 1e-9);
});

test('samplePropertyCurve value mode reports absolute canvas coordinates', () => {
  const layer = makeLayer({
    x: 100,
    y: 200,
    motion: makeMotion({
      duration: 2,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 2, x: 60, y: -40 },
      ],
    }),
  });
  const curve = samplePropertyCurve(layer, 'position', 'value', 2);
  assert.equal(curve.unit, 'px');
  assert.deepEqual(
    curve.nodes.map((node) => [node.value, node.secondaryValue]),
    [
      [100, 200],
      [160, 160],
    ],
  );
  assert.deepEqual(
    curve.segments[0].points.map((point) => [point.value, point.secondaryValue]),
    [
      [100, 200],
      [130, 180],
      [160, 160],
    ],
  );
  assert.deepEqual(samplePropertyReadoutAt(layer, 'position', 1, 'value'), {
    value: 130,
    secondaryValue: 180,
    unit: 'px',
  });
  const speed = samplePropertyReadoutAt(layer, 'position', 1, 'speed');
  assert.ok(Math.abs(speed.value - Math.hypot(60, 40) / 2) <= 1e-9);
  assert.equal(speed.unit, 'px/s');
});

test('samplePropertyCurve keeps opacity on the 0..100 ruler and clamps overshoot', () => {
  const flat = makeLayer({
    opacity: {
      value: 1,
      keyframes: [
        { at: 0, value: 1 },
        { at: 2, value: 0.5 },
      ],
    },
  });
  const plain = samplePropertyCurve(flat, 'opacity', 'value', 4);
  assert.equal(plain.unit, '%');
  assert.deepEqual([plain.minY, plain.maxY], [0, 100]);
  assert.ok(plain.segments[0].points.every((point) => point.value >= 0 && point.value <= 100));

  const overshoot = makeLayer({
    opacity: {
      value: 1,
      keyframes: [
        { at: 0, value: 1, easing: 'bezier', bezier: [0.3, -2, 0.7, 3] },
        { at: 2, value: 0 },
      ],
    },
  });
  const expanded = samplePropertyCurve(overshoot, 'opacity', 'value', 8);
  assert.ok(expanded.minY < 0);
  assert.ok(expanded.maxY > 100);
  assert.ok(expanded.segments[0].points.every((point) => point.value >= 0));
  assert.ok(expanded.segments[0].points.every((point) => point.value <= 100));
  const speed = samplePropertyCurve(overshoot, 'opacity', 'speed', 8);
  assert.ok(speed.segments[0].points.some((point) => point.value === 0));
  assert.ok(speed.segments[0].points.every((point) => point.value >= 0));
  assert.equal(speed.minY, 0);
});

test('samplePropertyCurve clamps scale and rotation to the schema domain', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 2,
      scale: [
        { at: 0, value: 1, easing: 'bezier', bezier: [0.3, 3, 0.7, 1] },
        { at: 2, value: 100 },
      ],
      rotation: [
        { at: 0, angle: -3600, easing: 'bezier', bezier: [0.3, 3, 0.7, 1] },
        { at: 2, angle: 3600 },
      ],
    }),
  });
  const scale = samplePropertyCurve(layer, 'scale', 'value', 12);
  assert.ok(scale.segments[0].points.every((point) => point.value >= 1));
  assert.ok(scale.segments[0].points.every((point) => point.value <= 10000));
  assert.ok(scale.segments[0].points.some((point) => point.value === 10000));
  const rotation = samplePropertyCurve(layer, 'rotation', 'value', 12);
  assert.equal(rotation.unit, '°');
  assert.ok(rotation.segments[0].points.every((point) => point.value >= -3600));
  assert.ok(rotation.segments[0].points.every((point) => point.value <= 3600));
  assert.ok(rotation.segments[0].points.some((point) => point.value === 3600));
});

test('samplePropertyCurve exposes the second scale channel only when non-uniform', () => {
  const scaleKeys = [
    { at: 0, value: 1 },
    { at: 2, value: 2, valueY: 4 },
  ];
  const uniform = makeLayer({ motion: makeMotion({ duration: 2, scale: scaleKeys }) });
  const single = samplePropertyCurve(uniform, 'scale', 'value', 2);
  assert.equal(single.unit, '%');
  assert.deepEqual(
    single.nodes.map((node) => node.value),
    [100, 200],
  );
  assert.ok(single.nodes.every((node) => node.secondaryValue === undefined));
  assert.ok(single.segments[0].points.every((point) => point.secondaryValue === undefined));

  const nonUniform = makeLayer({
    motion: makeMotion({ duration: 2, uniformScale: false, scale: scaleKeys }),
  });
  const dual = samplePropertyCurve(nonUniform, 'scale', 'value', 2);
  assert.deepEqual(
    dual.nodes.map((node) => node.secondaryValue),
    [100, 400],
  );
  assert.deepEqual(samplePropertyReadoutAt(nonUniform, 'scale', 1, 'value'), {
    value: 150,
    secondaryValue: 250,
    unit: '%',
  });
  const speed = samplePropertyReadoutAt(nonUniform, 'scale', 1, 'speed');
  assert.ok(Math.abs(speed.value - Math.hypot(100, 300) / 2) <= 1e-9);
  assert.equal(speed.unit, '%/s');
});

test('hold segments expose no handles and the value track is held outside the keys', () => {
  const layer = makeLayer({
    motion: makeMotion({
      duration: 4,
      translate: [
        { at: 1, x: 0, y: 0, easing: 'hold' },
        { at: 3, x: 80, y: 0 },
      ],
    }),
  });
  const curve = samplePropertyCurve(layer, 'position', 'value', 4);
  assert.equal(curve.segments[0].easing, 'hold');
  assert.equal(curve.segments[0].bezier, null);
  assert.equal(curve.segments[0].startPageAt, 1);
  assert.equal(curve.segments[0].endPageAt, 3);
  assert.ok(curve.segments[0].points.slice(0, -1).every((point) => point.value === 100));
  assert.equal(curve.segments[0].points.at(-1)!.value, 180);
  assert.deepEqual(samplePropertyReadoutAt(layer, 'position', 0.5, 'value'), {
    value: 100,
    secondaryValue: 200,
    unit: 'px',
  });
  assert.deepEqual(samplePropertyReadoutAt(layer, 'position', 3.5, 'value'), {
    value: 180,
    secondaryValue: 200,
    unit: 'px',
  });
  assert.deepEqual(samplePropertyReadoutAt(layer, 'position', 3.5, 'speed'), {
    value: 0,
    unit: 'px/s',
  });
});

test('setKeyframeBezier clamps handles and leaves other frames alone', () => {
  const layer = makeLayer({
    motion: makeMotion({
      translate: [
        { at: 1, x: 0, y: 0 },
        { at: 3, x: 40, y: 20, easing: 'ease-out' },
      ],
    }),
  });
  const patch = setKeyframeBezier(layer, 'position', 1, [0.25, -5, 3, 9.87654]);
  assert.deepEqual(patch.motion!.translate![0], {
    at: 1,
    x: 0,
    y: 0,
    easing: 'bezier',
    bezier: [0.25, -2, 1, 3],
  });
  assert.deepEqual(patch.motion!.translate![1], { at: 3, x: 40, y: 20, easing: 'ease-out' });
  assert.deepEqual(setKeyframeBezier(layer, 'position', 2, [0.3, 0.3, 0.7, 0.7]), {});

  const rounded = setKeyframeBezier(layer, 'position', 1, [0.123456, 0.5, 0.9, 1]);
  assert.deepEqual(rounded.motion!.translate![0].bezier, [0.1235, 0.5, 0.9, 1]);
});

test('setKeyframesEasing clears stale bezier handles when a preset is picked', () => {
  const layer = makeLayer({
    motion: makeMotion({
      translate: [{ at: 1, x: 0, y: 0, easing: 'bezier', bezier: [0.2, 0, 0.8, 1] }],
    }),
  });
  const preset = setKeyframesEasing(layer, [{ property: 'position', at: 1 }], 'ease-in-out');
  assert.equal(preset.motion!.translate![0].easing, 'ease-in-out');
  assert.equal('bezier' in preset.motion!.translate![0], false);

  const kept = setKeyframesEasing(layer, [{ property: 'position', at: 1 }], 'bezier');
  assert.deepEqual(kept.motion!.translate![0].bezier, [0.2, 0, 0.8, 1]);
});

test('setKeyframeValueAndTime clamps time between neighbours and converts units', () => {
  const opacityLayer = makeLayer({
    opacity: {
      value: 1,
      keyframes: [
        { at: 0, value: 1 },
        { at: 2, value: 0.5 },
        { at: 3, value: 0 },
      ],
    },
  });
  assert.deepEqual(setKeyframeValueAndTime(opacityLayer, 'opacity', 2, 10, 25).opacity!.keyframes, [
    { at: 0, value: 1 },
    { at: 2.999, value: 0.25 },
    { at: 3, value: 0 },
  ]);
  assert.deepEqual(setKeyframeValueAndTime(opacityLayer, 'opacity', 2, -4, 40).opacity!.keyframes, [
    { at: 0, value: 1 },
    { at: 0.001, value: 0.4 },
    { at: 3, value: 0 },
  ]);
  assert.deepEqual(setKeyframeValueAndTime(opacityLayer, 'opacity', 2, 2, 250).opacity!.keyframes, [
    { at: 0, value: 1 },
    { at: 2, value: 1 },
    { at: 3, value: 0 },
  ]);

  const scaleLayer = makeLayer({
    motion: makeMotion({
      duration: 2,
      uniformScale: false,
      scale: [
        { at: 0, value: 1, valueY: 2 },
        { at: 2, value: 2, valueY: 3 },
      ],
    }),
  });
  const scaled = setKeyframeValueAndTime(scaleLayer, 'scale', 2, 4, 150);
  assert.equal(scaled.motion!.duration, 4);
  assert.deepEqual(scaled.motion!.scale![1], { at: 4, value: 1.5, valueY: 3 });

  const positionLayer = makeLayer({
    motion: makeMotion({
      duration: 2,
      translate: [
        { at: 0, x: 0, y: 0 },
        { at: 2, x: 40, y: 20 },
      ],
    }),
  });
  const movedPosition = setKeyframeValueAndTime(positionLayer, 'position', 2, 1.5, 999);
  assert.deepEqual(movedPosition.motion!.translate![1], { at: 1.5, x: 40, y: 20 });
  assert.equal(movedPosition.motion!.duration, 2);
  assert.equal(setKeyframeValueAndTime(positionLayer, 'position', 1.25, 1.5, 0).motion, undefined);

  const rotationLayer = makeLayer({
    motion: makeMotion({
      duration: 2,
      rotation: [
        { at: 0, angle: 0 },
        { at: 2, angle: 45 },
      ],
    }),
  });
  assert.equal(
    setKeyframeValueAndTime(rotationLayer, 'rotation', 2, 2, 4000).motion!.rotation![1].angle,
    3600,
  );

  // A legacy clip shorter than its motion window leaves no legal slot: hold still.
  const legacy = makeLayer({
    duration: 1,
    motion: makeMotion({
      duration: 5,
      translate: [
        { at: 1, x: 0, y: 0 },
        { at: 2, x: 10, y: 0 },
        { at: 4, x: 20, y: 0 },
      ],
    }),
  });
  assert.equal(setKeyframeValueAndTime(legacy, 'position', 2, 3, 0).motion!.translate![1].at, 2);
});
