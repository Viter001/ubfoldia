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
  PAGE_TOOLS_LEAF_ID,
  PANEL_REGISTRY,
  STORAGE_KEY,
  V2_STORAGE_KEY,
  activatePanel,
  activatePanelInStore,
  applyPresetToStore,
  defaults,
  factoryLayouts,
  isLayoutModified,
  layoutHostsModule,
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
  revealPageModule,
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
    ['layers', 'assets', 'tools', 'timeline', 'effects', 'mixer', 'page', 'agent'],
  );
  const pagePanel = PANEL_REGISTRY.find((panel) => panel.id === 'page');
  assert.ok(pagePanel);
  assert.equal(pagePanel.title, '页面与转场');
  assert.deepEqual(pagePanel.modes, ['page', 'flow']);
  assert.equal(pagePanel.defaultSide, 'right');
  const tools = PANEL_REGISTRY.find((panel) => panel.id === 'tools');
  assert.ok(tools);
  assert.equal(tools.title, '工具');
  assert.deepEqual(tools.modes, ['page']);
  assert.equal(tools.defaultSide, 'bottom');
  assert.equal(tools.pinnedRegion, undefined);
  const mixer = PANEL_REGISTRY.find((panel) => panel.id === 'mixer');
  assert.ok(mixer);
  assert.equal(mixer.title, '音轨混合器');
  assert.deepEqual(mixer.modes, ['page']);
  assert.equal(mixer.defaultSide, 'bottom');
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

  const { regionTrees, ...pageShell } = defaults('page');
  assert.deepEqual(pageShell, {
    leftWidth: 240,
    rightWidth: 320,
    leftCollapsed: false,
    rightCollapsed: false,
    leftPanels: ['layers', 'assets'],
    rightPanels: ['page'],
    leftTab: 'layers',
    rightTab: 'page',
    bottomPanels: ['timeline', 'effects', 'mixer'],
    bottomTab: 'timeline',
  });
  // The reusable default center-bottom tree: 44px compact tools strip + content host.
  const bottom = regionTrees?.bottom;
  assert.ok(bottom && bottom.type === 'split');
  assert.equal(bottom.axis, 'x');
  assert.equal(bottom.children[0].fixedPx, 44);
  const toolsLeaf = findPanel(bottom, PAGE_TOOLS_LEAF_ID);
  assert.ok(toolsLeaf);
  assert.deepEqual(leafModules(toolsLeaf), ['tools']);
  assert.equal(toolsLeaf.chrome, 'compact');
  assert.equal(toolsLeaf.title, '工具');
  const contentLeaf = findPanel(bottom, 'content-bottom');
  assert.ok(contentLeaf);
  assert.deepEqual(leafModules(contentLeaf), []);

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
  assert.equal('regionTrees' in defaults('flow'), false);
  assert.equal(layoutHostsModule(defaults('flow'), 'tools'), false);
});

test('normalizeLayout clamps dimensions and validates modes, panels and tabs', () => {
  const page = normalizeLayout(
    {
      leftWidth: -5,
      rightWidth: Infinity,
      leftCollapsed: 'true',
      rightCollapsed: true,
      leftPanels: ['assets', 'assets', 'bogus', 'page'],
      rightPanels: ['mixer', 'effects'],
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
  assert.deepEqual(page.rightPanels, ['mixer']);
  assert.deepEqual(page.bottomPanels, ['timeline', 'effects']);
  assert.equal(page.leftTab, 'assets');
  // A stale transition tab falls back to the first tab the right group actually keeps.
  assert.equal(page.rightTab, 'mixer');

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

test('layoutReducer keeps the original patch and reset behavior while normalizing groups', () => {
  let page = layoutReducer(defaults('page'), {
    type: 'patch',
    patch: { leftWidth: 345, rightTab: 'page' },
  });
  assert.equal(page.leftWidth, 345);
  assert.equal(page.rightTab, 'page');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: ['page'] } });
  assert.deepEqual(page.rightPanels, ['page']);
  assert.equal(page.rightTab, 'page');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: [] } });
  assert.equal(page.rightTab, '');

  const moved = layoutReducer(defaults('page'), {
    type: 'place',
    mode: 'page',
    id: 'page',
    side: 'left',
  });
  assert.equal(moved.leftTab, 'page');
  assert.deepEqual(layoutReducer(page, { type: 'reset', mode: 'page' }), defaults('page'));
});

