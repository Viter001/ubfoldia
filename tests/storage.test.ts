import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  mkdir,
  cp,
  readdir,
  realpath,
  access,
  symlink,
  rename,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, type Project } from '../src/core/project.ts';
import {
  saveProject,
  loadProject,
  assetPath,
  checkedAssetPath,
  type ProjectFileIo,
} from '../src/electron/storage.ts';

test('save/load and relocation preserve project; unsupported version cannot replace valid save', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  try {
    const p = createProject('可移动工程', 1280, 720);
    await saveProject(dir, p);
    assert.deepEqual(await loadProject(dir), p);
    const moved = join(dir, 'moved');
    await mkdir(moved);
    await cp(join(dir, 'project.json'), join(moved, 'project.json'));
    assert.deepEqual(await loadProject(moved), p);
    await assert.rejects(saveProject(dir, { ...p, schemaVersion: 999 } as any));
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'project.json'), 'utf8')), p);
    await writeFile(join(moved, 'project.json'), JSON.stringify({ ...p, schemaVersion: 999 }));
    await assert.rejects(loadProject(moved));
    assert.throws(() => assetPath(dir, '../secret'));
    assert.throws(() => assetPath(dir, 'assets/../../secret'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('asset paths stay project-relative and reject traversal, nesting, and Windows device names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  try {
    await mkdir(join(dir, 'assets'), { recursive: true });
    const file = join(dir, 'assets', 'cover_01.png');
    await writeFile(file, 'not-a-real-image');
    assert.equal(assetPath(dir, 'assets/cover_01.png'), file);
    assert.equal(await checkedAssetPath(dir, 'assets/cover_01.png'), await realpath(file));
    for (const bad of [
      '../secret.png',
      'assets/../../secret.png',
      'assets\\cover.png',
      'C:/secret.png',
      'assets/nested/cover.png',
      'assets/cover.png?x',
      'assets/CON.png',
      'assets/com1.jpg',
    ]) {
      assert.throws(() => assetPath(dir, bad), /INVALID_ASSET_PATH/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkedAssetPath rejects an assets directory linked outside the project root', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-')),
    outside = await mkdtemp(join(tmpdir(), 'book-outside-'));
  try {
    await writeFile(join(outside, 'escape.png'), 'outside');
    try {
      await symlink(
        outside,
        join(dir, 'assets'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch (e) {
      if (
        ['EPERM', 'EACCES', 'ENOSYS', 'UNKNOWN'].includes((e as NodeJS.ErrnoException).code ?? '')
      ) {
        t.skip('当前环境不允许创建目录链接');
        return;
      }
      throw e;
    }
    await assert.rejects(checkedAssetPath(dir, 'assets/escape.png'), /ASSET_OUTSIDE_PROJECT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('a failed atomic replace cleans its temp file and leaves no project file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  try {
    await mkdir(join(dir, 'project.json'));
    await assert.rejects(saveProject(dir, createProject('保存失败', 1280, 720)));
    assert.deepEqual(await readdir(dir), ['project.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('invalid projects are rejected before creating the storage root', async () => {
  const base = await mkdtemp(join(tmpdir(), 'book-test-'));
  const root = join(base, 'new-project');
  try {
    const invalid = {
      ...createProject('无效工程', 1280, 720),
      assets: [{ id: 'bad', name: 'bad', kind: 'image', path: '../bad.png', mime: 'image/png' }],
    } as unknown as Project;
    await assert.rejects(saveProject(root, invalid));
    await assert.rejects(access(root));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('load rejects malformed JSON without rewriting the damaged file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  try {
    await saveProject(dir, createProject('损坏工程', 1280, 720));
    const file = join(dir, 'project.json');
    await writeFile(file, '{broken json');
    await assert.rejects(loadProject(dir));
    assert.equal(await readFile(file, 'utf8'), '{broken json');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
const realIo: ProjectFileIo = {
  mkdir: (path, options) => mkdir(path, options),
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, encoding) => writeFile(path, data, encoding),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
};

test('saving keeps the previous valid project.json.bak and never backs up a damaged file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  const main = join(dir, 'project.json');
  const backup = join(dir, 'project.json.bak');
  try {
    const first = createProject('第一版', 1280, 720);
    await saveProject(dir, first);
    await assert.rejects(access(backup), 'the first save has no previous version to back up');

    const second = createProject('第二版', 1280, 720);
    await saveProject(dir, second);
    assert.deepEqual(await loadProject(dir), second);
    assert.equal(JSON.parse(await readFile(backup, 'utf8')).name, '第一版');

    await writeFile(main, '{broken json');
    const third = createProject('第三版', 1280, 720);
    await saveProject(dir, third);
    assert.equal(
      JSON.parse(await readFile(backup, 'utf8')).name,
      '第一版',
      'a damaged main file must not replace the last valid backup',
    );
    assert.equal((await loadProject(dir)).name, '第三版');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a transient Windows rename lock is retried without touching the current file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  const main = join(dir, 'project.json');
  try {
    const first = createProject('占用前', 1280, 720);
    const second = createProject('占用后', 1280, 720);
    await saveProject(dir, first);
    let attempts = 0;
    const io: ProjectFileIo = {
      ...realIo,
      rename: async (from, to) => {
        if (to === main) {
          attempts += 1;
          if (attempts <= 2) throw Object.assign(Error('locked'), { code: 'EBUSY' });
        }
        return rename(from, to);
      },
    };
    await saveProject(dir, second, io);
    assert.equal(attempts, 3);
    assert.deepEqual(await loadProject(dir), second);
    assert.equal(JSON.parse(await readFile(join(dir, 'project.json.bak'), 'utf8')).name, '占用前');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a permanently locked replace keeps the current main file and cleans temp files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  const main = join(dir, 'project.json');
  try {
    const first = createProject('当前有效', 1280, 720);
    const second = createProject('无法写入', 1280, 720);
    await saveProject(dir, first);
    let attempts = 0;
    const io: ProjectFileIo = {
      ...realIo,
      rename: async (from, to) => {
        if (to === main) {
          attempts += 1;
          throw Object.assign(Error('locked'), { code: 'EPERM' });
        }
        return rename(from, to);
      },
    };
    await assert.rejects(saveProject(dir, second, io), /locked/);
    assert.equal(attempts, 6, 'the replace is retried a bounded number of times');
    assert.deepEqual(await loadProject(dir), first);
    assert.equal(
      JSON.parse(await readFile(join(dir, 'project.json.bak'), 'utf8')).name,
      '当前有效',
    );
    assert.deepEqual(
      (await readdir(dir)).filter((name) => name.endsWith('.tmp')),
      [],
      'the failed temp file is removed',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('an unreadable current file aborts the save instead of overwriting it without a backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'book-test-'));
  const main = join(dir, 'project.json');
  try {
    const first = createProject('读取失败', 1280, 720);
    const second = createProject('不应写入', 1280, 720);
    await saveProject(dir, first);
    const io: ProjectFileIo = {
      ...realIo,
      readFile: async (path, encoding) => {
        if (path === main) throw Object.assign(Error('locked for reading'), { code: 'EACCES' });
        return readFile(path, encoding);
      },
    };
    await assert.rejects(saveProject(dir, second, io), /locked for reading/);
    assert.deepEqual(await loadProject(dir), first);
    await assert.rejects(access(join(dir, 'project.json.bak')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
