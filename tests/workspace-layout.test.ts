import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bottomKeepsHost,
  pageRegionVisibility,
  resetPageFrame,
  restorePageRegion,
  restoreAllPageRegions,
} from '../src/ui/pageFrame.ts';
import {
  collectLeafModules,
  findPanel,
  leafActive,
  leafModules,
  makePanel,
  setLeafPanel,
  splitPanel,
  type LabNode,
} from '../src/ui/panel-lab.ts';
import {
  LEGACY_STORAGE_KEY,
  MAX_USER_PRESETS,
  PANEL_REGISTRY,
  STORAGE_KEY,
  activatePanel,
  activatePanelInStore,
  applyPresetToStore,
  defaults,
  factoryLayouts,
  isLayoutModified,
  layoutReducer,
  movePanelToLeaf,
  movePanelToSide,
  normalizeLayout,
  patchLayout,
  placePanel,
  placePanelInStore,
  readLayouts,
  rememberModeInStore,
  resetLayoutInStore,
  savePresetAsToStore,
  savePresetToStore,
  treeModules,
  writeLayouts,
  type WorkspaceMode,
} from '../src/ui/workspaceLayout.ts';

const readFrom = (value: string | null) => readLayouts({ getItem: () => value });

test('restoring an empty right region rehomes a panel once and preserves the other tabs', () => {
  const base = defaults('page');
  const leftPanels = [...base.leftPanels, ...base.rightPanels];
  const empty = normalizeLayout(
    { ...base, leftPanels, rightPanels: [], leftTab: 'assets' },
    'page',
  );
  for (const patch of [
    restorePageRegion(empty, 'page', 'right'),
    restoreAllPageRegions(empty, 'page'),
  ]) {
    const restored = normalizeLayout({ ...empty, ...patch }, 'page');
    assert.deepEqual(restored.rightPanels, ['page']);
    assert.deepEqual(
      restored.leftPanels,
      leftPanels.filter((id) => id !== 'page'),
    );
    assert.equal(restored.leftTab, 'assets');
    assert.equal(restored.rightTab, 'page');
  }
});

test('panel registry and per-mode defaults define the page and flow layout', () => {
  assert.deepEqual(
    PANEL_REGISTRY.map((panel) => panel.id),
    ['layers', 'assets', 'page', 'layer', 'transition', 'effects', 'agent', 'timeline'],
  );
  const pagePanel = PANEL_REGISTRY.find((panel) => panel.id === 'page');
  assert.ok(pagePanel);
  assert.equal(pagePanel.title, '页面属性');
  assert.deepEqual(pagePanel.modes, ['page', 'flow']);
  assert.equal(pagePanel.defaultSide, 'right');
  const effects = PANEL_REGISTRY.find((panel) => panel.id === 'effects');
  assert.ok(effects);
  assert.equal(effects.title, '效果控件');
  assert.equal(effects.defaultSide, 'bottom');
  assert.equal(effects.pinnedRegion, undefined);
  const timeline = PANEL_REGISTRY.find((panel) => panel.id === 'timeline');
  assert.ok(timeline);
  assert.equal(timeline.title, '时间线');
  assert.equal(timeline.defaultSide, 'bottom');
  assert.equal(timeline.pinnedRegion, 'bottom');
  assert.deepEqual(
    PANEL_REGISTRY.filter((panel) => panel.modes.includes('flow')).map((panel) => panel.id),
    ['page', 'agent'],
  );

  assert.deepEqual(defaults('page'), {
    leftWidth: 240,
    rightWidth: 320,
    leftCollapsed: false,
    rightCollapsed: false,
    leftPanels: ['layers', 'assets'],
    rightPanels: ['page', 'layer', 'transition'],
    leftTab: 'layers',
    rightTab: 'page',
    bottomPanels: ['timeline', 'effects'],
    bottomTab: 'timeline',
  });
  assert.deepEqual(defaults('flow'), {
    leftWidth: 240,
    rightWidth: 320,
    leftCollapsed: false,
    rightCollapsed: false,
    leftPanels: [],
    rightPanels: ['page', 'agent'],
    leftTab: '',
    rightTab: 'page',
  });
  assert.equal(defaults('flow').bottomPanels, undefined);
  assert.equal(defaults('flow').bottomTab, undefined);
});

