import test from 'node:test';
import assert from 'node:assert/strict';
import { readModuleDropTarget } from '../src/ui/moduleDrag.ts';

function element(dataset: Record<string, string> | null): Element {
  return {
    closest: (selector: string) =>
      dataset && selector === '[data-module-drop]' ? { dataset } : null,
  } as unknown as Element;
}

test('module drop targets read leaf and group contracts', () => {
  assert.deepEqual(
    readModuleDropTarget(element({ moduleDrop: 'leaf', dropRegion: 'left', dropLeaf: 'blank-1' })),
    { kind: 'leaf', region: 'left', leafId: 'blank-1' },
  );
  assert.deepEqual(readModuleDropTarget(element({ moduleDrop: 'group', moduleSide: 'right' })), {
    kind: 'group',
    side: 'right',
  });
  assert.deepEqual(readModuleDropTarget(element({ moduleDrop: 'group', moduleSide: 'bottom' })), {
    kind: 'group',
    side: 'bottom',
  });
  assert.equal(readModuleDropTarget(element(null)), null);
  assert.equal(readModuleDropTarget(element({ moduleDrop: 'leaf', dropRegion: 'left' })), null);
  assert.equal(
    readModuleDropTarget(element({ moduleDrop: 'leaf', dropRegion: 'nope', dropLeaf: 'x' })),
    null,
  );
  assert.equal(readModuleDropTarget(element({ moduleDrop: 'group', moduleSide: 'middle' })), null);
  assert.equal(readModuleDropTarget(element({ moduleDrop: 'other' })), null);
});