test('v3 storage round-trips drafts and presets and writes only the new key', () => {
  let store = patchLayout(factoryLayouts(), 'page', { leftWidth: 345, rightTab: 'page' });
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
  assert.equal(STORAGE_KEY, 'ubfoldia.workspace-layout.v3');
  assert.equal(V2_STORAGE_KEY, 'ubfoldia.workspace-layout.v2');
  assert.equal(LEGACY_STORAGE_KEY, 'ubfoldia.workspace-layout.v1');
  assert.equal(JSON.parse(writes[0][1]).version, 3);

  const loaded = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? writes[0][1] : null),
  });
  assert.equal(loaded.version, 3);
  assert.equal(loaded.page.leftWidth, 345);
  assert.equal(loaded.page.rightTab, 'page');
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
  assert.equal(store.version, 3);
  assert.equal(store.page.leftWidth, 300);
  assert.equal(store.page.rightWidth, 380);
  assert.equal(store.page.leftCollapsed, true);
  assert.equal(store.page.rightCollapsed, true);
  assert.equal(store.page.leftTab, 'assets');
  assert.equal(store.page.rightTab, 'page');
  assert.deepEqual(store.page.leftPanels, defaults('page').leftPanels);
  assert.deepEqual(store.page.rightPanels, ['page']);
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.equal(store.page.bottomTab, 'timeline');
  // A v1 page layout never carried the new modules, so it receives the default strip.
  assert.ok(findPanel(store.page.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));
  assert.equal(layoutHostsModule(store.page, 'tools'), true);
  assert.equal(layoutHostsModule(store.page, 'mixer'), true);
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
  assert.deepEqual(store.page.leftPanels, ['page', 'layers']);
  assert.deepEqual(store.page.rightPanels, []);
  assert.equal(store.page.leftTab, 'page');
  assert.equal(store.page.rightTab, '');
  assert.equal(store.page.leftWidth, 300);
  // The v2 page draft receives the default tools strip exactly once.
  assert.deepEqual(treeModules(store.page.regionTrees), new Set(['tools']));
  assert.ok((store.page.bottomPanels ?? []).includes('mixer'));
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
    'page',
  ]);
  assert.equal(store.activePreset.page, 'edit');
  assert.equal(store.activePreset.flow, 'flow');
  assert.equal(store.lastMode, 'flow');
});

test('placePanel moves, shows, hides and keeps active tabs valid', () => {
  let layout = placePanel(defaults('page'), 'page', 'page', 'left');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'page']);
  assert.deepEqual(layout.rightPanels, []);
  assert.equal(layout.leftTab, 'page');
  assert.equal(layout.leftCollapsed, false);

  layout = placePanel(layout, 'page', 'page', 'hidden');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets']);
  assert.equal(layout.leftTab, 'layers');
  assert.deepEqual(layout.rightPanels, []);

  layout = placePanel(layout, 'page', 'page', 'right');
  assert.deepEqual(layout.rightPanels, ['page']);
  assert.equal(layout.rightTab, 'page');

  layout = activatePanel(layout, 'page', 'layers');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'assets', 'hidden');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'layers', 'hidden');
  assert.equal(layout.leftTab, '');

  const collapsed = { ...defaults('page'), leftCollapsed: true };
  assert.equal(placePanel(collapsed, 'page', 'page', 'left').leftCollapsed, false);

  const hidden = placePanel(defaults('page'), 'page', 'page', 'hidden');
  assert.deepEqual(activatePanel(hidden, 'page', 'page'), hidden);
  const rightCollapsed = { ...defaults('page'), rightCollapsed: true };
  const activated = activatePanel(rightCollapsed, 'page', 'page');
  assert.equal(activated.rightTab, 'page');
  assert.equal(activated.rightCollapsed, true);

  let flow = placePanel(defaults('flow'), 'flow', 'agent', 'left');
  assert.deepEqual(flow.leftPanels, ['agent']);
  assert.deepEqual(flow.rightPanels, ['page']);
  assert.equal(flow.leftTab, 'agent');
  assert.deepEqual(placePanel(defaults('flow'), 'flow', 'effects', 'left'), defaults('flow'));
});

