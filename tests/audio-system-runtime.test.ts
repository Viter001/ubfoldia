import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioPlaybackEngine,
  editorPreviewCue,
  globalAudioPreviewEnabled,
  pageLocalAudioClips,
  shouldUseWebAudio,
} from '../src/player/audio-engine.ts';
import {
  buildExportWork,
  collectRequiredCapabilities,
  usesOfflineReducedAudio,
  type ExportBook,
} from '../src/core/export-work.ts';
import { validateProject } from '../src/core/project.ts';
import { dbToGain, gainToDb } from '../src/core/audio-effects.ts';
import { toRuntimeProject } from '../src/player/book.ts';

const EXPORTED_AT = '2026-12-03T03:00:00.000Z';

function audioAsset(id: string, duration = 10) {
  return {
    id,
    name: id + '.wav',
    kind: 'audio' as const,
    path: 'assets/' + id + '.wav',
    mime: 'audio/wav',
    duration,
  };
}

function imageAsset(id: string) {
  return {
    id,
    name: id + '.png',
    kind: 'image' as const,
    path: 'assets/' + id + '.png',
    mime: 'image/png',
    width: 64,
    height: 64,
  };
}

function page(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    position: { x: 0, y: 0 },
    layers: [],
    exits: [],
    music: null,
    voice: null,
    transition: { type: 'none', duration: 0.5 },
    background: '#ffffff',
    ...extra,
  };
}

function clip(extra: Record<string, unknown> = {}) {
  return {
    id: 'clip-a',
    trackId: 'at-main',
    assetId: 'clip-audio',
    startAt: 0,
    duration: 2,
    offset: 0,
    volume: 0.8,
    loop: false,
    enabled: true,
    ...extra,
  };
}

/** Reachable A -> B -> C -> D plus an unreachable draft E. */
function exportFixture() {
  return {
    schemaVersion: 1,
    id: 'audio-export',
    name: '声音导出',
    revision: 4,
    width: 1280,
    height: 720,
    startPageId: 'page-a',
    audioCues: [
      {
        id: 'cue-bgm-a',
        name: '森林夜曲',
        channel: 'bgm',
        mode: 'play',
        assetId: 'bgm-a',
        volumeDb: -4,
        loop: true,
        fadeIn: 1,
        fadeOut: 2,
        crossfade: 3,
        x: 120,
        y: 80,
        width: 680,
        color: '#ffcc00',
      },
      {
        id: 'cue-stop',
        name: '淡出停止',
        channel: 'bgm',
        mode: 'stop',
        assetId: null,
        volumeDb: 0,
        loop: true,
        fadeIn: 0.4,
        fadeOut: 1.5,
        crossfade: 0.8,
        x: 10,
        y: 20,
        width: 320,
      },
      {
        id: 'cue-amb',
        name: '雨声',
        channel: 'ambience',
        mode: 'play',
        assetId: 'amb',
        x: 0,
        y: 0,
        width: 320,
      },
      {
        id: 'cue-unused',
        name: '未达草稿',
        channel: 'ambience',
        mode: 'play',
        assetId: 'amb-unused',
        x: 0,
        y: 0,
        width: 320,
      },
    ],
    pages: [
      page('page-a', '起点', {
        exits: [{ id: 'exit-a', label: '继续', target: 'page-b' }],
        audioTracks: [{ id: 'at-main', name: '主音乐', muted: false, solo: true, gainDb: -2 }],
        audioClips: [
          clip({
            gainDb: 2.5,
            fadeIn: { duration: 1, curve: 'equal-power' },
            fadeOut: { duration: 0.5, curve: 'linear' },
            pan: -0.4,
            filter: { type: 'muffled', mix: 0.6, enabled: true },
            audioEffects: {
              gainKeyframes: [
                { time: 0, value: -6, easing: 'linear' },
                { time: 2, value: 0, easing: 'linear' },
              ],
              panKeyframes: [
                { time: 0, value: 0 },
                { time: 1, value: 0.5 },
              ],
            },
          }),
        ],
        globalAudio: { bgm: { cueId: 'cue-bgm-a' } },
      }),
      page('page-b', '岔路', {
        exits: [{ id: 'exit-b', label: '继续', target: 'page-c' }],
        globalAudio: { bgm: { override: 'duck', duckDb: -8 } },
      }),
      page('page-c', '停止', {
        exits: [{ id: 'exit-c', label: '继续', target: 'page-d' }],
        globalAudio: { bgm: { cueId: 'cue-stop' } },
      }),
      page('page-d', '尾声', {
        globalAudio: {
          bgm: { override: 'ignore' },
          ambience: { cueId: 'cue-amb', override: 'duck', duckDb: -6 },
        },
      }),
      page('page-e', '孤立草稿', {
        exits: [{ id: 'exit-e', label: '未连接', target: null }],
        globalAudio: { ambience: { cueId: 'cue-unused' } },
      }),
    ],
    assets: [
      imageAsset('img-unused'),
      audioAsset('bgm-a', 30),
      audioAsset('clip-audio', 10),
      audioAsset('amb', 10),
      audioAsset('amb-unused', 10),
    ],
  };
}

