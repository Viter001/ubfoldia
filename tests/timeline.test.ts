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
  motionLocalTimeAt,
  motionPageTime,
  pagePlaybackDuration,
  sampleMotion,
  setMotionRotationAt,
  setMotionScaleAt,
  setMotionTranslationAt,
  trackStartSeconds,
} from '../src/core/timeline.ts';
import {
  audioClipPlayable,
  audioTrackGap,
  canDeleteTimelineTrack,
  DEFAULT_CLIP_SECONDS,
  deleteTimelineTrack,
  layersOnTrack,
  pageExtent,
  trackGap,
} from '../src/core/timeline-model.ts';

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
  assert.equal(layer.duration, null);
  assert.equal(layer.crop, null);
  assert.deepEqual(layer.pivot, { x: 0.5, y: 0.5 });
  assert.equal(layer.motion, null);
  assert.equal(layer.opacity, null);
  const page = project.pages[0];
  assert.equal(page.objectTracks.length, 3);
  assert.equal(page.audioTracks.length, 3);
  assert.equal(page.music, null);
  assert.equal(page.voice, null);
  assert.equal(page.audioClips.length, 1);
  assert.equal(page.audioClips[0].assetId, 'audio-1');
  assert.equal(page.audioClips[0].trackId, page.audioTracks[0].id);
  assert.equal(page.audioClips[0].startAt, 0);
  assert.equal(page.audioClips[0].duration, 12);
  assert.equal(page.audioClips[0].loop, true);
  assert.equal(page.audioClips[0].volume, 0.6);
  assert.equal(page.layers[0].trackId, page.objectTracks[0].id);
  assert.equal(layer.enabled, true);
  assert.equal(layer.groupId, null);
  assert.deepEqual(page.markers, []);
  assert.equal(page.audioClips[0].enabled, true);
  assert.equal(page.audioClips[0].groupId, null);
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

test('page audio patches migrate onto saved generic audio tracks', () => {
  const { service, pageId } = pageService();
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { music: { assetId: audioAsset.id, volume: 0.5, startAt: 1.5 } },
  });
  const page = service.project.pages[0];
  assert.equal(page.music, null);
  const music = page.audioClips.find((clip) => clip.trackId === page.audioTracks[0].id)!;
  assert.equal(music.startAt, 1.5);
  assert.equal(music.loop, true);
  assert.equal(music.volume, 0.5);
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { voice: { assetId: audioAsset.id, volume: 0.9 } },
  });
  const voice = service.project.pages[0].audioClips.find(
    (clip) => clip.trackId === service.project.pages[0].audioTracks[1].id,
  )!;
  assert.equal(voice.startAt, 0);
  assert.equal(voice.loop, false);
  assert.equal(voice.volume, 0.9);
  assert.equal(trackStartSeconds({ assetId: audioAsset.id, volume: 0.9, startAt: 1.5 }), 1.5);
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
    patch: { appearAt: 3, duration: 3, motion },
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

test('muting and unmuting a track changes preview completion without trimming the clip', () => {
  const { service, pageId } = pageService();
  service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0, duration: 2 });
  const trackId = service.project.pages[0].audioTracks[0].id;
  service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    trackId,
    at: 8,
    duration: 12,
  });
  const duration = () => pagePlaybackDuration(service.project, service.project.pages[0]);
  assert.equal(duration(), 20);
  service.execute({ type: 'track.patch', pageId, group: 'audio', trackId, patch: { muted: true } });
  assert.equal(duration(), 2);
  assert.equal(pageExtent(service.project.pages[0]), 20);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId,
    patch: { muted: false },
  });
  assert.equal(duration(), 20);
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

test('a fresh page starts with three object and three audio tracks', () => {
  const { service, pageId } = pageService();
  const page = service.project.pages.find((item) => item.id === pageId)!;
  assert.equal(page.objectTracks.length, 3);
  assert.equal(page.audioTracks.length, 3);
  assert.deepEqual(
    page.audioTracks.map((track) => track.muted),
    [false, false, false],
  );
  assert.deepEqual(
    page.objectTracks.map((track) => track.visible),
    [true, true, true],
  );
  assert.equal(page.layers.length, 0);
});

