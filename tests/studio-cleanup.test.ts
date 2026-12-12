import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../src/core/project.ts';
import { createStudioDocument, type StudioImageLayer } from '../src/core/studio-model.ts';
import { AssetService } from '../src/electron/assets.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import { deleteStudioDocument, saveStudioDraft } from '../src/electron/studio-storage.ts';
import { StudioHistory } from '../src/ui/useStudioHistory.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const pngDataUrl = 'data:image/png;base64,' + png.toString('base64');

function imageLayer(assetId: string): StudioImageLayer {
  return {
    id: 'layer-image',
    type: 'image',
    name: '底图.png',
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
    assetId,
    crop: null,
    hasMask: false,
  };
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'studio-cleanup-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'story');
  await saveProject(root, createProject('清理保护', 640, 480));
  const session = new ProjectSession();
  await session.open(root);
  const assets = new AssetService({
    session,
    decoder: {
      decodeImage: async () => ({ width: 1, height: 1 }),
      decodeAudio: async () => ({ duration: 1 }),
    },
  });
  const source = join(base, 'source.png');
  await writeFile(source, png);
  const [imported] = await assets.importMany([source]);
  assert.ok(imported.ok && imported.assetId);
  return { base, root, session, assets, assetId: imported.assetId! };
}

test('unsaved image layers and both sides of the live studio history survive cleanup', async (t) => {
  const f = await fixture(t);
  const history = new StudioHistory();
  const empty = {
    doc: createStudioDocument({ id: 'draft', name: '草稿', width: 32, height: 32 }),
    pixels: {},
  };
  history.open(empty, false);
  history.edit({ ...empty, doc: { ...empty.doc, layers: [imageLayer(f.assetId)] } });
  const check = async () => {
    const ids = history.referencedAssets();
    assert.deepEqual(ids, [f.assetId]);
    const preview = await f.assets.previewCleanup(ids);
    assert.equal(preview.studioProtectedCount, 1);
    assert.equal(preview.totalBytes, 0);
    assert.equal((await f.assets.cleanupUnused(preview.confirmation, ids)).removedFiles, 0);
    await access(join(f.root, f.session.active().version.assets[0].path));
  };
  await check();
  history.undo();
  await check();
  history.redo();
  history.edit(empty);
  history.markSaved(empty);
  await check();
  history.open(null, true);
  assert.equal((await f.assets.previewCleanup(history.referencedAssets())).unusedAssets.length, 1);
});

test('case-only changes on case-insensitive volumes keep the same protected file', async (t) => {
  const f = await fixture(t);
  const path = join(f.root, f.session.active().version.assets[0].path);
  const changed = path.slice(0, -4) + '.PNG';
  await rename(path, changed);
  if (!(await stat(path).catch(() => null))) return t.skip('case-sensitive volume');
  const preview = await f.assets.previewCleanup([f.assetId]);
  assert.equal(preview.orphanFiles.length, 0);
  assert.equal(preview.totalBytes, 0);
  await f.assets.cleanupUnused(preview.confirmation, [f.assetId]);
  await access(changed);
});

test('cleanup preview counts studio-referenced originals and never deletes them', async (t) => {
  const f = await fixture(t);
  await saveStudioDraft(f.root, {
    doc: createStudioDocument({
      id: 'doc-cleanup',
      name: '清理稿',
      width: 32,
      height: 32,
      layers: [imageLayer(f.assetId)],
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels: { 'masks/layer-image.png': pngDataUrl },
  });

  const preview = await f.assets.previewCleanup();
  assert.equal(preview.unusedAssets.length, 0);
  assert.equal(preview.studioProtectedCount, 1);
  assert.equal(preview.protectedCount, 0);
  const asset = f.session.active().project.assets.find((item) => item.id === f.assetId)!;

  const result = await f.assets.cleanupUnused(preview.confirmation);
  assert.equal(result.removedAssets, 0);
  assert.equal(result.removedFiles, 0);
  assert.ok((await stat(join(f.root, asset.path))).isFile());
});

test('deleting the draft releases its source image to normal cleanup', async (t) => {
  const f = await fixture(t);
  await saveStudioDraft(f.root, {
    doc: createStudioDocument({
      id: 'doc-cleanup',
      name: '清理稿',
      width: 32,
      height: 32,
      layers: [imageLayer(f.assetId)],
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels: {},
  });
  await deleteStudioDocument(f.root, 'doc-cleanup');
  const preview = await f.assets.previewCleanup();
  assert.equal(preview.unusedAssets.length, 1);
  assert.equal(preview.studioProtectedCount, 0);
  const asset = f.session.active().project.assets.find((item) => item.id === f.assetId)!;
  const result = await f.assets.cleanupUnused(preview.confirmation);
  assert.equal(result.removedAssets, 1);
  assert.equal(result.removedFiles, 1);
  await assert.rejects(access(join(f.root, asset.path)));
});

test('a damaged studio document blocks cleanup instead of guessing references', async (t) => {
  const f = await fixture(t);
  const broken = join(f.root, 'studio', 'broken');
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, 'doc.json'), '{oops');
  await assert.rejects(f.assets.previewCleanup(), /STUDIO_DOC_INVALID/);
  const asset = f.session.active().project.assets.find((item) => item.id === f.assetId)!;
  assert.ok((await stat(join(f.root, asset.path))).isFile());
});