test('store panel operations update one mode and preserve explicit empty groups', () => {
  let store = factoryLayouts();
  store = placePanelInStore(store, 'page', 'page', 'left');
  assert.deepEqual(store.page.leftPanels, ['layers', 'assets', 'page']);
  assert.equal(store.page.leftTab, 'page');
  store = activatePanelInStore(store, 'page', 'layers');
  assert.equal(store.page.leftTab, 'layers');

  store = patchLayout(store, 'flow', { leftPanels: [] });
  assert.deepEqual(store.flow.leftPanels, []);
  assert.equal(store.flow.leftTab, '');
  store = patchLayout(store, 'page', { leftPanels: ['assets'], leftTab: 'layers' });
  assert.deepEqual(store.page.leftPanels, ['assets']);
  assert.equal(store.page.leftTab, 'assets');
  assert.deepEqual(store.flow.rightPanels, ['page', 'agent']);
  assert.deepEqual(store.page.rightPanels, []);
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
  assert.deepEqual(review.layout.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.deepEqual(review.layout.leftPanels, defaults('page').leftPanels);
  // Review keeps the default split tree; it only collapses the regions.
  assert.ok(findPanel(review.layout.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));

  store = patchLayout(store, 'page', { leftWidth: 400, rightTab: 'page' });
  assert.equal(isLayoutModified(store, 'page'), true);
  store = savePresetToStore(store, 'page');
  assert.equal(isLayoutModified(store, 'page'), false);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.leftWidth, 400);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.rightTab, 'page');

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
      rightPanels: ['page', 'layers'],
      rightTab: 'effects',
    },
    'page',
  );
  assert.ok(layout.regionTrees?.right);
  assert.deepEqual(collectLeafModules(layout.regionTrees!.right), ['effects']);
  assert.deepEqual(layout.rightPanels, ['page']);
  assert.equal(layout.rightTab, 'page');
  assert.deepEqual([...treeModules(layout.regionTrees)], ['effects']);
  // The leaf wins the module; the center-bottom group keeps the timeline and the mixer.
  assert.deepEqual(layout.bottomPanels, ['timeline', 'mixer']);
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

  const leftTree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'page', '页面与转场');
  const rightTree = setLeafPanel(
    splitWithBlank('right', 'blank-right'),
    'blank-right',
    'page',
    '页面与转场',
  );
  const duplicated = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { left: leftTree, right: rightTree },
      leftPanels: [],
      leftTab: '',
      rightPanels: ['page'],
      rightTab: 'page',
    },
    'page',
  );
  assert.deepEqual(collectLeafModules(duplicated.regionTrees!.left!), ['page']);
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

test('resetting the H frame restores the default split tree and returns leaf modules home', () => {
  const tree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'effects', '效果控件');
  const layout = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { left: tree },
      rightPanels: ['page'],
    },
    'page',
  );
  // The left leaf takes effects away from its default center-bottom tab group.
  assert.deepEqual(layout.bottomPanels, ['timeline', 'mixer']);
  const patch = resetPageFrame(layout, 'page');
  assert.deepEqual(Object.keys(patch.regionTrees ?? {}), ['bottom']);
  assert.ok(patch.bottomPanels?.includes('effects'));
  assert.equal(patch.rightPanels?.includes('effects'), false);
  assert.equal(patch.middleSplit, 46);
  assert.equal(patch.sideSplit, 50);
  const reset = normalizeLayout({ ...layout, ...patch }, 'page');
  assert.deepEqual(Object.keys(reset.regionTrees ?? {}), ['bottom']);
  assert.deepEqual([...treeModules(reset.regionTrees)].sort(), ['tools']);
  assert.deepEqual(reset.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.equal(reset.bottomTab, 'timeline');
  assert.equal(reset.rightPanels.includes('effects'), false);
  assert.equal(reset.rightTab, 'page');
  assert.ok(findPanel(reset.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));
});

test('an explicit frame reset restores the tools and mixer default docks', () => {
  let layout = movePanelToSide(defaults('page'), 'page', 'tools', 'left');
  layout = placePanel(layout, 'page', 'mixer', 'hidden');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'tools']);
  assert.equal(layout.regionTrees, undefined);
  assert.equal(layoutHostsModule(layout, 'mixer'), false);
  const reset = normalizeLayout({ ...layout, ...resetPageFrame(layout, 'page') }, 'page');
  assert.deepEqual(reset.leftPanels, ['layers', 'assets']);
  assert.deepEqual(reset.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.ok(findPanel(reset.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));
  assert.equal(layoutHostsModule(reset, 'tools'), true);
  assert.equal(layoutHostsModule(reset, 'mixer'), true);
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

  const blockedLeaf = movePanelToLeaf(layout, 'page', 'left', 'content-left', 'page');
  assert.deepEqual(blockedLeaf, layout);
  assert.deepEqual(
    movePanelToLeaf(defaults('page'), 'page', 'left', 'blank-1', 'page'),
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
  const two = movePanelToLeaf(one, 'page', 'left', 'blank-1', 'page');
  const leaf = findPanel(two.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(leaf), ['effects', 'page']);
  assert.equal(leafActive(leaf), 'page');
  assert.deepEqual(collectLeafModules(two.regionTrees!.left!), ['effects', 'page']);
  assert.equal(two.rightPanels.includes('effects'), false);
  assert.equal(two.rightPanels.includes('page'), false);

  // Dropping a hosted tab back onto its own group only shows that tab again.
  const switched = movePanelToLeaf(two, 'page', 'left', 'blank-1', 'effects');
  const switchedLeaf = findPanel(switched.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(switchedLeaf), ['effects', 'page']);
  assert.equal(leafActive(switchedLeaf), 'effects');
  assert.deepEqual(movePanelToLeaf(switched, 'page', 'left', 'blank-1', 'effects'), switched);

  // Dragging one tab out keeps the other tab hosted and active.
  const moved = movePanelToSide(switched, 'page', 'effects', 'right');
  const movedLeaf = findPanel(moved.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(movedLeaf), ['page']);
  assert.equal(leafActive(movedLeaf), 'page');
  assert.ok(moved.rightPanels.includes('effects'));

  const reloaded = normalizeLayout(two, 'page');
  const reloadedLeaf = findPanel(reloaded.regionTrees!.left!, 'blank-1')!;
  assert.deepEqual(leafModules(reloadedLeaf), ['effects', 'page']);
  assert.equal(leafActive(reloadedLeaf), 'page');
  assert.deepEqual([...treeModules(reloaded.regionTrees)].sort(), ['effects', 'page']);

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
  assert.deepEqual(leafModules(loadedLeaf), ['effects', 'page']);
  assert.equal(leafActive(loadedLeaf), 'page');
});