test('new object tracks join the top, audio tracks join the bottom', () => {
  const { service, pageId } = pageService();
  const before = service.project.pages[0];
  const oldTop = before.objectTracks[0].id;
  const oldBottomAudio = before.audioTracks[2].id;
  const objectTrackId = service.execute({ type: 'track.add', pageId, group: 'object' }).id!;
  const audioTrackId = service.execute({ type: 'track.add', pageId, group: 'audio' }).id!;
  const page = service.project.pages[0];
  assert.equal(page.objectTracks[0].id, objectTrackId);
  assert.notEqual(page.objectTracks[0].id, oldTop);
  assert.equal(page.objectTracks.length, 4);
  assert.equal(page.audioTracks[3].id, audioTrackId);
  assert.notEqual(page.audioTracks[3].id, oldBottomAudio);
  assert.equal(page.audioTracks.length, 4);
});

test('insert keeps the playhead second, finds another track, then grows the top track', () => {
  const { service, pageId } = pageService();
  const ids: string[] = [];
  for (let index = 0; index < 4; index += 1)
    ids.push(
      service.execute({
        type: 'layer.add',
        pageId,
        kind: 'text',
        at: 4,
        trackId: index === 0 ? service.project.pages[0].objectTracks[0].id : undefined,
      }).id!,
    );
  const page = service.project.pages[0];
  const clips = page.layers.filter((layer) => ids.includes(layer.id));
  assert.equal(clips.length, 4);
  for (const clip of clips) {
    assert.equal(clip.appearAt, 4);
    assert.equal(clip.duration, DEFAULT_CLIP_SECONDS);
  }
  // The requested track was occupied, so the next free tracks accepted the
  // clips; the fourth found no room and opened a new front-most track.
  assert.equal(new Set(clips.map((clip) => clip.trackId)).size, 4);
  assert.equal(page.objectTracks.length, 4);
  assert.equal(page.objectTracks[0].id, clips[3].trackId);
});

test('a new image or text clip defaults to five seconds; legacy clips stay open-ended', () => {
  const { service, pageId } = pageService();
  const textId = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 1 }).id!;
  const imageId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: imageAsset.id,
    at: 7,
  }).id!;
  const page = service.project.pages[0];
  assert.equal(page.layers.find((layer) => layer.id === textId)!.duration, 5);
  assert.equal(page.layers.find((layer) => layer.id === imageId)!.duration, 5);
  assert.equal(layerVisibleAt(page.layers.find((layer) => layer.id === textId)!, 5.9), true);
  assert.equal(layerVisibleAt(page.layers.find((layer) => layer.id === textId)!, 6.1), false);
  const legacy = validateProject(legacyProject()).pages[0].layers[0];
  assert.equal(legacy.duration, null);
  assert.equal(layerVisibleAt(legacy, 999), true);
});

test('track gaps clamp same-track moves and trims at neighbours', () => {
  const { service, pageId } = pageService();
  const page0 = service.project.pages[0];
  const trackId = page0.objectTracks[0].id;
  const a = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 3,
    trackId,
  }).id!;
  const b = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 4,
    duration: 2,
    trackId,
  }).id!;
  const page = service.project.pages[0];
  const gap = trackGap(page, trackId, b, 4, 6, 8)!;
  assert.equal(gap.start, 3);
  assert.equal(gap.end, Number.POSITIVE_INFINITY);
  assert.equal(layersOnTrack(page, trackId).length, 2);
  // A trims its right edge back to the start of B without moving B.
  service.execute({ type: 'layer.patch', pageId, layerId: a, patch: { duration: 3 } });
  assert.equal(service.project.pages[0].layers.find((layer) => layer.id === b)!.appearAt, 4);
  // B can move left only as far as A's end.
  assert.equal(Math.max(gap.start, 0), 3);
});

