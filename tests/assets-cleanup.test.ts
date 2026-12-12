import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import { assetUsageInPages, scanUnusedAssets } from '../src/core/assets-cleanup.ts';
import { AssetService } from '../src/electron/assets.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import { CleanupAssetsDialog } from '../src/ui/CleanupAssetsDialog.tsx';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const wav = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('WAVEfmt '),
]);

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'asset-cleanup-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dir = join(base, 'story');
  await saveProject(dir, createProject('素材清理', 1280, 720));
  const session = new ProjectSession();
  await session.open(dir);
  const assets = new AssetService({
    session,
    decoder: {
      decodeImage: async () => ({ width: 8, height: 6 }),
      decodeAudio: async () => ({ duration: 2 }),
    },
  });
  return { base, dir, session, assets };
}

for (const change of ['added', 'replaced', 'referenced', 'reopened', 'wrong-token'] as const) {
  test('cleanup rejects a stale confirmation: ' + change, async (t) => {
    const f = await fixture(t);
    const src = join(f.base, 'first.png');
    await writeFile(src, png);
    const [asset] = await f.assets.importMany([src]);
    await f.session.save();
    const path = join(f.dir, f.session.active().version.assets[0].path);
    const preview = await f.assets.previewCleanup();
    const extra = join(f.dir, 'assets', 'added.png');
    if (change === 'added') await writeFile(extra, png);
    if (change === 'replaced') {
      await rename(path, join(f.base, 'original.png'));
      await writeFile(path, png);
    }
    if (change === 'reopened') await f.session.open(f.dir);
    const token = change === 'wrong-token' ? 'invalid' : preview.confirmation;
    await assert.rejects(
      f.assets.cleanupUnused(token, change === 'referenced' ? [asset.assetId!] : []),
      /CLEANUP_CHANGED/,
    );
    assert.equal(f.session.active().version.assets.length, 1);
    await stat(path);
    if (change === 'added') await stat(extra);
  });
}

test('failed project save leaves the library, history and files untouched', async (t) => {
  const f = await fixture(t);
  const src = join(f.base, 'test.png');
  await writeFile(src, png);
  await f.assets.importMany([src]);
  const service = f.session.active();
  service.execute({ type: 'page.add', name: 'redo' });
  service.undo();
  const before = service.version,
    history = service.historyVersions;
  const preview = await f.assets.previewCleanup();
  f.session.save = async () => {
    throw Error('EIO');
  };
  await assert.rejects(f.assets.cleanupUnused(preview.confirmation), /EIO/);
  assert.equal(service.version, before);
  assert.deepEqual(service.historyVersions, history);
  await stat(join(f.dir, before.assets[0].path));
});

test('unused asset scan protects active and undo-referenced assets while allowing safe prune', () => {
  const service = new CommandService(createProject('裁剪', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P1' }).id!;
  const usedImg = {
    id: 'img-used',
    name: 'used.png',
    kind: 'image' as const,
    path: 'assets/img-used.png',
    mime: 'image/png',
  };
  const undoImg = {
    id: 'img-undo',
    name: 'undo.png',
    kind: 'image' as const,
    path: 'assets/img-undo.png',
    mime: 'image/png',
  };
  const unusedAudio = {
    id: 'aud-unused',
    name: 'unused.wav',
    kind: 'audio' as const,
    path: 'assets/aud-unused.wav',
    mime: 'audio/wav',
    duration: 2,
  };
  service.execute({ type: 'asset.add', asset: usedImg });
  service.execute({ type: 'asset.add', asset: undoImg });
  service.execute({ type: 'asset.add', asset: unusedAudio });
  service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: usedImg.id });
  const undoLayerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: undoImg.id,
  }).id!;
  // Delete the second layer; undoImg stays protected while it remains on the undo stack.
  service.execute({ type: 'layer.delete', pageId, layerId: undoLayerId });

  const scan = scanUnusedAssets({
    current: service.version,
    history: service.historyVersions,
  });
  assert.deepEqual(
    scan.unused.map((item) => item.id),
    [unusedAudio.id],
  );
  assert.deepEqual(
    scan.protectedByHistory.map((item) => item.id),
    [undoImg.id],
  );

  // Attempting to prune an undo-protected asset is ignored; unusedAudio is pruned cleanly.
  const pruned = service.pruneAssets([undoImg.id, unusedAudio.id]);
  assert.deepEqual(
    pruned.map((item) => item.id),
    [unusedAudio.id],
  );
  assert.equal(
    service.version.assets.some((item) => item.id === unusedAudio.id),
    false,
  );
  // Undo of the layer delete still succeeds cleanly with its asset intact.
  service.undo();
  assert.equal(service.version.pages[0].layers.length, 2);
});

