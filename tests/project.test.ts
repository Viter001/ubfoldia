import test from 'node:test';
import assert from 'node:assert/strict';
import {
  keyframeEasing,
  validateProject,
  type Asset,
  type CubicBezier,
} from '../src/core/project.ts';
import { evaluateEasing, sampleLayerEffects } from '../src/core/effects.ts';

const imageAsset: Asset = {
  id: 'image-1',
  name: '画面',
  kind: 'image',
  path: 'assets/image-1.png',
  mime: 'image/png',
  width: 1000,
  height: 800,
};

function makeLayer(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'image',
    x: 100,
    y: 200,
    width: 400,
    height: 300,
    visible: true,
    assetId: 'image-1',
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...patch,
  };
}

function makeMotion(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { delay: 0, duration: 2, rotation: [], translate: [], scale: [], ...patch };
}

function projectWithLayer(layer: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'project-1',
    name: '曲线工程',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [layer],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [imageAsset],
  };
}

test('legacy projects keep schemaVersion 1 and never gain a bezier field', () => {
  const project = validateProject(
    projectWithLayer(
      makeLayer({
        motion: makeMotion({
          translate: [
            { at: 0, x: 0, y: 0, easing: 'ease-out' },
            { at: 2, x: 10, y: 20 },
          ],
          rotation: [{ at: 0, angle: 15 }],
          scale: [{ at: 0, value: 1.5, valueY: 2 }],
        }),
        opacity: {
          value: 1,
          keyframes: [
            { at: 0, value: 1, easing: 'hold' },
            { at: 2, value: 0 },
          ],
        },
      }),
    ),
  );
  assert.equal(project.schemaVersion, 1);
  const layer = project.pages[0].layers[0];
  assert.equal(layer.motion!.translate[0].easing, 'ease-out');
  assert.equal('bezier' in layer.motion!.translate[0], false);
  assert.equal('bezier' in layer.motion!.rotation[0], false);
  assert.equal('bezier' in layer.motion!.scale[0], false);
  assert.equal('bezier' in layer.opacity!.keyframes![0], false);
});

test('layers without motion or opacity keep their null defaults', () => {
  const project = validateProject(projectWithLayer(makeLayer()));
  const layer = project.pages[0].layers[0];
  assert.equal(layer.motion, null);
  assert.equal(layer.opacity, null);
  assert.equal(project.schemaVersion, 1);
});

test('the easing enum accepts bezier and keeps the five presets', () => {
  assert.deepEqual(keyframeEasing.options, [
    'linear',
    'ease-in',
    'ease-out',
    'ease-in-out',
    'hold',
    'bezier',
  ]);
});

test('valid bezier handles round-trip on all four keyframe tracks', () => {
  const project = validateProject(
    projectWithLayer(
      makeLayer({
        motion: makeMotion({
          rotation: [{ at: 0, angle: 0, easing: 'bezier', bezier: [0.2, -1, 0.8, 2] }],
          translate: [{ at: 0, x: 0, y: 0, easing: 'bezier', bezier: [0.1, 0, 0.9, 1] }],
          scale: [{ at: 0, value: 1, easing: 'bezier', bezier: [0, 0, 1, 1] }],
        }),
        opacity: {
          value: 1,
          keyframes: [
            { at: 0, value: 1, easing: 'bezier', bezier: [0.42, 0, 0.58, 1] },
            { at: 2, value: 0 },
          ],
        },
      }),
    ),
  );
  assert.equal(project.schemaVersion, 1);
  const layer = project.pages[0].layers[0];
  assert.deepEqual(layer.motion!.rotation[0].bezier, [0.2, -1, 0.8, 2]);
  assert.deepEqual(layer.motion!.translate[0].bezier, [0.1, 0, 0.9, 1]);
  assert.deepEqual(layer.motion!.scale[0].bezier, [0, 0, 1, 1]);
  assert.deepEqual(layer.opacity!.keyframes![0].bezier, [0.42, 0, 0.58, 1]);
  assert.equal(layer.motion!.rotation[0].easing, 'bezier');
});

test('bezier control points stay inside the documented schema ranges', () => {
  const accepted: CubicBezier[] = [
    [0, -2, 1, 3],
    [1, 3, 0, -2],
    [0.5, 0, 0.5, 1],
  ];
  for (const bezier of accepted) {
    const project = validateProject(
      projectWithLayer(
        makeLayer({
          opacity: {
            value: 1,
            keyframes: [{ at: 0, value: 1, easing: 'bezier', bezier }],
          },
        }),
      ),
    );
    assert.deepEqual(project.pages[0].layers[0].opacity!.keyframes![0].bezier, bezier);
  }

  const rejected: unknown[] = [
    [1.2, 0, 0.5, 1],
    [-0.1, 0, 0.5, 1],
    [0.2, 3.5, 0.8, 0],
    [0.2, -2.5, 0.8, 0],
    [0.2, 0, 1.5, 1],
    [0.2, 0, 0.8],
    [0.2, 0, 0.8, 1, 0],
    [0.2, '0', 0.8, 1],
    [0.2, Number.POSITIVE_INFINITY, 0.8, 1],
    [0.2, Number.NaN, 0.8, 1],
  ];
  for (const bezier of rejected) {
    assert.throws(
      () =>
        validateProject(
          projectWithLayer(
            makeLayer({
              opacity: {
                value: 1,
                keyframes: [{ at: 0, value: 1, easing: 'bezier', bezier }],
              },
            }),
          ),
        ),
      `invalid bezier tuple rejected: ${JSON.stringify(bezier)}`,
    );
  }
});

test('persisted bezier handles drive the sampling pipeline', () => {
  const handle: CubicBezier = [0.1, 2, 0.9, -1];
  const project = validateProject(
    projectWithLayer(
      makeLayer({
        opacity: {
          value: 1,
          keyframes: [
            { at: 0, value: 1, easing: 'bezier', bezier: handle },
            { at: 2, value: 0 },
          ],
        },
      }),
    ),
  );
  const layer = project.pages[0].layers[0];
  assert.deepEqual(layer.opacity!.keyframes![0].bezier, handle);
  const expected = Math.max(0, Math.min(1, 1 - evaluateEasing('bezier', 0.25, handle)));
  const sampled = sampleLayerEffects(layer, 0.5).opacity;
  assert.ok(Math.abs(1 - evaluateEasing('bezier', 0.25, handle) - 0.75) > 0.02);
  assert.ok(Math.abs(sampled - expected) <= 1e-12);
});

test('unknown keyframe fields stay rejected by the strict schemas', () => {
  assert.throws(
    () =>
      validateProject(
        projectWithLayer(
          makeLayer({
            opacity: {
              value: 1,
              keyframes: [{ at: 0, value: 1, bezierX: [0, 0, 1, 1] }],
            },
          }),
        ),
      ),
    'unknown keyframe fields stay rejected',
  );
  assert.throws(
    () =>
      validateProject(
        projectWithLayer(
          makeLayer({
            motion: makeMotion({
              translate: [{ at: 0, x: 0, y: 0, easing: 'bounce' }],
            }),
          }),
        ),
      ),
    'unknown easing names stay rejected',
  );
});
