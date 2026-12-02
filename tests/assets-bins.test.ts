import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  MAX_BIN_DEPTH,
  createProject,
  validateProject,
  type Asset,
  type Command,
  type Project,
} from '../src/core/project.ts';
import { buildExportWork } from '../src/core/export-work.ts';
import { AGENT_TOOLS } from '../src/electron/agent.ts';

function image(id: string, patch: Partial<Asset> = {}): Asset {
  return {
    id,
    name: id + '.png',
    kind: 'image',
    path: 'assets/' + id + '.png',
    mime: 'image/png',
    width: 100,
    height: 50,
    ...patch,
  };
}

/** Revision is presentation metadata; compare project content instead. */
function content(project: Project) {
  return JSON.parse(JSON.stringify({ ...project, revision: 0 }));
}

function legacyProject(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'project-legacy',
    name: '旧工程',
    revision: 3,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [
          {
            id: 'layer-1',
            name: '旧图',
            type: 'image',
            x: 0,
            y: 0,
            width: 100,
            height: 50,
            visible: true,
            assetId: 'img-1',
            fontSize: 40,
            color: '#283b35',
            align: 'left',
            effect: { type: 'none', duration: 0.5 },
          },
        ],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [image('img-1')],
    ...patch,
  };
}

function service(): CommandService {
  const s = new CommandService(createProject('素材箱', 1280, 720));
  s.execute({ type: 'page.add', name: '第一页' });
  s.execute({ type: 'asset.add', asset: image('img-1') });
  s.execute({ type: 'asset.add', asset: image('img-2') });
  return s;
}

test('legacy projects stay schemaVersion 1 and open without asset bins', () => {
  const project = validateProject(legacyProject());
  assert.equal(project.schemaVersion, 1);
  assert.deepEqual(project.assetBins, []);
  assert.equal(project.assets[0].binId, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(project)).assetBins, []);
  assert.equal('binId' in JSON.parse(JSON.stringify(project.assets[0])), false);

  // Bins only appear once a command writes them.
  const s = new CommandService(validateProject(legacyProject()));
  assert.deepEqual(s.project.assetBins, []);
  s.execute({ type: 'bin.add', name: '角色' });
  assert.equal(s.project.assetBins.length, 1);
  s.undo();
  assert.deepEqual(s.project.assetBins, []);
});

test('bin.add, bins.add, bin.patch and bin.delete are single atomic undo steps', () => {
  const s = service();
  const start = content(s.snapshot());
  const role = s.execute({ type: 'bin.add', name: '  角色  ' }).id!;
  assert.equal(s.project.assetBins[0].name, '角色', 'bin names are trimmed');
  const rich = s.execute({ type: 'bin.add', name: '富商', parentId: role }).id!;
  assert.equal(s.project.assetBins[1].parentId, role);
  s.execute({ type: 'asset.move', assetIds: ['img-1', 'img-2'], binId: rich });
  assert.deepEqual(
    s.project.assets.map((asset) => asset.binId),
    [rich, rich],
  );

  s.execute({ type: 'bin.patch', binId: rich, patch: { name: '商人' } });
  assert.equal(s.project.assetBins[1].name, '商人');
  s.undo();
  assert.equal(s.version.assetBins[1].name, '富商');

  // Deleting the parent lifts the child bin (and its assets) to the root;
  // only direct children of the deleted bin move, nothing is lost.
  s.execute({ type: 'bin.delete', binId: role });
  assert.equal(s.project.assetBins.length, 1);
  assert.equal(s.project.assetBins[0].id, rich);
  assert.equal(s.project.assetBins[0].parentId, null);
  assert.deepEqual(
    s.project.assets.map((asset) => asset.binId),
    [rich, rich],
    'assets keep their own bin when that bin survives',
  );
  s.undo();
  assert.equal(s.version.assetBins.length, 2);
  assert.equal(s.version.assetBins[1].parentId, role);
  assert.deepEqual(
    s.version.assets.map((asset) => asset.binId),
    [rich, rich],
  );

  // Two undos above (rename, delete) + three more unwind move and both adds.
  s.undo();
  s.undo();
  s.undo();
  assert.deepEqual(content(s.snapshot()), start, 'each bin command undoes in one step');

  // A folder-style batch creates nested bins in a single step.
  s.execute({
    type: 'bins.add',
    bins: [
      { id: 'batch-a', name: '角色', parentId: null },
      { id: 'batch-b', name: '富商', parentId: 'batch-a' },
    ],
  });
  assert.equal(s.project.assetBins.length, 2);
  s.undo();
  assert.equal(s.project.assetBins.length, 0);

  // Parents may arrive after their children inside one batch.
  s.execute({
    type: 'bins.add',
    bins: [
      { id: 'batch-c', name: '富商', parentId: 'batch-d' },
      { id: 'batch-d', name: '角色', parentId: null },
    ],
  });
  assert.equal(s.project.assetBins.find((bin) => bin.id === 'batch-c')?.parentId, 'batch-d');
  s.undo();
  assert.equal(s.project.assetBins.length, 0);
});