test('export whitelists global cards without geometry and keeps clip/track effects', () => {
  const result = buildExportWork(exportFixture(), '9.9.9', EXPORTED_AT);
  assert.deepEqual(
    result.issues.filter((issue) => issue.severity === 'error'),
    [],
  );
  assert.ok(result.book);
  assert.ok(result.manifest);
  const book = result.book;

  // Only cards directly or indirectly reachable from the start page survive.
  assert.deepEqual(
    book.audioCues?.map((cue) => cue.id),
    ['cue-bgm-a', 'cue-stop', 'cue-amb'],
  );
  for (const cue of book.audioCues ?? []) {
    assert.deepEqual(Object.keys(cue), [
      'id',
      'name',
      'channel',
      'mode',
      'assetId',
      'volumeDb',
      'loop',
      'fadeIn',
      'fadeOut',
      'crossfade',
    ]);
  }
  assert.equal(JSON.stringify(book).includes('"x"'), false);
  assert.equal(JSON.stringify(book).includes('"width":680'), false);

  const start = book.pages[0];
  assert.deepEqual(start.globalAudio, { bgm: { cueId: 'cue-bgm-a' } });
  assert.deepEqual(book.pages[1].globalAudio, { bgm: { override: 'duck', duckDb: -8 } });
  assert.deepEqual(book.pages[3].globalAudio, {
    bgm: { override: 'ignore' },
    ambience: { cueId: 'cue-amb', override: 'duck', duckDb: -6 },
  });

  const exportedClip = start.audioClips[0];
  assert.equal(exportedClip.gainDb, 2.5);
  assert.deepEqual(exportedClip.fadeIn, { duration: 1, curve: 'equal-power' });
  assert.deepEqual(exportedClip.fadeOut, { duration: 0.5, curve: 'linear' });
  assert.equal(exportedClip.pan, -0.4);
  assert.deepEqual(exportedClip.filter, { type: 'muffled', mix: 0.6, enabled: true });
  assert.equal(exportedClip.audioEffects?.gainKeyframes?.length, 2);
  assert.equal(exportedClip.audioEffects?.panKeyframes?.length, 2);
  assert.deepEqual(start.audioTracks[0], {
    id: 'at-main',
    name: '主音乐',
    muted: false,
    solo: true,
    gainDb: -2,
  });

  // Cue-only assets are copied; unreachable assets stay out.
  assert.deepEqual(
    book.assets.map((asset) => asset.id),
    ['bgm-a', 'clip-audio', 'amb'],
  );
  assert.deepEqual(collectRequiredCapabilities(book), [
    'scene-v1',
    'audio',
    'global-audio',
    'audio-effects',
  ]);
});

test('export issues an offline degradation warning only when pan/filter is used', () => {
  const result = buildExportWork(exportFixture(), '9.9.9', EXPORTED_AT);
  const warning = result.issues.find((issue) => issue.message.includes('离线双击打开'));
  assert.ok(warning);
  assert.equal(warning.severity, 'warning');
  assert.match(warning.message, /声像或声音滤镜/);
  assert.match(warning.message, /基础音量/);

  const legacy = buildExportWork(
    {
      schemaVersion: 1,
      id: 'old-work',
      name: '旧作品',
      revision: 0,
      width: 800,
      height: 600,
      startPageId: 'page-only',
      pages: [page('page-only', '唯一页')],
      assets: [],
    },
    '9.9.9',
    EXPORTED_AT,
  );
  assert.ok(legacy.book);
  assert.equal(
    legacy.issues.some((issue) => issue.message.includes('离线双击打开')),
    false,
  );
  assert.equal('audioCues' in legacy.book, false);
  assert.equal('globalAudio' in legacy.book.pages[0], false);
  assert.deepEqual(legacy.manifest?.requiredCapabilities, ['scene-v1']);
  assert.equal(legacy.book.pages[0].audioClips.length, 0);
});

