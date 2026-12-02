import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  MAX_BIN_DEPTH,
  createProject,
  type Asset,
  type AssetBin,
} from '../src/core/project.ts';
import {
  binAncestors,
  binDepth,
  browseAssets,
  buildAssetUsageMap,
  canMoveBin,
  countBinItems,
  filterAssets,
  filterSortAssets,
  isGlobalAssetScope,
  planFolderBins,
  sortAssets,
} from '../src/core/assets-model.ts';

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

function audio(id: string, patch: Partial<Asset> = {}): Asset {
  return {
    id,
    name: id + '.wav',
    kind: 'audio',
    path: 'assets/' + id + '.wav',
    mime: 'audio/wav',
    duration: 2,
    ...patch,
  };
}

function chain(depth: number): AssetBin[] {
  const bins: AssetBin[] = [];
  for (let index = 0; index < depth; index += 1)
    bins.push({
      id: 'bin-' + index,
      name: '第' + index + '层',
      parentId: index === 0 ? null : 'bin-' + (index - 1),
    });
  return bins;
}

test('usage map counts page citations for layers, clips and legacy cues', () => {
  const service = new CommandService(createProject('引用统计', 1280, 720));
  const pageA = service.execute({ type: 'page.add', name: '林间来信' }).id!;
  const pageB = service.execute({ type: 'page.add', name: '岔路口' }).id!;
  service.execute({ type: 'asset.add', asset: image('img-1') });
  service.execute({ type: 'asset.add', asset: audio('aud-1') });
  service.execute({ type: 'layer.add', pageId: pageA, kind: 'image', assetId: 'img-1' });
  const second = service.execute({
    type: 'layer.add',
    pageId: pageA,
    kind: 'image',
    assetId: 'img-1',
  }).id!;
  service.execute({ type: 'layer.add', pageId: pageB, kind: 'image', assetId: 'img-1' });
  service.execute({ type: 'audio.add', pageId: pageA, assetId: 'aud-1' });

  const usage = buildAssetUsageMap(service.project);
  assert.equal(usage.get('img-1')?.totalRefs, 3);
  assert.deepEqual(usage.get('img-1')?.pages, [
    { pageId: pageA, pageName: '林间来信', count: 2 },
    { pageId: pageB, pageName: '岔路口', count: 1 },
  ]);
  assert.deepEqual(usage.get('aud-1')?.pages, [{ pageId: pageA, pageName: '林间来信', count: 1 }]);

  // Removing one layer drops its citation but keeps the asset record.
  service.execute({ type: 'layer.delete', pageId: pageA, layerId: second });
  const updated = buildAssetUsageMap(service.project);
  assert.equal(updated.get('img-1')?.totalRefs, 2);
  assert.equal(updated.get('img-1')?.pages[0].count, 1);
});

test('bin tree helpers report ancestors, depth and recursive item counts', () => {
  const bins: AssetBin[] = [
    { id: 'bin-role', name: '角色', parentId: null },
    { id: 'bin-rich', name: '富商', parentId: 'bin-role' },
    { id: 'bin-prop', name: '道具', parentId: null },
  ];
  const assets: Asset[] = [
    image('img-rich', { binId: 'bin-rich' }),
    audio('aud-rich', { binId: 'bin-rich' }),
    image('img-role', { binId: 'bin-role' }),
    image('img-root'),
  ];

  assert.deepEqual(
    binAncestors(bins, 'bin-rich').map((bin) => bin.name),
    ['角色', '富商'],
  );
  assert.deepEqual(binAncestors(bins, null), []);
  assert.deepEqual(binAncestors(bins, 'bin-missing'), []);
  assert.equal(binDepth(bins, null), 0);
  assert.equal(binDepth(bins, 'bin-role'), 1);
  assert.equal(binDepth(bins, 'bin-rich'), 2);
  assert.equal(countBinItems(bins, assets, 'bin-role'), 3);
  assert.equal(countBinItems(bins, assets, 'bin-rich'), 2);
  assert.equal(countBinItems(bins, assets, null), 4);
});