test('cross-track drops and layer-list moves relocate the selected clip', () => {
  const { service, pageId } = pageService();
  const tracks = service.project.pages[0].objectTracks;
  const front = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    trackId: tracks[0].id,
  }).id!;
  const back = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    trackId: tracks[1].id,
  }).id!;
  const page = service.project.pages[0];
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    [back, front],
    'the lower track renders first',
  );
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: front,
    patch: { trackId: tracks[2].id },
  });
  const dropped = service.project.pages[0];
  assert.equal(dropped.layers.find((layer) => layer.id === front)!.trackId, tracks[2].id);
  assert.deepEqual(
    dropped.layers.map((layer) => layer.id),
    [front, back],
    'the moved clip follows its new lower band',
  );
  service.execute({ type: 'layer.move', pageId, layerId: back, delta: 1 });
  const moved = service.project.pages[0];
  assert.equal(moved.layers.find((layer) => layer.id === back)!.trackId, tracks[0].id);
  assert.deepEqual(
    moved.objectTracks.map((t) => t.id),
    tracks.map((t) => t.id),
  );
});

test('locked tracks refuse insert, trim, cross-track move and delete', () => {
  const { service, pageId } = pageService();
  const page0 = service.project.pages[0];
  const trackId = page0.objectTracks[0].id;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0, trackId }).id!;
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId,
    patch: { locked: true },
  });
  const second = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 8,
    trackId,
  }).id!;
  assert.notEqual(
    service.project.pages[0].layers.find((layer) => layer.id === second)!.trackId,
    trackId,
    'insert skips the locked preferred track instead of entering it',
  );
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { appearAt: 2 },
      }),
    /LOCKED_TRACK/,
  );
  assert.throws(() => service.execute({ type: 'layer.delete', pageId, layerId }), /LOCKED_TRACK/);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId,
    patch: { visible: false },
  });
  assert.equal(service.project.pages[0].objectTracks[0].visible, false);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId,
    patch: { visible: true, locked: false },
  });
  assert.equal(service.project.pages[0].objectTracks[0].visible, true);
});

test('audio clips save start, trim, loop, cross-track and mute state', () => {
  const { service, pageId } = pageService();
  const page0 = service.project.pages[0];
  const firstTrack = page0.audioTracks[0].id;
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 2,
    duration: 4,
    trackId: firstTrack,
    loop: true,
    volume: 0.4,
  }).id!;
  let page = service.project.pages[0];
  let clip = page.audioClips.find((item) => item.id === clipId)!;
  assert.deepEqual(
    [clip.trackId, clip.startAt, clip.duration, clip.loop, clip.volume],
    [firstTrack, 2, 4, true, 0.4],
  );
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: { startAt: 3, duration: 2, offset: 1, trackId: page.audioTracks[1].id },
  });
  page = service.project.pages[0];
  clip = page.audioClips.find((item) => item.id === clipId)!;
  assert.equal(clip.trackId, page.audioTracks[1].id);
  assert.equal(clip.startAt, 3);
  assert.equal(clip.duration, 2);
  assert.equal(clip.offset, 1);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: page.audioTracks[1].id,
    patch: { muted: true },
  });
  assert.equal(service.project.pages[0].audioTracks[1].muted, true);
  const pageBox = service.project.pages[0];
  assert.equal(audioTrackGap(pageBox, pageBox.audioTracks[1].id, clipId, 3, 5)!.start, 0);
  service.execute({ type: 'audio.delete', pageId, clipId });
  assert.equal(service.project.pages[0].audioClips.length, 0);
});

test('looping audio is ambient for completion; one-shot cues end the page clock', () => {
  const { service, pageId } = pageService();
  const loops = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 0,
    duration: 20,
    loop: true,
  }).id!;
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 0);
  service.execute({ type: 'audio.patch', pageId, clipId: loops, patch: { loop: false } });
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 20);
});