test('exported audio data restores a validateProject-compatible runtime snapshot', () => {
  const result = buildExportWork(exportFixture(), '9.9.9', EXPORTED_AT);
  assert.ok(result.book);
  const runtime = toRuntimeProject(result.book);
  const revalidated = validateProject(runtime);
  assert.equal(revalidated.audioCues.length, 3);
  assert.equal(revalidated.pages[0].globalAudio?.bgm?.cueId, 'cue-bgm-a');
  assert.equal(runtime.audioCues.length, 3);
  assert.deepEqual(
    runtime.audioCues.map((cue) => ({ x: cue.x, y: cue.y, width: cue.width })),
    [
      { x: 0, y: 0, width: 320 },
      { x: 0, y: 0, width: 320 },
      { x: 0, y: 0, width: 320 },
    ],
  );
  assert.equal(runtime.pages[0].globalAudio?.bgm?.cueId, 'cue-bgm-a');
  const restored = runtime.pages[0].audioClips[0];
  assert.equal(restored.gainDb, 2.5);
  assert.equal(restored.filter?.type, 'muffled');
  assert.equal(restored.audioEffects?.panKeyframes?.length, 2);
  assert.equal(runtime.pages[0].audioTracks[0].solo, true);
  assert.equal(usesOfflineReducedAudio({ audioClips: runtime.pages[0].audioClips }), true);
  assert.equal(usesOfflineReducedAudio({ audioClips: runtime.pages[1].audioClips }), false);
});

test('an exported book drives the reader global channels end to end', () => {
  const result = buildExportWork(exportFixture(), '9.9.9', EXPORTED_AT);
  assert.ok(result.book);
  const runtime = toRuntimeProject(result.book);
  FakeAudio.created = [];
  const clock = { value: 0 };
  const engine = elementEngine(clock);
  engine.setProject(runtime);

  engine.startPage(runtime, runtime.pages[0], { includeGlobal: true });
  // startPage starts the page-local clip first, then the global channel.
  const bgm = FakeAudio.created.at(-1)!;
  assert.equal(engine.channel('bgm').assetId, 'bgm-a');
  assert.equal(engine.channel('bgm').cueId, 'cue-bgm-a');
  clock.value = 1;
  engine.pump();
  approx(bgm.volume, dbToGain(-4), 'cue level survives export');

  const createdBefore = FakeAudio.created.length;
  clock.value = 1.1;
  engine.startPage(runtime, runtime.pages[1], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, createdBefore, 'page without a card keeps the channel');
  clock.value = 1.35;
  engine.pump();
  approx(engine.channel('bgm').gain, dbToGain(-12), 'duck override reaches the reader');

  engine.startPage(runtime, runtime.pages[2], { includeGlobal: true });
  assert.equal(engine.channel('bgm').playing, false, 'stop card stops the channel');
  engine.startPage(runtime, runtime.pages[3], { includeGlobal: true });
  assert.equal(engine.channel('bgm').playing, false, 'ignore leaves the channel silent');
  assert.equal(engine.channel('ambience').assetId, 'amb');
  engine.dispose();
});

test('legacy clips keep the exact old export shape', () => {
  const result = buildExportWork(
    {
      schemaVersion: 1,
      id: 'legacy-clip',
      name: '旧片段',
      revision: 1,
      width: 800,
      height: 600,
      startPageId: 'page-only',
      pages: [
        page('page-only', '唯一页', {
          audioTracks: [{ id: 'at-main', name: '音乐', muted: false }],
          audioClips: [
            {
              id: 'clip-old',
              trackId: 'at-main',
              assetId: 'old-audio',
              startAt: 0,
              duration: 2,
              offset: 0,
              volume: 0.5,
              loop: false,
              enabled: true,
            },
          ],
        }),
      ],
      assets: [audioAsset('old-audio')],
    },
    '9.9.9',
    EXPORTED_AT,
  );
  assert.ok(result.book);
  assert.deepEqual(Object.keys(result.book.pages[0].audioClips[0]), [
    'id',
    'trackId',
    'assetId',
    'startAt',
    'duration',
    'offset',
    'volume',
    'loop',
    'enabled',
  ]);
  assert.deepEqual(Object.keys(result.book.pages[0].audioTracks[0]), ['id', 'name', 'muted']);
  assert.deepEqual(result.manifest?.requiredCapabilities, ['scene-v1', 'audio']);
});

