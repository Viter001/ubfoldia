import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CommandService,
  createProject,
  validateProject,
  type Command,
  type Layer,
  type Project,
} from '../src/core/project.ts';
import { saveProject, loadProject } from '../src/electron/storage.ts';
import { captureClipboard, planClipboardPaste } from '../src/core/timeline-clipboard.ts';
import { canDeleteTimelineTrack, clipLocked } from '../src/core/timeline-model.ts';

function legacyProject() {
  return {
    schemaVersion: 1,
    id: 'legacy-layer-project',
    name: '旧图层工程',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [
          {
            id: 'layer-1',
            name: '旧文字',
            type: 'text',
            x: 80,
            y: 80,
            width: 640,
            height: 120,
            visible: true,
            text: '旧故事',
            fontSize: 40,
            color: '#283b35',
            align: 'left',
            effect: { type: 'none', duration: 0.5 },
          },
        ],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [],
  };
}

function setup() {
  const service = new CommandService(createProject('图层命令', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

function pageOf(service: CommandService) {
  return service.project.pages[0];
}

function layerOf(service: CommandService, layerId: string): Layer {
  return pageOf(service).layers.find((layer) => layer.id === layerId)!;
}

function addLayer(
  service: CommandService,
  pageId: string,
  trackId: string,
  at: number,
  duration: number,
) {
  return service.execute({ type: 'layer.add', pageId, kind: 'text', at, duration, trackId }).id!;
}

function lockLayer(service: CommandService, pageId: string, layerId: string) {
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: true } });
}

function lockTrack(service: CommandService, pageId: string, trackId: string) {
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId,
    patch: { locked: true },
  });
}

function reopen(project: Project) {
  return validateProject(JSON.parse(JSON.stringify(project)));
}

function batch(
  service: CommandService,
  pageId: string,
  updates: Array<{ layerId: string; patch: Record<string, unknown> }>,
) {
  return service.execute({
    type: 'layers.batchPatch',
    pageId,
    updates,
  } as unknown as Command);
}

function order(service: CommandService) {
  return pageOf(service).layers.map((layer) => layer.id);
}

test('legacy schemaVersion 1 layers open without new fields and survive real save/load', async () => {
  const project = validateProject(legacyProject());
  const layer = project.pages[0].layers[0];
  assert.equal(layer.flipX, undefined);
  assert.equal(layer.flipY, undefined);
  assert.equal(layer.locked, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(layer, 'locked'), false);
  const jsonLayer = JSON.parse(JSON.stringify(project)).pages[0].layers[0];
  for (const key of ['flipX', 'flipY', 'locked']) assert.equal(key in jsonLayer, false);

  const dir = await mkdtemp(join(tmpdir(), 'layer-command-'));
  try {
    await saveProject(dir, project);
    const loaded = await loadProject(dir);
    assert.deepEqual(loaded, project);
    const raw = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
    for (const key of ['flipX', 'flipY', 'locked'])
      assert.equal(key in raw.pages[0].layers[0], false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('optional flip and lock fields patch and persist through reopen and save/load', async () => {
  const { service, pageId } = setup();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { flipX: true, flipY: true },
  });
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: true } });
  let layer = layerOf(service, layerId);
  assert.equal(layer.flipX, true);
  assert.equal(layer.flipY, true);
  assert.equal(layer.locked, true);
  const reopened = reopen(service.project);
  layer = reopened.pages[0].layers.find((item) => item.id === layerId)!;
  assert.deepEqual(
    { flipX: layer.flipX, flipY: layer.flipY, locked: layer.locked },
    { flipX: true, flipY: true, locked: true },
  );
  const dir = await mkdtemp(join(tmpdir(), 'layer-command-'));
  try {
    await saveProject(dir, service.project);
    const loaded = await loadProject(dir);
    assert.deepEqual(loaded, service.project);
    const savedLayer = loaded.pages[0].layers.find((item) => item.id === layerId)!;
    assert.deepEqual(
      { flipX: savedLayer.flipX, flipY: savedLayer.flipY, locked: savedLayer.locked },
      { flipX: true, flipY: true, locked: true },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { flipX: 'yes' },
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('a locked layer accepts only the strict single-field unlock through layer.patch', () => {
  const { service, pageId } = setup();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  lockLayer(service, pageId, layerId);
  const before = service.snapshot();
  const revision = service.project.revision;
  for (const patch of [
    { name: '改名' },
    { visible: false },
    { x: 10 },
    { locked: true },
    { locked: false, name: '改名' },
    { locked: false, visible: false },
  ]) {
    assert.throws(
      () => service.execute({ type: 'layer.patch', pageId, layerId, patch }),
      /LOCKED_LAYER/,
    );
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.project.revision, revision);
  }
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: false } });
  assert.equal(layerOf(service, layerId).locked, false);
  service.undo();
  assert.equal(layerOf(service, layerId).locked, true);
  assert.equal(service.project.revision, revision + 2);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: false } });
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { name: '解锁后改名' } });
  assert.equal(layerOf(service, layerId).name, '解锁后改名');
});

