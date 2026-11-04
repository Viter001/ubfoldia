import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../src/core/project.ts';
import { AssetService } from '../src/electron/assets.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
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
