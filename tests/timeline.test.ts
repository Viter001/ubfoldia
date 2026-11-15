import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type Asset,
  type Command,
  type Layer,
} from '../src/core/project.ts';
import {
  DEFAULT_PIVOT,
  SoundSchedule,
  layerPlaybackState,
  layerVisibleAt,
  pagePlaybackDuration,
  sampleMotion,
  setMotionTranslationAt,
  trackStartSeconds,
} from '../src/core/timeline.ts';

const imageAsset: Asset = {
  id: 'image-1',
  name: '手臂',
  kind: 'image',
  path: 'assets/image-1.png',
  mime: 'image/png',
  width: 2000,
  height: 1000,
};

const audioAsset: Asset = {
  id: 'audio-1',
  name: '配音',
  kind: 'audio',
  path: 'assets/audio-1.mp3',
  mime: 'audio/mpeg',
  duration: 12,
};

function legacyProject() {
  return {
    schemaVersion: 1,
    id: 'legacy-project',
    name: '旧工程',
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
        music: { assetId: 'audio-1', volume: 0.6 },
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [
      {
        id: 'audio-1',
        name: 'music.mp3',
        kind: 'audio',
        path: 'assets/audio-1.mp3',
        mime: 'audio/mpeg',
        duration: 12,
      },
    ],
  };
}

function pageService() {
  const service = new CommandService(createProject('时间轴', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: imageAsset });
  service.execute({ type: 'asset.add', asset: audioAsset });
  return { service, pageId };
}

test('old projects receive timeline, crop and pivot defaults and survive a JSON round trip', () => {
  const project = validateProject(legacyProject());
  const layer = project.pages[0].layers[0];
  assert.equal(layer.appearAt, 0);
  assert.equal(layer.crop, null);
  assert.deepEqual(layer.pivot, { x: 0.5, y: 0.5 });
  assert.equal(layer.motion, null);
  assert.equal(layer.opacity, null);
  assert.equal(project.pages[0].music?.startAt, 0);
  assert.equal(project.pages[0].voice, null);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('legacy motion projects receive an empty scale track', () => {
  const input = legacyProject();
  const layer = input.pages[0].layers[0] as Record<string, unknown>;
  layer.type = 'text';
  layer.motion = {
    delay: 0,
    duration: 1,
    rotation: [{ at: 0, angle: 0 }],
    translate: [],
  };
  const project = validateProject(input);
  assert.deepEqual(project.pages[0].layers[0].motion?.scale, []);
});

test('layer patches save appearance, crop, pivot and motion with undo', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: imageAsset.id,
  }).id!;
  const motion: NonNullable<Layer['motion']> = {
    delay: 0.5,
    duration: 2,
    rotation: [
      { at: 0, angle: 0 },
      { at: 2, angle: 90 },
    ],
    translate: [
      { at: 0, x: 0, y: 0 },
      { at: 2, x: 120, y: 40 },
    ],
    scale: [
      { at: 0, value: 1 },
      { at: 2, value: 1.5 },
    ],
  };
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      appearAt: 2.5,
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 },
      pivot: { x: 0.25, y: 0.75 },
      motion,
    },
  });
  const saved = service.snapshot().pages[0].layers[0];
  assert.equal(saved.appearAt, 2.5);
  assert.deepEqual(saved.crop, { x: 0.1, y: 0.2, width: 0.8, height: 0.5 });
  assert.deepEqual(saved.pivot, { x: 0.25, y: 0.75 });
  assert.deepEqual(saved.motion, motion);
  assert.deepEqual(
    validateProject(JSON.parse(JSON.stringify(service.snapshot()))),
    service.snapshot(),
  );

  service.undo();
  const undone = service.snapshot().pages[0].layers[0];
  assert.equal(undone.appearAt, 0);
  assert.equal(undone.crop, null);
  assert.deepEqual(undone.pivot, DEFAULT_PIVOT);
  assert.equal(undone.motion, null);
});

test('crop is rejected for text layers and outside the source image', () => {
  const { service, pageId } = pageService();
  const textId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId: textId,
        patch: { crop: { x: 0, y: 0, width: 1, height: 1 } },
      }),
    /INVALID_CROP/,
  );
  const imageId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: imageAsset.id,
  }).id!;
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId: imageId,
        patch: { crop: { x: 0.9, y: 0, width: 0.2, height: 1 } },
      }),
    /INVALID_CROP/,
  );
  assert.equal(service.project.pages[0].layers.find((item) => item.id === imageId)!.crop, null);
});

test('motion and page audio timing reject values outside the contract', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  for (const motion of [
    { delay: 0, duration: 1, rotation: [{ at: 2, angle: 90 }], translate: [], scale: [] },
    {
      delay: 0,
      duration: 1,
      rotation: [
        { at: 0.5, angle: 0 },
        { at: 0.5, angle: 90 },
      ],
      translate: [],
      scale: [],
    },
    { delay: 0, duration: 1, rotation: [], translate: [], scale: [] },
  ]) {
    assert.throws(
      () =>
        service.execute({
          type: 'layer.patch',
          pageId,
          layerId,
          patch: { motion },
        }),
      /INVALID_COMMAND/,
    );
  }
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { opacity: { value: 1.2 } },
      }),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: {
          motion: {
            delay: 0,
            duration: 1,
            rotation: [],
            translate: [],
            scale: [{ at: 2, value: 2 }],
          },
        },
      }),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'page.patch',
        pageId,
        patch: { music: { assetId: audioAsset.id, volume: 0.5, startAt: -1 } },
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('page audio tracks keep their start offset and default to zero', () => {
  const { service, pageId } = pageService();
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { music: { assetId: audioAsset.id, volume: 0.5, startAt: 1.5 } },
  });
  assert.equal(service.project.pages[0].music?.startAt, 1.5);
  assert.equal(trackStartSeconds(service.project.pages[0].music), 1.5);
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { voice: { assetId: audioAsset.id, volume: 0.9 } },
  });
  assert.equal(service.project.pages[0].voice?.startAt, 0);
  assert.equal(trackStartSeconds(service.project.pages[0].voice), 0);
  assert.equal(trackStartSeconds(null), 0);
});