test('canMoveBin refuses self, descendants, missing parents and over-deep moves', () => {
  const bins: AssetBin[] = [
    { id: 'bin-role', name: '角色', parentId: null },
    { id: 'bin-rich', name: '富商', parentId: 'bin-role' },
    { id: 'bin-prop', name: '道具', parentId: null },
  ];
  assert.equal(canMoveBin(bins, 'bin-role', 'bin-rich'), false, 'no move into a child');
  assert.equal(canMoveBin(bins, 'bin-role', 'bin-role'), false, 'no move into itself');
  assert.equal(canMoveBin(bins, 'bin-role', 'bin-missing'), false);
  assert.equal(canMoveBin(bins, 'bin-rich', null), true);
  assert.equal(canMoveBin(bins, 'bin-prop', 'bin-role'), true);

  const deep = chain(MAX_BIN_DEPTH);
  assert.equal(canMoveBin(deep, deep[0].id, null), true, 'a full-height subtree may return home');
  assert.equal(canMoveBin(deep, deep[1].id, deep[deep.length - 1].id), false, 'descendant');
  const root = { id: 'bin-root', name: '根', parentId: null };
  assert.equal(
    canMoveBin([root, ...deep], deep[0].id, 'bin-root'),
    false,
    'one level deeper than the limit is refused',
  );
});

test('filters scope to the active bin until search or unused/missing widens to the library', () => {
  const bins: AssetBin[] = [
    { id: 'bin-role', name: '角色', parentId: null },
    { id: 'bin-rich', name: '富商', parentId: 'bin-role' },
  ];
  const assets: Asset[] = [
    image('img-rich', { binId: 'bin-rich', width: 100, height: 50 }),
    image('img-role', { binId: 'bin-role', width: 1280, height: 720 }),
    audio('aud-role', { binId: 'bin-role', duration: 18.4 }),
    audio('aud-root', { duration: 2 }),
  ];
  const usage = new Map([
    ['img-rich', { totalRefs: 2, pages: [{ pageId: 'p1', pageName: '一', count: 2 }] }],
    ['aud-role', { totalRefs: 1, pages: [{ pageId: 'p1', pageName: '一', count: 1 }] }],
  ]);
  const base = { bins, assets, usage, activeBinId: 'bin-role' } as const;

  assert.deepEqual(
    filterAssets(base).map((asset) => asset.id),
    ['img-role', 'aud-role'],
    'normal browsing only shows the active bin own assets',
  );
  assert.deepEqual(
    browseAssets(base).bins.map((bin) => bin.id),
    ['bin-rich'],
    'normal browsing only lists direct child bins',
  );
  assert.equal(isGlobalAssetScope('all', ''), false);
  assert.equal(isGlobalAssetScope('all', '  '), false);

  const searched = browseAssets({ ...base, search: '  RICH ' });
  assert.equal(searched.globalScope, true);
  assert.deepEqual(
    searched.assets.map((asset) => asset.id),
    ['img-rich'],
    'search matches case-insensitively across the whole library',
  );
  assert.deepEqual(
    searched.bins.map((bin) => bin.id),
    ['bin-role', 'bin-rich'],
    'global scope lists the flattened bin tree',
  );

  const unused = filterAssets({ ...base, kindFilter: 'unused' });
  assert.deepEqual(
    unused.map((asset) => asset.id).sort(),
    ['aud-root', 'img-role'],
    'unused means zero citations anywhere in the project',
  );
  const missing = filterAssets({ ...base, kindFilter: 'missing', missing: new Set(['aud-root']) });
  assert.deepEqual(
    missing.map((asset) => asset.id),
    ['aud-root'],
  );
  assert.deepEqual(
    filterAssets({ ...base, kindFilter: 'image' }).map((asset) => asset.id),
    ['img-role'],
  );
});

