import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateProject } from '../src/core/project.ts';
import { FLUSH_ACTIONS } from '../src/electron/ipc.ts';
import { StudioRouter } from '../src/electron/router.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import {
  WorkOutputService,
  nodeFileIo,
  zipDirectory,
  type WorkFileIo,
  type WorkOutputSession,
} from '../src/electron/work-output.ts';

function asset(id: string, kind: 'image' | 'audio') {
  return {
    id,
    name: id + (kind === 'image' ? '.png' : '.wav'),
    kind,
    path: 'assets/' + id + (kind === 'image' ? '.png' : '.wav'),
    mime: kind === 'image' ? 'image/png' : 'audio/wav',
    ...(kind === 'image' ? { width: 1280, height: 720 } : { duration: 2 }),
  };
}

/**
 * 两页可达工程：起点页引用图片与音频，第二页只有文字；另有一个未被引用的素材，
 * 用来证明导出只复制被引用素材。
 */
function projectFixture() {
  return validateProject({
    schemaVersion: 1,
    id: 'work-export-fixture',
    name: '林间导出',
    revision: 3,
    width: 1280,
    height: 720,
    startPageId: 'page-a',
    pages: [
      {
        id: 'page-a',
        name: '起点',
        position: { x: 0, y: 0 },
        minimumDuration: 1,
        layers: [
          {
            id: 'layer-a',
            name: '插画',
            type: 'image',
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            visible: true,
            appearAt: 0,
            trackId: 'track-a',
            assetId: 'img-a',
            fontSize: 40,
            color: '#283b35',
            align: 'left',
            effect: { type: 'none', duration: 0.5 },
          },
        ],
        exits: [{ id: 'exit-a', label: '继续', target: 'page-b' }],
        music: null,
        voice: null,
        objectTracks: [{ id: 'track-a', name: '前景', visible: true }],
        audioTracks: [{ id: 'at-a', name: '音乐', muted: false }],
        audioClips: [
          {
            id: 'clip-a',
            trackId: 'at-a',
            assetId: 'aud-a',
            startAt: 0,
            duration: 1,
            offset: 0,
            volume: 0.5,
            loop: false,
            enabled: true,
          },
        ],
        transition: { type: 'none', duration: 0.5 },
        background: '#ffffff',
      },
      {
        id: 'page-b',
        name: '终点',
        position: { x: 300, y: 0 },
        layers: [
          {
            id: 'layer-b',
            name: '尾声',
            type: 'text',
            x: 0,
            y: 0,
            width: 640,
            height: 200,
            visible: true,
            text: '故事结束',
            fontSize: 40,
            color: '#283b35',
            align: 'center',
            effect: { type: 'none', duration: 0.5 },
          },
        ],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#ffffff',
      },
    ],
    assets: [asset('img-a', 'image'), asset('aud-a', 'audio'), asset('img-unused', 'image')],
  });
}

const templateText: Record<string, string> = {
  'index.html':
    '<!doctype html><html><head><link rel="stylesheet" href="./player.css" />' +
    '<script defer src="./book-data.js"></script><script defer src="./player.js"></script>' +
    '</head><body><main id="reader"></main></body></html>\n',
  'player.js': 'window.UBFOLDIA_PLAYER = true;\n',
  'player.css': '.player-scene{display:block}\n',
  'LICENSES.txt': 'Ubfoldia player runtime\n\nMIT License\n',
};

async function setup(
  t: { after(fn: () => Promise<void>): void },
  options: { tokenTtlMs?: number; io?: WorkFileIo } = {},
) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'work-output-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, 'project');
  const template = join(base, 'template');
  const output = join(base, 'output');
  await Promise.all([mkdir(template, { recursive: true }), mkdir(output)]);
  for (const [name, text] of Object.entries(templateText))
    await writeFile(join(template, name), text);

  const project = projectFixture();
  await saveProject(projectRoot, project);
  await mkdir(join(projectRoot, 'assets'), { recursive: true });
  const assetBytes = new Map<string, Buffer>();
  for (const entry of project.assets) {
    const data = Buffer.from('asset-bytes:' + entry.id);
    assetBytes.set(entry.id, data);
    await writeFile(join(projectRoot, ...entry.path.split('/')), data);
  }

  const session = new ProjectSession();
  await session.open(projectRoot);
  const choices: { directory: string | null; file: string | null } = {
    directory: null,
    file: null,
  };
  const revealed: string[] = [];
  const clock = { value: new Date('2026-12-01T08:00:00.000Z') };
  const createService = (overrides: { session?: WorkOutputSession; io?: WorkFileIo } = {}) =>
    new WorkOutputService({
      session: overrides.session ?? session,
      appVersion: '9.9.9',
      playerDir: template,
      dialogs: {
        pickExportDirectory: async () => choices.directory,
        pickExportFile: async () => choices.file,
      },
      reveal: (directory) => {
        revealed.push(directory);
      },
      io: overrides.io ?? options.io,
      tokenTtlMs: options.tokenTtlMs,
      now: () => clock.value,
    });
  const service = createService();
  return {
    base,
    projectRoot,
    template,
    output,
    project,
    session,
    choices,
    revealed,
    clock,
    assetBytes,
    createService,
    service,
  };
}