test('normalizeLayout keeps one owner per module across tab groups', () => {
  const group: LabNode = {
    type: 'panel',
    id: 'blank-1',
    title: '空白面板',
    tone: 0,
    panel: 'effects',
    tabs: ['page', 'effects', 'nope'],
    active: 'page',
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
  assert.deepEqual(leafModules(leaf), ['effects', 'page']);
  assert.deepEqual(leaf.tabs, ['page']);
  assert.equal(leafActive(leaf), 'page');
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
            panel: 'mixer',
            tabs: ['mixer'],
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
  assert.deepEqual(leafModules(deduped), ['mixer']);
  assert.equal('tabs' in deduped, false);
});

test('moving a leaf module back to a group clears the leaf and activates its tab', () => {
  const tree = setLeafPanel(splitWithBlank('right'), 'blank-1', 'page', '页面与转场');
  const start = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { right: tree },
      rightPanels: ['page'],
      rightTab: 'page',
    },
    'page',
  );
  const moved = movePanelToSide(start, 'page', 'page', 'left');
  assert.deepEqual(collectLeafModules(moved.regionTrees!.right!), []);
  assert.deepEqual(moved.leftPanels, ['layers', 'assets', 'page']);
  assert.equal(moved.leftTab, 'page');
  assert.deepEqual(moved.rightPanels, []);

  const activated = movePanelToSide({ ...moved, leftTab: 'layers' }, 'page', 'page', 'left');
  assert.equal(activated.leftTab, 'page');
  assert.deepEqual(activated.leftPanels, moved.leftPanels);

  const reordered = movePanelToSide(defaults('page'), 'page', 'effects', 'left');
  assert.deepEqual(reordered.leftPanels, ['layers', 'assets', 'effects']);
  assert.deepEqual(reordered.rightPanels, ['page']);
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
  assert.deepEqual(layout.rightPanels, ['page']);
  assert.equal(layout.rightTab, 'page');
  assert.equal(layout.leftTab, 'assets');
  assert.equal(layout.leftWidth, 260);
  assert.equal(layout.rightWidth, 400);
  assert.equal(layout.rightCollapsed, true);
  assert.equal(layout.middleSplit, 60);
  assert.equal(layout.bottomCollapsed, true);
  // Plain normalization never injects the new page modules; only a store migration does.
  assert.equal(layout.regionTrees, undefined);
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
      bottomPanels: ['effects', 'effects', 'page'],
      bottomTab: 'transition',
      rightPanels: ['page', 'transition', 'layers'],
    },
    'page',
  );
  // Effects is hosted by the leaf; the page tab survives once, after the pinned timeline.
  assert.deepEqual(layout.bottomPanels, ['timeline', 'page']);
  assert.equal(layout.bottomTab, 'page');
  assert.deepEqual(layout.rightPanels, []);
  assert.deepEqual(layout.leftPanels, ['layers', 'assets']);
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
  assert.deepEqual(activated.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.equal(activatePanel(base, 'page', 'timeline').bottomTab, 'timeline');
});

test('effects moves between the center-bottom group, split leaves and the right group', () => {
  const page = defaults('page');
  assert.deepEqual(page.bottomPanels, ['timeline', 'effects', 'mixer']);
  const right = movePanelToSide(page, 'page', 'effects', 'right');
  assert.deepEqual(right.rightPanels, ['page', 'effects']);
  assert.equal(right.rightTab, 'effects');
  assert.deepEqual(right.bottomPanels, ['timeline', 'mixer']);

  const back = movePanelToSide(right, 'page', 'effects', 'bottom');
  assert.deepEqual(back.bottomPanels, ['timeline', 'mixer', 'effects']);
  assert.equal(back.bottomTab, 'effects');
  assert.equal(back.rightPanels.includes('effects'), false);

  const split = normalizeLayout(
    { ...defaults('page'), regionTrees: { right: splitWithBlank('right') } },
    'page',
  );
  const leaf = movePanelToLeaf(split, 'page', 'right', 'blank-1', 'effects');
  assert.deepEqual(collectLeafModules(leaf.regionTrees!.right!), ['effects']);
  assert.deepEqual(leaf.bottomPanels, ['timeline', 'mixer']);
  assert.equal(leaf.rightPanels.includes('effects'), false);
  assert.equal(leaf.bottomTab, 'timeline');

  const again = movePanelToSide(leaf, 'page', 'effects', 'right');
  assert.deepEqual(collectLeafModules(again.regionTrees!.right!), []);
  assert.deepEqual(again.rightPanels, ['page', 'effects']);
  assert.equal(again.rightTab, 'effects');
  assert.deepEqual(again.bottomPanels, ['timeline', 'mixer']);
});

