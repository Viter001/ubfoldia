import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, type Asset } from '../src/core/project.ts';
import {
  createStudioDocument,
  type StudioDraft,
  type StudioLayer,
} from '../src/core/studio-model.ts';
import { scanUnusedAssets } from '../src/core/assets-cleanup.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import { StudioPublishService } from '../src/electron/studio-publish.ts';
import { loadStudioDraft, saveStudioDraft } from '../src/electron/studio-storage.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const pngDataUrl = 'data:image/png;base64,' + png.toString('base64');
const delay = () => new Promise((resolve) => setTimeout(resolve, 0));

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'studio-publish-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'story');
  await saveProject(root, createProject('发布测试', 640, 480));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'source.png'), png);
  const session = new ProjectSession();
  await session.open(root);
  const service = session.active();
  const asset: Asset = {
    id: 'asset-source',
    name: 'source.png',
    kind: 'image',
    path: 'assets/source.png',
    mime: 'image/png',
    width: 1,
    height: 1,
  };
  service.execute({ type: 'asset.add', asset });
  const broadcasts: unknown[] = [];
  const stopped: string[] = [];
  const publisher = new StudioPublishService({
    session,
    publish: async (options) => {
      broadcasts.push(options);
      return {} as never;
    },
    externalWatch: {
      stop: (id) => stopped.push(id),
    },
  });
  return { base, root, session, service, publisher, broadcasts, stopped };
}

