import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_USER_DATA_DIR, migrateLegacyUserData } from '../src/electron/migration.ts';
import { validateProject } from '../src/core/project.ts';

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'ubfoldia-migrate-'));
  return { root, legacy: join(root, LEGACY_USER_DATA_DIR), current: join(root, 'ubfoldia') };
}

test('copies recent projects from the pre-rename data directory', () => {
  const { root, legacy, current } = sandbox();
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, 'recent-projects.json'), '[{"name":"林间来信"}]');
  assert.deepEqual(migrateLegacyUserData(root, current), ['recent-projects.json']);
  assert.equal(
    readFileSync(join(current, 'recent-projects.json'), 'utf8'),
    '[{"name":"林间来信"}]',
  );
  rmSync(root, { recursive: true, force: true });
});

test('an existing file in the new directory wins over the legacy copy', () => {
  const { root, legacy, current } = sandbox();
  mkdirSync(legacy, { recursive: true });
  mkdirSync(current, { recursive: true });
  writeFileSync(join(legacy, 'recent-projects.json'), 'legacy');
  writeFileSync(join(current, 'recent-projects.json'), 'current');
  assert.deepEqual(migrateLegacyUserData(root, current), []);
  assert.equal(readFileSync(join(current, 'recent-projects.json'), 'utf8'), 'current');
  rmSync(root, { recursive: true, force: true });
});

test('does nothing when there is no legacy directory', () => {
  const { root, current } = sandbox();
  assert.deepEqual(migrateLegacyUserData(root, current), []);
  assert.equal(existsSync(current), false);
  rmSync(root, { recursive: true, force: true });
});

test('skips when the legacy and current directories are the same', () => {
  const { root, legacy } = sandbox();
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, 'recent-projects.json'), '[]');
  assert.deepEqual(migrateLegacyUserData(root, legacy), []);
  rmSync(root, { recursive: true, force: true });
});

function legacyTextLayer(id: string, trackId?: string) {
  return {
    id,
    name: id,
    type: 'text' as const,
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    visible: true,
    text: id,
    fontSize: 40,
    color: '#283b35',
    align: 'left' as const,
    effect: { type: 'none' as const, duration: 0.5 },
    ...(trackId === undefined ? {} : { trackId }),
  };
}

function migrationProject(
  layers: Array<ReturnType<typeof legacyTextLayer>>,
  objectTracks: Array<{ id: string; name: string }> = [],
) {
  return {
    schemaVersion: 1 as const,
    id: 'legacy-track-project',
    name: '旧轨道工程',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers,
        exits: [],
        music: null,
        voice: null,
        objectTracks,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [],
  };
}

test('legacy pages without object tracks keep the flat stack order', () => {
  const input = migrationProject([
    legacyTextLayer('bottom'),
    legacyTextLayer('middle'),
    legacyTextLayer('top'),
  ]);
  const project = validateProject(input);
  const page = project.pages[0];
  assert.equal(page.objectTracks.length, 3);
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    ['bottom', 'middle', 'top'],
  );
  assert.deepEqual(
    page.layers.map((layer) => layer.trackId),
    [page.objectTracks[2].id, page.objectTracks[1].id, page.objectTracks[0].id],
  );
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('mixed legacy tracks reuse free tracks, replace stale ids and append when needed', () => {
  const occupied = { id: 'track-occupied', name: '已占', locked: false, visible: true };
  const empty = { id: 'track-empty', name: '空轨', locked: false, visible: true };
  const input = migrationProject(
    [
      legacyTextLayer('bottom', occupied.id),
      legacyTextLayer('middle'),
      legacyTextLayer('top', 'deleted-track'),
    ],
    [empty, occupied],
  );
  const project = validateProject(input);
  const page = project.pages[0];
  const appended = page.objectTracks[2];
  assert.equal(page.objectTracks.length, 3);
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    [empty.id, occupied.id, appended.id],
  );
  assert.equal(page.layers.find((layer) => layer.id === 'bottom')?.trackId, occupied.id);
  assert.equal(page.layers.find((layer) => layer.id === 'middle')?.trackId, appended.id);
  assert.equal(page.layers.find((layer) => layer.id === 'top')?.trackId, empty.id);
  // Missing layers keep their relative order: the front-most one takes the
  // front-most empty track and the next one appends a back track.
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    ['middle', 'bottom', 'top'],
  );
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});
