import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, CommandService, type Command, type Envelope } from '../src/core/project.ts';

const fresh = () => new CommandService(createProject('测试工程', 1280, 720));
const addPage = (s: CommandService, name: string) => s.execute({ type: 'page.add', name }).id!;
const envelope = (
  s: CommandService,
  requestId: string,
  expectedRevision = s.project.revision,
): Envelope => ({ projectId: s.project.id, requestId, expectedRevision });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test('page edits share unchanged data while undo remains isolated from mutable callers', () => {
  const service = fresh();
  const pageId = addPage(service, 'A');
  addPage(service, 'B');
  const before = service.version;
  service.execute({ type: 'page.patch', pageId, patch: { name: 'new' } });
  assert.equal(service.version.pages[1], before.pages[1]);
  assert.equal(service.version.pages[0].layers, before.pages[0].layers);
  assert.equal(before.pages[0].name, 'A');
  const outside = service.project;
  outside.pages[0].name = 'external';
  service.execute({ type: 'page.patch', pageId, patch: { name: 'final' } });
  outside.pages[0].name = 'late';
  service.undo();
  assert.equal(service.version.pages[0].name, 'external');
  service.redo();
  assert.equal(service.version.pages[0].name, 'final');
});

test('runtime payloads cannot patch ids, types, layers, or unknown command fields', () => {
  const s = fresh();
  const pageId = addPage(s, 'A'),
    targetId = addPage(s, 'B');
  const layerId = s.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const before = s.snapshot(),
    revision = s.project.revision;
  for (const payload of [
    { type: 'page.patch', pageId: targetId, patch: { id: 'injected' } },
    { type: 'page.patch', pageId: targetId, patch: { layers: [] } },
    { type: 'layer.patch', pageId, layerId, patch: { id: 'injected' } },
    { type: 'layer.patch', pageId, layerId, patch: { type: 'image' } },
    { type: 'page.delete', pageId, cascade: true },
    { type: 'page.add', name: 'X', layers: [] },
    { type: 'page.reorder', pageId, index: 0 },
  ]) {
    assert.throws(() => s.execute(payload as unknown as Command), /INVALID_COMMAND|未知命令/);
  }
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.project.revision, revision);
});

test('track patches reject fields from the other track kind and preserve redo', () => {
  const service = fresh();
  const pageId = addPage(service, 'A');
  addPage(service, 'B');
  service.undo();
  const before = service.snapshot();
  const page = before.pages[0];
  for (const payload of [
    { group: 'object', trackId: page.objectTracks[0].id, patch: { locked: true, muted: false } },
    { group: 'audio', trackId: page.audioTracks[0].id, patch: { visible: false } },
  ]) {
    const command = { type: 'track.patch', pageId, ...payload } as Command;
    assert.throws(() => service.execute(command), /INVALID_COMMAND/);
    assert.deepEqual(service.project, before);
    assert.equal(service.canRedo, true);
  }
  service.redo();
  assert.equal(service.project.pages[1].name, 'B');
});

test('allowed page and layer patches still work without changing stable ids', () => {
  const s = fresh();
  const pageId = addPage(s, 'A');
  const layerId = s.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  s.execute({
    type: 'page.patch',
    pageId,
    patch: { name: '新名字', background: '#112233', position: { x: 12, y: 34 } },
  });
  s.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      visible: false,
      x: 1,
      y: 2,
      width: 320,
      height: 240,
      fontSize: 24,
      color: '#ffffff',
      align: 'center',
      effect: { type: 'fade', duration: 1.2 },
    },
  });
  const page = s.project.pages[0],
    layer = page.layers[0];
  assert.equal(page.id, pageId);
  assert.equal(page.name, '新名字');
  assert.equal(layer.id, layerId);
  assert.equal(layer.type, 'text');
  assert.equal(layer.visible, false);
  assert.deepEqual(layer.effect, { type: 'fade', duration: 1.2 });
});

