import test from 'node:test';
import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../src/core/project.ts';
import {
  createStudioDocument,
  type StudioDraft,
  type StudioImageLayer,
  type StudioPaintLayer,
} from '../src/core/studio-model.ts';
import { saveProject } from '../src/electron/storage.ts';
import {
  deleteStudioDocument,
  listStudioDocuments,
  loadStudioDraft,
  readStudioReferencedAssetIds,
  saveStudioDocumentMetadata,
  saveStudioDraft,
  writePublishedPng,
} from '../src/electron/studio-storage.ts';

export const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function imageLayer(overrides: Partial<StudioImageLayer> = {}): StudioImageLayer {
  return {
    id: 'layer-image',
    type: 'image',
    name: '人物.png',
    visible: true,
    locked: false,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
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

function paintLayer(): StudioPaintLayer {
  return {
    id: 'layer-paint',
    type: 'paint',
    name: '补色',
    visible: true,
    locked: false,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
    hasPixels: false,
  };
}

function draft(): StudioDraft {
  return {
    doc: createStudioDocument({
      id: 'doc-one',
      name: '林间处理稿',
      width: 64,
      height: 48,
      layers: [imageLayer(), paintLayer()],
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels: {
      'masks/layer-image.png': PNG_DATA_URL,
      'paint/layer-paint.png': PNG_DATA_URL,
    },
  };
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'studio-storage-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'story');
  await saveProject(root, createProject('存储测试', 640, 480));
  return { base, root };
}

test('studio draft save/load round-trips doc and pixel data URLs and normalizes flags', async (t) => {
  const { root } = await fixture(t);
  const input = draft();
  const saved = await saveStudioDraft(root, input);
  assert.equal(saved.layers[0].type, 'image');
  assert.equal((saved.layers[0] as StudioImageLayer).hasMask, true);
  assert.equal((saved.layers[1] as StudioPaintLayer).hasPixels, true);
  assert.notEqual(saved.updatedAt, input.doc.updatedAt);

  const loaded = await loadStudioDraft(root, 'doc-one');
  assert.equal(loaded.doc.name, '林间处理稿');
  assert.equal(loaded.pixels['masks/layer-image.png'], PNG_DATA_URL);
  assert.equal(loaded.pixels['paint/layer-paint.png'], PNG_DATA_URL);
  assert.equal((loaded.doc.layers[0] as StudioImageLayer).hasMask, true);
  assert.deepEqual((await readdir(join(root, 'studio', 'doc-one', 'masks'))).sort(), [
    'layer-image.png',
  ]);
  assert.deepEqual(
    (await readdir(join(root, 'studio', 'doc-one'))).filter((name) => name.endsWith('.tmp')),
    [],
  );

  const list = await listStudioDocuments(root);
  assert.deepEqual(
    list.map((item) => item.id),
    ['doc-one'],
  );
  assert.equal(list[0].name, '林间处理稿');
});

test('saving a draft without a pixel deletes the stale file and clears its flag', async (t) => {
  const { root } = await fixture(t);
  await saveStudioDraft(root, draft());
  const next = draft();
  delete next.pixels['masks/layer-image.png'];
  const saved = await saveStudioDraft(root, next);
  assert.equal((saved.layers[0] as StudioImageLayer).hasMask, false);
  await assert.rejects(access(join(root, 'studio', 'doc-one', 'masks', 'layer-image.png')));
  assert.ok((await stat(join(root, 'studio', 'doc-one', 'masks'))).isDirectory());
});

test('studio storage rejects unsafe ids, unknown layer pixel keys and non-PNG data', async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(loadStudioDraft(root, '../escape'), /INVALID_STUDIO_ID/);
  const badKey = draft();
  badKey.pixels = { 'masks/unknown.png': PNG_DATA_URL };
  await assert.rejects(saveStudioDraft(root, badKey), /INVALID_STUDIO_PIXEL_KEY/);
  const wrongType = draft();
  wrongType.pixels = { 'paint/layer-image.png': PNG_DATA_URL };
  await assert.rejects(saveStudioDraft(root, wrongType), /INVALID_STUDIO_PIXEL_KEY/);
  const badData = draft();
  badData.pixels = { 'masks/layer-image.png': 'data:image/png;base64,bm90IGEgcG5n' };
  await assert.rejects(saveStudioDraft(root, badData), /INVALID_STUDIO_PIXEL/);
  await assert.rejects(
    saveStudioDraft(root, {
      ...draft(),
      doc: { ...draft().doc, id: '../escape' },
    }),
  );
});

test('studio list skips damaged/half-written entries, while cleanup scan fails closed', async (t) => {
  const { root } = await fixture(t);
  await saveStudioDraft(root, draft());
  await mkdir(join(root, 'studio', 'broken'), { recursive: true });
  await writeFile(join(root, 'studio', 'broken', 'doc.json'), '{not json');
  const list = await listStudioDocuments(root);
  assert.deepEqual(
    list.map((item) => item.id),
    ['doc-one'],
  );
  await assert.rejects(readStudioReferencedAssetIds(root), /STUDIO_DOC_INVALID/);
});

test('referenced asset ids include every image layer and metadata save keeps pixels', async (t) => {
  const { root } = await fixture(t);
  const input = draft();
  input.doc.layers.push(imageLayer({ id: 'layer-two', assetId: 'asset-two', hasMask: false }));
  const saved = await saveStudioDraft(root, input);
  assert.deepEqual([...((await readStudioReferencedAssetIds(root)) as Set<string>)].sort(), [
    'asset-one',
    'asset-two',
  ]);
  const metadata = await saveStudioDocumentMetadata(root, { ...saved, name: '改名' });
  assert.equal(metadata.name, '改名');
  assert.equal(
    (await loadStudioDraft(root, 'doc-one')).pixels['masks/layer-image.png'],
    PNG_DATA_URL,
  );
});

test('deleting a studio document removes its whole directory and is idempotent', async (t) => {
  const { root } = await fixture(t);
  await saveStudioDraft(root, draft());
  await deleteStudioDocument(root, 'doc-one');
  await assert.rejects(stat(join(root, 'studio', 'doc-one')));
  await deleteStudioDocument(root, 'doc-one');
  await assert.rejects(deleteStudioDocument(root, '../escape'), /INVALID_STUDIO_ID/);
});

test('writePublishedPng validates the asset path and PNG payload before writing', async (t) => {
  const { root } = await fixture(t);
  const size = await writePublishedPng(root, 'assets/published.png', PNG_DATA_URL);
  assert.deepEqual(size, { width: 1, height: 1 });
  assert.equal((await stat(join(root, 'assets', 'published.png'))).isFile(), true);
  await assert.rejects(
    writePublishedPng(root, '../outside.png', PNG_DATA_URL),
    /INVALID_ASSET_PATH/,
  );
  await assert.rejects(
    writePublishedPng(root, 'assets/bad.png', 'data:image/png;base64,AAAA'),
    /INVALID_STUDIO_PIXEL/,
  );
});

test('interrupted directory commit recovers one complete generation before open and cleanup', async (t) => {
  const { root } = await fixture(t);
  await saveStudioDraft(root, draft());
  const base = join(root, 'studio'),
    live = join(base, 'doc-one'),
    previous = join(base, '.previous-doc-one');
  await rename(live, previous);
  assert.deepEqual([...(await readStudioReferencedAssetIds(root))], ['asset-one']);
  assert.equal(
    (await loadStudioDraft(root, 'doc-one')).pixels['masks/layer-image.png'],
    PNG_DATA_URL,
  );
  await rename(live, previous);
  await mkdir(live);
  const next = draft();
  next.doc.name = '已提交';
  next.doc.layers = [];
  next.pixels = {};
  await writeFile(join(live, 'doc.json'), JSON.stringify(next.doc));
  assert.equal((await loadStudioDraft(root, 'doc-one')).doc.name, '已提交');
  await assert.rejects(stat(previous), { code: 'ENOENT' });
});