test('a detached timeline keeps the center-bottom host while another module remains', () => {
  const withEffects = defaults('page');
  assert.equal(bottomKeepsHost(withEffects), true);
  // A bare timeline keeps the host only while the default tools strip or a split lives there.
  const bare = normalizeLayout(
    { ...withEffects, regionTrees: undefined, bottomPanels: ['timeline'] },
    'page',
  );
  assert.equal(bare.regionTrees, undefined);
  assert.equal(bottomKeepsHost(bare), false);
  const splitBottom = normalizeLayout(
    {
      ...bare,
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

test('v3 storage wins over v2 and v1 and only the v3 key is written', () => {
  const writes: Array<[string, string]> = [];
  writeLayouts(
    {
      setItem: (key, value) => {
        writes.push([key, value]);
      },
    },
    factoryLayouts(),
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], STORAGE_KEY);
  const stored = JSON.parse(writes[0][1]);
  assert.equal(stored.version, 3);
  const v3 = JSON.stringify({ ...stored, page: { ...stored.page, leftWidth: 300 } });
  const v2 = JSON.stringify({
    version: 2,
    page: { leftWidth: 400 },
    flow: {},
    presets: [],
    activePreset: {},
    lastMode: 'page',
  });
  const v1 = JSON.stringify({ version: 1, page: { leftWidth: 500 }, flow: {} });
  const read = (keys: string[]) =>
    readLayouts({
      getItem: (key) =>
        key === STORAGE_KEY && keys.includes('v3')
          ? v3
          : key === V2_STORAGE_KEY && keys.includes('v2')
            ? v2
            : key === LEGACY_STORAGE_KEY && keys.includes('v1')
              ? v1
              : null,
    });
  assert.equal(read(['v3', 'v2', 'v1']).page.leftWidth, 300);
  assert.equal(read(['v2', 'v1']).page.leftWidth, 400);
  assert.equal(read(['v1']).page.leftWidth, 480);
  // A v2 payload left at the current key is migrated instead of resetting the user.
  const atCurrentKey = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? v2 : null),
  });
  assert.equal(atCurrentKey.page.leftWidth, 400);
  // A corrupt v3 payload falls back to the factory layouts without reading older keys.
  const corrupt = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? '{' : key === V2_STORAGE_KEY ? v2 : null),
  });
  assert.deepEqual(corrupt.page, defaults('page'));
});

test('a v2 store migrates once: aliases merge, tools and mixer arrive and the old bottom tree is wrapped', () => {
  const oldBottom = splitPanel(
    makePanel('content-bottom', '中下区', 2),
    'content-bottom',
    'right',
    { ...makePanel('old-blank', '空白面板', 0), panel: 'effects', title: '效果控件' },
    'split-old-bottom',
  );
  const raw = {
    version: 2,
    page: {
      leftWidth: 300,
      rightWidth: 360,
      leftCollapsed: false,
      rightCollapsed: false,
      leftPanels: ['layers', 'assets'],
      rightPanels: ['page', 'layer', 'transition', 'animation'],
      leftTab: 'assets',
      rightTab: 'animation',
      regionTrees: { bottom: oldBottom },
    },
    flow: { leftPanels: [], rightPanels: ['page', 'agent'], leftTab: '', rightTab: 'page' },
    presets: [],
    activePreset: { page: 'edit', flow: 'flow' },
    lastMode: 'page',
  };
  const store = readLayouts({
    getItem: (key) => (key === V2_STORAGE_KEY ? JSON.stringify(raw) : null),
  });
  assert.equal(store.version, 3);
  assert.deepEqual(store.page.rightPanels, ['page']);
  assert.equal(store.page.rightTab, 'page');
  assert.equal(store.page.leftTab, 'assets');
  assert.equal(store.page.leftWidth, 300);
  // Effects lived in the old bottom tree, so it stays there instead of the tab group.
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'mixer']);
  const bottom = store.page.regionTrees!.bottom;
  assert.ok(bottom?.type === 'split');
  const toolsLeaf = findPanel(bottom, PAGE_TOOLS_LEAF_ID)!;
  assert.deepEqual(leafModules(toolsLeaf), ['tools']);
  assert.equal(toolsLeaf.chrome, 'compact');
  assert.equal(bottom.children[0].fixedPx, 44);
  const serialized = JSON.stringify(bottom);
  assert.ok(serialized.includes('"id":"split-old-bottom"'), 'the old tree survives as one child');
  assert.ok(serialized.includes('"id":"old-blank"'));
  assert.ok(findPanel(bottom, 'content-bottom'));
  assert.deepEqual(store.flow, defaults('flow'));
});