function draft(
  linkedAssetId: string | null = null,
  pixels: Record<string, string> = {},
): StudioDraft {
  return {
    doc: createStudioDocument({
      id: 'doc-publish',
      name: '发布处理稿',
      width: 32,
      height: 32,
      linkedAssetId,
      layers: [],
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels,
  };
}

function paintLayer(id: string): StudioLayer {
  return {
    id,
    name: '补色',
    type: 'paint',
    visible: true,
    locked: false,
    x: 0,
    y: 0,
    width: 32,
    height: 32,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
    hasPixels: true,
  };
}

/** 先在磁盘上放一份带补色像素的旧处理稿，模拟“已存在的稿”。 */
async function existingDraft(root: string): Promise<{ draft: StudioDraft; dir: string }> {
  const old: StudioDraft = {
    doc: createStudioDocument({
      id: 'doc-publish',
      name: '旧稿',
      width: 32,
      height: 32,
      linkedAssetId: null,
      layers: [paintLayer('paint-old')],
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels: { 'paint/paint-old.png': pngDataUrl },
  };
  await saveStudioDraft(root, old);
  return { draft: old, dir: join(root, 'studio', 'doc-publish') };
}

test('metadata failure restores the exact command history and deletes only the staged PNG', async (t) => {
  const f = await fixture(t);
  const page = f.service.execute({ type: 'page.add', name: '待重做页' });
  f.service.undo();
  await f.session.save();
  const current = f.service.version,
    history = f.service.historyVersions;
  const publisher = new StudioPublishService({
    session: f.session,
    publish: async () => assert.fail('must not broadcast a failed publish'),
    saveLink: async () => {
      throw Error('EIO');
    },
  });
  await assert.rejects(
    publisher.publish({
      draft: draft(),
      png: pngDataUrl,
      name: '失败',
      binId: null,
      mode: 'new',
    }),
    /EIO/,
  );
  assert.equal(f.service.version, current);
  assert.deepEqual(f.service.historyVersions, history);
  assert.equal(f.session.dirty(), false);
  assert.deepEqual(await readdir(join(f.root, 'assets')), ['source.png']);
  // 关联写盘失败时不允许把新稿留在磁盘上。
  await assert.rejects(access(join(f.root, 'studio', 'doc-publish')), /ENOENT/);
  f.service.redo();
  assert.equal(f.service.version.pages[0].id, page.id);
  assert.deepEqual((await f.session.state()).missing, []);
});

test('linking failure keeps the existing on-disk draft bytes and pixels', async (t) => {
  const f = await fixture(t);
  const old = await existingDraft(f.root);
  const docFile = join(old.dir, 'doc.json');
  const pixelFile = join(old.dir, 'paint', 'paint-old.png');
  const docBefore = await readFile(docFile);
  const pixelBefore = await readFile(pixelFile);
  const page = f.service.execute({ type: 'page.add', name: '待重做页' });
  f.service.undo();
  await f.session.save();
  const current = f.service.version,
    history = f.service.historyVersions;
  const publisher = new StudioPublishService({
    session: f.session,
    publish: async () => assert.fail('must not broadcast a failed publish'),
    saveLink: async () => {
      throw Error('EIO');
    },
  });
  const fresh: StudioDraft = {
    doc: { ...old.draft.doc, name: '新稿', layers: [paintLayer('paint-new')] },
    pixels: { 'paint/paint-new.png': pngDataUrl },
  };
  await assert.rejects(
    publisher.publish({ draft: fresh, png: pngDataUrl, name: '失败', binId: null, mode: 'new' }),
    /EIO/,
  );
  // 旧 doc.json 与补色像素必须逐字节不变，重新打开仍是旧稿。
  assert.deepEqual(await readFile(docFile), docBefore);
  assert.deepEqual(await readFile(pixelFile), pixelBefore);
  assert.deepEqual(await readdir(join(old.dir, 'paint')), ['paint-old.png']);
  assert.deepEqual(await readdir(join(f.root, 'assets')), ['source.png']);
  assert.equal(f.service.version, current);
  assert.deepEqual(f.service.historyVersions, history);
  assert.equal(f.session.dirty(), false);
  f.service.redo();
  assert.equal(f.service.version.pages[0].id, page.id);
  await f.session.open(f.root);
  const reopened = await loadStudioDraft(f.root, 'doc-publish');
  assert.equal(reopened.doc.name, '旧稿');
  assert.deepEqual(reopened.pixels, old.draft.pixels);
});

test('successful linking writes the new draft and pixels to disk', async (t) => {
  const f = await fixture(t);
  const old = await existingDraft(f.root);
  const next: StudioDraft = {
    doc: createStudioDocument({
      id: 'doc-publish',
      name: '新稿',
      width: 32,
      height: 32,
      linkedAssetId: null,
      layers: [paintLayer('paint-old'), paintLayer('paint-new')],
      updatedAt: '2026-12-03T12:00:00.000Z',
    }),
    pixels: { ...old.draft.pixels, 'paint/paint-new.png': pngDataUrl },
  };
  const result = await f.publisher.publish({
    draft: next,
    png: pngDataUrl,
    name: '新成品',
    binId: null,
    mode: 'new',
  });
  const saved = await loadStudioDraft(f.root, 'doc-publish');
  assert.equal(saved.doc.name, '新稿');
  assert.equal(saved.doc.linkedAssetId, result.assetId);
  assert.deepEqual(saved.pixels, next.pixels);
  assert.equal(result.draft.doc.linkedAssetId, result.assetId);
  await access(join(f.root, 'assets', result.assetId + '.png'));
  assert.equal(f.broadcasts.length, 1);
});

test('publishing a new asset writes the file, links the draft and saves it', async (t) => {
  const f = await fixture(t);
  const result = await f.publisher.publish({
    draft: draft(null),
    png: pngDataUrl,
    name: '新成品',
    binId: null,
    mode: 'new',
  });
  assert.equal(result.assetId !== 'asset-source', true);
  assert.equal(result.draft.doc.linkedAssetId, result.assetId);
  const asset = f.service.version.assets.find((item) => item.id === result.assetId)!;
  assert.equal(asset.name, '新成品');
  assert.equal(asset.sourceDocId, 'doc-publish');
  assert.equal(asset.contentVersion, 0);
  assert.equal(asset.width, 1);
  assert.equal(asset.height, 1);
  await access(join(f.root, asset.path));
  assert.equal(f.stopped.length, 0);
  assert.equal(f.broadcasts.length, 1);
  assert.deepEqual(f.broadcasts[0], { broadcast: true, refreshMedia: true });
  const saved = await loadStudioDraft(f.root, 'doc-publish');
  assert.equal(saved.doc.linkedAssetId, result.assetId);
  assert.equal(f.session.dirty(), true, 'the publish is one main-project command');
});

test('updating a linked asset keeps its id, versions the path and lets undo/redo restore pixels', async (t) => {
  const f = await fixture(t);
  // Put the linked asset on a page so it is a live asset (not cleanup-unused);
  // the old versioned file must then stay protected by undo history.
  const pageId = f.service.execute({ type: 'page.add', name: '页面' }).id!;
  f.service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'asset-source' });
  const result = await f.publisher.publish({
    draft: draft('asset-source'),
    png: pngDataUrl,
    name: '更新',
    binId: null,
    mode: 'update',
  });
  assert.equal(result.assetId, 'asset-source');
  const updated = f.service.version.assets.find((item) => item.id === 'asset-source')!;
  assert.notEqual(updated.path, 'assets/source.png');
  assert.equal(updated.contentVersion, 1);
  assert.equal(updated.sourceDocId, 'doc-publish');
  assert.equal((await readFile(join(f.root, updated.path))).equals(png), true);
  assert.equal((await readFile(join(f.root, 'assets', 'source.png'))).equals(png), true);
  assert.deepEqual(f.stopped, ['asset-source']);
  assert.equal(f.broadcasts.length, 1);

  const scan = scanUnusedAssets({
    current: f.service.version,
    history: f.service.historyVersions,
  });
  assert.ok(scan.protectedAssetPaths.has('assets/source.png'));
  assert.ok(scan.protectedAssetPaths.has(updated.path));

  f.service.undo();
  assert.equal(f.service.version.assets[0].path, 'assets/source.png');
  f.service.redo();
  assert.equal(f.service.version.assets[0].path, updated.path);
});

test('publishing after the linked asset is deleted binds the replacement', async (t) => {
  const f = await fixture(t);
  f.service.execute({ type: 'asset.delete', assetIds: ['asset-source'] });
  const result = await f.publisher.publish({
    draft: draft('asset-source'),
    png: pngDataUrl,
    name: '重新发布',
    binId: null,
    mode: 'new',
  });
  assert.equal(result.draft.doc.linkedAssetId, result.assetId);
  const saved = await loadStudioDraft(f.root, 'doc-publish');
  assert.equal(saved.doc.linkedAssetId, result.assetId);
});

test('publishing a part adds an asset without changing the linked target', async (t) => {
  const f = await fixture(t);
  const result = await f.publisher.publish({
    draft: draft('asset-source'),
    png: pngDataUrl,
    name: '手臂拆件',
    binId: null,
    mode: 'part',
  });
  const asset = f.service.version.assets.find((item) => item.id === result.assetId)!;
  assert.equal(asset.sourceDocId, 'doc-publish');
  assert.equal(result.draft.doc.linkedAssetId, 'asset-source');
});

for (const mode of ['new', 'update', 'part'] as const) {
  test('publish after deletion of the last destination bin: ' + mode, async (t) => {
    const f = await fixture(t);
    const binId = f.service.execute({ type: 'bin.add', name: '待删素材箱' }).id!;
    const input = draft('asset-source');
    input.doc.defaultTargetBinId = binId;
    f.service.execute({ type: 'bin.delete', binId });
    await f.session.save();
    await f.session.open(f.root);
    const result = await f.publisher.publish({
      mode,
      draft: input,
      png: pngDataUrl,
      name: '恢复发布',
      binId,
    });
    assert.equal(result.draft.doc.defaultTargetBinId, null);
    const asset = f.session.active().version.assets.find((item) => item.id === result.assetId);
    assert.ok(asset);
    assert.equal(asset.binId ?? null, null);
    if (mode === 'update') assert.equal(asset.id, 'asset-source');
    assert.equal((await loadStudioDraft(f.root, input.doc.id)).doc.defaultTargetBinId, null);
  });
}

test('publish rejects an invalid mode, bin or missing linked target before writing', async (t) => {
  const f = await fixture(t);
  const base = {
    draft: draft(null),
    png: pngDataUrl,
    name: '测试',
    binId: null,
  };
  await assert.rejects(f.publisher.publish({ ...base, mode: 'explode' }), /INVALID_STUDIO_PUBLISH/);
  await assert.rejects(
    f.publisher.publish({ ...base, binId: 'missing-bin', mode: 'new' }),
    /INVALID_BIN/,
  );
  await assert.rejects(f.publisher.publish({ ...base, mode: 'update' }), /STUDIO_NOT_LINKED/);
  f.service.execute({
    type: 'asset.add',
    asset: {
      id: 'asset-jpeg',
      name: 'photo.jpg',
      kind: 'image',
      path: 'assets/photo.jpg',
      mime: 'image/jpeg',
      width: 1,
      height: 1,
    },
  });
  await assert.rejects(
    f.publisher.publish({ ...base, draft: draft('asset-jpeg'), mode: 'update' }),
    /INVALID_ASSET_PATH/,
  );
  assert.equal(f.broadcasts.length, 0);
  assert.deepEqual(f.stopped, []);
});
