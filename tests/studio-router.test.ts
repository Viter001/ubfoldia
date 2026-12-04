import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../src/core/project.ts';
import { createStudioDocument } from '../src/core/studio-model.ts';
import { saveProject } from '../src/electron/storage.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { RecentProjectsService } from '../src/electron/recent-store.ts';
import { AssetService } from '../src/electron/assets.ts';
import { AgentService } from '../src/electron/agent.ts';
import { StudioRouter } from '../src/electron/router.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'studio-router-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'story');
  await saveProject(root, createProject('路由测试', 640, 480));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'cover.png'), png);
  const session = new ProjectSession();
  await session.open(root);
  const assets = new AssetService({
    session,
    decoder: {
      decodeImage: async () => ({ width: 1, height: 1 }),
      decodeAudio: async () => ({ duration: 1 }),
    },
  });
  const recent = new RecentProjectsService(() => join(base, 'user-data'));
  const agent = new AgentService({
    session,
    assets,
    publish: async () => ({}) as never,
  });
  const resets = { count: 0 };
  const studioDirty = {
    reset: () => {
      resets.count += 1;
    },
  };
  const opened: Array<{ assetId: string; file: string }> = [];
  const external = {
    open: async (assetId: string, file: string) => {
      opened.push({ assetId, file });
    },
    stop: () => undefined,
    stopAll: () => undefined,
  };
  const router = new StudioRouter({
    session,
    recent,
    assets,
    agent,
    leave: { mayLeave: async () => true },
    dialogs: {
      pickNewProjectDirectory: async () => null,
      pickProjectFile: async () => null,
      pickImportFiles: async () => null,
      pickImportDirectory: async () => null,
      pickApprovedDirectory: async () => null,
    },
    publish: async () => ({}) as never,
    externalWatch: external,
    studioDirty,
  });
  const service = session.active();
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
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'asset-sound',
      name: 'sound.mp3',
      kind: 'audio',
      path: 'assets/sound.mp3',
      mime: 'audio/mpeg',
      duration: 1,
    },
  });
  return { base, root, session, router, opened, resets };
}

function draft() {
  return {
    doc: createStudioDocument({
      id: 'doc-router',
      name: '路由处理稿',
      width: 16,
      height: 16,
      updatedAt: '2026-12-02T12:00:00.000Z',
    }),
    pixels: {},
  };
}

test('router studio-list/open/save/delete operate on the open project', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.router.handle('studio-list'), []);
  assert.equal(await f.router.handle('studio-save', draft()), undefined);
  assert.equal(
    f.resets.count,
    0,
    'only the renderer knows whether edits made during a save remain',
  );
  const list = await f.router.handle('studio-list');
  assert.deepEqual(
    list.map((item) => item.id),
    ['doc-router'],
  );
  const loaded = await f.router.handle('studio-open', { id: 'doc-router' });
  assert.equal(loaded.doc.name, '路由处理稿');
  assert.equal(await f.router.handle('studio-delete', { id: 'doc-router' }), undefined);
  assert.deepEqual(await f.router.handle('studio-list'), []);
  await assert.rejects(f.router.handle('studio-open', { id: '../escape' }), /INVALID_STUDIO_ID/);
  await assert.rejects(f.router.dispatch('studio-open', {}), /INVALID_STUDIO_PAYLOAD/);
});

test('studio-open-external only accepts verified image assets', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.router.handle('studio-open-external', { assetId: 'asset-sound' }),
    /NOT_AN_IMAGE/,
  );
  await assert.rejects(
    f.router.handle('studio-open-external', { assetId: 'missing' }),
    /ASSET_NOT_FOUND/,
  );
  assert.equal(
    await f.router.handle('studio-open-external', { assetId: 'asset-cover' }),
    undefined,
  );
  assert.equal(f.opened.length, 1);
  assert.equal(f.opened[0].assetId, 'asset-cover');
  assert.equal(f.opened[0].file.endsWith('cover.png'), true);
  await assert.rejects(f.router.dispatch('studio-open-external', {}), /INVALID_STUDIO_PAYLOAD/);
});

test('switching projects resets studio dirty state and watchers', async (t) => {
  const f = await fixture(t);
  const before = f.resets.count;
  await f.router.handle('studio-list');
  assert.equal(f.resets.count, before, 'read-only actions do not reset');
  await f.router.openProjectAt(f.root);
  assert.equal(f.resets.count, before + 1);
});