class FakeAudio {
  static created: FakeAudio[] = [];
  paused = false;
  currentTime = 0;
  volume = 1;
  loop = false;
  muted = false;
  playbackRate = 1;
  preload = '';
  crossOrigin: string | null = null;
  src = '';
  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;
  volumeAtPlay = 1;
  duration = 0;
  constructor() {
    FakeAudio.created.push(this);
  }
  async play() {
    this.playCalls += 1;
    this.volumeAtPlay = this.volume;
    this.paused = false;
  }
  pause() {
    this.paused = true;
    this.pauseCalls += 1;
  }
  removeAttribute() {}
  load() {
    this.loadCalls += 1;
  }
}

function engineProject() {
  return validateProject({
    schemaVersion: 1,
    id: 'engine-work',
    name: '播放引擎',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    audioCues: [
      {
        id: 'cue-a',
        name: 'A',
        channel: 'bgm',
        mode: 'play',
        assetId: 'a',
        loop: true,
        volumeDb: 0,
        fadeIn: 0.4,
        fadeOut: 0.6,
        crossfade: 2,
        x: 0,
        y: 0,
        width: 320,
      },
      {
        id: 'cue-b',
        name: 'B',
        channel: 'bgm',
        mode: 'play',
        assetId: 'b',
        loop: true,
        volumeDb: 0,
        fadeIn: 0.4,
        fadeOut: 0.6,
        crossfade: 2,
        x: 0,
        y: 0,
        width: 320,
      },
      {
        id: 'cue-stop',
        name: '停止',
        channel: 'bgm',
        mode: 'stop',
        assetId: null,
        fadeOut: 1,
        x: 0,
        y: 0,
        width: 320,
      },
    ],
    pages: [
      page('p1', 'P1', { globalAudio: { bgm: { cueId: 'cue-a' } } }),
      page('p2', 'P2', { globalAudio: { bgm: { cueId: 'cue-a' } } }),
      page('p3', 'P3', { globalAudio: { bgm: { cueId: 'cue-b' } } }),
      page('p4', 'P4', { globalAudio: { bgm: { cueId: 'cue-stop' } } }),
      page('p5', 'P5'),
      page('p6', 'P6', {
        globalAudio: { bgm: { cueId: 'cue-a', override: 'ignore' } },
      }),
      page('p7', 'P7', {
        globalAudio: { bgm: { override: 'duck', duckDb: -8 } },
      }),
      page('p8', 'P8'),
      page('p9', 'P9', {
        globalAudio: { bgm: { cueId: 'cue-a', override: 'duck', duckDb: -6 } },
      }),
      page('p10', 'P10', {
        exits: [{ id: 'e10', label: '去 P11', target: 'p11' }],
        globalAudio: { bgm: { cueId: 'cue-a' } },
      }),
      page('p11', 'P11'),
    ],
    assets: [audioAsset('a', 40), audioAsset('b', 40)],
  });
}

function elementEngine(clock: { value: number }, onError?: (message: string) => void) {
  return new AudioPlaybackEngine({
    mode: 'element',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'asset://' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    ...(onError ? { onError } : {}),
  });
}

function approx(actual: number, expected: number, message: string, epsilon = 0.02) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    message + ': expected ' + expected + ' got ' + actual,
  );
}

test('global channel keeps the same song playing across pages', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, 1);
  const voice = FakeAudio.created[0];
  engine.pump();
  approx(voice.volume, 0, 'fade-in starts silent');
  clock.value = 0.4;
  engine.pump();
  approx(voice.volume, 1, 'fade-in reaches the cue level');

  voice.currentTime = 7;
  clock.value = 10;
  engine.startPage(project, project.pages[1], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, 1, 'same asset must not restart');
  assert.equal(voice.currentTime, 7, 'playback progress survives navigation');
  clock.value = 10.25;
  engine.pump();
  approx(voice.volume, 1, 'same-song level settles in 0.25s');
  assert.equal(engine.channel('bgm').cueId, 'cue-a');
  assert.equal(engine.channel('bgm').playing, true);
  const ended = (voice as unknown as HTMLAudioElement).onended;
  assert.ok(ended);
  ended.call(voice as unknown as HTMLAudioElement, new Event('ended'));
  assert.equal(engine.channel('bgm').playing, false);
  engine.startPage(project, project.pages[1], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, 2);
  engine.dispose();
});