test('a timeline edit is one undo step and restores the previous tracks', () => {
  const { service, pageId } = pageService();
  service.execute({ type: 'track.add', pageId, group: 'object' });
  service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 1,
    duration: 3,
  });
  assert.equal(service.project.pages[0].objectTracks.length, 4);
  assert.equal(service.project.pages[0].audioClips.length, 1);
  service.undo();
  assert.equal(service.project.pages[0].objectTracks.length, 4);
  assert.equal(service.project.pages[0].audioClips.length, 0);
  service.undo();
  assert.equal(service.project.pages[0].objectTracks.length, 3);
});

test('deleting an object track drops its clips and survives a reopen', () => {
  const { service, pageId } = pageService();
  const tracks = service.project.pages[0].objectTracks.map((track) => track.id);
  const kept = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 2,
    trackId: tracks[0],
  }).id!;
  const goneA = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 2,
    trackId: tracks[1],
  }).id!;
  const goneB = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: imageAsset.id,
    at: 4,
    duration: 2,
    trackId: tracks[1],
  }).id!;
  const page = service.project.pages[0];
  assert.equal(canDeleteTimelineTrack(page, 'object', tracks[1]), true);
  const result = deleteTimelineTrack(page, 'object', tracks[1]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.removedClipIds, [goneA, goneB]);
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    [tracks[0], tracks[2]],
  );
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    [kept],
  );
  // Reopening must not re-assign the orphans or regenerate the default tracks.
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.deepEqual(reopened, service.project);
  assert.equal(reopened.pages[0].objectTracks.length, 2);
});

test('deleting an audio track drops only its clips and survives a reopen', () => {
  const { service, pageId } = pageService();
  const tracks = service.project.pages[0].audioTracks.map((track) => track.id);
  const gone = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 0,
    duration: 3,
    trackId: tracks[0],
  }).id!;
  const kept = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 0,
    duration: 2,
    trackId: tracks[1],
  }).id!;
  const page = service.project.pages[0];
  const result = deleteTimelineTrack(page, 'audio', tracks[0]);
  assert.deepEqual(result, { ok: true, removedClipIds: [gone] });
  assert.deepEqual(
    page.audioTracks.map((track) => track.id),
    [tracks[1], tracks[2]],
  );
  assert.deepEqual(
    page.audioClips.map((clip) => clip.id),
    [kept],
  );
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.deepEqual(reopened, service.project);
  assert.equal(reopened.pages[0].audioTracks.length, 2);
});

test('locked tracks, the last track and unknown ids refuse deletion', () => {
  const { service, pageId } = pageService();
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: service.project.pages[0].objectTracks[0].id,
    patch: { locked: true },
  });
  const ids = service.project.pages[0].objectTracks.map((track) => track.id);
  let page = service.project.pages[0];
  assert.equal(canDeleteTimelineTrack(page, 'object', ids[0]), false);
  assert.deepEqual(deleteTimelineTrack(page, 'object', ids[0]), {
    ok: false,
    reason: 'LOCKED_TRACK',
    removedClipIds: [],
  });
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    ids,
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[0],
    patch: { locked: false },
  });
  page = service.project.pages[0];
  assert.equal(deleteTimelineTrack(page, 'object', ids[1]).ok, true);
  page = service.project.pages[0];
  assert.equal(deleteTimelineTrack(page, 'object', ids[2]).ok, true);
  page = service.project.pages[0];
  assert.equal(page.objectTracks.length, 1);
  assert.equal(canDeleteTimelineTrack(page, 'object', ids[0]), false);
  assert.deepEqual(deleteTimelineTrack(page, 'object', ids[0]), {
    ok: false,
    reason: 'LAST_TRACK',
    removedClipIds: [],
  });
  assert.equal(canDeleteTimelineTrack(page, 'object', 'missing-track'), false);
  assert.deepEqual(deleteTimelineTrack(page, 'object', 'missing-track'), {
    ok: false,
    reason: 'INVALID_TRACK',
    removedClipIds: [],
  });
  assert.deepEqual(deleteTimelineTrack(page, 'audio', 'missing-track'), {
    ok: false,
    reason: 'INVALID_TRACK',
    removedClipIds: [],
  });
  // One surviving track means reopening never regenerates the default three.
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.equal(reopened.pages[0].objectTracks.length, 1);
  assert.equal(reopened.pages[0].objectTracks[0].id, ids[0]);
  assert.equal(reopened.pages[0].audioTracks.length, 3);
});