function failingIo(match: string): WorkFileIo {
  return {
    ...nodeFileIo,
    copyFile: async (source, target) => {
      if (target.includes(match)) throw Error('disk full');
      return nodeFileIo.copyFile(source, target);
    },
  };
}

type ZipEntry = { name: string; data: Buffer; flags: number; method: number };

/** 解析标准 ZIP（中央目录 + deflate/存储），用于在无外部解压工具的环境里核对产物。 */
function readZip(buffer: Buffer): ZipEntry[] {
  let end = -1;
  for (let index = buffer.length - 22; index >= 0; index--) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      end = index;
      break;
    }
  }
  assert.ok(end >= 0, 'zip has an end-of-central-directory record');
  assert.equal(buffer.readUInt32LE(end + 16) < buffer.length, true);
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory header');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, 'local file header');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.push({
      name,
      flags,
      method,
      data: method === 0 ? Buffer.from(raw) : inflateRawSync(raw),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryNames(entries: ZipEntry[]) {
  return entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
}

const PACKAGE_FILES = [
  'index.html',
  'player.js',
  'player.css',
  'LICENSES.txt',
  'book.json',
  'book-data.js',
  'manifest.json',
  'assets/img-a.png',
  'assets/aud-a.wav',
].sort((a, b) => a.localeCompare(b));

test('preflight reports no issues, keeps the unsaved flag and never writes', async (t) => {
  const env = await setup(t);
  const report = await env.service.preview();
  assert.deepEqual(report.issues, []);
  assert.equal(report.dirty, false);
  assert.equal(report.token, undefined);
  assert.equal(report.target, undefined);
  assert.deepEqual(await readdir(env.output), []);
});

test('directory export writes a self-contained package with only referenced assets', async (t) => {
  const env = await setup(t);
  env.choices.directory = env.output;
  const target = await env.service.chooseTarget({ format: 'directory' });
  assert.ok(target);
  assert.deepEqual(target.issues, []);
  assert.equal(target.target, env.output);
  assert.ok(target.token);

  const result = await env.service.exportWork({ token: target.token, saveFirst: false });
  assert.equal(result.path, env.output);
  assert.equal(result.pages, 2);
  assert.equal(result.assets, 2);
  assert.ok(result.bytes > 0);

  assert.ok((await readdir(env.output)).includes('index.html'));
  assert.deepEqual(
    (await readdir(env.output)).sort((a, b) => a.localeCompare(b)),
    [...PACKAGE_FILES.filter((name) => !name.startsWith('assets/')), 'assets'].sort((a, b) =>
      a.localeCompare(b),
    ),
  );
  assert.deepEqual(
    (await readdir(join(env.output, 'assets'))).sort((a, b) => a.localeCompare(b)),
    ['aud-a.wav', 'img-a.png'],
    'unreferenced assets are not copied',
  );

  const book = JSON.parse(await readFile(join(env.output, 'book.json'), 'utf8'));
  assert.equal(book.pages.length, 2);
  assert.deepEqual(
    book.assets.map((entry: { id: string }) => entry.id),
    ['img-a', 'aud-a'],
  );
  assert.equal(JSON.stringify(book).includes('relativePath'), false);
  assert.equal(JSON.stringify(book).includes(env.projectRoot), false);

  const bookText = await readFile(join(env.output, 'book.json'), 'utf8');
  const dataText = await readFile(join(env.output, 'book-data.js'), 'utf8');
  assert.equal(dataText, 'window.UBFOLDIA_BOOK = ' + bookText.trim() + ';\n');
  const manifest = JSON.parse(await readFile(join(env.output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.workId, env.project.id);
  assert.deepEqual(manifest.exportedBy, { app: 'Ubfoldia', version: '9.9.9' });

  for (const [name, text] of Object.entries(templateText))
    assert.equal(await readFile(join(env.output, name), 'utf8'), text);

  const bookBytes = await readFile(join(env.output, 'assets', 'img-a.png'));
  assert.deepEqual(bookBytes, env.assetBytes.get('img-a'));
});

test('missing assets become blocking issues and stale confirmations are rejected', async (t) => {
  const env = await setup(t);
  env.choices.directory = env.output;
  const target = await env.service.chooseTarget({ format: 'directory' });
  assert.ok(target?.token);

  await unlink(join(env.projectRoot, 'assets', 'img-a.png'));
  const report = await env.service.preview();
  const blocking = report.issues.filter((issue) => issue.severity === 'error');
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].assetId, 'img-a');
  assert.match(blocking[0].message, /img-a/);

  await assert.rejects(
    env.service.exportWork({ token: target.token, saveFirst: false }),
    /重新预检/,
  );
  assert.deepEqual(await readdir(env.output), []);
});

