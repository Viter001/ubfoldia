import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, MAX_PROJECT_ASSETS } from '../src/core/project.ts';
import { AssetService } from '../src/electron/assets.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import type { ImportProgress } from '../src/shared/studio.ts';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

test('registration failure removes only the newly copied asset', async (t) => {
  const f = await fixture(t);
  const file = join(f.base, 'cover.png');
  await writeFile(file, png);
  assert.ok((await f.assets.importMany([file]))[0].ok);
  const directory = join(f.project, 'assets');
  const before = await readdir(directory);
  t.mock.method(f.session.active(), 'execute', () => {
    throw Error('registration failed');
  });
  assert.equal((await f.assets.importMany([file]))[0].ok, false);
  assert.deepEqual(await readdir(directory), before);
  assert.equal(f.session.active().project.assets.length, 1);
  const full = f.session.active().snapshot();
  while (full.assets.length < MAX_PROJECT_ASSETS)
    full.assets.push({ ...full.assets[0], id: 'capacity-' + full.assets.length });
  await saveProject(f.project, full);
  await f.session.open(f.project);
  const attempt = (await f.assets.importMany([file]))[0];
  assert.equal(attempt.ok, false);
  assert.match(attempt.error ?? '', /数量已达上限/);
  assert.deepEqual(await readdir(directory), before);
});
const wav = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('WAVEfmt '),
]);

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'asset-folder-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'story');
  await saveProject(project, createProject('文件夹导入', 1280, 720));
  const session = new ProjectSession();
  await session.open(project);
  const assets = new AssetService({
    session,
    decoder: {
      decodeImage: async () => ({ width: 4, height: 3 }),
      decodeAudio: async () => ({ duration: 2 }),
    },
  });
  return { base, project, session, assets };
}

test('folder import recurses, preserves relative paths and reports partial failures', async (t) => {
  const f = await fixture(t);
  const root = join(f.base, 'source');
  await mkdir(join(root, 'sub'), { recursive: true });
  await mkdir(join(root, '.hidden'), { recursive: true });
  await writeFile(join(root, 'cover.png'), png);
  await writeFile(join(root, 'sub', 'cover.png'), png);
  await writeFile(join(root, 'sub', 'voice.wav'), wav);
  await writeFile(join(root, 'bad.png'), 'not an image');
  await writeFile(join(root, 'ignore.svg'), '<svg/>');
  await writeFile(join(root, '.hidden', 'secret.png'), png);
  const original = await readFile(join(root, 'cover.png'));

  const result = await f.assets.importFolder(root);
  assert.equal(result.results.length, 4);
  assert.equal(result.results.filter((item) => item.ok).length, 3);
  assert.equal(result.results.filter((item) => !item.ok).length, 1);
  assert.equal(result.skipped, 2, 'unsupported SVG and hidden directory are skipped');

  const assets = f.session.active().project.assets;
  assert.equal(assets.length, 3);
  assert.deepEqual(assets.map((item) => item.relativePath).sort(), [
    'cover.png',
    'sub/cover.png',
    'sub/voice.wav',
  ]);
  assert.equal(new Set(assets.map((item) => item.path)).size, 3, 'duplicate names never overwrite');
  for (const asset of assets) assert.ok((await stat(join(f.project, asset.path))).isFile());
  assert.deepEqual(
    await readFile(join(root, 'cover.png')),
    original,
    'source files stay untouched',
  );
});

test('folder import rejects a file path and keeps direct import metadata compatible', async (t) => {
  const f = await fixture(t);
  const file = join(f.base, 'one.png');
  await writeFile(file, png);
  await assert.rejects(f.assets.importFolder(file), /请选择一个素材文件夹/);

  const results = await f.assets.importMany([file]);
  assert.equal(results[0].ok, true);
  assert.equal(f.session.active().project.assets[0].relativePath, undefined);
});
test('folder import reports scan and per-file progress from the main process', async (t) => {
  const f = await fixture(t);
  const root = join(f.base, 'progress-source');
  await mkdir(root);
  await writeFile(join(root, 'one.png'), png);
  await writeFile(join(root, 'two.png'), png);
  await writeFile(join(root, 'voice.wav'), wav);
  await writeFile(join(root, 'notes.txt'), 'ignored');
  const events: ImportProgress[] = [];

  const result = await f.assets.importFolder(root, (event) => events.push(event));

  assert.equal(events[0].source, 'folder');
  assert.equal(events[0].phase, 'scanning');
  assert.ok(
    events.some((event) => event.phase === 'scanning' && event.scanned === 3),
    'the scan reports supported files before importing starts',
  );
  const importing = events.filter((event) => event.phase === 'importing');
  assert.equal(importing[0].completed, 0);
  assert.equal(importing[0].total, 3);
  assert.equal(importing[0].skipped, 1);
  assert.deepEqual(
    importing.slice(1).map((event) => event.completed),
    [1, 2, 3],
    'one progress event follows each imported file',
  );
  assert.equal(importing.at(-1)?.total, 3);
  assert.ok(importing.slice(1).every((event) => !!event.current));
  assert.equal(result.results.length, 3);
});

test('direct file import reports per-file progress without a scan phase', async (t) => {
  const f = await fixture(t);
  const files = [join(f.base, 'one.png'), join(f.base, 'two.wav')];
  await writeFile(files[0], png);
  await writeFile(files[1], wav);
  const events: ImportProgress[] = [];

  const results = await f.assets.importMany(files, (event) => events.push(event));

  assert.equal(results.length, 2);
  assert.ok(events.every((event) => event.source === 'files' && event.phase === 'importing'));
  assert.deepEqual(
    events.map((event) => event.completed),
    [0, 1, 2],
  );
  assert.deepEqual(
    events.map((event) => event.total),
    [2, 2, 2],
  );
});