test('page deletion still removes locked layers and restores them in one undo step', () => {
  const { service, pageId } = setup();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  lockLayer(service, pageId, layerId);
  const revision = service.project.revision;
  service.execute({ type: 'page.delete', pageId });
  assert.equal(service.project.pages.length, 0);
  assert.equal(service.project.revision, revision + 1);
  service.undo();
  assert.equal(service.project.pages.length, 1);
  assert.equal(layerOf(service, layerId).locked, true);
});

test('layer.delete, layer.move and layer.reorder refuse layer locks and source track locks', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const front = addLayer(service, pageId, frontTrack, 0, 2);
  const middle = addLayer(service, pageId, middleTrack, 4, 2);
  const back = addLayer(service, pageId, backTrack, 8, 2);
  lockLayer(service, pageId, front);
  lockTrack(service, pageId, backTrack);
  const before = service.snapshot();
  const revision = service.project.revision;
  assert.throws(
    () => service.execute({ type: 'layer.delete', pageId, layerId: front }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'layer.move', pageId, layerId: front, delta: -1 }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'layer.reorder', pageId, layerId: front, targetIndex: 0 }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'layer.delete', pageId, layerId: back }),
    /LOCKED_TRACK/,
  );
  assert.throws(
    () => service.execute({ type: 'layer.move', pageId, layerId: back, delta: 1 }),
    /LOCKED_TRACK/,
  );
  assert.throws(
    () => service.execute({ type: 'layer.reorder', pageId, layerId: back, targetIndex: 2 }),
    /LOCKED_TRACK/,
  );
  assert.deepEqual(service.snapshot(), before);
  assert.equal(service.project.revision, revision);
  assert.deepEqual(order(service), [back, middle, front]);
  // The existing layer.move path still works when no lock applies.
  service.execute({ type: 'layer.patch', pageId, layerId: middle, patch: { locked: false } });
  service.execute({ type: 'layer.move', pageId, layerId: middle, delta: 1 });
  assert.equal(layerOf(service, middle).trackId, frontTrack);
});