test('normalizeLayout clamps dimensions and validates modes, panels and tabs', () => {
  const page = normalizeLayout(
    {
      leftWidth: -5,
      rightWidth: Infinity,
      leftCollapsed: 'true',
      rightCollapsed: true,
      leftPanels: ['assets', 'assets', 'bogus', 'page'],
      rightPanels: ['page', 'transition'],
      leftTab: 'nope',
      rightTab: 'transition',
    },
    'page',
  );
  assert.equal(page.leftWidth, 180);
  assert.equal(page.rightWidth, 320);
  assert.equal(page.leftCollapsed, false);
  assert.equal(page.rightCollapsed, true);
  assert.deepEqual(page.leftPanels, ['assets', 'page']);
  assert.deepEqual(page.rightPanels, ['transition']);
  assert.equal(page.leftTab, 'assets');
  assert.equal(page.rightTab, 'transition');

  const empty = normalizeLayout({ leftPanels: [], rightPanels: [] }, 'page');
  assert.deepEqual(empty.leftPanels, []);
  assert.equal(empty.leftTab, '');
  assert.deepEqual(empty.rightPanels, []);
  assert.equal(empty.rightTab, '');

  const missing = normalizeLayout({ leftCollapsed: false }, 'flow');
  assert.deepEqual(missing.leftPanels, []);
  assert.equal(missing.leftTab, '');
  assert.deepEqual(missing.rightPanels, ['page', 'agent']);
  assert.equal(missing.rightTab, 'page');

  assert.deepEqual(normalizeLayout(null, 'wat' as WorkspaceMode), defaults('page'));
});

test('layoutReducer keeps the v1 patch and reset behavior while normalizing groups', () => {
  let page = layoutReducer(defaults('page'), {
    type: 'patch',
    patch: { leftWidth: 345, rightTab: 'transition' },
  });
  assert.equal(page.leftWidth, 345);
  assert.equal(page.rightTab, 'transition');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: ['transition'] } });
  assert.deepEqual(page.rightPanels, ['transition']);
  assert.equal(page.rightTab, 'transition');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: [] } });
  assert.equal(page.rightTab, '');

  const moved = layoutReducer(defaults('page'), {
    type: 'place',
    mode: 'page',
    id: 'transition',
    side: 'left',
  });
  assert.equal(moved.leftTab, 'transition');
  assert.deepEqual(layoutReducer(page, { type: 'reset', mode: 'page' }), defaults('page'));
});

test('v2 storage round-trips drafts and presets and writes only the new key', () => {
  let store = patchLayout(factoryLayouts(), 'page', { leftWidth: 345, rightTab: 'transition' });
  const created = savePresetAsToStore(store, 'page', '自定义');
  assert.ok(created);
  store = created.store;
  const writes: Array<[string, string]> = [];
  writeLayouts(
    {
      setItem: (key, value) => {
        writes.push([key, value]);
      },
    },
    store,
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], STORAGE_KEY);
  assert.equal(STORAGE_KEY, 'ubfoldia.workspace-layout.v2');
  assert.equal(LEGACY_STORAGE_KEY, 'ubfoldia.workspace-layout.v1');

  const loaded = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? writes[0][1] : null),
  });
  assert.equal(loaded.version, 2);
  assert.equal(loaded.page.leftWidth, 345);
  assert.equal(loaded.page.rightTab, 'transition');
  assert.deepEqual(loaded.flow, defaults('flow'));
  assert.equal(loaded.activePreset.page, created.id);
  assert.equal(loaded.activePreset.flow, 'flow');
  assert.equal(loaded.presets.find((preset) => preset.id === created.id)?.layout.leftWidth, 345);
});

test('v1 migration keeps widths, collapse and tabs without rewriting the old key', () => {
  const legacy = JSON.stringify({
    version: 1,
    page: {
      leftWidth: 300,
      rightWidth: 380,
      leftCollapsed: true,
      rightCollapsed: true,
      leftTab: 'assets',
      rightTab: 'transition',
    },
    flow: {
      leftWidth: 260,
      rightWidth: 400,
      leftCollapsed: false,
      rightCollapsed: true,
      leftTab: 'layers',
      rightTab: 'agent',
    },
  });
  let writes = 0;
  const storage = {
    getItem: (key: string) => (key === LEGACY_STORAGE_KEY ? legacy : null),
    setItem: () => {
      writes += 1;
    },
  };
  const store = readLayouts(storage);
  assert.equal(writes, 0);
  assert.equal(store.version, 2);
  assert.equal(store.page.leftWidth, 300);
  assert.equal(store.page.rightWidth, 380);
  assert.equal(store.page.leftCollapsed, true);
  assert.equal(store.page.rightCollapsed, true);
  assert.equal(store.page.leftTab, 'assets');
  assert.equal(store.page.rightTab, 'transition');
  assert.deepEqual(store.page.leftPanels, defaults('page').leftPanels);
  assert.deepEqual(store.page.rightPanels, defaults('page').rightPanels);
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'effects']);
  assert.equal(store.page.bottomTab, 'timeline');
  assert.equal(store.flow.leftWidth, 260);
  assert.equal(store.flow.rightWidth, 400);
  assert.equal(store.flow.rightCollapsed, true);
  assert.equal(store.flow.leftTab, '');
  assert.equal(store.flow.rightTab, 'agent');
  assert.deepEqual(store.flow.leftPanels, []);
  assert.deepEqual(store.flow.rightPanels, ['page', 'agent']);
  assert.deepEqual(readLayouts(storage), store);
});