test('bin moves refuse self, descendants, missing parents and over-deep targets', () => {
  const s = service();
  const role = s.execute({ type: 'bin.add', name: '角色' }).id!;
  const rich = s.execute({ type: 'bin.add', name: '富商', parentId: role }).id!;
  const undoable = s.canUndo;
  const before = content(s.snapshot());
  for (const command of [
    { type: 'bin.patch', binId: role, patch: { parentId: rich } },
    { type: 'bin.patch', binId: role, patch: { parentId: role } },
    { type: 'bin.patch', binId: role, patch: { parentId: 'bin-missing' } },
  ] as Command[]) {
    assert.throws(() => s.execute(command), /INVALID_BIN(_MOVE)?/);
  }
  assert.deepEqual(content(s.snapshot()), before);
  assert.equal(s.canUndo, undoable);

  let parent: string | null = null;
  for (let index = 0; index < MAX_BIN_DEPTH; index += 1)
    parent = s.execute({ type: 'bin.add', name: '第' + index + '层', parentId: parent }).id!;
  assert.throws(
    () => s.execute({ type: 'bin.add', name: '太深', parentId: parent }),
    /INVALID_BIN_DEPTH/,
  );
  const top = s.project.assetBins.find((bin) => bin.name === '第0层')!.id;
  assert.throws(
    () => s.execute({ type: 'bin.patch', binId: top, patch: { parentId: parent } }),
    /INVALID_BIN_DEPTH|INVALID_BIN_MOVE/,
  );
});

test('asset.patch and asset.move validate targets and undo in one step', () => {
  const s = service();
  const bin = s.execute({ type: 'bin.add', name: '角色' }).id!;
  const start = content(s.snapshot());

  s.execute({ type: 'asset.patch', assetId: 'img-1', patch: { name: '  新名字  ' } });
  assert.equal(s.project.assets[0].name, '新名字');
  s.undo();
  assert.equal(s.version.assets[0].name, 'img-1.png');

  assert.throws(
    () => s.execute({ type: 'asset.patch', assetId: 'img-1', patch: { name: '   ' } }),
    /INVALID_ASSET_NAME/,
  );
  assert.throws(
    () => s.execute({ type: 'asset.move', assetIds: ['img-1'], binId: 'bin-missing' }),
    /INVALID_BIN/,
  );
  assert.throws(
    () => s.execute({ type: 'asset.move', assetIds: ['img-1', 'img-1'], binId: null }),
    /DUPLICATE_ASSET/,
  );
  assert.throws(
    () => s.execute({ type: 'asset.move', assetIds: ['img-missing'], binId: null }),
    /ASSET_NOT_FOUND/,
  );

  s.execute({ type: 'asset.move', assetIds: ['img-1', 'img-2'], binId: bin });
  assert.deepEqual(
    s.project.assets.map((asset) => asset.binId),
    [bin, bin],
  );
  s.undo();
  assert.deepEqual(content(s.snapshot()), start, 'batch moves are one undo step');
});

test('asset.delete refuses referenced assets and keeps unreferenced ones restorable', () => {
  const s = service();
  const pageId = s.project.pages[0].id;
  s.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'img-1' });
  const before = content(s.snapshot());
  const revision = s.project.revision;
  const history = s.historyVersions.length;

  assert.throws(
    () => s.execute({ type: 'asset.delete', assetIds: ['img-1', 'img-2'] }),
    (error: unknown) =>
      /ASSET_IN_USE/.test(String(error)) &&
      String(error).includes('第一页') &&
      String(error).includes('img-1.png'),
    'the refusal lists the page that still uses the asset',
  );
  assert.deepEqual(content(s.snapshot()), before, 'a refused delete leaves the project untouched');
  assert.equal(s.project.revision, revision);
  assert.equal(s.historyVersions.length, history);

  s.execute({ type: 'asset.delete', assetIds: ['img-2'] });
  assert.deepEqual(
    s.project.assets.map((asset) => asset.id),
    ['img-1'],
  );
  assert.ok(
    s.historyVersions.some((version) => version.assets.some((asset) => asset.id === 'img-2')),
    'the removed entry stays in undo history so Ctrl+Z can restore it',
  );
  s.undo();
  assert.deepEqual(
    s.version.assets.map((asset) => asset.id),
    ['img-1', 'img-2'],
  );
});