test('clip commands cannot bypass a locked layer through delete, move, enable, group or paste', () => {
  const { service, pageId } = setup();
  const [topTrack, otherTrack] = pageOf(service).objectTracks.map((track) => track.id);
  const a = addLayer(service, pageId, topTrack, 0, 2);
  const b = addLayer(service, pageId, topTrack, 4, 2);
  const c = addLayer(service, pageId, otherTrack, 0, 2);
  const d = addLayer(service, pageId, otherTrack, 4, 2);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: a },
      { kind: 'layer', id: c },
    ],
  });
  lockLayer(service, pageId, a);
  lockLayer(service, pageId, b);
  assert.equal(clipLocked(pageOf(service), { kind: 'layer', id: a }), true);
  assert.equal(clipLocked(pageOf(service), { kind: 'layer', id: c }), false);
  const before = service.snapshot();
  const revision = service.project.revision;
  const layerRef = (id: string) => ({ kind: 'layer' as const, id });
  assert.throws(
    () => service.execute({ type: 'clips.delete', pageId, clips: [layerRef(a)] }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'clips.delete', pageId, clips: [layerRef(b)] }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [{ clip: layerRef(b), start: 5 }],
      }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.setEnabled',
        pageId,
        clips: [layerRef(b)],
        enabled: false,
      }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.group',
        pageId,
        clips: [layerRef(b), layerRef(d)],
      }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'clips.ungroup', pageId, clips: [layerRef(a)] }),
    /LOCKED_LAYER/,
  );
  // Selecting only the unlocked group member must not clear the locked one.
  assert.throws(
    () => service.execute({ type: 'clips.ungroup', pageId, clips: [layerRef(c)] }),
    /LOCKED_LAYER/,
  );
  assert.throws(
    () => service.execute({ type: 'track.delete', pageId, group: 'object', trackId: topTrack }),
    /LOCKED_LAYER/,
  );
  const clipboard = captureClipboard(pageOf(service), service.project.id, [layerRef(a)])!;
  assert.ok(clipboard);
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 0, clipboard }),
    /LOCKED_LAYER/,
  );
  assert.deepEqual(service.snapshot(), before);
  assert.equal(service.project.revision, revision);
  // Unlocked clips stay editable.
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [layerRef(d)],
    enabled: false,
  });
  assert.equal(layerOf(service, d).enabled, false);
});