test('the track.delete command removes clips and undoes as one step', () => {
  const { service, pageId } = pageService();
  const objectTrackId = service.project.pages[0].objectTracks[1].id;
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 2,
    trackId: objectTrackId,
  }).id!;
  const audioTrackId = service.project.pages[0].audioTracks[2].id;
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 0,
    duration: 2,
    trackId: audioTrackId,
  }).id!;
  service.execute({ type: 'track.delete', pageId, group: 'object', trackId: objectTrackId });
  let page = service.project.pages[0];
  assert.equal(page.objectTracks.length, 2);
  assert.equal(
    page.layers.some((layer) => layer.id === layerId),
    false,
  );
  service.execute({ type: 'track.delete', pageId, group: 'audio', trackId: audioTrackId });
  page = service.project.pages[0];
  assert.equal(page.audioTracks.length, 2);
  assert.equal(
    page.audioClips.some((clip) => clip.id === clipId),
    false,
  );
  service.undo();
  page = service.project.pages[0];
  assert.equal(page.audioTracks.length, 3);
  assert.equal(
    page.audioClips.some((clip) => clip.id === clipId),
    true,
  );
  service.undo();
  page = service.project.pages[0];
  assert.equal(page.objectTracks.length, 3);
  assert.equal(
    page.layers.some((layer) => layer.id === layerId),
    true,
  );
  const lockedId = page.objectTracks[0].id;
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: lockedId,
    patch: { locked: true },
  });
  assert.throws(
    () => service.execute({ type: 'track.delete', pageId, group: 'object', trackId: lockedId }),
    /LOCKED_TRACK/,
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: lockedId,
    patch: { locked: false },
  });
  for (const id of service.project.pages[0].objectTracks.slice(1).map((track) => track.id))
    service.execute({ type: 'track.delete', pageId, group: 'object', trackId: id });
  assert.throws(
    () =>
      service.execute({
        type: 'track.delete',
        pageId,
        group: 'object',
        trackId: service.project.pages[0].objectTracks[0].id,
      }),
    /LAST_TRACK/,
  );
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.equal(reopened.pages[0].objectTracks.length, 1);
});
test('millisecond keyframes follow the clip and stay exact after reopen', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 2,
    duration: 5,
  }).id!;
  const base: NonNullable<Layer['motion']> = {
    delay: 0,
    duration: 5,
    rotation: [],
    translate: [{ at: 0, x: 0, y: 0 }],
    scale: [],
  };
  const translated = setMotionTranslationAt(base, 0.375, 12, 34);
  const rotated = setMotionRotationAt(translated, 0.375, 45);
  const scaled = setMotionScaleAt(rotated, 0.375, 1.25);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion: scaled } });
  let layer = service.project.pages[0].layers.find((item) => item.id === layerId)!;
  assert.equal(motionLocalTimeAt(layer, 2.375), 0.375);
  assert.equal(motionLocalTimeAt(layer, 1.999), null);
  assert.equal(motionLocalTimeAt(layer, 8), null);
  assert.equal(motionPageTime(layer, 0.375), 2.375);
  assert.deepEqual(layer.motion!.translate, [
    { at: 0, x: 0, y: 0 },
    { at: 0.375, x: 12, y: 34 },
  ]);
  assert.deepEqual(layer.motion!.rotation, [{ at: 0.375, angle: 45 }]);
  assert.deepEqual(layer.motion!.scale, [{ at: 0.375, value: 1.25 }]);
  // The same millisecond replaces; a neighbouring millisecond stays a new key.
  const same = setMotionTranslationAt(layer.motion!, 0.3754, 20, 30);
  assert.equal(same.translate.length, 2);
  assert.deepEqual(same.translate[1], { at: 0.375, x: 20, y: 30 });
  const apart = setMotionTranslationAt(layer.motion!, 0.376, 1, 2);
  assert.equal(apart.translate.length, 3);
  // Moving the clip carries the keyframes along; nothing inside motion changes.
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { appearAt: 5 } });
  layer = service.project.pages[0].layers.find((item) => item.id === layerId)!;
  assert.equal(layer.motion!.translate[1].at, 0.375);
  assert.equal(motionPageTime(layer, 0.375), 5.375);
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.deepEqual(
    reopened.pages[0].layers.find((item) => item.id === layerId)!.motion,
    layer.motion,
  );
});

