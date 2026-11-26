import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../src/core/project.ts';
import { saveProject } from '../src/electron/storage.ts';
import { ProjectSession, type ProjectStorage } from '../src/electron/session.ts';

async function workspace(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'session-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

test('opening a project sets root and starts clean; edits make it dirty and save resets the baseline', async (t) => {
  const base = await workspace(t);
  const dir = join(base, 'story');
  const project = createProject('林间来信', 1280, 720);
  await saveProject(dir, project);

  const session = new ProjectSession();
  assert.equal(session.dirty(), false);
  assert.equal((await session.state()).project, null);

  await session.open(dir);
  const opened = await session.state();
  assert.equal(opened.root, dir);
  assert.equal(opened.project?.name, '林间来信');
  assert.equal(opened.dirty, false);

  session.active().execute({ type: 'page.add', name: '第一页' });
  assert.equal(session.dirty(), true);
  await session.save();
  assert.equal(session.dirty(), false);
  assert.equal((await session.state()).dirty, false);
});

test('a failed switch keeps the current project, root, dirtiness and save baseline', async (t) => {
  const base = await workspace(t);
  const first = join(base, 'first');
  await saveProject(first, createProject('保留的工程', 1280, 720));
  const session = new ProjectSession();
  await session.open(first);
  session.active().execute({ type: 'page.add', name: '未保存页' });
  const dirtyState = await session.state();
  assert.equal(dirtyState.dirty, true);

  await assert.rejects(session.open(join(base, 'missing')), /ENOENT/);

  const after = await session.state();
  assert.equal(after.project?.id, dirtyState.project?.id);
  assert.equal(after.root, first);
  assert.equal(after.dirty, true, 'the unsaved edit is still detected against the old baseline');
});

test('switching to another project resets approval and media caches', async (t) => {
  const base = await workspace(t);
  const first = join(base, 'first');
  const second = join(base, 'second');
  await saveProject(first, createProject('第一个', 1280, 720));
  await saveProject(second, createProject('第二个', 1280, 720));
  const session = new ProjectSession();
  await session.open(first);
  session.approveRoot(base);
  session.media.set('fake/asset', join(base, 'file.png'));

  await session.open(second);
  const state = await session.state();
  assert.equal(state.project?.name, '第二个');
  assert.equal(state.root, second);
  assert.deepEqual(state.approvedRoots, []);
  assert.equal(session.media.size, 0);
});

test('state reports missing assets without caching their media path', async (t) => {
  const base = await workspace(t);
  const dir = join(base, 'story');
  const project = createProject('封面', 1280, 720);
  project.assets.push({
    id: 'cover',
    name: 'cover.png',
    kind: 'image',
    path: 'assets/cover.png',
    mime: 'image/png',
    width: 100,
    height: 100,
  });
  await saveProject(dir, project);
  const session = new ProjectSession();
  await session.open(dir);
  const state = await session.state();
  assert.deepEqual(state.missing, ['cover']);
  assert.equal(session.media.size, 0);
  const key = project.id + '/cover';
  const file = join(dir, 'assets', 'cover.png');
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(file, 'cover');
  assert.deepEqual((await session.state(false)).missing, ['cover']);
  await session.state();
  assert.ok(await session.mediaPath(key));
  await rm(file);
  assert.equal(await session.mediaPath(key), null);
  assert.deepEqual((await session.state(false)).missing, ['cover']);
  assert.equal(session.media.has(key), false);
  await writeFile(file, 'restored');
  await session.state();
  assert.ok(await session.mediaPath(key));
});
test('dirty() only serializes when the version object changes', async (t) => {
  const base = await workspace(t);
  const dir = join(base, 'cached');
  await saveProject(dir, createProject('缓存脏值', 1280, 720));
  const session = new ProjectSession();
  await session.open(dir);
  session.active().execute({ type: 'page.add', name: '第一页' });

  const original = JSON.stringify;
  let serializations = 0;
  JSON.stringify = ((...args: any[]) => {
    serializations += 1;
    return (original as any)(...args);
  }) as typeof JSON.stringify;
  try {
    assert.equal(session.dirty(), true);
    for (let i = 0; i < 25; i++) session.dirty();
  } finally {
    JSON.stringify = original;
  }
  assert.equal(serializations, 1, 'repeated dirty checks reuse the cached signature');
});

test('undo back to the saved content is clean even though revision changed', async (t) => {
  const base = await workspace(t);
  const dir = join(base, 'undo');
  await saveProject(dir, createProject('撤销到保存点', 1280, 720));
  const session = new ProjectSession();
  await session.open(dir);
  session.active().execute({ type: 'page.add', name: '已保存页' });
  await session.save();
  assert.equal(session.dirty(), false);

  session.active().execute({ type: 'page.add', name: '未保存页' });
  assert.equal(session.dirty(), true);
  const savedRevision = session.active().project.revision;
  session.active().undo();
  assert.notEqual(session.active().project.revision, savedRevision);
  assert.equal(session.dirty(), false, 'revision alone must not keep the project dirty');
  session.active().undo();
  assert.equal(session.dirty(), true);
  session.active().redo();
  assert.equal(session.dirty(), false);
});

test('save writes the version fixed at save start and edits during the write stay dirty', async (t) => {
  const project = createProject('保存竞态', 1280, 720);
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let written: typeof project | undefined;
  const storage: ProjectStorage = {
    loadProject: async () => structuredClone(project),
    saveProject: async (_root, saved) => {
      written = structuredClone(saved);
      markStarted();
      await gate;
    },
    checkedAssetPath: async () => 'asset-file',
  };
  const session = new ProjectSession(storage);
  await session.open('C:/fake/race');
  session.active().execute({ type: 'page.add', name: '写入前' });

  const saving = session.save();
  await started;
  session.active().execute({ type: 'page.add', name: '写入期间' });
  release();
  await saving;

  assert.equal(written?.pages.length, 1, 'the disk copy is the version captured at save start');
  assert.equal(session.active().project.pages.length, 2);
  assert.equal(session.dirty(), true, 'edits during the write are not marked saved');
});

test('a save finishing after a project switch cannot clean or write the new project', async (t) => {
  const first = createProject('工程甲', 1280, 720);
  const second = createProject('工程乙', 1280, 720);
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let writtenRoot = '';
  let writtenId = '';
  const storage: ProjectStorage = {
    loadProject: async (root) => structuredClone(root === 'C:/fake/first' ? first : second),
    saveProject: async (root, saved) => {
      writtenRoot = root;
      writtenId = saved.id;
      markStarted();
      await gate;
    },
    checkedAssetPath: async () => 'asset-file',
  };
  const session = new ProjectSession(storage);
  await session.open('C:/fake/first');
  session.active().execute({ type: 'page.add', name: '甲未保存' });

  const saving = session.save();
  await started;
  await session.open('C:/fake/second');
  release();
  await saving;

  assert.equal(writtenRoot, 'C:/fake/first', 'the pending save keeps its captured root');
  assert.equal(writtenId, first.id);
  assert.equal(session.projectRoot, 'C:/fake/second');
  assert.equal(session.dirty(), false, 'the old save baseline must not clean the new project');
});

test('a throttled media refresh still finds new assets and the next full refresh finds recovery', async (t) => {
  const base = await workspace(t);
  const dir = join(base, 'media');
  const project = createProject('素材刷新', 1280, 720);
  project.assets.push({
    id: 'cover',
    name: 'cover.png',
    kind: 'image',
    path: 'assets/cover.png',
    mime: 'image/png',
    width: 100,
    height: 100,
  });
  await saveProject(dir, project);
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'assets', 'cover.png'), 'cover');
  const session = new ProjectSession();
  await session.open(dir);
  assert.deepEqual((await session.state()).missing, []);

  session.active().execute({
    type: 'asset.add',
    asset: {
      id: 'added',
      name: 'added.png',
      kind: 'image',
      path: 'assets/added.png',
      mime: 'image/png',
      width: 100,
      height: 100,
    },
  });
  assert.deepEqual(
    (await session.state(false)).missing,
    ['added'],
    'a newly referenced asset has no cache entry, so a throttled refresh still checks it',
  );

  await writeFile(join(dir, 'assets', 'added.png'), 'added');
  assert.deepEqual(
    (await session.state(false)).missing,
    ['added'],
    'the cached missing result is skipped until the next controlled full refresh',
  );
  assert.deepEqual((await session.state()).missing, []);

  await rm(join(dir, 'assets', 'cover.png'));
  assert.deepEqual((await session.state(false)).missing, []);
  assert.deepEqual(
    (await session.state()).missing,
    ['cover'],
    'the next full refresh rediscovers external deletion',
  );
});