test('different songs crossfade and a stop card fades the channel out', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 0.4;
  engine.pump();
  const first = FakeAudio.created[0];

  clock.value = 5;
  engine.startPage(project, project.pages[2], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, 2);
  const second = FakeAudio.created[1];
  engine.pump();
  approx(first.volume, 1, 'old song starts the crossfade at full level');
  approx(second.volume, 0, 'new song starts silent');

  clock.value = 6;
  engine.pump();
  approx(first.volume, 0.5, 'old song is halfway out');
  approx(second.volume, 0.5, 'new song is halfway in');
  clock.value = 7.1;
  engine.pump();
  assert.equal(first.paused, true, 'old song stops after the crossfade');
  approx(second.volume, 1, 'new song reaches its level');

  clock.value = 9;
  engine.startPage(project, project.pages[3], { includeGlobal: true });
  engine.pump();
  assert.equal(second.paused, false);
  clock.value = 10.1;
  engine.pump();
  assert.equal(second.paused, true, 'stop card fades out');
  assert.equal(engine.channel('bgm').playing, false);
  engine.dispose();
});

test('ignore silences the channel and duck/follow adjust the live level', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 0.4;
  engine.pump();
  const voice = FakeAudio.created[0];

  clock.value = 2;
  engine.startPage(project, project.pages[6], { includeGlobal: true });
  clock.value = 2.25;
  engine.pump();
  approx(voice.volume, dbToGain(-8), 'duck ramps down relative to the cue');
  assert.equal(engine.channel('bgm').cueId, 'cue-a');
  assert.equal(engine.channel('bgm').playing, true);

  clock.value = 3;
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 3.25;
  engine.pump();
  approx(voice.volume, 1, 'follow restores the cue level');
  assert.equal(voice.currentTime, 0, 'same-asset follow never restarts');

  clock.value = 4;
  engine.startPage(project, project.pages[5], { includeGlobal: true });
  assert.equal(engine.channel('bgm').playing, false, 'ignore clears channel state');
  clock.value = 4.6;
  engine.pump();
  assert.equal(voice.paused, true, 'ignore fades the channel out');
  engine.dispose();
});

test('inherited global audio starts only for the editor preview', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const inherited = elementEngine(clock);
  inherited.setProject(project);
  inherited.startPage(project, project.pages[10], { inheritedGlobal: true });
  assert.equal(FakeAudio.created.length, 1);
  assert.equal(inherited.channel('bgm').cueId, 'cue-a');
  assert.equal(editorPreviewCue(project, project.pages[10], 'bgm')?.id, 'cue-a');

  FakeAudio.created = [];
  const reader = elementEngine(clock);
  reader.setProject(project);
  reader.startPage(project, project.pages[10], { includeGlobal: true });
  assert.equal(FakeAudio.created.length, 0, 'reader follows page state, not BFS');
  inherited.dispose();
  reader.dispose();
});

