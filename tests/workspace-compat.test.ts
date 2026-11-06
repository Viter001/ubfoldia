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