test('layers.batchPatch applies unlocked members, skips locked members and undoes as one step', () => {
  const { service, pageId } = setup();
  const [topTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map((track) => track.id);
  const a = addLayer(service, pageId, topTrack, 0, 2);
  const b = addLayer(service, pageId, topTrack, 4, 2);
  const c = addLayer(service, pageId, middleTrack, 0, 2);
  const d = addLayer(service, pageId, backTrack, 10, 2);
  lockLayer(service, pageId, b);
  lockTrack(service, pageId, backTrack);
  const revision = service.project.revision;
  const result = batch(service, pageId, [
    { layerId: a, patch: { visible: false, flipX: true, x: 12, y: 34 } },
    { layerId: b, patch: { visible: false, x: 40 } },
    { layerId: c, patch: { locked: true, flipY: true } },
    { layerId: d, patch: { appearAt: 1 } },
  ]);
  assert.equal(result.revision, revision + 1);
  assert.equal(layerOf(service, a).visible, false);
  assert.equal(layerOf(service, a).flipX, true);
  assert.deepEqual([layerOf(service, a).x, layerOf(service, a).y], [12, 34]);
  assert.equal(layerOf(service, b).visible, true);
  assert.equal(layerOf(service, b).x, 80);
  assert.equal(layerOf(service, c).locked, true);
  assert.equal(layerOf(service, c).flipY, true);
  assert.equal(layerOf(service, d).appearAt, 10);
  service.undo();
  assert.equal(layerOf(service, a).visible, true);
  assert.equal(layerOf(service, a).flipX, undefined);
  assert.deepEqual([layerOf(service, a).x, layerOf(service, a).y], [80, 80]);
  assert.equal(layerOf(service, c).locked, undefined);
  assert.equal(layerOf(service, c).flipY, undefined);
  assert.equal(service.project.revision, revision + 2);

  // All skipped members and pure no-ops never create an undo step.
  const noOpRevision = service.project.revision;
  const canUndo = service.canUndo;
  batch(service, pageId, [
    { layerId: b, patch: { visible: false } },
    { layerId: d, patch: { appearAt: 1 } },
  ]);
  batch(service, pageId, [{ layerId: a, patch: { visible: true } }]);
  batch(service, pageId, [{ layerId: a, patch: { flipX: false, flipY: false, locked: false } }]);
  assert.equal(service.project.revision, noOpRevision);
  assert.equal(service.canUndo, canUndo);
  assert.deepEqual(order(service), [d, c, a, b]);

  // A strict unlock inside the batch is still one undo step.
  batch(service, pageId, [{ layerId: b, patch: { locked: false } }]);
  assert.equal(layerOf(service, b).locked, false);
  service.undo();
  assert.equal(layerOf(service, b).locked, true);
});

test('layers.batchPatch rejects duplicate ids and every validation failure without partial writes', () => {
  const { service, pageId } = setup();
  const [topTrack, backTrack] = pageOf(service).objectTracks.map((track) => track.id);
  const a = addLayer(service, pageId, topTrack, 0, 2);
  const b = addLayer(service, pageId, topTrack, 4, 2);
  const c = addLayer(service, pageId, backTrack, 10, 2);
  const before = service.snapshot();
  const revision = service.project.revision;
  const attempts: Array<Array<{ layerId: string; patch: Record<string, unknown> }>> = [
    [
      { layerId: a, patch: { visible: false } },
      { layerId: a, patch: { x: 3 } },
    ],
    [
      { layerId: a, patch: { visible: false } },
      { layerId: b, patch: { trackId: 'missing-track' } },
    ],
    [
      { layerId: a, patch: { visible: false } },
      { layerId: b, patch: { appearAt: 1 } },
    ],
    [
      { layerId: a, patch: { visible: false } },
      { layerId: 'missing-layer', patch: { x: 3 } },
    ],
    [
      { layerId: a, patch: { visible: false } },
      { layerId: c, patch: { id: 'injected' } },
    ],
  ];
  for (const updates of attempts) {
    assert.throws(
      () =>
        service.execute({
          type: 'layers.batchPatch',
          pageId,
          updates,
        } as unknown as Command),
      /DUPLICATE_LAYER|INVALID_TRACK|CLIP_OVERLAP|LAYER_NOT_FOUND|INVALID_COMMAND/,
    );
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.project.revision, revision);
  }
  assert.throws(
    () => service.execute({ type: 'layers.batchPatch', pageId, updates: [] } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('layer.reorder sorts same-track clips exactly, keeps clip state and undoes once', () => {
  const { service, pageId } = setup();
  const trackId = pageOf(service).objectTracks[0].id;
  const a = addLayer(service, pageId, trackId, 0, 2);
  const b = addLayer(service, pageId, trackId, 2, 2);
  const c = addLayer(service, pageId, trackId, 4, 2);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: a },
      { kind: 'layer', id: b },
    ],
  });
  const groupId = layerOf(service, a).groupId;
  const motion = {
    delay: 0,
    duration: 2,
    rotation: [
      { at: 0, angle: 0 },
      { at: 1, angle: 90 },
    ],
    translate: [
      { at: 0, x: 0, y: 0 },
      { at: 1, x: 10, y: 20 },
    ],
    scale: [
      { at: 0, value: 1 },
      { at: 1, value: 1.2 },
    ],
  };
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: c,
    patch: { motion, flipX: true, x: 33 },
  });
  const beforeC = structuredClone(layerOf(service, c));
  assert.deepEqual(order(service), [a, b, c]);
  const revision = service.project.revision;
  service.execute({ type: 'layer.reorder', pageId, layerId: c, targetIndex: 0 });
  assert.deepEqual(order(service), [c, a, b]);
  assert.deepEqual(layerOf(service, c), beforeC);
  assert.equal(layerOf(service, a).groupId, groupId);
  service.execute({ type: 'layer.reorder', pageId, layerId: a, targetIndex: 2 });
  assert.deepEqual(order(service), [c, b, a]);
  assert.equal(layerOf(service, a).groupId, groupId);
  assert.equal(service.project.revision, revision + 2);

  // Same final index is a no-op and keeps the undo boundary untouched.
  const noOpRevision = service.project.revision;
  const canUndo = service.canUndo;
  service.execute({ type: 'layer.reorder', pageId, layerId: b, targetIndex: 1 });
  assert.equal(service.project.revision, noOpRevision);
  assert.equal(service.canUndo, canUndo);

  const beforeInvalid = service.snapshot();
  for (const targetIndex of [-1, 3, 1.5, '1']) {
    assert.throws(
      () =>
        service.execute({
          type: 'layer.reorder',
          pageId,
          layerId: b,
          targetIndex,
        } as unknown as Command),
      /INVALID_COMMAND|INVALID_LAYER_INDEX/,
    );
    assert.deepEqual(service.snapshot(), beforeInvalid);
  }
  service.undo();
  assert.deepEqual(order(service), [c, a, b]);
  service.undo();
  assert.deepEqual(order(service), [a, b, c]);
});