test('corrupt, unknown and duplicate storage data falls back safely', () => {
  for (const value of [
    '{',
    'null',
    '[]',
    '{"version":3}',
    '{"version":2,"page":null,"flow":null}',
  ]) {
    const store = readFrom(value);
    assert.deepEqual(store.page, defaults('page'));
    assert.deepEqual(store.flow, defaults('flow'));
    assert.deepEqual(store.activePreset, { page: 'edit', flow: 'flow' });
  }
  const denied = readLayouts({
    getItem: () => {
      throw Error('denied');
    },
  });
  assert.deepEqual(denied, factoryLayouts());

  const tampered = {
    version: 2,
    page: {
      ...defaults('page'),
      leftWidth: 300,
      leftPanels: ['page', 'layer'],
      rightPanels: ['page', 'layer', 'transition'],
      leftTab: 'page',
      rightTab: 'page',
    },
    flow: defaults('flow'),
    presets: [
      { id: 'edit', name: 'Renamed', mode: 'page', layout: { leftWidth: 300 }, builtin: true },
      { id: 'edit', name: 'Duplicate', mode: 'page', layout: {}, builtin: true },
      {
        id: 'custom',
        name: 'Mix',
        mode: 'page',
        layout: { leftPanels: ['transition', 'transition'] },
        builtin: false,
      },
      { id: 'custom', name: 'Mix 2', mode: 'page', layout: {}, builtin: false },
      { id: 'badmode', name: 'Bad', mode: 'wat', layout: {}, builtin: false },
      {
        id: 'flow2',
        name: 'Flow custom',
        mode: 'flow',
        layout: { leftPanels: ['agent'] },
        builtin: false,
      },
    ],
    activePreset: { page: 'missing', flow: 'nope' },
    lastMode: 'wat',
  };
  const store = readFrom(JSON.stringify(tampered));
  assert.deepEqual(store.page.leftPanels, ['page', 'layer']);
  assert.deepEqual(store.page.rightPanels, ['transition']);
  assert.equal(store.page.leftTab, 'page');
  assert.equal(store.page.rightTab, 'transition');
  assert.equal(store.page.leftWidth, 300);
  assert.deepEqual(
    store.presets.filter((preset) => preset.builtin).map((preset) => preset.id),
    ['edit', 'flow', 'review'],
  );
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.name, '编辑');
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.leftWidth, 300);
  assert.deepEqual(
    store.presets.map((preset) => [preset.id, preset.name]),
    [
      ['edit', '编辑'],
      ['flow', '流程'],
      ['review', '审查'],
      ['custom', 'Mix'],
      ['flow2', 'Flow custom'],
    ],
  );
  assert.deepEqual(store.presets.find((preset) => preset.id === 'custom')?.layout.leftPanels, [
    'transition',
  ]);
  assert.equal(store.activePreset.page, 'edit');
  assert.equal(store.activePreset.flow, 'flow');
  assert.equal(store.lastMode, 'flow');
});

test('placePanel moves, shows, hides and keeps active tabs valid', () => {
  let layout = placePanel(defaults('page'), 'page', 'transition', 'left');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'transition']);
  assert.deepEqual(layout.rightPanels, ['page', 'layer']);
  assert.equal(layout.leftTab, 'transition');
  assert.equal(layout.leftCollapsed, false);

  layout = placePanel(layout, 'page', 'transition', 'hidden');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets']);
  assert.equal(layout.leftTab, 'layers');
  assert.deepEqual(layout.rightPanels, ['page', 'layer']);

  layout = activatePanel(layout, 'page', 'page');
  assert.equal(layout.rightTab, 'page');

  layout = placePanel(layout, 'page', 'page', 'left');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'page']);
  assert.deepEqual(layout.rightPanels, ['layer']);
  assert.equal(layout.leftTab, 'page');
  assert.equal(layout.rightTab, 'layer');

  layout = placePanel(layout, 'page', 'page', 'hidden');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'assets', 'hidden');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'layers', 'hidden');
  assert.equal(layout.leftTab, '');

  const collapsed = { ...defaults('page'), leftCollapsed: true };
  assert.equal(placePanel(collapsed, 'page', 'transition', 'left').leftCollapsed, false);

  const hidden = placePanel(defaults('page'), 'page', 'transition', 'hidden');
  assert.deepEqual(activatePanel(hidden, 'page', 'transition'), hidden);
  const rightCollapsed = { ...defaults('page'), rightCollapsed: true };
  const activated = activatePanel(rightCollapsed, 'page', 'layer');
  assert.equal(activated.rightTab, 'layer');
  assert.equal(activated.rightCollapsed, true);

  let flow = placePanel(defaults('flow'), 'flow', 'agent', 'left');
  assert.deepEqual(flow.leftPanels, ['agent']);
  assert.deepEqual(flow.rightPanels, ['page']);
  assert.equal(flow.leftTab, 'agent');
  assert.deepEqual(placePanel(defaults('flow'), 'flow', 'transition', 'left'), defaults('flow'));
});