test('layer.add center places the clip under the pointer in one undo step', () => {
  const s = service();
  const pageId = s.project.pages[0].id;
  const layerId = s.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'img-1',
    center: { x: 600, y: 300 },
  }).id!;
  const layer = s.project.pages[0].layers.find((item) => item.id === layerId)!;
  // 100x50 fitted into 1280x720 → 1280x640, centered on the drop point.
  assert.equal(layer.width, 1280);
  assert.equal(layer.height, 640);
  assert.equal(layer.x, 600 - layer.width / 2);
  assert.equal(layer.y, 300 - layer.height / 2);
  s.undo();
  assert.equal(s.project.pages[0].layers.length, 0);

  const plain = s.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'img-1' }).id!;
  const fallback = s.project.pages[0].layers.find((item) => item.id === plain)!;
  assert.equal(fallback.x, 0);
  assert.equal(fallback.y, 0);
});

test('validateProject rejects broken bin trees, dangling references and bad names', () => {
  const bins = (list: unknown[]) => legacyProject({ assetBins: list });
  assert.throws(
    () => validateProject(bins([{ id: 'b1', name: '箱', parentId: 'missing' }])),
    /INVALID_BIN_PARENT/,
  );
  assert.throws(
    () => validateProject(bins([{ id: 'b1', name: '箱', parentId: 'b1' }])),
    /INVALID_BIN_TREE/,
  );
  assert.throws(
    () =>
      validateProject(
        bins([
          { id: 'b1', name: '甲', parentId: 'b2' },
          { id: 'b2', name: '乙', parentId: 'b1' },
        ]),
      ),
    /INVALID_BIN_TREE/,
  );
  assert.throws(
    () => validateProject(bins([{ id: 'page-1', name: '冲突', parentId: null }])),
    /DUPLICATE_ID/,
  );
  const deep = Array.from({ length: MAX_BIN_DEPTH + 1 }, (_, index) => ({
    id: 'deep-' + index,
    name: '第' + index + '层',
    parentId: index === 0 ? null : 'deep-' + (index - 1),
  }));
  assert.throws(() => validateProject(bins(deep)), /INVALID_BIN_DEPTH/);
  assert.throws(
    () => validateProject(legacyProject({ assets: [{ ...image('img-1'), binId: 'missing' }] })),
    /INVALID_BIN/,
  );
  assert.throws(
    () => validateProject(bins([{ id: 'b1', name: '   ', parentId: null }])),
    /INVALID_BIN_NAME/,
  );
});

test('work export keeps its whitelist and never leaks bins or bin ids', () => {
  const s = service();
  const bin = s.execute({ type: 'bin.add', name: '角色' }).id!;
  s.execute({ type: 'asset.move', assetIds: ['img-1'], binId: bin });
  const pageId = s.project.pages[0].id;
  s.execute({ type: 'layer.add', pageId, kind: 'image', assetId: 'img-1' });

  const { book } = buildExportWork(s.project, '0.9.0', '2026-12-02T00:00:00.000Z');
  assert.ok(book);
  assert.equal('assetBins' in book, false);
  assert.equal(book.assets.length, 1);
  assert.equal('binId' in book.assets[0], false);
  const serialized = JSON.stringify(book);
  assert.equal(serialized.includes('assetBins'), false);
  assert.equal(serialized.includes('binId'), false);
});

test('the external agent keeps exactly six tools and the unchanged import call', () => {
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

test('renaming media updates inherited layer labels, preserves authored labels and undoes together', () => {
  const s = service();
  const pageId = s.project.pages[0].id;
  const original = s.project.assets[0];
  const manual = s.execute({ type: 'layer.add', pageId, kind: 'image', assetId: original.id }).id!;
  s.execute({ type: 'layer.patch', pageId, layerId: manual, patch: { name: '作者命名' } });
  const added = s.execute({ type: 'layer.add', pageId, kind: 'image', assetId: original.id }).id;
  s.execute({ type: 'asset.patch', assetId: original.id, patch: { name: '新素材名' } });
  const labels = () => new Map(s.project.pages[0].layers.map((l) => [l.id, l.name]));
  assert.equal(labels().get(added!), '新素材名');
  assert.equal(labels().get(manual), '作者命名');
  s.undo();
  assert.equal(labels().get(added!), original.name);
});