test('local clips honour solo, track fader, fades, offsets and element clipping', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'local-clips',
    name: '局部音频',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [
          { id: 'at-solo', name: '独奏', muted: false, solo: true },
          { id: 'at-other', name: '其他', muted: false, gainDb: -6 },
        ],
        audioClips: [
          clip({
            id: 'clip-solo',
            trackId: 'at-solo',
            assetId: 'a',
            duration: 2,
            gainDb: 6,
          }),
          clip({
            id: 'clip-other',
            trackId: 'at-other',
            assetId: 'a',
            duration: 2,
          }),
          clip({
            id: 'clip-fade',
            trackId: 'at-solo',
            assetId: 'a',
            startAt: 4,
            duration: 4,
            gainDb: -6,
            fadeIn: { duration: 1, curve: 'linear' },
            fadeOut: { duration: 1, curve: 'linear' },
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.equal(FakeAudio.created.length, 1, 'solo track excludes the other track');
  const solo = FakeAudio.created[0];
  engine.pump();
  approx(solo.volume, 1, '+6 dB is clamped to 1.0 in the element fallback');

  // Start from 4.5s so the delayed fade-in clip begins with a 0.5s source offset.
  clock.value = 4.5;
  engine.startLocal(project.pages[0], 4.5, 1);
  engine.pump();
  const fades = FakeAudio.created.find((voice) => voice.currentTime === 0.5);
  assert.ok(fades);
  approx(fades!.volume, dbToGain(-6) * 0.5, 'linear fade-in at half duration');
  clock.value = 8.1;
  engine.pump();
  assert.equal(fades!.paused, true, 'clip end stops the voice');
  engine.dispose();
});

test('seek offsets start partway through a clip and page-local audio stops alone', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'seek-clips',
    name: '定位音频',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioClips: [
          clip({
            id: 'clip-seek',
            assetId: 'a',
            startAt: 0,
            duration: 5,
            offset: 1,
            volume: 0.5,
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 2.5, 1);
  assert.equal(FakeAudio.created.length, 1);
  assert.equal(FakeAudio.created[0].currentTime, 3.5);
  assert.equal(FakeAudio.created[0].volume, 0.5);
  engine.stopLocal();
  assert.equal(FakeAudio.created[0].paused, true);
  assert.equal(engine.localVoiceCount, 0);
  engine.dispose();
});

test('mute and the global-preview switch keep channel state', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 0.4;
  engine.pump();
  const voice = FakeAudio.created[0];

  engine.setMuted(true);
  assert.equal(voice.muted, true);
  assert.equal(engine.isMuted, true);
  engine.setMuted(false);
  assert.equal(voice.muted, false);

  engine.setGlobalAudioEnabled(false);
  assert.equal(engine.isGlobalAudioEnabled, false);
  assert.equal(engine.channel('bgm').playing, false);
  engine.setGlobalAudioEnabled(true);
  assert.equal(engine.isGlobalAudioEnabled, true);
  assert.equal(engine.channel('bgm').playing, true);
  assert.equal(engine.channel('bgm').cueId, 'cue-a');
  engine.dispose();
});

test('preview event details and the file:// transport policy are well defined', () => {
  assert.equal(globalAudioPreviewEnabled(true), true);
  assert.equal(globalAudioPreviewEnabled({ enabled: false }), false);
  assert.equal(globalAudioPreviewEnabled({ enabled: 'yes' }), null);
  assert.equal(globalAudioPreviewEnabled(undefined), null);

  assert.equal(shouldUseWebAudio('file:', './assets/a.wav', true), false);
  assert.equal(shouldUseWebAudio('file:', 'book-asset://work/a', true), true);
  assert.equal(shouldUseWebAudio('https:', './assets/a.wav', true), true);
  assert.equal(shouldUseWebAudio('https:', './assets/a.wav', false), false);
  assert.equal(shouldUseWebAudio(undefined, './assets/a.wav', true), true);
});

class FakeParam {
  value = 0;
  setTargetAtTime(value: number) {
    this.value = value;
  }
}
class FakeNode {
  disconnected = 0;
  connect() {}
  disconnect() {
    this.disconnected += 1;
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeDelay extends FakeNode {
  delayTime = new FakeParam();
}
class FakeBiquad extends FakeGain {
  type = '';
  frequency = new FakeParam();
  Q = new FakeParam();
}
class FakePanner extends FakeNode {
  pan = new FakeParam();
}
class FakeContext {
  state = 'running';
  resumeCalls = 0;
  currentTime = 1;
  destination = new FakeNode();
  biquads: FakeBiquad[] = [];
  panners: FakePanner[] = [];
  gains: FakeGain[] = [];
  delays: FakeDelay[] = [];
  createGain() {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createMediaElementSource() {
    return new FakeNode();
  }
  createStereoPanner() {
    const node = new FakePanner();
    this.panners.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeBiquad();
    this.biquads.push(node);
    return node;
  }
  createDelay() {
    const node = new FakeDelay();
    this.delays.push(node);
    return node as unknown as DelayNode;
  }
  async resume() {
    this.resumeCalls += 1;
    this.state = 'running';
  }
}

test('Web Audio builds filter, pan and clip/track gain nodes', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'web-audio',
    name: 'Web Audio',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false, gainDb: -6 }],
        audioClips: [
          clip({
            assetId: 'a',
            duration: 4,
            gainDb: 0,
            pan: -0.5,
            filter: { type: 'muffled', mix: 0.8, enabled: true },
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'asset://' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => context as unknown as AudioContext,
  });
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.equal(context.biquads.length, 1);
  assert.equal(context.panners.length, 1);
  assert.equal(context.biquads[0].type, 'lowpass');
  assert.ok(context.biquads[0].frequency.value < 16000);
  clock.value = 1;
  engine.pump();
  approx(context.panners[0].pan.value, -0.5, 'pan reaches the panner');
  approx(context.gains[1].gain.value, 1, 'clip gain excludes the track fader', 0.02);
  approx(context.gains[2].gain.value, dbToGain(-6), 'track fader lives on its own node', 0.02);
  assert.equal(engine.usingElementFallback, false);
  engine.dispose();
});

test('web audio construction failure degrades to an audible element', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'blocked-web-audio',
    name: '降级',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioClips: [clip({ assetId: 'a', duration: 2 })],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const context = new FakeContext();
  context.createMediaElementSource = () => {
    throw new Error('opaque origin');
  };
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => './assets/' + id + '.wav',
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => context as unknown as AudioContext,
  });
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.equal(engine.usingElementFallback, true);
  clock.value = 0.1;
  engine.pump();
  assert.equal(FakeAudio.created[0].paused, false);
  assert.ok(FakeAudio.created[0].volume > 0);
  engine.dispose();
});