test('AssetService previewCleanup and cleanupUnused remove unused assets and disk orphans safely', async (t) => {
  const f = await fixture(t);
  const srcA = join(f.base, 'keep.png');
  const srcB = join(f.base, 'drop.png');
  const srcC = join(f.base, 'undone-import.wav');
  await writeFile(srcA, png);
  await writeFile(srcB, png);
  await writeFile(srcC, wav);

  const [resA, resB, resC] = await f.assets.importMany([srcA, srcB, srcC]);
  assert.ok(resA.ok && resB.ok && resC.ok);
  const service = f.session.active();
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: resA.assetId });

  // Also add a stray orphan file on disk directly inside assets/.
  const orphanPath = join(f.dir, 'assets', 'orphan-file.png');
  await writeFile(orphanPath, png);

  const preview = await f.assets.previewCleanup();
  assert.equal(preview.unusedAssets.length, 2);
  assert.deepEqual(
    preview.orphanFiles.map((item) => item.path),
    ['assets/orphan-file.png'],
  );
  assert.equal(preview.dirty, true);
  assert.equal(preview.totalBytes, png.length * 2 + wav.length);

  const result = await f.assets.cleanupUnused(preview.confirmation);
  assert.equal(result.removedAssets, 2);
  assert.equal(result.removedFiles, 3);
  assert.equal(result.freedBytes, png.length * 2 + wav.length);
  assert.equal(f.session.dirty(), false);

  const diskAssets = await readdir(join(f.dir, 'assets'));
  assert.equal(diskAssets.length, 1);
  const saved = JSON.parse(await readFile(join(f.dir, 'project.json'), 'utf8'));
  assert.equal(saved.assets.length, 1);
  assert.equal(saved.assets[0].id, resA.assetId);
  await assert.rejects(stat(orphanPath));
});