test('retries are idempotent even when command object keys are reordered', () => {
  const s = fresh();
  const first = s.execute({ type: 'page.add', name: 'A' }, envelope(s, 'r1', 0));
  const second = s.execute({ name: 'A', type: 'page.add' }, envelope(s, 'r1', 0));
  assert.deepEqual(second, first);
  assert.equal(s.project.pages.length, 1);
  const other = s.execute({ type: 'page.add', name: 'B' }, envelope(s, 'r2', s.project.revision));
  const before = s.snapshot(),
    revision = s.project.revision;
  assert.deepEqual(s.execute({ name: 'A', type: 'page.add' }, envelope(s, 'r1', 0)), first);
  assert.equal(s.project.revision, revision);
  assert.deepEqual(s.snapshot(), before);
  assert.equal(other.revision, 2);
  assert.throws(() => s.execute({ type: 'page.add', name: 'C' }, envelope(s, 'r3', 1)), /REVISION/);
  assert.throws(
    () => s.execute({ type: 'page.add', name: 'DIFFERENT' }, envelope(s, 'r1', 0)),
    /REQUEST_REUSED/,
  );
  assert.deepEqual(s.snapshot(), before);
});

test('revisions increase monotonically while project, page, and layer ids remain stable', () => {
  const s = fresh();
  const projectId = s.project.id;
  assert.match(projectId, uuid);
  assert.equal(s.project.revision, 0);
  const pageId = addPage(s, 'A');
  assert.match(pageId, uuid);
  assert.equal(s.project.revision, 1);
  const layerId = s.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  assert.match(layerId, uuid);
  assert.equal(s.project.revision, 2);
  s.execute({ type: 'page.patch', pageId, patch: { name: '改过的名字' } });
  assert.equal(s.project.revision, 3);
  assert.equal(s.project.pages[0].id, pageId);
  assert.equal(s.project.pages[0].layers[0].id, layerId);
  s.undo();
  assert.equal(s.project.revision, 4);
  assert.equal(s.project.pages[0].name, 'A');
  assert.equal(s.project.pages[0].id, pageId);
  s.redo();
  assert.equal(s.project.revision, 5);
  assert.equal(s.project.pages[0].name, '改过的名字');
  assert.equal(s.project.id, projectId);
});

test('deleting a page cascades edges and undo/redo restores stable references', () => {
  const s = fresh();
  const a = addPage(s, 'A'),
    b = addPage(s, 'B'),
    c = addPage(s, 'C');
  s.execute({ type: 'start.set', pageId: a });
  const aToB = s.execute({ type: 'exit.add', pageId: a, label: '去 B', target: b }).id!;
  const bToA = s.execute({ type: 'exit.add', pageId: b, label: '回 A', target: a }).id!;
  const bToC = s.execute({ type: 'exit.add', pageId: b, label: '去 C', target: c }).id!;
  const before = s.snapshot(),
    deletedRevision = s.project.revision;
  s.execute({ type: 'page.delete', pageId: a });
  assert.deepEqual(
    s.project.pages.map((p) => p.id),
    [b, c],
  );
  assert.equal(s.project.startPageId, null);
  assert.equal(
    s.project.pages[0].exits.some((e) => e.target === a),
    false,
  );
  assert.deepEqual(
    s.project.pages[0].exits.map((e) => e.id),
    [bToC],
  );
  s.undo();
  assert.deepEqual(s.project.pages, before.pages);
  assert.equal(s.project.startPageId, a);
  assert.deepEqual(
    s.project.pages[0].exits.map((e) => e.id),
    [aToB],
  );
  assert.deepEqual(
    s.project.pages[1].exits.map((e) => e.id),
    [bToA, bToC],
  );
  assert.equal(s.project.revision, deletedRevision + 2);
  s.redo();
  assert.equal(s.project.startPageId, null);
  assert.deepEqual(
    s.project.pages.map((p) => p.id),
    [b, c],
  );
  assert.equal(s.project.revision, deletedRevision + 3);
});

test('failed commands preserve state, history, redo stack, and do not cache receipts', () => {
  const s = fresh();
  const a = addPage(s, 'A');
  addPage(s, 'B');
  s.undo();
  const before = s.snapshot(),
    revision = s.project.revision;
  const failed = envelope(s, 'retryable', revision);
  assert.throws(
    () => s.execute({ type: 'exit.add', pageId: a, label: '自身', target: a }, failed),
    /INVALID_TARGET/,
  );
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.project.revision, revision);
  assert.equal(s.canRedo, true);
  const bad = envelope(s, 'bad-shape', revision);
  assert.throws(
    () =>
      s.execute(
        { type: 'page.patch', pageId: a, patch: { layers: [] } } as unknown as Command,
        bad,
      ),
    /INVALID_COMMAND/,
  );
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.canRedo, true);
  assert.equal(s.canUndo, true);
  s.redo();
  assert.equal(s.project.pages.length, 2);
  assert.equal(s.canRedo, false);
  const now = s.project.revision;
  const result = s.execute({ type: 'page.add', name: 'C' }, envelope(s, 'bad-shape', now));
  assert.equal(result.revision, now + 1);
  assert.equal(s.project.pages.length, 3);
});

