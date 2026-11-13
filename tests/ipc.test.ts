import test from 'node:test';
import assert from 'node:assert/strict';
import { IMPORT_BUSY_MESSAGE, registerStudioIpc } from '../src/electron/ipc.ts';

type Handler = (event: unknown, action: unknown, payload?: unknown) => Promise<unknown>;

function harness(dispatch: (action: string) => Promise<unknown>) {
  let handler: Handler | null = null;
  const ipcMain = {
    on: () => {},
    handle: (_channel: string, registered: Handler) => {
      handler = registered;
    },
  };
  const queue = {
    run: <T>(task: () => Promise<T> | T): Promise<T> => Promise.resolve().then(task),
  };
  registerStudioIpc({
    ipcMain: ipcMain as never,
    trusted: () => true,
    queue: queue as never,
    flusher: { flush: async () => {} } as never,
    leave: { respond: () => {} } as never,
    router: { dispatch } as never,
  });
  return (action: string) => {
    assert.ok(handler, 'studio handler registered');
    return handler({}, action) as Promise<{ ok: boolean; error?: string; value?: unknown }>;
  };
}

test('a second import request is rejected instead of queuing another picker', async () => {
  let release!: () => void;
  const dispatched: string[] = [];
  const call = harness(async (action) => {
    dispatched.push(action);
    if (action === 'import') {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return { results: [] };
  });

  const first = call('import');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(dispatched, ['import']);

  const duplicate = await call('import-folder');
  assert.deepEqual(duplicate, { ok: false, error: IMPORT_BUSY_MESSAGE });
  assert.deepEqual(dispatched, ['import'], 'the second request never reached the picker/router');

  release();
  assert.equal((await first).ok, true);
  const next = await call('import-folder');
  assert.equal(next.ok, true);
  assert.deepEqual(dispatched, ['import', 'import-folder']);
});

test('a failed import still releases the shared picker lock', async () => {
  const call = harness(async () => {
    throw Error('扫描失败');
  });
  const failed = await call('import');
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? '', /扫描失败/);

  const next = await call('import-folder');
  assert.equal(next.ok, false, 'the next request runs instead of being reported busy');
  assert.match(next.error ?? '', /扫描失败/);
});