test('store panel operations update one mode and preserve explicit empty groups', () => {
  let store = factoryLayouts();
  store = placePanelInStore(store, 'page', 'transition', 'left');
  assert.deepEqual(store.page.leftPanels, ['layers', 'assets', 'transition']);
  assert.equal(store.page.leftTab, 'transition');
  store = activatePanelInStore(store, 'page', 'layers');
  assert.equal(store.page.leftTab, 'layers');

  store = patchLayout(store, 'flow', { leftPanels: [] });
  assert.deepEqual(store.flow.leftPanels, []);
  assert.equal(store.flow.leftTab, '');
  store = patchLayout(store, 'page', { leftPanels: ['assets'], leftTab: 'layers' });
  assert.deepEqual(store.page.leftPanels, ['assets']);
  assert.equal(store.page.leftTab, 'assets');
  assert.deepEqual(store.flow.rightPanels, ['page', 'agent']);
  assert.deepEqual(store.page.rightPanels, ['page', 'layer']);
});

test('builtin presets save, override, reset to factory and restore review', () => {
  let store = factoryLayouts();
  assert.deepEqual(
    store.presets.map((preset) => [preset.id, preset.mode, preset.builtin]),
    [
      ['edit', 'page', true],
      ['flow', 'flow', true],
      ['review', 'page', true],
    ],
  );
  assert.deepEqual(store.presets.find((preset) => preset.id === 'edit')?.layout, defaults('page'));
  assert.deepEqual(store.presets.find((preset) => preset.id === 'flow')?.layout, defaults('flow'));
  const review = store.presets.find((preset) => preset.id === 'review');
  assert.ok(review);
  assert.equal(review.layout.leftCollapsed, true);
  assert.equal(review.layout.rightCollapsed, true);
  assert.equal(review.layout.bottomCollapsed, true, 'review collapses the center-bottom group');
  assert.deepEqual(review.layout.bottomPanels, ['timeline', 'effects']);
  assert.deepEqual(review.layout.leftPanels, defaults('page').leftPanels);

  store = patchLayout(store, 'page', { leftWidth: 400, rightTab: 'transition' });
  assert.equal(isLayoutModified(store, 'page'), true);
  store = savePresetToStore(store, 'page');
  assert.equal(isLayoutModified(store, 'page'), false);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.leftWidth, 400);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.rightTab, 'transition');

  store = resetLayoutInStore(store, 'page');
  assert.deepEqual(store.page, defaults('page'));
  assert.deepEqual(store.presets.find((preset) => preset.id === 'edit')?.layout, defaults('page'));

  const applied = applyPresetToStore(store, 'review');
  assert.ok(applied);
  store = applied.store;
  assert.equal(applied.mode, 'page');
  assert.equal(store.page.leftCollapsed, true);
  assert.equal(store.activePreset.page, 'review');
  store = patchLayout(store, 'page', { leftCollapsed: false });
  store = savePresetToStore(store, 'page');
  assert.equal(store.presets.find((preset) => preset.id === 'review')?.layout.leftCollapsed, false);
  store = resetLayoutInStore(store, 'page');
  assert.equal(store.page.leftCollapsed, true);
  assert.equal(store.presets.find((preset) => preset.id === 'review')?.layout.leftCollapsed, true);
});

test('custom presets support save-as, apply, reset, mode independence and unknown ids', () => {
  let store = factoryLayouts();
  store = patchLayout(store, 'page', { leftWidth: 333 });
  const created = savePresetAsToStore(store, 'page', '  我的工作区  ');
  assert.ok(created);
  store = created.store;
  const preset = store.presets.find((item) => item.id === created.id);
  assert.ok(preset);
  assert.equal(preset.name, '我的工作区');
  assert.equal(preset.mode, 'page');
  assert.equal(preset.builtin, false);
  assert.equal(preset.layout.leftWidth, 333);
  assert.equal(store.activePreset.page, created.id);
  assert.equal(isLayoutModified(store, 'page'), false);

  store = patchLayout(store, 'page', { leftWidth: 410 });
  assert.equal(isLayoutModified(store, 'page'), true);
  store = savePresetToStore(store, 'page');
  assert.equal(store.presets.find((item) => item.id === created.id)?.layout.leftWidth, 410);

  store = patchLayout(store, 'page', { leftWidth: 250 });
  const applied = applyPresetToStore(store, created.id);
  assert.ok(applied);
  assert.equal(applied.mode, 'page');
  assert.equal(applied.store.page.leftWidth, 410);

  const reset = resetLayoutInStore(patchLayout(applied.store, 'page', { leftWidth: 260 }), 'page');
  assert.equal(reset.page.leftWidth, 410);

  const flowPreset = savePresetAsToStore(reset, 'flow', '流程工作区');
  assert.ok(flowPreset);
  store = flowPreset.store;
  assert.equal(store.activePreset.page, created.id);
  assert.equal(store.activePreset.flow, flowPreset.id);

  store = patchLayout(store, 'page', { leftWidth: 280 });
  const flowApplied = applyPresetToStore(store, flowPreset.id);
  assert.ok(flowApplied);
  assert.equal(flowApplied.mode, 'flow');
  assert.equal(flowApplied.store.page.leftWidth, 280);
  assert.deepEqual(flowApplied.store.flow, defaults('flow'));

  const before = store;
  assert.equal(applyPresetToStore(store, 'nope'), null);
  assert.equal(store, before);

  assert.equal(savePresetAsToStore(store, 'page', '我的工作区'), null);
  assert.equal(savePresetAsToStore(store, 'page', '   '), null);
  assert.equal(savePresetAsToStore(store, 'page', 'x'.repeat(41)), null);

  let many = factoryLayouts();
  for (let index = 0; index < MAX_USER_PRESETS; index += 1) {
    const saved = savePresetAsToStore(many, 'page', `自定义 ${index}`);
    assert.ok(saved);
    many = saved.store;
  }
  assert.equal(many.presets.filter((item) => !item.builtin).length, MAX_USER_PRESETS);
  assert.equal(savePresetAsToStore(many, 'page', '第 21 个'), null);
});