test('CleanupAssetsDialog renders empty, preview, dirty and history notices', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(CleanupAssetsDialog, {
      preview: {
        confirmation: 'empty',
        unusedAssets: [],
        orphanFiles: [],
        protectedCount: 0,
        totalBytes: 0,
        dirty: false,
      },
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.match(emptyHtml, /没有可清理的未使用素材或孤立文件/);

  const populatedHtml = renderToStaticMarkup(
    React.createElement(CleanupAssetsDialog, {
      preview: {
        confirmation: 'populated',
        unusedAssets: [
          { id: 'a1', name: '多余图片.png', path: 'assets/a1.png', kind: 'image', bytes: 2048 },
        ],
        orphanFiles: [{ path: 'assets/stray.wav', bytes: 4096 }],
        protectedCount: 1,
        totalBytes: 6144,
        dirty: true,
      },
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.match(populatedHtml, /多余图片\.png/);
  assert.match(populatedHtml, /assets\/stray\.wav（孤立文件）/);
  assert.match(populatedHtml, /保存并清理/);
  assert.match(populatedHtml, /仍在本次撤销\/重做历史中被页面引用/);
});

test('a deleted asset keeps its disk file while undo can still restore it', async (t) => {
  const f = await fixture(t);
  const keepSource = join(f.base, 'keep.png');
  const deleteSource = join(f.base, 'deleted.png');
  await writeFile(keepSource, png);
  await writeFile(deleteSource, png);
  const service = f.session.active();
  const [kept, removed] = await f.assets.importMany([keepSource, deleteSource]);
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: kept.assetId });
  const removedAsset = service.project.assets.find((asset) => asset.id === removed.assetId)!;
  const removedPath = join(f.dir, removedAsset.path);

  service.execute({ type: 'asset.delete', assetIds: [removed.assetId!] });
  assert.equal(
    service.project.assets.some((asset) => asset.id === removed.assetId),
    false,
  );

  const preview = await f.assets.previewCleanup();
  assert.equal(preview.unusedAssets.length, 0);
  assert.deepEqual(
    preview.orphanFiles,
    [],
    'a file still reachable through undo history is not classified as an orphan',
  );

  const result = await f.assets.cleanupUnused(preview.confirmation);
  assert.equal(result.removedAssets, 0);
  assert.equal(result.removedFiles, 0);
  assert.equal((await stat(removedPath)).isFile(), true);

  service.undo();
  assert.equal(
    service.project.assets.some((asset) => asset.id === removed.assetId),
    true,
    'Ctrl+Z restores the library entry with its file still on disk',
  );
  assert.equal((await stat(removedPath)).isFile(), true);
});

test('cleaning an unused alias preserves the same file for a deleted asset in undo history', async (t) => {
  const f = await fixture(t);
  const source = join(f.base, 'shared.png');
  await writeFile(source, png);
  const [result] = await f.assets.importMany([source]);
  const service = f.session.active();
  const asset = service.project.assets.find((a) => a.id === result.assetId)!;
  service.execute({ type: 'asset.add', asset: { ...asset, id: 'unused-alias' } });
  service.execute({ type: 'asset.delete', assetIds: [asset.id] });
  const preview = await f.assets.previewCleanup();
  const cleanup = await f.assets.cleanupUnused(preview.confirmation);
  assert.equal(cleanup.removedAssets, 1);
  assert.equal(cleanup.removedFiles, 0);
  service.undo();
  assert.ok(service.project.assets.some((a) => a.id === asset.id));
  assert.ok((await stat(join(f.dir, asset.path))).isFile());
});

test('unused asset scan and asset.delete protect dialogueStyle skins, dialogue voice and play-sfx assets', async (t) => {
  const f = await fixture(t);
  const frameSrc = join(f.base, 'frame.png');
  const voiceSrc = join(f.base, 'voice.wav');
  const sfxSrc = join(f.base, 'sfx.wav');
  const straySrc = join(f.base, 'stray.png');
  await writeFile(frameSrc, png);
  await writeFile(voiceSrc, wav);
  await writeFile(sfxSrc, wav);
  await writeFile(straySrc, png);
  const [frame, voice, sfx, stray] = await f.assets.importMany([
    frameSrc,
    voiceSrc,
    sfxSrc,
    straySrc,
  ]);
  const service = f.session.active();
  const pageId = service.execute({ type: 'page.add', name: '对白页' }).id!;
  service.execute({
    type: 'dialogueStyle.add',
    dialogueStyle: {
      id: 'st-frame',
      name: '古卷',
      boxRect: { x: 0.1, y: 0.7, width: 0.8, height: 0.25 },
      backgroundColor: '#111111ee',
      borderColor: '#ffffff',
      borderWidth: 2,
      borderRadius: 8,
      padding: { x: 16, y: 12 },
      boxAssetId: frame.assetId!,
      textColor: '#ffffff',
      speakerColor: '#ffe066',
      choiceBgColor: '#222222',
      choiceTextColor: '#ffffff',
      choiceBorderColor: '#888888',
    },
  });
  service.execute({
    type: 'dialogue.patch',
    pageId,
    dialogue: {
      enabled: true,
      styleId: 'st-frame',
      beats: [{ id: 'b1', speaker: '甲', text: '台词', voiceAssetId: voice.assetId! }],
    },
  });
  service.execute({
    type: 'interactionGraph.set',
    pageId,
    graph: {
      nodes: [
        { id: 'ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        {
          id: 'sfx-node',
          kind: 'action',
          x: 100,
          y: 0,
          action: { kind: 'play-sfx', assetId: sfx.assetId!, volumeDb: 0 },
        },
      ],
      edges: [{ id: 'e1', source: 'ev', sourceHandle: 'out', target: 'sfx-node' }],
    },
  });

  const preview = await f.assets.previewCleanup();
  assert.deepEqual(
    preview.unusedAssets.map((a) => a.id),
    [stray.assetId],
  );
  assert.throws(
    () => service.execute({ type: 'asset.delete', assetIds: [frame.assetId!] }),
    /阅读框样式「古卷」/,
  );
  assert.throws(
    () => service.execute({ type: 'asset.delete', assetIds: [voice.assetId!] }),
    /对白或交互动作/,
  );
  assert.throws(
    () => service.execute({ type: 'asset.delete', assetIds: [sfx.assetId!] }),
    /对白或交互动作/,
  );
});

test('page background images block deletion and stay protected across undo snapshots', () => {
  const service = new CommandService(createProject('背景保护', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '封面' }).id!;
  const background = {
    id: 'img-bg',
    name: '封面底图.png',
    kind: 'image' as const,
    path: 'assets/img-bg.png',
    mime: 'image/png',
    width: 1280,
    height: 720,
  };
  service.execute({ type: 'asset.add', asset: background });
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { backgroundStyle: { kind: 'image', assetId: background.id, fit: 'cover' } },
  });

  // Usage lists the citing page, so asset.delete names it in the refusal.
  const usage = assetUsageInPages(service.project.pages);
  assert.deepEqual(usage.get(background.id)?.pages, [{ pageId, pageName: '封面', count: 1 }]);
  assert.throws(
    () => service.execute({ type: 'asset.delete', assetIds: [background.id] }),
    /正被《封面》使用/,
  );

  // The current project keeps it out of the prune list.
  const live = scanUnusedAssets({ current: service.version });
  assert.equal(
    live.unused.some((item) => item.id === background.id),
    false,
  );

  // Clearing the background leaves the asset protected by the undo snapshot.
  service.execute({ type: 'page.patch', pageId, patch: { backgroundStyle: null } });
  const afterClear = scanUnusedAssets({
    current: service.version,
    history: service.historyVersions,
  });
  assert.equal(
    afterClear.unused.some((item) => item.id === background.id),
    false,
  );
  assert.equal(
    afterClear.protectedByHistory.some((item) => item.id === background.id),
    true,
  );
  // pruneAssets also refuses an asset a history snapshot still references.
  assert.deepEqual(service.pruneAssets([background.id]), []);
});
