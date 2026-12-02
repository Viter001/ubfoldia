import test from 'node:test';
import assert from 'node:assert/strict';
import { StudioHistory } from '../src/ui/useStudioHistory';
import { createStudioDocument, type StudioDraft } from '../src/core/studio-model';
function draft(name: string): StudioDraft {
  return { doc: createStudioDocument({ id: 'draft', name, width: 300, height: 200 }), pixels: {} };
}
test('处理稿撤销限 50 步，重做分支独立，保存游标跟随撤销恢复', () => {
  const h = new StudioHistory();
  const base = draft('0');
  h.open(base, true);
  for (let i = 1; i <= 60; i++) h.edit(draft(String(i)));
  for (let i = 0; i < 60; i++) h.undo();
  assert.equal(h.draft?.doc.name, '10');
  assert.equal(h.canUndo, false);
  h.redo();
  const saved = h.draft!;
  h.markSaved(saved);
  assert.equal(h.dirty, false);
  h.undo();
  assert.equal(h.dirty, true);
  h.redo();
  assert.equal(h.dirty, false);
  h.undo();
  h.edit(draft('新分支'));
  assert.equal(h.canRedo, false);
  h.open(null, true);
  assert.equal(h.dirty, false);
  assert.equal(h.canUndo, false);
});
test('发布后仍可撤销图层且保留成品链接，其他稿的延迟保存不会覆盖当前稿', () => {
  const h = new StudioHistory();
  const first = draft('旧'),
    second = draft('新');
  h.open(first, true);
  h.edit(second);
  h.published({ ...second, doc: { ...second.doc, linkedAssetId: 'output' } });
  assert.equal(h.dirty, false);
  h.undo();
  assert.equal(h.draft?.doc.name, '旧');
  assert.equal(h.draft?.doc.linkedAssetId, 'output');
  assert.equal(h.dirty, true);
  h.open({ ...first, doc: { ...first.doc, id: 'other' } }, false);
  h.markSaved(first);
  assert.equal(h.dirty, true);
});