test('lastMode is explicit and storage failures keep the session usable', () => {
  let store = factoryLayouts();
  assert.equal(store.lastMode, 'flow');
  store = rememberModeInStore(store, 'page');
  assert.equal(store.lastMode, 'page');
  store = patchLayout(store, 'flow', { leftWidth: 300 });
  assert.equal(store.lastMode, 'page');

  assert.doesNotThrow(() =>
    writeLayouts(
      {
        setItem: () => {
          throw Error('quota');
        },
      },
      store,
    ),
  );
  const denied = readLayouts({
    getItem: () => {
      throw Error('denied');
    },
  });
  assert.deepEqual(denied, factoryLayouts());
  const next = patchLayout(denied, 'page', { leftWidth: 320 });
  assert.equal(next.page.leftWidth, 320);
});

test('the selected studio preset and last workspace survive reloading', () => {
  const layout = patchLayout(factoryLayouts(), 'studio', { leftWidth: 260 });
  const preset = savePresetAsToStore(layout, 'studio', '我的素材处理');
  assert.ok(preset);
  const store = rememberModeInStore(preset.store, 'studio');
  let value: string | null = null;
  writeLayouts(
    {
      setItem: (_key, raw) => {
        value = raw;
      },
    },
    store,
  );
  const restored = readLayouts({ getItem: () => value });
  assert.equal(restored.lastMode, 'studio');
  assert.equal(restored.activePreset.studio, preset.id);
  assert.equal(restored.studio.leftWidth, 260);
});

function splitWithBlank(region: 'left' | 'right' | 'bottom', leafId = 'blank-1'): LabNode {
  const contentId = 'content-' + region;
  return splitPanel(
    makePanel(contentId, region === 'left' ? '左区' : region === 'right' ? '右区' : '中下区', 1),
    contentId,
    'down',
    makePanel(leafId, '空白面板', 0),
    'split-' + region,
  );
}

test('normalizeLayout lets a leaf own a module and drops the conflicting group tab', () => {
  const tree = setLeafPanel(splitWithBlank('right'), 'blank-1', 'effects', '效果控件');
  const layout = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { right: tree },
      rightPanels: ['page', 'layer', 'transition'],
      rightTab: 'effects',
    },
    'page',
  );
  assert.ok(layout.regionTrees?.right);
  assert.deepEqual(collectLeafModules(layout.regionTrees!.right), ['effects']);
  assert.deepEqual(layout.rightPanels, ['page', 'layer', 'transition']);
  assert.equal(layout.rightTab, 'page');
  assert.deepEqual([...treeModules(layout.regionTrees)], ['effects']);
  // The leaf wins the module; the center-bottom group keeps only the timeline.
  assert.deepEqual(layout.bottomPanels, ['timeline']);
});

test('old blank trees load unchanged and unknown or repeated leaf modules are cleared', () => {
  const old = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: splitWithBlank('left') } },
    'page',
  );
  assert.deepEqual(collectLeafModules(old.regionTrees!.left!), []);
  assert.equal(JSON.stringify(old.regionTrees).includes('"panel":'), false);

  const unknown = setLeafPanel(
    splitWithBlank('right', 'blank-right'),
    'blank-right',
    'nope',
    '未知',
  );
  const invalid = normalizeLayout({ ...defaults('page'), regionTrees: { right: unknown } }, 'page');
  assert.deepEqual(collectLeafModules(invalid.regionTrees!.right!), []);
  assert.equal(JSON.stringify(invalid.regionTrees).includes('"panel":'), false);

  // The content leaf is the canvas/timeline/tab host, never a module owner.
  const contentModule = setLeafPanel(splitWithBlank('left'), 'content-left', 'layers', '图层');
  const guarded = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: contentModule } },
    'page',
  );
  assert.deepEqual(collectLeafModules(guarded.regionTrees!.left!), []);
  assert.ok(guarded.leftPanels.includes('layers'));

  const leftTree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'transition', '转场');
  const rightTree = setLeafPanel(
    splitWithBlank('right', 'blank-right'),
    'blank-right',
    'transition',
    '转场',
  );
  const duplicated = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { left: leftTree, right: rightTree },
      leftPanels: [],
      leftTab: '',
      rightPanels: ['transition'],
      rightTab: 'transition',
    },
    'page',
  );
  assert.deepEqual(collectLeafModules(duplicated.regionTrees!.left!), ['transition']);
  assert.deepEqual(collectLeafModules(duplicated.regionTrees!.right!), []);
  assert.deepEqual(duplicated.rightPanels, []);
  assert.equal(duplicated.rightTab, '');
});