test('targets inside or above the project are rejected before any write', async (t) => {
  const env = await setup(t);
  for (const [directory, pattern] of [
    [env.projectRoot, /工程目录本身/],
    [join(env.projectRoot, 'assets'), /工程目录内部/],
    [env.base, /上级目录/],
  ] as const) {
    env.choices.directory = directory;
    const report = await env.service.chooseTarget({ format: 'directory' });
    assert.ok(report);
    assert.equal(report.token, undefined);
    assert.equal(report.target, undefined);
    const errors = report.issues.filter((issue) => issue.severity === 'error');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, pattern);
  }
  assert.deepEqual(await readdir(env.output), []);
});

test('a symlinked alias that resolves to the project is rejected', async (t) => {
  const env = await setup(t);
  const alias = join(env.base, '工程别名');
  try {
    await symlink(env.projectRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (['EPERM', 'EACCES', 'ENOSYS', 'UNKNOWN'].includes(code)) {
      t.skip('当前环境不允许创建目录链接');
      return;
    }
    throw error;
  }
  env.choices.directory = alias;
  const report = await env.service.chooseTarget({ format: 'directory' });
  assert.ok(report);
  assert.equal(report.token, undefined);
  assert.match(
    report.issues.filter((issue) => issue.severity === 'error')[0].message,
    /工程目录本身/,
  );
});

test('a non-empty target gets a unique subdirectory and existing files stay intact', async (t) => {
  const env = await setup(t);
  await writeFile(join(env.output, '保留.txt'), '原有资料');
  env.choices.directory = env.output;
  const first = await env.service.chooseTarget({ format: 'directory' });
  assert.ok(first?.token);
  assert.equal(first.target, join(env.output, '林间导出'));
  assert.equal(first.issues.length, 1);
  assert.equal(first.issues[0].severity, 'warning');
  assert.match(first.issues[0].message, /非空/);
  assert.match(first.issues[0].message, /子目录/);

  const result = await env.service.exportWork({ token: first.token, saveFirst: false });
  assert.equal(result.path, join(env.output, '林间导出'));
  assert.equal(await readFile(join(env.output, '保留.txt'), 'utf8'), '原有资料');
  assert.ok((await readdir(join(env.output, '林间导出'))).includes('book.json'));

  const second = await env.service.chooseTarget({ format: 'directory' });
  assert.equal(second?.target, join(env.output, '林间导出 (2)'));
  const secondResult = await env.service.exportWork({
    token: second!.token!,
    saveFirst: false,
  });
  assert.equal(secondResult.path, join(env.output, '林间导出 (2)'));
  assert.equal(await readFile(join(env.output, '保留.txt'), 'utf8'), '原有资料');
  assert.ok((await readdir(join(env.output, '林间导出'))).includes('book.json'));
});

test('zip export puts the package at the archive root and keeps UTF-8 names', async (t) => {
  const env = await setup(t);
  const unicodeDir = join(env.base, 'utf8-source');
  await mkdir(unicodeDir);
  await writeFile(join(unicodeDir, '中文说明.txt'), '中文内容');
  const unicodeZip = join(env.base, 'utf8.zip');
  await zipDirectory(unicodeDir, unicodeZip);
  const unicodeEntries = readZip(await readFile(unicodeZip));
  assert.deepEqual(entryNames(unicodeEntries), ['中文说明.txt']);
  assert.equal(unicodeEntries[0].data.toString('utf8'), '中文内容');
  assert.equal(unicodeEntries[0].flags & 0x0800, 0x0800, 'UTF-8 filename flag is set');

  env.choices.file = join(env.output, '故事包');
  const target = await env.service.chooseTarget({ format: 'zip' });
  assert.ok(target?.token);
  assert.equal(target.target, join(env.output, '故事包.zip'));
  const result = await env.service.exportWork({ token: target.token, saveFirst: false });
  assert.equal(result.path, join(env.output, '故事包.zip'));
  const archive = await readFile(result.path);
  assert.equal(archive.subarray(0, 2).toString('ascii'), 'PK');
  assert.deepEqual(entryNames(readZip(archive)), PACKAGE_FILES);
  assert.equal(result.bytes, archive.length);
  const entries = readZip(archive);
  const book = JSON.parse(
    entries.find((entry) => entry.name === 'book.json')!.data.toString('utf8'),
  );
  assert.equal(book.pages.length, 2);

  const again = await env.service.chooseTarget({ format: 'zip' });
  assert.ok(again?.token);
  assert.equal(again.issues[0].severity, 'warning');
  assert.match(again.issues[0].message, /已存在/);
  await env.service.exportWork({ token: again.token, saveFirst: false });
  assert.deepEqual(entryNames(readZip(await readFile(result.path))), PACKAGE_FILES);
});

test('tokens expire, are single use and reject edits after confirmation', async (t) => {
  const env = await setup(t, { tokenTtlMs: 60_000 });
  await assert.rejects(
    env.service.exportWork({ token: 'unknown-token', saveFirst: false }),
    /失效/,
  );

  env.choices.directory = env.output;
  const expiring = await env.service.chooseTarget({ format: 'directory' });
  env.clock.value = new Date(env.clock.value.getTime() + 120_000);
  await assert.rejects(
    env.service.exportWork({ token: expiring!.token!, saveFirst: false }),
    /过期/,
  );

  env.clock.value = new Date('2026-12-01T08:00:00.000Z');
  const single = await env.service.chooseTarget({ format: 'directory' });
  await env.service.exportWork({ token: single!.token!, saveFirst: false });
  await assert.rejects(env.service.exportWork({ token: single!.token!, saveFirst: false }), /失效/);

  const edited = await env.service.chooseTarget({ format: 'directory' });
  env.session.active().execute({ type: 'page.patch', pageId: 'page-a', patch: { name: '改名' } });
  await assert.rejects(
    env.service.exportWork({ token: edited!.token!, saveFirst: false }),
    /工程内容已变化/,
  );
});

test('saveFirst saves before writing and a failed save writes nothing', async (t) => {
  const env = await setup(t);
  env.session.active().execute({ type: 'page.patch', pageId: 'page-a', patch: { name: '保存前' } });
  assert.equal(env.session.dirty(), true);
  const before = await readFile(join(env.projectRoot, 'project.json'), 'utf8');
  env.choices.directory = env.output;
  const target = await env.service.chooseTarget({ format: 'directory' });
  await env.service.exportWork({ token: target!.token!, saveFirst: true });
  const after = await readFile(join(env.projectRoot, 'project.json'), 'utf8');
  assert.notEqual(after, before);
  assert.match(after, /保存前/);
  assert.equal(env.session.dirty(), false);
  assert.ok((await readdir(env.output)).includes('book.json'));

  const readonly = join(env.base, 'readonly');
  await mkdir(readonly);
  env.choices.directory = readonly;
  const failing = env.createService({
    session: {
      projectRoot: env.projectRoot,
      get project() {
        return env.session.project;
      },
      active: () => env.session.active(),
      dirty: () => env.session.dirty(),
      save: async () => {
        throw Error('磁盘只读');
      },
    },
  });
  env.session.active().execute({ type: 'page.patch', pageId: 'page-a', patch: { name: '未保存' } });
  const pending = await failing.chooseTarget({ format: 'directory' });
  assert.ok(pending?.token);
  await assert.rejects(failing.exportWork({ token: pending.token, saveFirst: true }), /磁盘只读/);
  assert.deepEqual(await readdir(readonly), [], 'no export files are written before a failed save');
});

test('a failed write rolls back and keeps the previous artifact intact', async (t) => {
  const env = await setup(t);
  const broken = env.createService({ io: failingIo('assets') });

  const empty = join(env.base, 'empty-target');
  await mkdir(empty);
  env.choices.directory = empty;
  const directoryTarget = await broken.chooseTarget({ format: 'directory' });
  await assert.rejects(
    broken.exportWork({ token: directoryTarget!.token!, saveFirst: false }),
    /disk full/,
  );
  assert.deepEqual(await readdir(empty), [], 'staging directory is removed after the failure');

  const zips = join(env.base, 'zips');
  await mkdir(zips);
  const existing = join(zips, '旧成品.zip');
  await writeFile(existing, 'OLD-ARCHIVE');
  env.choices.file = existing;
  const zipTarget = await broken.chooseTarget({ format: 'zip' });
  await assert.rejects(
    broken.exportWork({ token: zipTarget!.token!, saveFirst: false }),
    /disk full/,
  );
  assert.equal(await readFile(existing, 'utf8'), 'OLD-ARCHIVE');
  assert.deepEqual(
    (await readdir(zips)).sort((a, b) => a.localeCompare(b)),
    ['旧成品.zip'],
    'no temporary or backup files are left behind',
  );
});

test('reveal only opens the folder of the last successful export', async (t) => {
  const env = await setup(t);
  await assert.rejects(env.service.revealLast(), /还没有成功导出/);

  env.choices.directory = env.output;
  const target = await env.service.chooseTarget({ format: 'directory' });
  await env.service.exportWork({ token: target!.token!, saveFirst: false });
  await env.service.revealLast();
  assert.deepEqual(env.revealed, [env.output]);

  const zips = join(env.base, 'zips');
  await mkdir(zips);
  env.choices.file = join(zips, '故事.zip');
  const zipTarget = await env.service.chooseTarget({ format: 'zip' });
  await env.service.exportWork({ token: zipTarget!.token!, saveFirst: false });
  await env.service.revealLast();
  assert.deepEqual(env.revealed, [env.output, zips]);
});

test('flush actions and the router expose the export actions', async (t) => {
  const env = await setup(t);
  for (const action of ['work-preview', 'work-target', 'work-export'])
    assert.equal(FLUSH_ACTIONS.has(action), true, action + ' flushes the focused editor');
  assert.equal(FLUSH_ACTIONS.has('work-reveal'), false);

  const makeRouter = (work?: WorkOutputService) =>
    new StudioRouter({
      session: env.session,
      recent: {} as never,
      assets: {} as never,
      agent: {} as never,
      leave: { mayLeave: async () => true },
      dialogs: {} as never,
      publish: async () => ({}) as never,
      ...(work ? { work } : {}),
    });
  const router = makeRouter(env.service);
  const preview = await router.handle('work-preview');
  assert.deepEqual(preview.issues, []);

  env.choices.directory = env.output;
  const target = await router.handle('work-target', { format: 'directory' });
  assert.ok(target?.token);
  const result = await router.handle('work-export', {
    token: target!.token!,
    saveFirst: false,
  });
  assert.equal(result.path, env.output);
  await router.handle('work-reveal');
  assert.deepEqual(env.revealed, [env.output]);

  await assert.rejects(makeRouter().handle('work-preview'), /UNSUPPORTED_EXPORT/);
});

test('global audio cards and their cue-only assets reach the exported package', async (t) => {
  const env = await setup(t);
  const active = env.session.active();
  active.execute({
    type: 'asset.add',
    asset: {
      id: 'aud-bgm',
      name: '夜曲.wav',
      kind: 'audio',
      path: 'assets/aud-bgm.wav',
      mime: 'audio/wav',
      duration: 8,
    },
  });
  active.execute({
    type: 'audioCue.add',
    id: 'cue-bgm',
    channel: 'bgm',
    name: '夜曲',
    assetId: 'aud-bgm',
    x: 120,
    y: 80,
    width: 640,
    color: '#ccaa33',
  });
  active.execute({
    type: 'globalAudio.assign',
    pageIds: ['page-a'],
    channel: 'bgm',
    cueId: 'cue-bgm',
  });
  await writeFile(join(env.projectRoot, 'assets', 'aud-bgm.wav'), Buffer.from('bgm-bytes'));

  env.choices.directory = env.output;
  const target = await env.service.chooseTarget({ format: 'directory' });
  assert.ok(target?.token);
  await env.service.exportWork({ token: target.token, saveFirst: false });

  const book = JSON.parse(await readFile(join(env.output, 'book.json'), 'utf8'));
  assert.deepEqual(book.audioCues, [
    {
      id: 'cue-bgm',
      name: '夜曲',
      channel: 'bgm',
      mode: 'play',
      assetId: 'aud-bgm',
      volumeDb: 0,
      loop: true,
      fadeIn: 0.4,
      fadeOut: 0.6,
      crossfade: 0.8,
    },
  ]);
  assert.deepEqual(book.pages[0].globalAudio, { bgm: { cueId: 'cue-bgm' } });
  assert.deepEqual(
    (await readdir(join(env.output, 'assets'))).sort((a, b) => a.localeCompare(b)),
    ['aud-a.wav', 'aud-bgm.wav', 'img-a.png'].sort((a, b) => a.localeCompare(b)),
  );
  const manifest = JSON.parse(await readFile(join(env.output, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.requiredCapabilities, ['scene-v1', 'audio', 'global-audio']);
});
