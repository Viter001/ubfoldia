import test from 'node:test';
import assert from 'node:assert/strict';
import { restorePageRegion, restoreAllPageRegions } from '../src/ui/pageFrame.ts';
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
  normalizeLayout,
  patchLayout,
  placePanel,
  placePanelInStore,
  readLayouts,
  rememberModeInStore,
  resetLayoutInStore,
  savePresetAsToStore,
  savePresetToStore,
  writeLayouts,
  type WorkspaceMode,
} from '../src/ui/workspaceLayout.ts';

const readFrom = (value: string | null) => readLayouts({ getItem: () => value });

test('restoring an empty right region rehomes a panel once and preserves the other tabs', () => {
  const base = defaults('page');
  const leftPanels = [...base.leftPanels, ...base.rightPanels];
  const empty = normalizeLayout({ ...base, leftPanels, rightPanels: [], leftTab: 'assets' }, 'page');
  for (const patch of [restorePageRegion(empty, 'page', 'right'), restoreAllPageRegions(empty, 'page')]) {
    const restored = normalizeLayout({ ...empty, ...patch }, 'page');
    assert.deepEqual(restored.rightPanels, ['page']);
    assert.deepEqual(restored.leftPanels, leftPanels.filter((id) => id !== 'page'));
    assert.equal(restored.leftTab, 'assets');
    assert.equal(restored.rightTab, 'page');
  }
});

test('panel registry and per-mode defaults define the page and flow layout', () => {
  assert.deepEqual(
    PANEL_REGISTRY.map((panel) => panel.id),
    ['layers', 'assets', 'page', 'layer', 'transition', 'animation', 'audio', 'agent'],
  );
  const pagePanel = PANEL_REGISTRY.find((panel) => panel.id === 'page');
  assert.ok(pagePanel);
  assert.equal(pagePanel.title, '页面属性');
  assert.deepEqual(pagePanel.modes, ['page', 'flow']);
  assert.equal(pagePanel.defaultSide, 'right');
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
    rightPanels: ['page', 'layer', 'transition', 'animation', 'audio'],
    leftTab: 'layers',
    rightTab: 'page',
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
});

test('normalizeLayout clamps dimensions and validates modes, panels and tabs', () => {
  const page = normalizeLayout(
    {
      leftWidth: -5,
      rightWidth: Infinity,
      leftCollapsed: 'true',
      rightCollapsed: true,
      leftPanels: ['assets', 'assets', 'bogus', 'page'],
      rightPanels: ['page', 'audio'],
      leftTab: 'nope',
      rightTab: 'audio',
    },
    'page',
  );
  assert.equal(page.leftWidth, 180);
  assert.equal(page.rightWidth, 320);
  assert.equal(page.leftCollapsed, false);
  assert.equal(page.rightCollapsed, true);
  assert.deepEqual(page.leftPanels, ['assets', 'page']);
  assert.deepEqual(page.rightPanels, ['audio']);
  assert.equal(page.leftTab, 'assets');
  assert.equal(page.rightTab, 'audio');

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
    patch: { leftWidth: 345, rightTab: 'audio' },
  });
  assert.equal(page.leftWidth, 345);
  assert.equal(page.rightTab, 'audio');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: ['audio'] } });
  assert.deepEqual(page.rightPanels, ['audio']);
  assert.equal(page.rightTab, 'audio');

  page = layoutReducer(page, { type: 'patch', patch: { rightPanels: [] } });
  assert.equal(page.rightTab, '');

  const moved = layoutReducer(defaults('page'), {
    type: 'place',
    mode: 'page',
    id: 'audio',
    side: 'left',
  });
  assert.equal(moved.leftTab, 'audio');
  assert.deepEqual(layoutReducer(page, { type: 'reset', mode: 'page' }), defaults('page'));
});

test('v2 storage round-trips drafts and presets and writes only the new key', () => {
  let store = patchLayout(factoryLayouts(), 'page', { leftWidth: 345, rightTab: 'audio' });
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
  assert.equal(loaded.page.rightTab, 'audio');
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
      rightTab: 'audio',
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
  assert.equal(store.page.rightTab, 'audio');
  assert.deepEqual(store.page.leftPanels, defaults('page').leftPanels);
  assert.deepEqual(store.page.rightPanels, defaults('page').rightPanels);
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
      rightPanels: ['page', 'layer', 'audio'],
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
        layout: { leftPanels: ['audio', 'audio'] },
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
  assert.deepEqual(store.page.rightPanels, ['audio']);
  assert.equal(store.page.leftTab, 'page');
  assert.equal(store.page.rightTab, 'audio');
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
    'audio',
  ]);
  assert.equal(store.activePreset.page, 'edit');
  assert.equal(store.activePreset.flow, 'flow');
  assert.equal(store.lastMode, 'flow');
});