test('a side region stays visible while its split leaf holds the only module', () => {
  const tree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'effects', '效果');
  const layout = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: tree }, leftPanels: [], leftTab: '' },
    'page',
  );
  assert.equal(pageRegionVisibility(layout).left, true);
  assert.equal(pageRegionVisibility({ ...layout, leftCollapsed: true }).left, false);
  const restored = restoreAllPageRegions({ ...layout, leftCollapsed: true }, 'page');
  assert.equal(restored.leftCollapsed, false);
  assert.equal(restored.leftPanels, undefined);
});

test('resetting the H frame returns leaf modules to their default groups', () => {
  const tree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'effects', '效果控件');
  const layout = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { left: tree },
      rightPanels: ['page', 'layer', 'transition'],
    },
    'page',
  );
  const patch = resetPageFrame(layout, 'page');
  assert.equal(patch.regionTrees, undefined);
  assert.ok(patch.bottomPanels?.includes('effects'));
  assert.equal(patch.rightPanels?.includes('effects'), false);
  assert.equal(patch.middleSplit, 46);
  assert.equal(patch.sideSplit, 50);
  const reset = normalizeLayout({ ...layout, ...patch }, 'page');
  assert.equal(reset.regionTrees, undefined);
  assert.equal(treeModules(reset.regionTrees).size, 0);
  assert.deepEqual(reset.bottomPanels, ['timeline', 'effects']);
  assert.equal(reset.bottomTab, 'timeline');
  assert.equal(reset.rightPanels.includes('effects'), false);
  assert.equal(reset.rightTab, 'page');
});

test('moving a module into a blank leaf removes its tab and survives a reload', () => {
  const tree = splitWithBlank('left');
  const start = normalizeLayout({ ...defaults('page'), regionTrees: { left: tree } }, 'page');
  const layout = movePanelToLeaf(start, 'page', 'left', 'blank-1', 'effects');
  assert.deepEqual(collectLeafModules(layout.regionTrees!.left!), ['effects']);
  assert.equal(layout.rightPanels.includes('effects'), false);
  assert.equal(layout.rightTab, 'page');
  assert.equal(layout.leftPanels.includes('effects'), false);
  assert.deepEqual(movePanelToLeaf(layout, 'page', 'left', 'blank-1', 'effects'), layout);

  const blockedLeaf = movePanelToLeaf(layout, 'page', 'left', 'content-left', 'transition');
  assert.deepEqual(blockedLeaf, layout);
  assert.deepEqual(
    movePanelToLeaf(defaults('page'), 'page', 'left', 'blank-1', 'transition'),
    normalizeLayout(defaults('page'), 'page'),
    'a side without a split cannot host a leaf module',
  );

  const writes: string[] = [];
  writeLayouts(
    {
      setItem: (_key, value) => {
        writes.push(value);
      },
    },
    { ...factoryLayouts(), page: layout },
  );
  const loaded = readLayouts({ getItem: (key) => (key === STORAGE_KEY ? writes[0] : null) });
  assert.deepEqual(collectLeafModules(loaded.page.regionTrees!.left!), ['effects']);
  assert.equal(loaded.page.rightPanels.includes('effects'), false);
});

test('a second module dropped into an occupied leaf joins its tab group and survives a reload', () => {
  const start = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: splitWithBlank('left') } },
    'page',
  );
  const one = movePanelToLeaf(start, 'page', 'left', 'blank-1', 'effects');
  const two = movePanelToLeaf(one, 'page', 'left', 'blank-1', 'transition');
  const leaf = findPanel(two.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(leaf), ['effects', 'transition']);
  assert.equal(leafActive(leaf), 'transition');
  assert.deepEqual(collectLeafModules(two.regionTrees!.left!), ['effects', 'transition']);
  assert.equal(two.rightPanels.includes('effects'), false);
  assert.equal(two.rightPanels.includes('transition'), false);

  // Dropping a hosted tab back onto its own group only shows that tab again.
  const switched = movePanelToLeaf(two, 'page', 'left', 'blank-1', 'effects');
  const switchedLeaf = findPanel(switched.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(switchedLeaf), ['effects', 'transition']);
  assert.equal(leafActive(switchedLeaf), 'effects');
  assert.deepEqual(movePanelToLeaf(switched, 'page', 'left', 'blank-1', 'effects'), switched);

  // Dragging one tab out keeps the other tab hosted and active.
  const moved = movePanelToSide(switched, 'page', 'effects', 'right');
  const movedLeaf = findPanel(moved.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(movedLeaf), ['transition']);
  assert.equal(leafActive(movedLeaf), 'transition');
  assert.ok(moved.rightPanels.includes('effects'));

  const reloaded = normalizeLayout(two, 'page');
  const reloadedLeaf = findPanel(reloaded.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(reloadedLeaf), ['effects', 'transition']);
  assert.equal(leafActive(reloadedLeaf), 'transition');
  assert.deepEqual([...treeModules(reloaded.regionTrees)], ['effects', 'transition']);

  const writes: string[] = [];
  writeLayouts(
    {
      setItem: (_key, value) => {
        writes.push(value);
      },
    },
    { ...factoryLayouts(), page: two },
  );
  const loaded = readLayouts({ getItem: (key) => (key === STORAGE_KEY ? writes[0] : null) });
  const loadedLeaf = findPanel(loaded.page.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(loadedLeaf), ['effects', 'transition']);
  assert.equal(leafActive(loadedLeaf), 'transition');
});