test('layer.reorder reuses an unlocked target track and preserves clip state', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const front = addLayer(service, pageId, frontTrack, 0, 2);
  const middle = addLayer(service, pageId, middleTrack, 10, 2);
  const back = addLayer(service, pageId, backTrack, 20, 2);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: front },
      { kind: 'layer', id: middle },
    ],
  });
  const groupId = layerOf(service, front).groupId;
  const motion = {
    delay: 0,
    duration: 2,
    rotation: [{ at: 0, angle: 0 }],
    translate: [{ at: 0, x: 0, y: 0 }],
    scale: [{ at: 0, value: 1 }],
  };
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: front,
    patch: { motion, flipX: true, x: 33 },
  });
  const beforeFront = structuredClone(layerOf(service, front));
  const revision = service.project.revision;
  assert.deepEqual(order(service), [back, middle, front]);
  service.execute({ type: 'layer.reorder', pageId, layerId: front, targetIndex: 0 });
  assert.deepEqual(order(service), [front, back, middle]);
  const movedFront = layerOf(service, front);
  assert.equal(movedFront.trackId, backTrack);
  assert.equal(movedFront.groupId, groupId);
  assert.equal(movedFront.flipX, true);
  assert.deepEqual(movedFront.motion, motion);
  assert.deepEqual(
    [movedFront.appearAt, movedFront.duration, movedFront.x],
    [beforeFront.appearAt, beforeFront.duration, beforeFront.x],
  );
  assert.equal(service.project.revision, revision + 1);
  assert.equal(pageOf(service).objectTracks.length, 3);
  service.undo();
  assert.deepEqual(order(service), [back, middle, front]);

  service.execute({ type: 'layer.reorder', pageId, layerId: back, targetIndex: 2 });
  assert.deepEqual(order(service), [middle, front, back]);
  assert.equal(layerOf(service, back).trackId, frontTrack);
  assert.equal(pageOf(service).objectTracks.length, 3);
  service.undo();
  assert.deepEqual(order(service), [back, middle, front]);
});

test('layer.reorder inserts a fresh adjacent track when the target track would overlap', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const front = addLayer(service, pageId, frontTrack, 0, 2);
  const middle = addLayer(service, pageId, middleTrack, 0, 2);
  const back = addLayer(service, pageId, backTrack, 0, 2);
  assert.deepEqual(order(service), [back, middle, front]);
  const tracksBefore = pageOf(service).objectTracks.map((track) => track.id);
  const revision = service.project.revision;
  service.execute({ type: 'layer.reorder', pageId, layerId: front, targetIndex: 0 });
  // The target track already owns an overlapping clip, so a new back-most
  // track is inserted instead of splitting or touching the existing track.
  assert.deepEqual(order(service), [front, back, middle]);
  assert.equal(pageOf(service).objectTracks.length, tracksBefore.length + 1);
  assert.equal(pageOf(service).objectTracks[0].id, tracksBefore[0]);
  assert.equal(pageOf(service).objectTracks[1].id, tracksBefore[1]);
  assert.equal(pageOf(service).objectTracks[2].id, tracksBefore[2]);
  assert.equal(pageOf(service).objectTracks[3].id, layerOf(service, front).trackId);
  assert.equal(service.project.revision, revision + 1);
  service.undo();
  assert.deepEqual(
    pageOf(service).objectTracks.map((track) => track.id),
    tracksBefore,
  );
  assert.deepEqual(order(service), [back, middle, front]);
});