test('page local clip collection preserves legacy music/voice fallbacks', () => {
  const project = validateProject({
    schemaVersion: 1,
    id: 'legacy-clips',
    name: '旧字段',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        music: { assetId: 'a', volume: 0.4 },
        voice: { assetId: 'b', volume: 0.9, startAt: 1 },
      }),
    ],
    assets: [audioAsset('a', 8), audioAsset('b', 3)],
  });
  // validateProject migrates old music/voice into ordinary clips on load.
  const migrated = project.pages[0];
  assert.equal(migrated.music, null);
  assert.equal(migrated.voice, null);
  assert.equal(pageLocalAudioClips(project, migrated).length, 2);

  // The in-memory fallback still serves pages that have not been re-validated.
  const legacyPage = {
    ...migrated,
    audioClips: [],
    music: { assetId: 'a', volume: 0.4, startAt: 0 },
    voice: { assetId: 'b', volume: 0.9, startAt: 1 },
  };
  const clips = pageLocalAudioClips(project, legacyPage);
  assert.deepEqual(
    clips.map((item) => item.id),
    ['legacy-music', 'legacy-voice'],
  );
  assert.equal(clips[0].loop, true);
  assert.equal(clips[1].volume, 0.9);
  assert.equal(clips[1].startAt, 1);
  // gainToDb is what the engine uses for old volume-only clips.
  assert.equal(gainToDb(0.5), -6.020599913279624);
});

test('reverb filter disconnects delay/feedback nodes on stopLocal', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'reverb-cleanup',
    name: '回声清理',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '音频 1', muted: false, locked: false }],
        audioClips: [
          clip({
            assetId: 'a',
            duration: 3,
            filter: { type: 'reverb', mix: 0.6, enabled: true },
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 10)],
  });
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'book-asset://local/' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => context as unknown as AudioContext,
  });
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.equal(context.delays.length, 1);
  // gains: [master, reverbOutput, dry, wet, feedback, clipGain, trackGain]
  assert.equal(context.gains.length, 7);
  engine.stopLocal();
  assert.equal(context.delays[0].disconnected, 1);
  for (const node of context.gains.slice(1)) {
    assert.ok(node.disconnected >= 1, 'every voice/reverb gain node disconnects');
  }
  engine.dispose();
});

test('global audio preview toggle off -> start -> on resumes global track, and offset seeks on loadedmetadata', () => {
  FakeAudio.created = [];
  const listeners = new Map<string, Array<() => void>>();
  class SeekingFakeAudio extends FakeAudio {
    readyState = 0;
    addEventListener(type: string, handler: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    }
  }
  const clock = { value: 0 };
  const project = engineProject();
  project.pages[10].audioTracks = [{ id: 'at-main', name: '音频 1', muted: false, locked: false }];
  project.pages[10].audioClips = [
    { ...clip({ assetId: 'a', startAt: 0, duration: 2, offset: 3.5 }), groupId: null },
  ];
  const engine = new AudioPlaybackEngine({
    mode: 'element',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'asset://' + id,
    createAudio: () => new SeekingFakeAudio() as unknown as HTMLAudioElement,
  });
  engine.setGlobalAudioEnabled(false);
  engine.startPage(project, project.pages[10], {
    inheritedGlobal: true,
    includeGlobal: false,
  });
  assert.equal(engine.channel('bgm').playing, false);
  // Simulate a browser ignoring currentTime while readyState === 0, then firing loadedmetadata.
  const clipAudio = FakeAudio.created[0];
  clipAudio.currentTime = 0;
  for (const fn of listeners.get('loadedmetadata') ?? []) fn();
  assert.equal(clipAudio.currentTime, 3.5);
  // Re-enabling global preview during playback starts the inherited cue.
  engine.setGlobalAudioEnabled(true);
  assert.equal(engine.channel('bgm').playing, true);
  assert.equal(engine.channel('bgm').cueId, 'cue-a');
  engine.dispose();
});

