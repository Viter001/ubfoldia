import test from 'node:test';
import assert from 'node:assert/strict';
import {
  factoryLayouts,
  readLayouts,
  STORAGE_KEY,
  LEGACY_STORAGE_KEY,
} from '../src/ui/workspaceLayout.ts';

test('new and migrated P1 layouts retain the original flow-first opening behavior', () => {
  assert.equal(factoryLayouts().lastMode, 'flow');
  const migrated = readLayouts({
    getItem: (key) =>
      key === LEGACY_STORAGE_KEY
        ? JSON.stringify({ version: 1, page: { leftWidth: 280 }, flow: { rightTab: 'agent' } })
        : null,
  });
  assert.equal(migrated.lastMode, 'flow');
  assert.equal(migrated.page.leftWidth, 280);
  assert.equal(migrated.flow.rightTab, 'agent');
});

test('invalid stored custom names cannot duplicate missing builtin entries', () => {
  const raw = {
    ...factoryLayouts(),
    presets: [{ id: 'custom-corrupt', name: '编辑', mode: 'page', builtin: false, layout: {} }],
  };
  const restored = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? JSON.stringify(raw) : null),
  });
  assert.equal(restored.presets.filter((preset) => preset.name === '编辑').length, 1);
});

test('a stored v2 layout without bottomPanels migrates into the center-bottom tab group', () => {
  const raw = {
    version: 2,
    page: {
      leftWidth: 300,
      rightWidth: 360,
      leftCollapsed: false,
      rightCollapsed: true,
      leftPanels: ['layers', 'assets'],
      rightPanels: ['page', 'layer', 'transition', 'animation', 'audio'],
      rightTab: 'animation',
      middleSplit: 62,
    },
    flow: { leftPanels: [], rightPanels: ['page', 'agent'], leftTab: '', rightTab: 'page' },
    presets: [],
    activePreset: { page: 'edit', flow: 'flow' },
    lastMode: 'page',
  };
  const store = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? JSON.stringify(raw) : null),
  });
  // The legacy animation tab becomes effects below, and layer/transition merge into their
  // canonical panels; the one-time migration also docks tools and mixer.
  assert.deepEqual(store.page.bottomPanels, ['timeline', 'effects', 'mixer']);
  assert.equal(store.page.bottomTab, 'timeline');
  assert.deepEqual(store.page.rightPanels, ['page']);
  assert.equal(store.page.rightTab, 'page');
  assert.equal(store.page.rightWidth, 360);
  assert.equal(store.page.rightCollapsed, true);
  assert.equal(store.page.middleSplit, 62);
  assert.equal(store.version, 3);
  assert.equal(JSON.stringify(store.page.regionTrees).includes('leaf-bottom-tools'), true);
  assert.equal(store.flow.bottomPanels, undefined);
  assert.equal(store.flow.regionTrees, undefined);
});