test('page markers keep their page time through clip moves and reopen', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 2,
    duration: 3,
  }).id!;
  const markerId = service.execute({ type: 'marker.add', pageId, at: 2.3754 }).id!;
  let page = service.project.pages[0];
  assert.deepEqual(page.markers, [
    { id: markerId, at: 2.375, label: '标记', color: '#ffd166', note: '' },
  ]);
  service.execute({
    type: 'marker.patch',
    pageId,
    markerId,
    patch: { label: '高潮', color: '#55d6be', note: '主角转身' },
  });
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { appearAt: 5 } });
  page = service.project.pages[0];
  assert.deepEqual(
    page.markers.map((marker) => [marker.at, marker.label, marker.color, marker.note]),
    [[2.375, '高潮', '#55d6be', '主角转身']],
  );
  // Markers are annotations: they do not stretch the page clock.
  assert.equal(pagePlaybackDuration(service.project, page), 8);
  assert.equal(pageExtent(page), 8);
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.deepEqual(reopened.pages[0].markers, service.project.pages[0].markers);
  service.execute({ type: 'marker.delete', pageId, markerId });
  assert.equal(service.project.pages[0].markers.length, 0);
  service.undo();
  assert.equal(service.project.pages[0].markers.length, 1);
  assert.throws(
    () =>
      service.execute({
        type: 'marker.patch',
        pageId,
        markerId: 'missing-marker',
        patch: { label: 'x' },
      }),
    /MARKER_NOT_FOUND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'marker.add',
        pageId,
        at: 1,
        color: 'red',
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('disabled clips keep their slot but drop out of playback as one undo', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 2,
  }).id!;
  const audioId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 1,
    duration: 4,
  }).id!;
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 5);
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [
      { kind: 'layer', id: layerId },
      { kind: 'audio', id: audioId },
    ],
    enabled: false,
  });
  let page = service.project.pages[0];
  const layer = page.layers.find((item) => item.id === layerId)!;
  assert.equal(layer.enabled, false);
  assert.equal(layerVisibleAt(layer, 1), false);
  // The disabled clip still occupies its slot, so the timeline does not shrink.
  assert.equal(pageExtent(page), 5);
  assert.equal(pagePlaybackDuration(service.project, page), 0);
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.equal(reopened.pages[0].layers[0].enabled, false);
  assert.equal(reopened.pages[0].audioClips[0].enabled, false);
  service.undo();
  page = service.project.pages[0];
  assert.equal(page.layers[0].enabled, true);
  assert.equal(page.audioClips[0].enabled, true);
  assert.equal(pagePlaybackDuration(service.project, page), 5);
});

test('audio playback combines the clip switch with track mute', () => {
  const { service, pageId } = pageService();
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 1,
    duration: 2,
  }).id!;
  let page = service.project.pages[0];
  assert.equal(audioClipPlayable(page, page.audioClips[0]), true);
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [{ kind: 'audio', id: clipId }],
    enabled: false,
  });
  page = service.project.pages[0];
  assert.equal(audioClipPlayable(page, page.audioClips[0]), false);
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [{ kind: 'audio', id: clipId }],
    enabled: true,
  });
  const trackId = service.project.pages[0].audioClips[0].trackId;
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId,
    patch: { muted: true },
  });
  assert.equal(
    audioClipPlayable(service.project.pages[0], service.project.pages[0].audioClips[0]),
    false,
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId,
    patch: { muted: false },
  });
  assert.equal(
    audioClipPlayable(service.project.pages[0], service.project.pages[0].audioClips[0]),
    true,
  );
});