test('layer.reorder keeps a locked target track intact and picks the adjacent substitute position', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const p1 = addLayer(service, pageId, middleTrack, 0, 2);
  const p2 = addLayer(service, pageId, middleTrack, 4, 2);
  const moving = addLayer(service, pageId, backTrack, 0, 4);
  const front = addLayer(service, pageId, frontTrack, 0, 2);
  assert.deepEqual(order(service), [moving, p1, p2, front]);
  lockTrack(service, pageId, middleTrack);
  const beforeP1 = structuredClone(layerOf(service, p1));
  const beforeP2 = structuredClone(layerOf(service, p2));
  const tracksBefore = pageOf(service).objectTracks.map((track) => track.id);
  const revision = service.project.revision;
  service.execute({ type: 'layer.reorder', pageId, layerId: moving, targetIndex: 1 });
  const page = pageOf(service);
  // The target sits inside the locked track's two discrete clips; the nearest
  // front-side substitute position is just after that track's whole block.
  assert.deepEqual(order(service), [p1, p2, moving, front]);
  assert.equal(page.objectTracks.length, tracksBefore.length + 1);
  assert.equal(page.objectTracks[1].id, layerOf(service, moving).trackId);
  assert.deepEqual(layerOf(service, p1), beforeP1);
  assert.deepEqual(layerOf(service, p2), beforeP2);
  assert.equal(service.project.revision, revision + 1);
  service.undo();
  assert.deepEqual(
    pageOf(service).objectTracks.map((track) => track.id),
    tracksBefore,
  );
  assert.deepEqual(order(service), [moving, p1, p2, front]);
});

test('deleting an unlocked group partner cannot clear the group of a locked survivor', () => {
  const { service, pageId } = setup();
  const [track] = pageOf(service).objectTracks;
  const locked = addLayer(service, pageId, track.id, 0, 1);
  const partner = addLayer(service, pageId, track.id, 2, 1);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: locked },
      { kind: 'layer', id: partner },
    ],
  });
  lockLayer(service, pageId, locked);
  const before = service.snapshot();
  assert.throws(
    () => service.execute({ type: 'layer.delete', pageId, layerId: partner }),
    /LOCKED_LAYER/,
  );
  assert.deepEqual(service.snapshot(), before);
});

test('batch static updates skip an object track that is read-only', () => {
  const { service, pageId } = setup();
  const [track] = pageOf(service).objectTracks;
  const layerId = addLayer(service, pageId, track.id, 0, 1);
  lockTrack(service, pageId, track.id);
  const before = service.snapshot();
  service.execute({
    type: 'layers.batchPatch',
    pageId,
    updates: [{ layerId, patch: { visible: false } }],
  });
  assert.deepEqual(service.snapshot(), before);
});

test('batch timing validates the final placements and supports an atomic swap', () => {
  const { service, pageId } = setup();
  const [track] = pageOf(service).objectTracks;
  const first = addLayer(service, pageId, track.id, 0, 1);
  const second = addLayer(service, pageId, track.id, 2, 1);
  const before = service.snapshot();
  service.execute({
    type: 'layers.batchPatch',
    pageId,
    updates: [
      { layerId: first, patch: { appearAt: 2 } },
      { layerId: second, patch: { appearAt: 0 } },
    ],
  });
  assert.equal(layerOf(service, first).appearAt, 2);
  assert.equal(layerOf(service, second).appearAt, 0);
  service.undo();
  assert.deepEqual(service.project.pages, before.pages);
});

