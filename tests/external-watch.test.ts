import test from 'node:test';
import { SerialQueue } from '../src/electron/queue.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandService, createProject, type Project } from '../src/core/project.ts';
import {
  ExternalWatchService,
  nextContentVersion,
  type WatchFactory,
  type WatchHandle,
} from '../src/electron/external-watch.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  describeFailure: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new assert.AssertionError({ message: describeFailure() });
    }
    await delay(5);
  }
}

async function fixture(
  t: { after(fn: () => Promise<void>): void },
  overrides: { decoder?: any } = {},
) {
  const base = await mkdtemp(join(tmpdir(), 'external-watch-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'story');
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'cover.png'), png);
  const service = new CommandService(createProject('外部编辑', 640, 480));
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'asset-cover',
      name: 'cover.png',
      kind: 'image',
      path: 'assets/cover.png',
      mime: 'image/png',
      width: 1,
      height: 1,
    },
  });
  let cleared = 0;
  const published: unknown[] = [];
  const session = {
    get project(): Project | null {
      return service.version;
    },
    projectRoot: root,
    active: () => service,
    clearMediaCache: () => {
      cleared += 1;
    },
  };
  const listeners: Array<(event: string, name: string | Buffer | null) => void> = [];
  const handles: Array<{ closed: boolean; handle: WatchHandle }> = [];
  const factory: WatchFactory = (_directory, listener) => {
    listeners.push(listener);
    let closed = false;
    const handle: WatchHandle = {
      close: () => {
        closed = true;
      },
      on: () => undefined,
    };
    handles.push({
      get closed() {
        return closed;
      },
      handle,
    });
    return handle;
  };
  let opens = 0;
  let openError = '';
  let decodeCount = 0;
  const decoder = overrides.decoder ?? {
    decodeImage: async () => {
      decodeCount += 1;
      return { width: 4, height: 3 };
    },
  };
  const watcher = new ExternalWatchService({
    session,
    queue: new SerialQueue(),
    decoder,
    publish: async (options) => {
      published.push(options);
      return {};
    },
    openPath: async () => {
      opens += 1;
      return openError;
    },
    watchFactory: factory,
    debounceMs: 5,
  });
  return {
    root,
    service,
    watcher,
    session,
    listeners,
    handles,
    published,
    opens: () => opens,
    decodeCount: () => decodeCount,
    cleared: () => cleared,
    failOpen: () => {
      openError = 'no association';
    },
  };
}

test('external watch opens the validated file, debounces and refreshes metadata once', async (t) => {
  const f = await fixture(t);
  await f.watcher.open('asset-cover', join(f.root, 'assets', 'cover.png'));
  assert.equal(f.opens(), 1);
  assert.deepEqual(f.watcher.watching, ['asset-cover']);
  assert.equal(f.listeners.length, 1);

  f.listeners[0]('change', 'cover.png');
  f.listeners[0]('change', 'cover.png');
  await waitFor(
    () => f.published.length >= 1,
    2000,
    () =>
      `expected debounced refresh to publish (decodeCount=${f.decodeCount()}, published=${f.published.length})`,
  );
  // 额外等待一个高于防抖窗口的静默期，确保两次快速事件不会触发第二次刷新。
  await delay(40);
  assert.equal(f.decodeCount(), 1, 'two rapid events collapse into one refresh');
  const asset = f.service.version.assets[0];
  assert.equal(asset.width, 4);
  assert.equal(asset.height, 3);
  assert.equal(asset.contentVersion, 1);
  assert.equal(f.cleared(), 1);
  assert.deepEqual(f.published, [{ refreshMedia: true }]);
});

test('external watch ignores other files and releases handles on stopAll', async (t) => {
  const f = await fixture(t);
  await f.watcher.open('asset-cover', join(f.root, 'assets', 'cover.png'));
  f.listeners[0]('change', 'other.png');
  await delay(30);
  assert.equal(f.decodeCount(), 0);
  f.watcher.stopAll();
  assert.deepEqual(f.watcher.watching, []);
  assert.equal(f.handles[0].closed, true);
});

test('external watch surfaces open failures without registering a watcher', async (t) => {
  const f = await fixture(t);
  f.failOpen();
  await assert.rejects(
    f.watcher.open('asset-cover', join(f.root, 'assets', 'cover.png')),
    /无法用外部程序打开/,
  );
  assert.deepEqual(f.watcher.watching, []);
  assert.equal(f.listeners.length, 0);
});

test('external watch retries a partially written file and then publishes the refresh', async (t) => {
  let attempts = 0;
  const f = await fixture(t, {
    decoder: {
      decodeImage: async () => {
        attempts += 1;
        if (attempts === 1) throw Error('truncated');
        return { width: 9, height: 7 };
      },
    },
  });
  await f.watcher.open('asset-cover', join(f.root, 'assets', 'cover.png'));
  f.listeners[0]('change', 'cover.png');
  await waitFor(
    () => f.published.length >= 1,
    2000,
    () =>
      `expected retry refresh to publish (attempts=${attempts}, published=${f.published.length})`,
  );
  assert.equal(attempts, 2);
  assert.equal(f.service.version.assets[0].width, 9);
  assert.equal(f.service.version.assets[0].height, 7);
  assert.equal(f.published.length, 1);
});

test('a deleted asset stops its watcher and content versions stay monotonic', async (t) => {
  const f = await fixture(t);
  assert.equal(nextContentVersion(f.service.version.assets[0]), 1);
  await f.watcher.open('asset-cover', join(f.root, 'assets', 'cover.png'));
  f.service.execute({ type: 'asset.delete', assetIds: ['asset-cover'] });
  f.listeners[0]('change', 'cover.png');
  await waitFor(
    () => f.watcher.watching.length === 0,
    2000,
    () =>
      `expected watcher to stop for deleted asset (watching=${JSON.stringify(f.watcher.watching)})`,
  );
  assert.deepEqual(f.watcher.watching, []);
  assert.equal(f.published.length, 0);
});