test('sorting covers name, kind, metric and import order with stable ties', () => {
  const assets: Asset[] = [
    image('img-small', { name: 'alpha', width: 10, height: 10 }),
    image('img-large', { name: 'charlie', width: 1280, height: 720 }),
    audio('aud-long', { name: 'bravo', duration: 60 }),
    audio('aud-short', { name: 'delta', duration: 3 }),
  ];
  const sorted = (sortBy: 'name' | 'kind' | 'metric' | 'order', sortDir: 'asc' | 'desc' = 'asc') =>
    sortAssets(assets, { sortBy, sortDir });

  assert.deepEqual(
    sorted('order').map((asset) => asset.id),
    ['img-small', 'img-large', 'aud-long', 'aud-short'],
  );
  assert.deepEqual(
    sorted('order', 'desc').map((asset) => asset.id),
    ['aud-short', 'aud-long', 'img-large', 'img-small'],
  );
  assert.deepEqual(
    sorted('name').map((asset) => asset.name),
    ['alpha', 'bravo', 'charlie', 'delta'],
  );
  assert.deepEqual(
    sorted('kind').map((asset) => asset.kind),
    ['image', 'image', 'audio', 'audio'],
  );
  assert.deepEqual(
    sorted('metric').map((asset) => asset.id),
    ['img-small', 'img-large', 'aud-short', 'aud-long'],
    'images are ordered by area before audio is ordered by duration',
  );
  assert.deepEqual(
    sorted('metric', 'desc').map((asset) => asset.id),
    ['aud-long', 'aud-short', 'img-large', 'img-small'],
  );

  const sameName = [image('b', { name: 'same' }), image('a', { name: 'same' })];
  assert.deepEqual(
    sortAssets(sameName, { sortBy: 'name' }).map((asset) => asset.id),
    ['b', 'a'],
    'name ties keep the import order so the list never jitters',
  );
  assert.deepEqual(
    filterSortAssets(assets, { kindFilter: 'audio', sortBy: 'metric' }).map((asset) => asset.id),
    ['aud-short', 'aud-long'],
    'filterSortAssets applies the same filters without bin scoping',
  );
});

test('folder plans reuse same-name bins, nest directories and fold over-deep paths', () => {
  const existing: AssetBin[] = [
    { id: 'bin-role', name: '角色', parentId: null },
    { id: 'bin-role-sub', name: 'sub', parentId: 'bin-role' },
  ];
  const plan = planFolderBins(existing, null, '角色', ['a.png', 'sub/b.png', 'sub/deep/c.png']);
  assert.deepEqual(
    plan.newBins.map((bin) => bin.name),
    ['deep'],
    '角色 and 角色/sub are reused instead of duplicated',
  );
  assert.equal(plan.pathToBinId.get(''), 'bin-role');
  assert.equal(plan.pathToBinId.get('sub'), 'bin-role-sub');
  assert.equal(plan.pathToBinId.get('sub/deep'), plan.newBins[0].id);
  assert.equal(plan.newBins[0].parentId, 'bin-role-sub');
  assert.equal(plan.overflow, false);

  const target = planFolderBins(existing, 'bin-role', '素材', ['x/y.png', 'x/z/q.png']);
  assert.equal(target.newBins.map((bin) => bin.name).join('/'), '素材/x/z');
  assert.equal(target.newBins[0].parentId, 'bin-role');
  assert.equal(target.newBins[1].parentId, target.newBins[0].id);
  assert.equal(target.newBins[2].parentId, target.newBins[1].id);
  assert.equal(target.pathToBinId.get('x'), target.newBins[1].id);
  assert.equal(target.pathToBinId.get('x/z'), target.newBins[2].id);

  const atLimit = planFolderBins(chain(MAX_BIN_DEPTH), 'bin-' + (MAX_BIN_DEPTH - 1), '深层', [
    'x/y/z.png',
  ]);
  assert.equal(atLimit.newBins.length, 0, 'depth limit folds everything into the deepest bin');
  assert.equal(atLimit.overflow, true);
  assert.equal(atLimit.pathToBinId.get(''), 'bin-' + (MAX_BIN_DEPTH - 1));
  assert.equal(atLimit.pathToBinId.get('x/y'), 'bin-' + (MAX_BIN_DEPTH - 1));

  let next = 0;
  const capped = planFolderBins([], null, '预算', ['a/1.png', 'b/2.png'], {
    maxBins: 2,
    idFactory: () => 'planned-' + next++,
  });
  assert.equal(capped.newBins.length, 2);
  assert.equal(capped.overflow, true);
  assert.equal(capped.pathToBinId.get(''), 'planned-0');
  assert.equal(capped.pathToBinId.get('a'), 'planned-1');
  assert.equal(
    capped.pathToBinId.get('b'),
    'planned-0',
    'folders beyond the bin budget fall back to their parent bin',
  );
});