test('layer.duplicate clones time, pose and content onto an adjacent front track in one undo step', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const source = addLayer(service, pageId, middleTrack, 2, 3);
  const partner = addLayer(service, pageId, backTrack, 0, 1);
  const front = addLayer(service, pageId, frontTrack, 0, 1);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: source,
    patch: {
      x: 123,
      y: 45,
      width: 300,
      height: 180,
      flipX: true,
      flipY: true,
      visible: false,
      enabled: false,
      text: '原稿正文',
      fontSize: 44,
      color: '#112233',
      align: 'center',
      crop: null,
      pivot: { x: 0.25, y: 0.75 },
      appearAt: 2.5,
      duration: 3.5,
    },
  });
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: source },
      { kind: 'layer', id: partner },
    ],
  });
  const groupId = layerOf(service, source).groupId;
  assert.ok(groupId);
  const beforeSource = structuredClone(layerOf(service, source));
  const beforePartner = structuredClone(layerOf(service, partner));
  const beforeFront = structuredClone(layerOf(service, front));
  const tracksBefore = pageOf(service).objectTracks.map((track) => track.id);
  const revision = service.project.revision;
  const cloneId = service.execute({ type: 'layer.duplicate', pageId, layerId: source }).id!;

  assert.notEqual(cloneId, source);
  const clone = layerOf(service, cloneId);
  const page = pageOf(service);
  assert.deepEqual(
    {
      type: clone.type,
      x: clone.x,
      y: clone.y,
      width: clone.width,
      height: clone.height,
      appearAt: clone.appearAt,
      duration: clone.duration,
      flipX: clone.flipX,
      flipY: clone.flipY,
      visible: clone.visible,
      enabled: clone.enabled,
      text: clone.text,
      fontSize: clone.fontSize,
      color: clone.color,
      align: clone.align,
      pivot: clone.pivot,
      effect: clone.effect,
    },
    {
      type: beforeSource.type,
      x: beforeSource.x,
      y: beforeSource.y,
      width: beforeSource.width,
      height: beforeSource.height,
      appearAt: beforeSource.appearAt,
      duration: beforeSource.duration,
      flipX: beforeSource.flipX,
      flipY: beforeSource.flipY,
      visible: beforeSource.visible,
      enabled: beforeSource.enabled,
      text: beforeSource.text,
      fontSize: beforeSource.fontSize,
      color: beforeSource.color,
      align: beforeSource.align,
      pivot: beforeSource.pivot,
      effect: beforeSource.effect,
    },
  );
  // A static copy starts clean: no inherited group and no inherited lock.
  assert.equal(clone.groupId, null);
  assert.equal(Boolean(clone.locked), false);
  // The copy lands on a fresh track directly in front of its source track and
  // nothing else is pushed in time.
  assert.notEqual(clone.trackId, beforeSource.trackId);
  assert.equal(page.objectTracks.length, tracksBefore.length + 1);
  const sourceIndex = page.objectTracks.findIndex((track) => track.id === beforeSource.trackId);
  assert.ok(sourceIndex > 0);
  assert.equal(page.objectTracks[sourceIndex - 1].id, clone.trackId);
  assert.deepEqual(
    page.objectTracks.filter((track) => track.id !== clone.trackId).map((track) => track.id),
    tracksBefore,
  );
  const order = page.layers.map((layer) => layer.id);
  // page.layers is back-to-front: the clone sits directly in front of the source
  // and every pre-existing layer keeps its rank.
  assert.deepEqual(order.slice(order.indexOf(source), order.indexOf(cloneId) + 1), [
    source,
    cloneId,
  ]);
  assert.deepEqual(
    order.filter((id) => id !== cloneId),
    [partner, source, front],
  );
  assert.deepEqual(layerOf(service, source), beforeSource);
  assert.deepEqual(layerOf(service, partner), beforePartner);
  assert.deepEqual(layerOf(service, front), beforeFront);
  assert.equal(service.project.revision, revision + 1);
  const reopened = reopen(service.project);
  assert.deepEqual(
    reopened.pages[0].layers.find((layer) => layer.id === cloneId),
    clone,
  );
  assert.equal(reopened.pages[0].objectTracks.length, page.objectTracks.length);

  service.undo();
  assert.deepEqual(
    pageOf(service).objectTracks.map((track) => track.id),
    tracksBefore,
  );
  assert.deepEqual(
    pageOf(service).layers.map((layer) => layer.id),
    [partner, source, front],
  );
  assert.equal(
    pageOf(service).layers.some((layer) => layer.id === cloneId),
    false,
  );
  assert.deepEqual(layerOf(service, source), beforeSource);
});