test('failed commands do not add an undo step', () => {
  const s = fresh();
  const a = addPage(s, 'A');
  const revision = s.project.revision;
  assert.throws(
    () => s.execute({ type: 'exit.add', pageId: a, label: '自身', target: a }),
    /INVALID_TARGET/,
  );
  assert.equal(s.project.revision, revision);
  assert.equal(s.canUndo, true);
  s.undo();
  assert.equal(s.project.pages.length, 0);
  assert.equal(s.project.revision, revision + 1);
});

test('envelopes require valid project ids and string request ids within the limit', () => {
  const s = fresh();
  const projectId = s.project.id;
  const add = { type: 'page.add', name: 'A' } as const;
  assert.throws(
    () => s.execute(add, { projectId: 'other', requestId: 'ok', expectedRevision: 0 }),
    /PROJECT_MISMATCH/,
  );
  for (const requestId of [123, '', 'x'.repeat(129)]) {
    assert.throws(
      () => s.execute(add, { projectId, requestId, expectedRevision: 0 } as unknown as Envelope),
      /INVALID_REQUEST_ID/,
    );
  }
  assert.equal(s.project.pages.length, 0);
  assert.equal(s.project.revision, 0);
});

test('batch page moves are one atomic command and one undo step', () => {
  const s = fresh();
  const a = addPage(s, 'A'),
    b = addPage(s, 'B'),
    c = addPage(s, 'C');
  const before = s.snapshot();
  const revision = s.project.revision;
  s.execute({
    type: 'pages.move',
    updates: [
      { pageId: a, position: { x: 80, y: 80 } },
      { pageId: b, position: { x: 440, y: 80 } },
      { pageId: c, position: { x: 800, y: 350 } },
    ],
  });
  assert.deepEqual(
    s.project.pages.map((page) => page.position),
    [
      { x: 80, y: 80 },
      { x: 440, y: 80 },
      { x: 800, y: 350 },
    ],
  );
  assert.equal(s.project.revision, revision + 1);
  s.undo();
  assert.deepEqual(s.snapshot().pages, before.pages);
  s.redo();
  assert.deepEqual(
    s.project.pages.map((page) => page.position),
    [
      { x: 80, y: 80 },
      { x: 440, y: 80 },
      { x: 800, y: 350 },
    ],
  );
});