test('placePanel moves, shows, hides and keeps active tabs valid', () => {
  let layout = placePanel(defaults('page'), 'page', 'audio', 'left');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'audio']);
  assert.deepEqual(layout.rightPanels, ['page', 'layer', 'transition', 'animation']);
  assert.equal(layout.leftTab, 'audio');
  assert.equal(layout.leftCollapsed, false);

  layout = placePanel(layout, 'page', 'audio', 'hidden');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets']);
  assert.equal(layout.leftTab, 'layers');
  assert.deepEqual(layout.rightPanels, ['page', 'layer', 'transition', 'animation']);

  layout = activatePanel(layout, 'page', 'page');
  assert.equal(layout.rightTab, 'page');

  layout = placePanel(layout, 'page', 'page', 'left');
  assert.deepEqual(layout.leftPanels, ['layers', 'assets', 'page']);
  assert.deepEqual(layout.rightPanels, ['layer', 'transition', 'animation']);
  assert.equal(layout.leftTab, 'page');
  assert.equal(layout.rightTab, 'layer');

  layout = placePanel(layout, 'page', 'page', 'hidden');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'assets', 'hidden');
  assert.equal(layout.leftTab, 'layers');

  layout = placePanel(layout, 'page', 'layers', 'hidden');
  assert.equal(layout.leftTab, '');

  const collapsed = { ...defaults('page'), leftCollapsed: true };
  assert.equal(placePanel(collapsed, 'page', 'audio', 'left').leftCollapsed, false);

  const hidden = placePanel(defaults('page'), 'page', 'audio', 'hidden');
  assert.deepEqual(activatePanel(hidden, 'page', 'audio'), hidden);
  const rightCollapsed = { ...defaults('page'), rightCollapsed: true };
  const activated = activatePanel(rightCollapsed, 'page', 'layer');
  assert.equal(activated.rightTab, 'layer');
  assert.equal(activated.rightCollapsed, true);

  let flow = placePanel(defaults('flow'), 'flow', 'agent', 'left');
  assert.deepEqual(flow.leftPanels, ['agent']);
  assert.deepEqual(flow.rightPanels, ['page']);
  assert.equal(flow.leftTab, 'agent');
  assert.deepEqual(placePanel(defaults('flow'), 'flow', 'audio', 'left'), defaults('flow'));
});

test('store panel operations update one mode and preserve explicit empty groups', () => {
  let store = factoryLayouts();
  store = placePanelInStore(store, 'page', 'audio', 'left');
  assert.deepEqual(store.page.leftPanels, ['layers', 'assets', 'audio']);
  assert.equal(store.page.leftTab, 'audio');
  store = activatePanelInStore(store, 'page', 'layers');
  assert.equal(store.page.leftTab, 'layers');

  store = patchLayout(store, 'flow', { leftPanels: [] });
  assert.deepEqual(store.flow.leftPanels, []);
  assert.equal(store.flow.leftTab, '');
  store = patchLayout(store, 'page', { leftPanels: ['assets'], leftTab: 'layers' });
  assert.deepEqual(store.page.leftPanels, ['assets']);
  assert.equal(store.page.leftTab, 'assets');
  assert.deepEqual(store.flow.rightPanels, ['page', 'agent']);
  assert.deepEqual(store.page.rightPanels, ['page', 'layer', 'transition', 'animation']);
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
  assert.deepEqual(review.layout.leftPanels, defaults('page').leftPanels);

  store = patchLayout(store, 'page', { leftWidth: 400, rightTab: 'audio' });
  assert.equal(isLayoutModified(store, 'page'), true);
  store = savePresetToStore(store, 'page');
  assert.equal(isLayoutModified(store, 'page'), false);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.leftWidth, 400);
  assert.equal(store.presets.find((preset) => preset.id === 'edit')?.layout.rightTab, 'audio');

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