test('layer.duplicate refuses locked members and unknown targets without dirtying the project', () => {
  const { service, pageId } = setup();
  const [frontTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map(
    (track) => track.id,
  );
  const lockMember = addLayer(service, pageId, middleTrack, 0, 1);
  const trackMember = addLayer(service, pageId, backTrack, 0, 1);
  const plain = addLayer(service, pageId, frontTrack, 0, 1);
  lockLayer(service, pageId, lockMember);
  lockTrack(service, pageId, backTrack);
  const before = service.snapshot();
  const revision = service.project.revision;
  for (const [layerId, pattern] of [
    [lockMember, /LOCKED_LAYER/],
    [trackMember, /LOCKED_TRACK/],
    ['missing-layer', /图层不存在/],
  ] as const) {
    assert.throws(() => service.execute({ type: 'layer.duplicate', pageId, layerId }), pattern);
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.project.revision, revision);
  }
  assert.throws(
    () => service.execute({ type: 'layer.duplicate', pageId: 'missing-page', layerId: plain }),
    /页面不存在/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'layer.duplicate',
        pageId,
        layerId: plain,
        at: 1,
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('lock consistency: direct layer.patch, track.reorder, track delete, paste and image textStyle', () => {
  const { service, pageId } = setup();
  const [topTrack, middleTrack, backTrack] = pageOf(service).objectTracks.map((track) => track.id);
  const lockedSelf = addLayer(service, pageId, topTrack, 0, 2);
  const onLockedTrack = addLayer(service, pageId, backTrack, 0, 2);
  lockLayer(service, pageId, lockedSelf);
  lockTrack(service, pageId, backTrack);

  // Direct layer.patch refuses static geometry edits on a locked track...
  assert.throws(
    () =>
      service.execute({ type: 'layer.patch', pageId, layerId: onLockedTrack, patch: { x: 42 } }),
    /LOCKED_TRACK/,
  );
  // ...while keeping playback switch (`enabled`) reachable.
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: onLockedTrack,
    patch: { enabled: false },
  });
  assert.equal(layerOf(service, onLockedTrack).enabled, false);

  // An unlocked object track containing a self-locked layer cannot be deleted or reordered.
  assert.equal(canDeleteTimelineTrack(pageOf(service), 'object', topTrack), false);
  assert.equal(canDeleteTimelineTrack(pageOf(service), 'object', middleTrack), true);
  assert.throws(
    () =>
      service.execute({
        type: 'track.reorder',
        pageId,
        group: 'object',
        trackId: topTrack,
        toIndex: 1,
      }),
    /LOCKED_LAYER/,
  );

  // Clipboard paste planner rejects shifting a self-locked layer, and pasting a copied
  // locked layer onto free space clears `locked` just like layer.duplicate.
  const clip = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: lockedSelf },
  ])!;
  const blocked = planClipboardPaste(pageOf(service), clip, 0);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.reason, 'LOCKED_LAYER');
  const pastedId = service.execute({ type: 'clips.paste', pageId, at: 5, clipboard: clip }).id!;
  assert.equal(layerOf(service, pastedId).locked, false);

  // Image layers reject non-null textStyle in both command and schema validation.
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'img-lock-test',
      name: '图.png',
      kind: 'image',
      path: 'assets/img-lock-test.png',
      mime: 'image/png',
    },
  });
  const imgId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'img-lock-test',
    trackId: middleTrack,
    at: 0,
    duration: 2,
  }).id!;
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId: imgId,
        patch: { textStyle: { fontWeight: 'bold' } },
      }),
    /TEXT_STYLE_REQUIRES_TEXT/,
  );
  const bad = service.snapshot();
  bad.pages[0].layers.find((item) => item.id === imgId)!.textStyle = { fontWeight: 'bold' };
  assert.throws(() => validateProject(bad), /TEXT_STYLE_REQUIRES_TEXT/);

  // Reordering a layer off a hidden track onto an overlapping target track keeps it hidden.
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: middleTrack,
    patch: { visible: false },
  });
  service.execute({ type: 'layer.reorder', pageId, layerId: imgId, targetIndex: 2 });
  const movedTrack = pageOf(service).objectTracks.find(
    (track) => track.id === layerOf(service, imgId).trackId,
  )!;
  assert.equal(movedTrack.visible, false);
});
