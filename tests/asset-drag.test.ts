import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSET_MIME,
  clearActiveDragAsset,
  previewDragAssetId,
  setActiveDragAsset,
} from '../src/ui/asset-drag.ts';
test('native protected dragover reads the source-window asset until the drag ends', () => {
  const protectedStore = { getData: () => '' };
  try {
    setActiveDragAsset('portrait');
    assert.equal(previewDragAssetId(protectedStore), 'portrait');
  } finally {
    clearActiveDragAsset();
  }
  assert.equal(previewDragAssetId(protectedStore), '');
  const readable = {
    getData: (type: string) => (type === ASSET_MIME ? 'landscape' : ''),
  };
  assert.equal(previewDragAssetId(readable), 'landscape');
});