function singleClipProject(extraClip: Record<string, unknown> = {}) {
  return validateProject({
    schemaVersion: 1,
    id: 'single-clip',
    name: '单片段',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false }],
        audioClips: [
          clip({
            id: 'clip-main',
            trackId: 'at-main',
            assetId: 'a',
            startAt: 0,
            duration: 5,
            ...extraClip,
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
}

test('a suspended AudioContext is resumed again on the next play', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = singleClipProject({ gainDb: 0 });
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'asset://' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => context as unknown as AudioContext,
  });
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.equal(context.resumeCalls, 0, 'a running context needs no resume');
  context.state = 'suspended';
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  assert.ok(context.resumeCalls >= 1, 'the cached master must resume a suspended context');
  engine.dispose();
});

test('element fallback applies the clip envelope before play starts', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = singleClipProject({
    gainDb: 0,
    fadeIn: { duration: 1, curve: 'linear' },
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: false });
  const voice = FakeAudio.created[0];
  assert.equal(voice.volumeAtPlay, 0, 'play() must never start at full volume before the fade');
  engine.dispose();
});

test('loadedmetadata seeks by elapsed playback and wraps looped media without an asset duration', () => {
  FakeAudio.created = [];
  const listeners = new Map<string, Array<() => void>>();
  class SeekingFakeAudio extends FakeAudio {
    readyState = 0;
    duration = 2.5;
    addEventListener(type: string, handler: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    }
  }
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'loop-seek',
    name: '循环定位',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false }],
        audioClips: [
          clip({
            id: 'clip-loop',
            trackId: 'at-main',
            assetId: 'a',
            startAt: 0,
            duration: 5,
            offset: 3.5,
            loop: true,
          }),
        ],
      }),
    ],
    assets: [{ ...audioAsset('a', 20), duration: 0 }],
  });
  const engine = new AudioPlaybackEngine({
    mode: 'element',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'asset://' + id,
    createAudio: () => new SeekingFakeAudio() as unknown as HTMLAudioElement,
  });
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  const audio = FakeAudio.created[0];
  audio.currentTime = 0;
  clock.value = 1;
  for (const fn of listeners.get('loadedmetadata') ?? []) fn();
  approx(audio.currentTime, 2, 'seek target adds elapsed time and wraps by element.duration');
  engine.dispose();
});

test('a failed global voice start clears the channel state', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = new AudioPlaybackEngine({
    mode: 'element',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => (id === 'b' ? '' : 'asset://' + id),
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
  });
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 0.4;
  engine.pump();
  assert.equal(engine.channel('bgm').playing, true);

  clock.value = 5;
  engine.startPage(project, project.pages[2], { includeGlobal: true });
  const snapshot = engine.channel('bgm');
  assert.equal(snapshot.playing, false);
  assert.equal(snapshot.cueId, null);
  assert.equal(snapshot.assetId, null);
  engine.dispose();
});

test('reapplyGlobal accepts a fresh project/page snapshot while playing', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = engineProject();
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  clock.value = 0.4;
  engine.pump();
  const createdBefore = FakeAudio.created.length;

  const updated = structuredClone(project);
  updated.pages[0].globalAudio = { bgm: { cueId: 'cue-b' } };
  const next = validateProject(updated);
  engine.setProject(next);
  engine.reapplyGlobal(next, next.pages[0]);
  assert.equal(engine.channel('bgm').cueId, 'cue-b');
  assert.equal(engine.channel('bgm').assetId, 'b');
  assert.equal(FakeAudio.created.length, createdBefore + 1);
  engine.dispose();
});