test('normalizeLayout keeps one owner per module across tab groups', () => {
  const group: LabNode = {
    type: 'panel',
    id: 'blank-1',
    title: '空白面板',
    tone: 0,
    panel: 'effects',
    tabs: ['transition', 'effects', 'nope'],
    active: 'transition',
  };
  const tree = splitPanel(
    makePanel('content-left', '左区', 1),
    'content-left',
    'down',
    group,
    'split-left',
  );
  const layout = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: tree }, leftPanels: [], leftTab: '' },
    'page',
  );
  const leaf = findPanel(layout.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(leaf), ['effects', 'transition']);
  assert.deepEqual(leaf.tabs, ['transition']);
  assert.equal(leafActive(leaf), 'transition');
  assert.equal(JSON.stringify(leaf).includes('nope'), false);
  assert.equal(JSON.stringify(leaf).split('"effects"').length, 2);

  // A hand-edited leaf that repeats its only module is rebuilt to the canonical shape.
  const repeated = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: {
        left: splitPanel(
          makePanel('content-left', '左区', 1),
          'content-left',
          'down',
          {
            type: 'panel',
            id: 'blank-2',
            title: '空白面板',
            tone: 0,
            panel: 'transition',
            tabs: ['transition'],
          },
          'split-left-2',
        ),
      },
      leftPanels: [],
      leftTab: '',
    },
    'page',
  );
  const deduped = findPanel(repeated.regionTrees!.left!, 'blank-2')!;
  assert.deepEqual(leafModules(deduped), ['transition']);
  assert.equal('tabs' in deduped, false);
});

test('moving a leaf module back to a group clears the leaf and activates its tab', () => {
  const tree = setLeafPanel(splitWithBlank('right'), 'blank-1', 'transition', '转场');
  const start = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { right: tree },
      rightPanels: ['page', 'layer', 'transition'],
      rightTab: 'page',
    },
    'page',
  );
  const moved = movePanelToSide(start, 'page', 'transition', 'left');
  assert.deepEqual(collectLeafModules(moved.regionTrees!.right!), []);
  assert.deepEqual(moved.leftPanels, ['layers', 'assets', 'transition']);
  assert.equal(moved.leftTab, 'transition');
  assert.deepEqual(moved.rightPanels, ['page', 'layer']);

  const activated = movePanelToSide({ ...moved, leftTab: 'layers' }, 'page', 'transition', 'left');
  assert.equal(activated.leftTab, 'transition');
  assert.deepEqual(activated.leftPanels, moved.leftPanels);

  const reordered = movePanelToSide(defaults('page'), 'page', 'effects', 'left');
  assert.deepEqual(reordered.leftPanels, ['layers', 'assets', 'effects']);
  assert.deepEqual(reordered.rightPanels, ['page', 'layer', 'transition']);
  assert.equal(reordered.leftTab, 'effects');
});

test('legacy v2 page layouts migrate animation into the center-bottom group', () => {
  const layout = normalizeLayout(
    {
      leftWidth: 260,
      rightWidth: 400,
      leftCollapsed: false,
      rightCollapsed: true,
      leftPanels: ['layers', 'assets'],
      rightPanels: ['page', 'layer', 'transition', 'animation'],
      leftTab: 'assets',
      rightTab: 'animation',
      middleSplit: 60,
      bottomCollapsed: true,
    },
    'page',
  );
  assert.deepEqual(layout.bottomPanels, ['timeline', 'effects']);
  assert.equal(layout.bottomTab, 'timeline');
  assert.deepEqual(layout.rightPanels, ['page', 'layer', 'transition']);
  assert.equal(layout.rightTab, 'page');
  assert.equal(layout.leftTab, 'assets');
  assert.equal(layout.leftWidth, 260);
  assert.equal(layout.rightWidth, 400);
  assert.equal(layout.rightCollapsed, true);
  assert.equal(layout.middleSplit, 60);
  assert.equal(layout.bottomCollapsed, true);
});

