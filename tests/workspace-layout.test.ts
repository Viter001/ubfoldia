import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  normalizeLayout,
  readLayouts,
  layoutReducer,
  writeLayouts,
} from '../src/ui/workspaceLayout.ts';

test('invalid and future storage falls back without affecting a project', () => {
  for (const value of ['{', 'null', '{"version":2}', '{"version":1,"page":null}']) {
    assert.deepEqual(readLayouts({ getItem: () => value }).page, defaults('page'));
  }
  assert.deepEqual(
    readLayouts({
      getItem: () => {
        throw Error('denied');
      },
    }).flow,
    defaults('flow'),
  );
});
test('untrusted layout values are clamped and tabs validated', () => {
  const layout = normalizeLayout(
    { leftWidth: -5, rightWidth: Infinity, leftCollapsed: 'true', rightTab: 'agent' },
    'page',
  );
  assert.equal(layout.leftWidth, 180);
  assert.equal(layout.rightWidth, 320);
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.rightTab, 'page');
});
test('serialization preserves independent layouts and reset only replaces its target', () => {
  const stored = { version: 1 as const, page: defaults('page'), flow: defaults('flow') };
  stored.page = layoutReducer(stored.page, {
    type: 'patch',
    patch: { leftWidth: 345, rightTab: 'audio' },
  });
  let raw = '';
  writeLayouts(
    {
      setItem: (_key, value) => {
        raw = value;
      },
    },
    stored,
  );
  const loaded = readLayouts({ getItem: () => raw });
  assert.equal(loaded.page.leftWidth, 345);
  assert.equal(loaded.page.rightTab, 'audio');
  assert.deepEqual(loaded.flow, defaults('flow'));
  loaded.page = layoutReducer(loaded.page, { type: 'reset', mode: 'page' });
  assert.deepEqual(loaded.page, defaults('page'));
  assert.doesNotThrow(() =>
    writeLayouts(
      {
        setItem: () => {
          throw Error('quota');
        },
      },
      loaded,
    ),
  );
});
