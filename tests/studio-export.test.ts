import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_TOOLS } from '../src/electron/agent.ts';
import { buildExportWork } from '../src/core/export-work.ts';
import { CommandService, createProject, type Asset } from '../src/core/project.ts';

function imageAsset(id: string, name: string, extra: Partial<Asset> = {}): Asset {
  return {
    id,
    name,
    kind: 'image',
    path: 'assets/' + id + '.png',
    mime: 'image/png',
    width: 10,
    height: 10,
    ...extra,
  };
}

test('work export whitelist never serializes studio-only asset fields', () => {
  const service = new CommandService(createProject('导出边界', 640, 480));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({
    type: 'asset.add',
    asset: imageAsset('asset-used', '成品.png', {
      sourceDocId: 'doc-secret',
      contentVersion: 3,
      binId: null,
    }),
  });
  service.execute({
    type: 'asset.add',
    asset: imageAsset('asset-studio-only', '草稿原图.png', { sourceDocId: 'doc-secret' }),
  });
  service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'asset-used' });
  service.execute({ type: 'start.set', pageId });

  const work = buildExportWork(service.version, '0.3.0', '2026-12-02T12:00:00.000Z');
  assert.ok(work.book);
  assert.equal(
    work.book.assets.length,
    1,
    'studio-only source images stay out of the runtime book',
  );
  const json = JSON.stringify(work.book);
  assert.equal(json.includes('sourceDocId'), false);
  assert.equal(json.includes('contentVersion'), false);
  assert.equal(work.manifest !== null, true);
});

test('the six external agent tools keep their names and signatures', () => {
  assert.deepEqual(
    [...AGENT_TOOLS],
    [
      'project_get',
      'assets_import',
      'pages_add',
      'pages_connect',
      'layers_set_visibility',
      'project_save',
    ],
  );
});

test('old projects without studio asset fields still validate and export', () => {
  const project = createProject('旧工程', 640, 480);
  const service = new CommandService(project);
  const pageId = service.execute({ type: 'page.add', name: '旧页' }).id!;
  service.execute({ type: 'asset.add', asset: imageAsset('old-asset', 'old.png') });
  service.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'old-asset' });
  service.execute({ type: 'start.set', pageId });
  const work = buildExportWork(service.version, '0.3.0');
  assert.ok(work.book);
  assert.equal(work.book.assets[0].id, 'old-asset');
});
