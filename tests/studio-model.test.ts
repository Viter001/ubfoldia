import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addStudioLayer,
  createStudioDocument,
  findStudioLayer,
  moveStudioLayer,
  parseStudioDocument,
  referencedAssetIdsInStudioDoc,
  removeStudioLayer,
  replaceStudioLayer,
  studioLayerPixelKey,
  studioPixelKey,
  studioPixelKeyMatchesLayer,
  type StudioImageLayer,
  type StudioLayer,
} from '../src/core/studio-model.ts';
import { createTextStyle } from '../src/core/text-style.ts';

function image(overrides: Partial<StudioImageLayer> = {}): StudioImageLayer {
  return {
    id: 'layer-image',
    type: 'image',
    name: '人物.png',
    visible: true,
    locked: false,
    x: 10,
    y: 20,
    width: 200,
    height: 300,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
    assetId: 'asset-one',
    crop: null,
    hasMask: false,
    ...overrides,
  };
}

function documentWith(layers: StudioLayer[] = []) {
  return createStudioDocument({
    id: 'doc-one',
    name: '处理稿',
    width: 1280,
    height: 720,
    layers,
    updatedAt: '2026-12-02T12:00:00.000Z',
  });
}

test('studio document schema accepts the design layer union and rejects invalid geometry', () => {
  const doc = documentWith([image()]);
  assert.equal(doc.width, 1280);
  assert.doesNotThrow(() => parseStudioDocument(doc));
  const { assetId: _a, crop: _c, hasMask: _m, ...base } = image();
  const shape: StudioLayer = {
    ...base,
    id: 'shape-one',
    type: 'shape',
    shape: 'rounded-rect',
    fill: '#f6e7c1',
    stroke: null,
    strokeWidth: 0,
    cornerRadius: 12,
  };
  const text: StudioLayer = {
    ...base,
    id: 'text-one',
    type: 'text',
    style: createTextStyle({ text: '标题' }),
  };
  assert.doesNotThrow(() => documentWith([image(), shape, text]));

  assert.throws(() => documentWith([image({ width: 0 })]));
  assert.throws(() =>
    documentWith([image({ crop: { left: 0.8, top: 0, right: 0.2, bottom: 1 } })]),
  );
  assert.throws(() => parseStudioDocument({ ...doc, id: '../escape' }));
  assert.throws(() => parseStudioDocument({ ...doc, background: '#abcd' }));
  assert.throws(() => documentWith([image(), image()]), /DUPLICATE_STUDIO_LAYER/);
  assert.throws(() => documentWith([image({ id: '../bad' })]));
});

test('studio layer mutation helpers preserve order, identity and updatedAt', () => {
  const first = image({ id: 'one' });
  const second = image({ id: 'two' });
  const doc = documentWith([first]);
  const now = new Date('2026-12-02T13:00:00.000Z');
  const added = addStudioLayer(doc, second, 1, now);
  assert.deepEqual(
    added.layers.map((layer) => layer.id),
    ['one', 'two'],
  );
  assert.equal(added.updatedAt, now.toISOString());
  assert.notEqual(added, doc);
  assert.equal(doc.layers.length, 1);

  const moved = moveStudioLayer(added, 'two', 0, now);
  assert.deepEqual(
    moved.layers.map((layer) => layer.id),
    ['two', 'one'],
  );

  const replaced = replaceStudioLayer(moved, image({ id: 'one', x: 99 }), now);
  assert.equal(findStudioLayer(replaced, 'one')?.x, 99);

  const removed = removeStudioLayer(replaced, 'two', now);
  assert.deepEqual(
    removed.doc.layers.map((layer) => layer.id),
    ['one'],
  );
  assert.equal(removed.removed?.id, 'two');
  assert.equal(removeStudioLayer(replaced, 'missing').doc, replaced);
});

test('pixel keys are typed, validated against layers and drive asset references', () => {
  const imageLayer = image();
  const { assetId: _a, crop: _c, hasMask: _m, ...base } = image();
  const paint: StudioLayer = {
    ...base,
    id: 'paint-one',
    type: 'paint',
    hasPixels: false,
  };
  const doc = documentWith([imageLayer, paint]);
  assert.equal(studioLayerPixelKey(imageLayer), 'masks/layer-image.png');
  assert.equal(studioLayerPixelKey(paint), 'paint/paint-one.png');
  assert.equal(studioPixelKey('paint-one', 'paint'), 'paint/paint-one.png');
  assert.equal(studioPixelKeyMatchesLayer('masks/layer-image.png', imageLayer), true);
  assert.equal(studioPixelKeyMatchesLayer('paint/layer-image.png', imageLayer), false);
  assert.equal(studioPixelKeyMatchesLayer('masks/paint-one.png', paint), false);
  assert.deepEqual([...referencedAssetIdsInStudioDoc(doc)], ['asset-one']);
});