test('a legacy split leaf that hosted animation migrates to effects without a duplicate', () => {
  const legacyPage = {
    leftWidth: 240,
    rightWidth: 320,
    leftCollapsed: false,
    rightCollapsed: false,
    leftPanels: ['layers', 'assets'],
    rightPanels: ['page', 'layer', 'transition'],
    leftTab: 'layers',
    rightTab: 'page',
  };
  const tree = setLeafPanel(splitWithBlank('right'), 'blank-1', 'animation', '效果');
  const layout = normalizeLayout({ ...legacyPage, regionTrees: { right: tree } }, 'page');
  assert.deepEqual(collectLeafModules(layout.regionTrees!.right!), ['effects']);
  assert.deepEqual(layout.bottomPanels, ['timeline']);
  assert.equal(layout.rightPanels.includes('effects'), false);
});

test('an explicit center-bottom group always keeps the timeline and drops duplicates', () => {
  const tree = setLeafPanel(splitWithBlank('right'), 'blank-1', 'effects', '效果控件');
  const layout = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { right: tree },
      bottomPanels: ['effects', 'effects', 'transition'],
      bottomTab: 'transition',
      rightPanels: ['page', 'transition', 'layer'],
    },
    'page',
  );
  assert.deepEqual(layout.bottomPanels, ['timeline', 'transition']);
  assert.equal(layout.bottomTab, 'transition');
  assert.deepEqual(layout.rightPanels, ['page', 'layer']);
});

test('the timeline cannot leave the center-bottom group', () => {
  const base = defaults('page');
  const split = normalizeLayout(
    { ...defaults('page'), regionTrees: { left: splitWithBlank('left') } },
    'page',
  );
  assert.deepEqual(placePanel(base, 'page', 'timeline', 'left'), base);
  assert.deepEqual(placePanel(base, 'page', 'timeline', 'right'), base);
  assert.deepEqual(placePanel(base, 'page', 'timeline', 'hidden'), base);
  assert.deepEqual(movePanelToSide(base, 'page', 'timeline', 'left'), base);
  assert.deepEqual(movePanelToSide(base, 'page', 'timeline', 'right'), base);
  assert.deepEqual(movePanelToLeaf(split, 'page', 'left', 'blank-1', 'timeline'), split);
  const activated = placePanel({ ...base, bottomTab: 'effects' }, 'page', 'timeline', 'bottom');
  assert.equal(activated.bottomTab, 'timeline');
  assert.deepEqual(activated.bottomPanels, ['timeline', 'effects']);
  assert.equal(activatePanel(base, 'page', 'timeline').bottomTab, 'timeline');
});

test('effects moves between the center-bottom group, split leaves and the right group', () => {
  const page = defaults('page');
  assert.deepEqual(page.bottomPanels, ['timeline', 'effects']);
  const right = movePanelToSide(page, 'page', 'effects', 'right');
  assert.deepEqual(right.rightPanels, ['page', 'layer', 'transition', 'effects']);
  assert.equal(right.rightTab, 'effects');
  assert.deepEqual(right.bottomPanels, ['timeline']);

  const back = movePanelToSide(right, 'page', 'effects', 'bottom');
  assert.deepEqual(back.bottomPanels, ['timeline', 'effects']);
  assert.equal(back.bottomTab, 'effects');
  assert.equal(back.rightPanels.includes('effects'), false);

  const split = normalizeLayout(
    { ...defaults('page'), regionTrees: { right: splitWithBlank('right') } },
    'page',
  );
  const leaf = movePanelToLeaf(split, 'page', 'right', 'blank-1', 'effects');
  assert.deepEqual(collectLeafModules(leaf.regionTrees!.right!), ['effects']);
  assert.deepEqual(leaf.bottomPanels, ['timeline']);
  assert.equal(leaf.rightPanels.includes('effects'), false);
  assert.equal(leaf.bottomTab, 'timeline');

  const again = movePanelToSide(leaf, 'page', 'effects', 'right');
  assert.deepEqual(collectLeafModules(again.regionTrees!.right!), []);
  assert.deepEqual(again.rightPanels, ['page', 'layer', 'transition', 'effects']);
  assert.equal(again.rightTab, 'effects');
  assert.deepEqual(again.bottomPanels, ['timeline']);
});

test('a detached timeline keeps the center-bottom host while another module remains', () => {
  const withEffects = defaults('page');
  assert.equal(bottomKeepsHost(withEffects), true);
  const timelineOnly = normalizeLayout({ ...withEffects, bottomPanels: ['timeline'] }, 'page');
  assert.equal(bottomKeepsHost(timelineOnly), false);
  const splitBottom = normalizeLayout(
    {
      ...withEffects,
      bottomPanels: ['timeline'],
      regionTrees: { bottom: splitWithBlank('bottom') },
    },
    'page',
  );
  assert.equal(bottomKeepsHost(splitBottom), true);
});

test('旧音频标签从侧栏和活动页签迁移', () => {
  const layout = normalizeLayout({ rightPanels: ['audio', 'page'], rightTab: 'audio' }, 'page');
  assert.deepEqual(layout.rightPanels, ['page']);
  assert.equal(layout.rightTab, 'page');
});