const motion = {
  delay: 1,
  duration: 2,
  rotation: [
    { at: 0, angle: 0 },
    { at: 1, angle: 30 },
    { at: 2, angle: 90 },
  ],
  translate: [
    { at: 0, x: 0, y: 0 },
    { at: 2, x: 100, y: 50 },
  ],
  scale: [],
};

test('motion sampling holds the base state before delay and the last frame after the end', () => {
  assert.deepEqual(sampleMotion(null, 5), {
    angle: 0,
    x: 0,
    y: 0,
    scale: 1,
    active: false,
    done: false,
  });
  assert.deepEqual(sampleMotion(motion, 0.5), {
    angle: 0,
    x: 0,
    y: 0,
    scale: 1,
    active: false,
    done: false,
  });
  assert.deepEqual(sampleMotion(motion, 2), {
    angle: 30,
    x: 50,
    y: 25,
    scale: 1,
    active: true,
    done: false,
  });
  assert.deepEqual(sampleMotion(motion, 4), {
    angle: 90,
    x: 100,
    y: 50,
    scale: 1,
    active: false,
    done: true,
  });
});

test('motion tracks interpolate independently and single keyframes hold', () => {
  const mixed = {
    delay: 0,
    duration: 4,
    rotation: [
      { at: 0, angle: 10 },
      { at: 4, angle: 50 },
    ],
    translate: [
      { at: 0, x: 0, y: 0 },
      { at: 1, x: 20, y: 0 },
      { at: 4, x: 80, y: 0 },
    ],
    scale: [
      { at: 0, value: 0.5 },
      { at: 4, value: 1.5 },
    ],
  };
  assert.deepEqual(sampleMotion(mixed, 1), {
    angle: 20,
    x: 20,
    y: 0,
    scale: 0.75,
    active: true,
    done: false,
  });
  assert.deepEqual(sampleMotion(mixed, 2), {
    angle: 30,
    x: 40,
    y: 0,
    scale: 1,
    active: true,
    done: false,
  });
  const held = {
    delay: 0,
    duration: 2,
    rotation: [{ at: 0, angle: 12 }],
    translate: [{ at: 0, x: 9, y: 8 }],
    scale: [{ at: 0, value: 2 }],
  };
  assert.deepEqual(sampleMotion(held, 1), {
    angle: 12,
    x: 9,
    y: 8,
    scale: 2,
    active: true,
    done: false,
  });
});

test('paused position editing updates only the current motion keyframe', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion } });
  const before = service.project.pages[0].layers[0].motion!;
  const updated = setMotionTranslationAt(before, 1.5, 44, 22);
  assert.deepEqual(
    updated.translate.map((key) => [key.at, key.x, key.y]),
    [
      [0, 0, 0],
      [1.5, 44, 22],
      [2, 100, 50],
    ],
  );
  assert.deepEqual(updated.rotation, before.rotation);
  assert.deepEqual(updated.scale, before.scale);
  assert.equal(updated.duration, before.duration);
  assert.equal(before.translate.length, 2);
});

test('layer visibility starts at appearAt and playback state combines motion', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { appearAt: 2, motion },
  });
  const layer = service.project.pages[0].layers[0];
  assert.equal(layerVisibleAt(layer, 1.9), false);
  assert.equal(layerVisibleAt(layer, 2), true);
  // Motion delay counts from the layer's appearance, not from page entry.
  assert.deepEqual(layerPlaybackState(layer, 2.5), {
    visible: true,
    angle: 0,
    x: 0,
    y: 0,
    scale: 1,
    active: false,
    done: false,
  });
  const state = layerPlaybackState(layer, 4.5);
  assert.equal(state.visible, true);
  assert.equal(state.angle, 60);
  assert.equal(state.x, 75);
  assert.equal(state.y, 37.5);
  assert.equal(state.scale, 1);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { visible: false } });
  assert.equal(layerVisibleAt(service.project.pages[0].layers[0], 99), false);
});

test('page playback duration follows scene motion and voice, not looping music', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { appearAt: 3, motion },
  });
  service.execute({
    type: 'page.patch',
    pageId,
    patch: {
      voice: { assetId: audioAsset.id, volume: 1, startAt: 4 },
      music: { assetId: audioAsset.id, volume: 0.5, startAt: 1 },
    },
  });
  // 4s voice start + 12s asset duration = 16; scene motion ends at 3 + 1 + 2 = 6.
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 16);
  service.execute({ type: 'page.patch', pageId, patch: { voice: null } });
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 6);
});

test('sound timers can be disposed on navigation without firing', async () => {
  const schedule = new SoundSchedule();
  let fired = 0;
  schedule.after(0.02, () => {
    fired += 1;
  });
  assert.equal(schedule.pending, 1);
  schedule.dispose();
  assert.equal(schedule.pending, 0);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fired, 0);
  schedule.after(0, () => {
    fired += 1;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fired, 0);
});

test('sound timers run once and clear themselves', async () => {
  const schedule = new SoundSchedule();
  let fired = 0;
  schedule.after(0.01, () => {
    fired += 1;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fired, 1);
  assert.equal(schedule.pending, 0);
  schedule.dispose();
});