test('a v2 layout that already carries tools and mixer never receives them twice', () => {
  const toolsLeaf = {
    ...makePanel('my-tools', '工具', 0),
    panel: 'tools',
    chrome: 'compact' as const,
  };
  const tree = splitPanel(
    makePanel('content-bottom', '中下区', 2),
    'content-bottom',
    'left',
    toolsLeaf,
    'split-mine',
  );
  const raw = {
    version: 2,
    page: {
      leftPanels: ['layers', 'assets'],
      rightPanels: ['page'],
      bottomPanels: ['timeline', 'effects', 'mixer'],
      regionTrees: { bottom: tree },
    },
    flow: {},
    presets: [],
    activePreset: {},
    lastMode: 'page',
  };
  const store = readLayouts({
    getItem: (key) => (key === V2_STORAGE_KEY ? JSON.stringify(raw) : null),
  });
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.deepEqual([...treeModules(store.page.regionTrees)], ['tools']);
  assert.equal(JSON.stringify(store.page.regionTrees).split('"tools"').length, 2);
  assert.equal(JSON.stringify(store.page.regionTrees).includes('leaf-bottom-tools'), false);
});

test('stored v2 page presets merge their aliases and receive the page modules once', () => {
  const raw = {
    version: 2,
    page: { leftPanels: ['layers'], rightPanels: ['page'], leftTab: 'layers', rightTab: 'page' },
    flow: {},
    presets: [
      {
        id: 'edit',
        name: 'Renamed',
        mode: 'page',
        builtin: true,
        layout: { rightPanels: ['layer', 'transition', 'animation'], rightTab: 'transition' },
      },
      {
        id: 'custom',
        name: '我的页面',
        mode: 'page',
        builtin: false,
        layout: { leftPanels: ['layer'], rightPanels: ['transition'] },
      },
      {
        id: 'flowx',
        name: '流程自定义',
        mode: 'flow',
        builtin: false,
        layout: { leftPanels: ['agent'] },
      },
    ],
    activePreset: { page: 'custom', flow: 'flow' },
    lastMode: 'page',
  };
  const store = readLayouts({
    getItem: (key) => (key === V2_STORAGE_KEY ? JSON.stringify(raw) : null),
  });
  const edit = store.presets.find((preset) => preset.id === 'edit')!;
  assert.equal(edit.name, '编辑');
  assert.deepEqual(edit.layout.rightPanels, ['page']);
  assert.equal(edit.layout.rightTab, 'page');
  assert.deepEqual(edit.layout.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.ok(findPanel(edit.layout.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));

  const custom = store.presets.find((preset) => preset.id === 'custom')!;
  assert.deepEqual(custom.layout.leftPanels, ['layers']);
  assert.deepEqual(custom.layout.rightPanels, ['page']);
  assert.deepEqual(custom.layout.bottomPanels, ['timeline', 'mixer']);
  assert.ok(findPanel(custom.layout.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));

  const flowx = store.presets.find((preset) => preset.id === 'flowx')!;
  assert.equal(flowx.layout.regionTrees, undefined);
  assert.equal(layoutHostsModule(flowx.layout, 'tools'), false);
  assert.equal(store.activePreset.page, 'custom');
});

test('closing tools and mixer removes them for good and a reload never injects them back', () => {
  let store = factoryLayouts();
  store = placePanelInStore(store, 'page', 'tools', 'hidden');
  store = placePanelInStore(store, 'page', 'mixer', 'hidden');
  assert.equal(layoutHostsModule(store.page, 'tools'), false);
  assert.equal(layoutHostsModule(store.page, 'mixer'), false);
  assert.equal(store.page.regionTrees, undefined);
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'effects']);
  const writes: string[] = [];
  writeLayouts(
    {
      setItem: (_key, value) => {
        writes.push(value);
      },
    },
    store,
  );
  const loaded = readLayouts({ getItem: (key) => (key === STORAGE_KEY ? writes[0] : null) });
  assert.equal(layoutHostsModule(loaded.page, 'tools'), false);
  assert.equal(layoutHostsModule(loaded.page, 'mixer'), false);
  assert.deepEqual(loaded.page.bottomPanels, ['timeline', 'effects']);
  assert.equal(loaded.page.regionTrees, undefined);
  const normalized = normalizeLayout(loaded.page, 'page');
  assert.equal(layoutHostsModule(normalized, 'tools'), false);
  assert.equal(layoutHostsModule(normalized, 'mixer'), false);
});

