import test from 'node:test';
import assert from 'node:assert/strict';
import { registerStudioIpc } from '../src/electron/ipc.ts';

type Listener = (event: unknown, ...args: unknown[]) => void;

function harness(savePending = false) {
  const listeners = new Map<string, Listener>();
  const handlers = new Map<string, (event: unknown, action: string) => Promise<unknown>>();
  let queueRuns = 0;
  const ipcMain = {
    on: (channel: string, listener: Listener) => listeners.set(channel, listener),
    handle: (channel: string, handler: (event: unknown, action: string) => Promise<unknown>) =>
      handlers.set(channel, handler),
  };
  let trusted = true;
  const dirt = { value: null as boolean | null };
  const settled: Array<{ id: string; error?: string }> = [];
  registerStudioIpc({
    ipcMain: ipcMain as never,
    trusted: () => trusted,
    queue: {
      run: <T>(task: () => T) => {
        queueRuns++;
        return Promise.resolve(task());
      },
    } as never,
    flusher: { flush: async () => {}, waitForQueue: async () => {} } as never,
    leave: { respond: () => {} } as never,
    router: { dispatch: async () => undefined } as never,
    studioDirty: {
      set: (dirty: boolean) => {
        dirt.value = dirty;
      },
    },
    studioSaver: { settle: (id: string, error?: string) => settled.push({ id, error }) },
    studioSavePending: () => savePending,
  });
  return {
    listeners,
    dirt,
    settled,
    invoke: (action: string) => handlers.get('studio')!({}, action),
    queueRuns: () => queueRuns,
    trust: (value: boolean) => {
      trusted = value;
    },
  };
}

test('only draft save and list can bypass the queue during the leave save', async () => {
  const h = harness(true);
  await h.invoke('studio-save');
  await h.invoke('studio-list');
  assert.equal(h.queueRuns(), 0);
  await h.invoke('studio-publish');
  await h.invoke('studio-delete');
  assert.equal(h.queueRuns(), 2);
});

test('studio-dirty accepts only trusted boolean payloads', () => {
  const h = harness();
  h.listeners.get('studio-dirty')!({}, { dirty: true });
  assert.equal(h.dirt.value, true);
  h.listeners.get('studio-dirty')!({}, { dirty: false });
  assert.equal(h.dirt.value, false);
  h.listeners.get('studio-dirty')!({}, { dirty: 'yes' });
  assert.equal(h.dirt.value, false, 'malformed payloads are ignored');
  h.trust(false);
  h.listeners.get('studio-dirty')!({}, { dirty: true });
  assert.equal(h.dirt.value, false, 'untrusted senders cannot change the dirty flag');
});

test('studio-save-done relays success and error to the coordinator', () => {
  const h = harness();
  h.listeners.get('studio-save-done')!({}, 'save-1');
  h.listeners.get('studio-save-done')!({}, 'save-2', '磁盘已满');
  assert.deepEqual(h.settled, [
    { id: 'save-1', error: undefined },
    { id: 'save-2', error: '磁盘已满' },
  ]);
  h.listeners.get('studio-save-done')!({}, 42 as never);
  assert.equal(h.settled.length, 2, 'a non-string request id is ignored');
});
