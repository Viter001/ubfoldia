import test from 'node:test';
import assert from 'node:assert/strict';
import type { ImportProgress } from '../src/shared/studio.ts';
import {
  ImportController,
  importProgressLabel,
  importProgressPercent,
} from '../src/ui/import-flow.ts';

const progress = (patch: Partial<ImportProgress>): ImportProgress => ({
  source: 'folder',
  phase: 'importing',
  completed: 0,
  total: 0,
  ...patch,
});

test('the file and folder entry points share one synchronous import lock', async () => {
  const controller = new ImportController();
  const starts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function run(source: 'files' | 'folder') {
    if (!controller.begin(source)) return false;
    starts.push(source);
    try {
      await gate;
    } finally {
      controller.settle();
    }
    return true;
  }

  const first = run('files');
  assert.equal(
    await run('folder'),
    false,
    'a cross-entry click is rejected while the first run is active',
  );
  assert.deepEqual(starts, ['files']);
  assert.equal(controller.getSnapshot().busy, true);
  assert.equal(controller.getSnapshot().source, 'files');

  release();
  assert.equal(await first, true);
  assert.equal(controller.getSnapshot().busy, false);
  assert.equal(await run('folder'), true, 'the same entry can start again after settling');
});

test('cancel, failure and success all release the import lock', async () => {
  const controller = new ImportController();

  // The user cancels the native picker: no result, but the run must settle.
  assert.ok(controller.begin('files'));
  controller.settle();
  assert.equal(controller.getSnapshot().busy, false);

  // The import throws: the finally path still settles.
  await assert.rejects(
    (async () => {
      assert.ok(controller.begin('folder'));
      try {
        throw Error('扫描失败');
      } finally {
        controller.settle();
      }
    })(),
    /扫描失败/,
  );
  assert.equal(controller.getSnapshot().busy, false);

  // A successful run also settles and both entries are usable again.
  assert.ok(controller.begin('folder'));
  controller.settle();
  assert.equal(controller.getSnapshot().busy, false);
  assert.ok(controller.begin('files'));
  assert.equal(controller.getSnapshot().source, 'files');
  controller.settle();
});

test('progress keeps the scan summary, accepts per-file updates and ignores stale events', () => {
  const controller = new ImportController();
  controller.progress(progress({ phase: 'scanning', scanned: 9 }));
  assert.equal(controller.getSnapshot().busy, false, 'events before begin are ignored');

  controller.begin('folder');
  controller.progress(progress({ phase: 'scanning', scanned: 4, skipped: 1 }));
  let view = controller.getSnapshot();
  assert.equal(view.phase, 'scanning');
  assert.equal(view.scanned, 4);
  assert.equal(view.skipped, 1);
  assert.equal(view.total, 0, 'the scan does not know the final total yet');

  controller.progress(progress({ source: 'files', phase: 'importing', completed: 1, total: 4 }));
  assert.equal(controller.getSnapshot().source, 'folder', 'an event from another entry is stale');

  controller.progress(
    progress({ phase: 'importing', completed: 2, total: 4, current: 'nested/cover.png' }),
  );
  view = controller.getSnapshot();
  assert.equal(view.phase, 'importing');
  assert.equal(view.completed, 2);
  assert.equal(view.total, 4);
  assert.equal(view.scanned, 4, 'the scan summary survives the importing phase');
  assert.equal(view.skipped, 1);
  assert.equal(view.current, 'nested/cover.png');

  const snapshots: boolean[] = [];
  const unsubscribe = controller.subscribe(() => snapshots.push(controller.getSnapshot().busy));
  controller.settle();
  unsubscribe();
  controller.settle();
  assert.deepEqual(snapshots, [false], 'settle notifies once and a second settle is inert');
});

test('labels and percentages describe waiting, scanning and per-file progress', () => {
  const view = (patch: Partial<Parameters<typeof importProgressLabel>[0]>) => ({
    busy: true,
    source: 'folder' as const,
    phase: 'picking' as const,
    completed: 0,
    total: 0,
    scanned: 0,
    skipped: 0,
    current: '',
    ...patch,
  });

  assert.match(importProgressLabel(view({})), /等待选择素材文件夹/);
  assert.match(importProgressLabel(view({ source: 'files' })), /等待选择素材文件/);
  assert.match(
    importProgressLabel(view({ phase: 'scanning', scanned: 3, skipped: 2 })),
    /已发现 3 个素材.*跳过 2 项/,
  );
  assert.match(importProgressLabel(view({ phase: 'importing', completed: 2, total: 5 })), /2\/5/);
  assert.equal(importProgressPercent(view({ phase: 'importing', completed: 1, total: 4 })), 25);
  assert.equal(importProgressPercent(view({ phase: 'scanning' })), null);
  assert.equal(importProgressPercent(view({ phase: 'importing', total: 0 })), null);
  assert.equal(importProgressLabel(view({ busy: false })), '');
});