test('reopening tools and mixer from the panel menu restores their default docks', () => {
  let layout = placePanel(defaults('page'), 'page', 'tools', 'hidden');
  layout = placePanel(layout, 'page', 'mixer', 'hidden');
  assert.equal(layout.regionTrees, undefined);
  const reopened = revealPageModule(layout, 'tools');
  const bottom = reopened.regionTrees!.bottom!;
  assert.equal(bottom.type, 'split');
  const strip = findPanel(bottom, PAGE_TOOLS_LEAF_ID)!;
  assert.deepEqual(leafModules(strip), ['tools']);
  assert.equal(strip.chrome, 'compact');
  if (bottom.type === 'split') assert.equal(bottom.children[0].fixedPx, 44);
  const withMixer = revealPageModule(reopened, 'mixer');
  assert.deepEqual(withMixer.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.notEqual(withMixer.bottomCollapsed, true);

  // Reopening keeps every other module exactly where the user left it.
  const moved = movePanelToSide(withMixer, 'page', 'effects', 'right');
  const again = revealPageModule(placePanel(moved, 'page', 'tools', 'hidden'), 'tools');
  assert.deepEqual(again.rightPanels, ['page', 'effects']);
  assert.ok(findPanel(again.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID));
  // Revealing an already visible module changes nothing.
  assert.deepEqual(revealPageModule(withMixer, 'mixer'), withMixer);
});

test('the default page layout normalizes and round-trips through v3 storage unchanged', () => {
  const page = defaults('page');
  assert.deepEqual(normalizeLayout(page, 'page'), page);
  const writes: string[] = [];
  writeLayouts(
    {
      setItem: (_key, value) => {
        writes.push(value);
      },
    },
    factoryLayouts(),
  );
  const loaded = readLayouts({ getItem: (key) => (key === STORAGE_KEY ? writes[0] : null) });
  assert.deepEqual(loaded.page, page);
  assert.equal(isLayoutModified(loaded, 'page'), false);
  const toolLeaf = findPanel(loaded.page.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID)!;
  assert.equal(toolLeaf.chrome, 'compact');
  assert.deepEqual(leafModules(toolLeaf), ['tools']);
});

test('hiding a module that lives in a split leaf removes it from the tree', () => {
  const tree = setLeafPanel(splitWithBlank('left'), 'blank-1', 'effects', '效果控件');
  const start = normalizeLayout({ ...defaults('page'), regionTrees: { left: tree } }, 'page');
  assert.deepEqual([...treeModules(start.regionTrees)], ['effects']);
  const hidden = placePanel(start, 'page', 'effects', 'hidden');
  assert.deepEqual([...treeModules(hidden.regionTrees ?? {})], []);
  assert.ok(findPanel(hidden.regionTrees!.left!, 'blank-1'));
});

test('the default tools strip gives its space back unless another module shares the leaf', () => {
  const moved = movePanelToSide(defaults('page'), 'page', 'tools', 'left');
  assert.equal(moved.regionTrees, undefined);
  assert.deepEqual(moved.leftPanels, ['layers', 'assets', 'tools']);

  const shared = movePanelToLeaf(defaults('page'), 'page', 'bottom', PAGE_TOOLS_LEAF_ID, 'mixer');
  const sharedLeaf = findPanel(shared.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID)!;
  assert.deepEqual(leafModules(sharedLeaf), ['tools', 'mixer']);
  const stillThere = placePanel(shared, 'page', 'tools', 'hidden');
  const keptLeaf = findPanel(stillThere.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID)!;
  assert.deepEqual(leafModules(keptLeaf), ['mixer']);
  assert.equal(leafActive(keptLeaf), 'mixer');
  assert.equal(keptLeaf.chrome, undefined);
  assert.equal(
    stillThere.regionTrees!.bottom!.type === 'split'
      ? stillThere.regionTrees!.bottom!.children[0].fixedPx
      : undefined,
    undefined,
  );

  // A user-created blank leaf never disappears just because a tab group changed.
  const withBlank = normalizeLayout(
    {
      ...defaults('page'),
      regionTrees: { bottom: defaults('page').regionTrees!.bottom, left: splitWithBlank('left') },
    },
    'page',
  );
  const afterHide = placePanel(withBlank, 'page', 'assets', 'hidden');
  assert.ok(findPanel(afterHide.regionTrees!.left!, 'blank-1'));
});

test('legacy layer and transition ids move onto their canonical panels everywhere', () => {
  const tree = splitPanel(
    makePanel('content-right', '右区', 4),
    'content-right',
    'down',
    {
      ...makePanel('old-group', '旧组', 0),
      panel: 'transition',
      tabs: ['layer', 'transition'],
      active: 'layer',
    },
    'split-old',
  );
  const layout = normalizeLayout(
    {
      leftPanels: ['layer', 'assets'],
      rightPanels: ['page', 'transition'],
      leftTab: 'layer',
      rightTab: 'transition',
      regionTrees: { right: tree },
    },
    'page',
  );
  assert.deepEqual(layout.leftPanels, ['assets']);
  assert.equal(layout.leftTab, 'assets');
  // The split leaf owns page and layers, so both side groups keep nothing else.
  assert.deepEqual(layout.rightPanels, []);
  assert.equal(layout.rightTab, '');
  const leaf = findPanel(layout.regionTrees!.right!, 'old-group')!;
  assert.deepEqual(leafModules(leaf), ['page', 'layers']);
  assert.equal(leafActive(leaf), 'layers');
  assert.equal(
    PANEL_REGISTRY.some((panel) => panel.id === 'layer' || panel.id === 'transition'),
    false,
  );
  assert.equal(JSON.stringify(layout).includes('"transition"'), false);
});

test('invalid new split metadata degrades to a plain leaf instead of dropping the tree', () => {
  const tree = {
    type: 'split' as const,
    id: 'split-odd',
    axis: 'x' as const,
    children: [
      {
        id: 'child-odd',
        size: 40,
        fixedPx: '44' as unknown as number,
        node: {
          ...makePanel('odd-leaf', '工具', 0),
          panel: 'tools',
          chrome: 'wide' as unknown as 'compact',
        },
      },
      { id: 'child-odd-2', size: 60, node: makePanel('content-bottom', '中下区', 2) },
    ],
  };
  const layout = normalizeLayout({ ...defaults('page'), regionTrees: { bottom: tree } }, 'page');
  const bottom = layout.regionTrees!.bottom;
  assert.ok(bottom?.type === 'split');
  assert.equal('fixedPx' in bottom.children[0], false);
  const leaf = findPanel(bottom, 'odd-leaf')!;
  assert.equal('chrome' in leaf, false);
  assert.deepEqual(leafModules(leaf), ['tools']);
  // The legal values are kept untouched.
  const legal = normalizeLayout(defaults('page'), 'page');
  const defaultBottom = legal.regionTrees!.bottom;
  assert.ok(defaultBottom?.type === 'split');
  assert.equal(defaultBottom.children[0].fixedPx, 44);
  assert.equal(findPanel(defaultBottom, PAGE_TOOLS_LEAF_ID)?.chrome, 'compact');
});

test('flow and studio never gain page modules or split trees', () => {
  const tree = splitWithBlank('bottom');
  const flow = normalizeLayout(
    { leftPanels: ['agent'], rightPanels: [], regionTrees: { bottom: tree } },
    'flow',
  );
  assert.equal(flow.regionTrees, undefined);
  assert.deepEqual(flow.leftPanels, ['agent']);
  assert.equal(layoutHostsModule(flow, 'tools'), false);
  assert.equal(flow.bottomPanels, undefined);
  const studio = normalizeLayout(
    { leftPanels: ['tools'], rightPanels: ['mixer'], bottomPanels: ['timeline'] },
    'studio',
  );
  assert.deepEqual(studio.leftPanels, []);
  assert.deepEqual(studio.rightPanels, []);
  assert.equal(studio.bottomPanels, undefined);
  assert.equal(
    PANEL_REGISTRY.some((panel) => panel.modes.includes('studio')),
    false,
  );
});

test('activatePanel activates modules inside regionTrees leaves and revealPageModule switches to mixer tab', () => {
  const base = defaults('page');
  const closed = placePanel(base, 'page', 'mixer', 'hidden');
  assert.equal(layoutHostsModule(closed, 'mixer'), false);
  const revealed = revealPageModule(closed, 'mixer');
  assert.equal(revealed.bottomTab, 'mixer');
  assert.equal(Boolean(revealed.bottomCollapsed), false);

  const split = movePanelToLeaf(
    movePanelToLeaf(base, 'page', 'bottom', PAGE_TOOLS_LEAF_ID, 'effects'),
    'page',
    'bottom',
    PAGE_TOOLS_LEAF_ID,
    'assets',
  );
  const leafBefore = findPanel(split.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID)!;
  assert.equal(leafActive(leafBefore), 'assets');
  const activated = activatePanel({ ...split, bottomCollapsed: true }, 'page', 'effects');
  const leafAfter = findPanel(activated.regionTrees!.bottom!, PAGE_TOOLS_LEAF_ID)!;
  assert.equal(leafActive(leafAfter), 'effects');
  assert.equal(Boolean(activated.bottomCollapsed), false);
});