test('batch page patches apply only supported appearance fields to every page', () => {
  const s = fresh();
  const a = addPage(s, 'A'),
    b = addPage(s, 'B');
  const before = s.snapshot();
  s.execute({
    type: 'pages.patch',
    pageIds: [a, b],
    patch: {
      background: '#123456',
      transition: { type: 'fade', duration: 1.4 },
    },
  });
  for (const page of s.project.pages) {
    assert.equal(page.background, '#123456');
    assert.deepEqual(page.transition, { type: 'fade', duration: 1.4 });
    assert.equal(page.exits.length, 0);
  }
  assert.throws(
    () =>
      s.execute({
        type: 'pages.patch',
        pageIds: [a],
        patch: { name: '批量改名' },
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () => s.execute({ type: 'pages.move', updates: [] } as unknown as Command),
    /INVALID_COMMAND/,
  );
  s.undo();
  assert.deepEqual(s.snapshot().pages, before.pages);
});

test('batch commands reject duplicate or missing pages without mutating state', () => {
  const s = fresh();
  const a = addPage(s, 'A'),
    b = addPage(s, 'B');
  const before = s.snapshot();
  assert.throws(
    () =>
      s.execute({
        type: 'pages.move',
        updates: [
          { pageId: a, position: { x: 0, y: 0 } },
          { pageId: a, position: { x: 1, y: 1 } },
        ],
      }),
    /DUPLICATE_PAGE/,
  );
  assert.throws(
    () =>
      s.execute({
        type: 'pages.patch',
        pageIds: [a, 'missing'],
        patch: { background: '#111111' },
      }),
    /页面不存在/,
  );
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.canUndo, true, 'failed batch commands do not add history');
  s.undo();
  assert.equal(s.project.pages.length, 1);
  s.redo();
  assert.deepEqual(
    s.project.pages.map((page) => page.id),
    [a, b],
  );
});

test('bounded receipts evict stale revisions first and never replay an undone command', () => {
  const s = new CommandService(createProject('回执上限', 1280, 720), { maxReceipts: 2 });
  const r0 = s.execute({ type: 'page.add', name: 'P0' }, envelope(s, 'req-0', 0));
  s.undo();
  assert.equal(s.project.pages.length, 0);
  // While still cached, retrying the undone command returns the original receipt without re-adding.
  assert.deepEqual(s.execute({ type: 'page.add', name: 'P0' }, envelope(s, 'req-0', 0)), r0);
  assert.equal(s.project.pages.length, 0);

  s.execute({ type: 'page.add', name: 'P1' }, envelope(s, 'req-1', s.project.revision));
  s.execute({ type: 'page.add', name: 'P2' }, envelope(s, 'req-2', s.project.revision));
  assert.equal(s.receiptCount, 2);

  // Even after req-0 is evicted under capacity pressure, revision monotonicity blocks replay.
  assert.throws(
    () => s.execute({ type: 'page.add', name: 'P0' }, envelope(s, 'req-0', 0)),
    /REVISION_CONFLICT/,
  );
  assert.equal(s.project.pages.length, 2);
});

test('pages.patch batch patch is idempotent, atomic, revisioned and singly undoable', () => {
  const s = fresh();
  const a = addPage(s, 'A'),
    b = addPage(s, 'B');
  const revision = s.project.revision;
  const cmd: Command = {
    type: 'pages.patch',
    pageIds: [a, b],
    patch: { background: '#abcdef', endBehavior: { mode: 'auto-next', delay: 1 } },
  };
  const request = envelope(s, 'patch-1');
  const first = s.execute(cmd, request);
  assert.equal(first.revision, revision + 1);
  s.execute({ type: 'page.patch', pageId: a, patch: { name: 'A2' } });
  const afterEdit = JSON.stringify(s.snapshot());
  assert.deepEqual(s.execute(cmd, request), first);
  assert.equal(JSON.stringify(s.snapshot()), afterEdit, 'replay returns the original receipt');
  // Repeating the same patch after an intervening command still reports no change.
  const repeatBase = s.project.revision;
  const repeat = s.execute(cmd, envelope(s, 'patch-2'));
  assert.equal(repeat.revision, repeatBase, 'identical batch patch is a no-op revision');
  assert.equal(
    JSON.stringify(s.snapshot()),
    afterEdit,
    'no-op batch patch leaves the project untouched',
  );

  s.undo();
  assert.equal(
    s.snapshot().pages.find((page) => page.id === a)?.name,
    'A',
    'one undo reverts the intervening page edit, so the no-op patch added no history entry',
  );
  s.undo();
  assert.equal(
    s.snapshot().pages.find((page) => page.id === a)?.background,
    '#faf8f2',
    'the second undo reverts the batch patch',
  );
  s.redo();
  assert.equal(
    s.snapshot().pages.find((page) => page.id === a)?.background,
    '#abcdef',
    'one redo restores the whole batch',
  );
  s.redo();
  assert.equal(
    s.snapshot().pages.find((page) => page.id === a)?.name,
    'A2',
    'redo restores the page edit after the no-op patch',
  );

  // A bad page id rejects the whole batch before any page is written.
  const beforeError = s.snapshot();
  assert.throws(
    () =>
      s.execute({
        type: 'pages.patch',
        pageIds: [a, 'missing'],
        patch: { background: '#000000' },
      }),
    /页面不存在/,
  );
  assert.deepEqual(s.snapshot(), beforeError, 'failed batch patch mutates nothing');

  // A successful second revision change is undone by a single undo.
  const revisionBefore = s.project.revision;
  const bumped = s.execute({
    type: 'pages.patch',
    pageIds: [a, b],
    patch: { background: '#fedcba' },
  });
  assert.equal(bumped.revision, revisionBefore + 1);
  assert.deepEqual(
    s.project.pages.map((page) => page.background),
    ['#fedcba', '#fedcba'],
  );
  const beforeUndo = s.snapshot();
  s.undo();
  assert.deepEqual(
    s.project.pages.map((page) => page.background),
    ['#abcdef', '#abcdef'],
    'one undo reverts the whole batch',
  );
  s.redo();
  assert.deepEqual(s.snapshot().pages, beforeUndo.pages, 'one redo restores the whole batch');
});
