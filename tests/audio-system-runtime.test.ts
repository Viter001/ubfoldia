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
  usesOfflineBoostedAudio,
  usesOfflineReducedAudio,
  type ExportBook,
} from '../src/core/export-work.ts';
import { validateProject } from '../src/core/project.ts';
import {
  MAX_AUDIO_GAIN_DB,
  MIN_AUDIO_GAIN_DB,
  dbToGain,
  gainToDb,
} from '../src/core/audio-effects.ts';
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

type ParamTarget = { value: number; startTime: number; timeConstant: number };

/** Records every automation call so tests can assert real parameter moves. */
class FakeParam {
  value = 0;
  targets: ParamTarget[] = [];
  setTargetAtTime(value: number, startTime = 0, timeConstant = 0) {
    this.value = value;
    this.targets.push({ value, startTime, timeConstant });
  }
  latest(): ParamTarget | undefined {
    return this.targets.at(-1);
  }
}
/** Records node-to-node connections so tests read the real graph, not indices. */
class FakeNode {
  connections: FakeNode[] = [];
  disconnected = 0;
  connect(target: FakeNode) {
    this.connections.push(target);
    return target;
  }
  disconnect() {
    this.connections = [];
    this.disconnected += 1;
  }
  feeds(target: FakeNode | null | undefined): boolean {
    return Boolean(target) && this.connections.includes(target as FakeNode);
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
class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  /** Waveform handed back by getFloatTimeDomainData; empty means silence. */
  wave: number[] = [];
  reads = 0;
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>) {
    this.reads += 1;
    for (let index = 0; index < array.length; index += 1) array[index] = this.wave[index] ?? 0;
  }
}
class FakeSplitter extends FakeNode {}
class FakeCompressor extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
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
  analysers: FakeAnalyser[] = [];
  compressors: FakeCompressor[] = [];
  splitters: FakeSplitter[] = [];
  sources: FakeNode[] = [];
  createGain() {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createMediaElementSource() {
    const node = new FakeNode();
    this.sources.push(node);
    return node;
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
  createAnalyser() {
    const node = new FakeAnalyser();
    this.analysers.push(node);
    return node;
  }
  createDynamicsCompressor() {
    const node = new FakeCompressor();
    this.compressors.push(node);
    return node;
  }
  createChannelSplitter() {
    const node = new FakeSplitter();
    this.splitters.push(node);
    return node;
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
  const trackBus = busGains(context)[0];
  const clipGain = context.gains.find((gain) => gain.feeds(trackBus))!;
  approx(clipGain.gain.value, 1, 'clip gain excludes the track fader', 0.02);
  approx(trackBus.gain.value, dbToGain(-6), 'track fader lives on its own node', 0.02);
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
  const meterSink = context.gains.find(
    (gain) => gain.gain.value === 0 && gain.feeds(masterChain(context).masterAnalyser),
  );
  assert.ok(meterSink);
  assert.equal(context.gains.length, 8);
  engine.stopLocal();
  assert.equal(context.delays[0].disconnected, 1);
  for (const node of context.gains.slice(1)) {
    if (node === meterSink) continue;
    assert.ok(node.disconnected >= 1, 'every voice/reverb/bus gain node disconnects');
  }
  assert.equal(meterSink.disconnected, 0, 'the shared silent sink survives stopLocal');
  const masterTaps = masterAnalysers(context);
  for (const analyser of context.analysers.slice(1).filter((node) => !masterTaps.includes(node))) {
    assert.ok(analyser.disconnected >= 1, 'every released bus analyser disconnects');
  }
  engine.dispose();
  for (const analyser of masterTaps) assert.equal(analyser.disconnected, 1);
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
// ---------------------------------------------------------------------------
// M1.3A: shared per-track buses, master limiter, meters, hot fader moves and
// the editor-only per-channel preview. The recording FakeContext above lets
// these tests assert the real graph instead of node indices.
// ---------------------------------------------------------------------------

function masterChain(context: FakeContext) {
  return {
    master: context.gains[0],
    limiter: context.compressors[0],
    masterAnalyser: context.analysers[0],
  };
}

function masterAnalysers(context: FakeContext): FakeAnalyser[] {
  const { limiter } = masterChain(context);
  const splitter = limiter.connections.find((connection) => connection instanceof FakeSplitter);
  return (splitter?.connections ?? []).filter((node) => node instanceof FakeAnalyser);
}

/** Gains that own a meter splitter/analyser: per-track and per-channel buses. */
function busGains(context: FakeContext): FakeGain[] {
  const { master } = masterChain(context);
  return context.gains.filter(
    (gain) =>
      gain.connections.some((node) => node instanceof FakeSplitter) ||
      gain.connections.some((node) => node instanceof FakeAnalyser && node.feeds(master)),
  );
}

/** Either the splitter's two channel taps or a single in-path analyser. */
function analysersOf(bus: FakeGain): FakeAnalyser[] {
  const splitter = bus.connections.find(
    (node): node is FakeSplitter => node instanceof FakeSplitter,
  );
  const source = splitter ?? bus;
  return source.connections.filter((node): node is FakeAnalyser => node instanceof FakeAnalyser);
}

function analyserOf(bus: FakeGain): FakeAnalyser {
  const analyser = analysersOf(bus)[0];
  assert.ok(analyser, 'bus must feed its own analyser');
  return analyser;
}

function webaudioEngine(context: FakeContext, clock: { value: number }) {
  return new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'book-asset://local/' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => context as unknown as AudioContext,
  });
}

/** One local track with a clip plus both persistent global channels. */
function meterProject() {
  return validateProject({
    schemaVersion: 1,
    id: 'metered-audio',
    name: '电平与总线',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    audioCues: [
      {
        id: 'cue-bgm',
        name: 'BGM',
        channel: 'bgm',
        mode: 'play',
        assetId: 'a',
        volumeDb: 0,
        fadeIn: 0,
        fadeOut: 0,
        crossfade: 0,
      },
      {
        id: 'cue-amb',
        name: '环境',
        channel: 'ambience',
        mode: 'play',
        assetId: 'b',
        volumeDb: 0,
        fadeIn: 0,
        fadeOut: 0,
        crossfade: 0,
      },
    ],
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false, gainDb: -6 }],
        audioClips: [
          clip({
            id: 'clip-main',
            trackId: 'at-main',
            assetId: 'a',
            startAt: 0,
            duration: 5,
            gainDb: 0,
          }),
        ],
        globalAudio: { bgm: { cueId: 'cue-bgm' }, ambience: { cueId: 'cue-amb' } },
      }),
    ],
    assets: [audioAsset('a', 40), audioAsset('b', 40)],
  });
}

test('Web Audio wires clip gain into one shared per-track bus and a limited master', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);

  const { master, limiter, masterAnalyser } = masterChain(context);
  assert.equal(context.compressors.length, 1, 'exactly one master limiter');
  approx(limiter.threshold.value, -1, 'limiter threshold', 1e-9);
  approx(limiter.knee.value, 3, 'limiter knee', 1e-9);
  approx(limiter.ratio.value, 12, 'limiter ratio', 1e-9);
  approx(limiter.attack.value, 0.003, 'limiter attack', 1e-9);
  approx(limiter.release.value, 0.1, 'limiter release', 1e-9);
  assert.ok(master.feeds(limiter), 'master gain feeds the limiter');
  assert.ok(limiter.feeds(masterAnalyser), 'limiter feeds the master analyser');
  assert.ok(masterAnalyser.feeds(context.destination), 'master analyser feeds destination');

  const buses = busGains(context);
  assert.equal(buses.length, 1, 'the local track owns one bus');
  const trackBus = buses[0];
  approx(trackBus.gain.value, dbToGain(-6), 'track fader lives on the shared bus', 1e-6);
  assert.ok(trackBus.feeds(master), 'the bus gain still carries audio to the master');
  const splitter = trackBus.connections.find((node) => node instanceof FakeSplitter);
  assert.ok(trackBus.feeds(splitter), 'the meter taps the bus after its fader');
  const taps = analysersOf(trackBus);
  assert.equal(taps.length, 2, 'one analyser per channel avoids an L+R down-mix');
  const meterSink = context.gains.find(
    (gain) => gain.gain.value === 0 && gain.feeds(masterAnalyser),
  );
  assert.ok(meterSink, 'taps feed a silent sink so they stay processed');
  for (const tap of taps) assert.ok(tap.feeds(meterSink), 'each channel tap reaches the sink');

  engine.setMuted(true);
  approx(master.gain.latest()!.value, 0, 'master mute closes the master gain', 1e-9);
  engine.setMuted(false);
  approx(master.gain.latest()!.value, 1, 'unmute restores the master gain', 1e-9);

  const clipGains = context.gains.filter((gain) => gain.feeds(trackBus));
  assert.equal(clipGains.length, 1);
  const source = context.sources[0];
  const panner = context.panners[0];
  assert.ok(source.feeds(panner), 'source enters the pan stage');
  assert.ok(panner.feeds(clipGains[0]), 'pan feeds the clip gain');
  approx(clipGains[0].gain.value, 1, 'clip gain excludes the track fader', 1e-6);
  engine.dispose();
});

test('sequential clips on one track reuse a single persistent bus', (t) => {
  FakeAudio.created = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'shared-bus',
    name: '共享总线',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false, gainDb: -3 }],
        audioClips: [
          clip({ id: 'clip-1', trackId: 'at-main', assetId: 'a', startAt: 0, duration: 1 }),
          clip({ id: 'clip-2', trackId: 'at-main', assetId: 'a', startAt: 1, duration: 1 }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  const firstBuses = busGains(context);
  assert.equal(firstBuses.length, 1);
  const trackBus = firstBuses[0];
  assert.equal(context.sources.length, 1);

  t.mock.timers.tick(1005);
  assert.equal(context.sources.length, 2, 'the pending clip started');
  assert.deepEqual(busGains(context), [trackBus], 'the same bus is reused, no orphan');
  assert.equal(
    context.gains.filter((gain) => gain.feeds(trackBus)).length,
    2,
    'both clip gains feed the one track bus',
  );
  engine.dispose();
});

test('the main soft ceiling preserves quiet samples and protects the measured output', () => {
  const context = new FakeContext();
  const shaper = Object.assign(new FakeNode(), { curve: null as Float32Array | null });
  Object.assign(context, { createWaveShaper: () => shaper });
  const engine = webaudioEngine(context, { value: 0 });
  const project = meterProject();
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);

  const { limiter, masterAnalyser } = masterChain(context);
  const scale = context.gains.find((gain) => gain.feeds(shaper));
  assert.ok(scale && limiter.feeds(scale));
  assert.equal(scale.gain.value, 0.25);
  assert.ok(shaper.feeds(masterAnalyser));
  assert.ok(shaper.curve);
  const midpoint = (shaper.curve.length - 1) / 2;
  approx(shaper.curve[midpoint + midpoint / 8], 0.5, 'quiet levels remain linear');
  approx(shaper.curve[midpoint - midpoint / 8], -0.5, 'the curve is symmetric');
  assert.ok(shaper.curve[midpoint + midpoint / 2] > 0.9);
  assert.ok(shaper.curve[midpoint + midpoint / 2] <= 1);
  engine.dispose();
  assert.ok(scale.disconnected > 0 && shaper.disconnected > 0);
});

test('a Web Audio context without channel splitting connects its mono-metered bus once', () => {
  const context = new FakeContext();
  Object.assign(context, { createChannelSplitter: undefined });
  const engine = webaudioEngine(context, { value: 0 });
  const project = meterProject();
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);

  const [bus] = busGains(context);
  assert.equal(bus.connections.length, 1);
  assert.ok(analyserOf(bus).feeds(masterChain(context).master));
  engine.dispose();
});

test('readMeter reads track, channel and master peaks without building an idle context', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  let created = 0;
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'book-asset://local/' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => {
      created += 1;
      return context as unknown as AudioContext;
    },
  });

  assert.equal(engine.readMeter({ kind: 'master' }), 0);
  assert.equal(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0);
  assert.equal(engine.readMeter({ kind: 'global', channel: 'bgm' }), 0);
  assert.equal(created, 0, 'idle meters never open an AudioContext');
  assert.equal(context.gains.length, 0, 'idle meters never create nodes');

  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  const buses = busGains(context);
  assert.equal(buses.length, 3, 'local + bgm + ambience buses');
  analyserOf(buses[0]).wave = [0.1, -0.4, 0.25];
  analyserOf(buses[1]).wave = [0.8, -0.1];
  analyserOf(buses[2]).wave = [0.05];
  masterAnalysers(context)[0].wave = [0.2, 0.9, -0.3];

  approx(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0.4, 'track peak');
  approx(engine.readMeter({ kind: 'global', channel: 'bgm' }), 0.8, 'bgm peak');
  approx(engine.readMeter({ kind: 'global', channel: 'ambience' }), 0.05, 'ambience peak');
  approx(engine.readMeter({ kind: 'master' }), 0.9, 'master peak');
  assert.equal(engine.readMeter({ kind: 'track', trackId: 'missing' }), 0);

  const readsBefore = analyserOf(buses[0]).reads;
  analyserOf(buses[0]).wave = [];
  assert.equal(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0, 'silence reads 0');
  assert.equal(analyserOf(buses[0]).reads, readsBefore + 1, 'the reused buffer is sampled again');

  const element = elementEngine(clock);
  element.setProject(project);
  element.startPage(project, project.pages[0], { includeGlobal: true });
  assert.equal(element.readMeter({ kind: 'master' }), 0, 'HTMLAudio has no meter');
  assert.equal(element.readMeter({ kind: 'track', trackId: 'at-main' }), 0);
  engine.dispose();
  element.dispose();
});

test('track meters sample both channels so anti-phase content never cancels out', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  const trackBus = busGains(context)[0];
  const taps = analysersOf(trackBus);
  assert.equal(taps.length, 2, 'the meter taps left and right separately');
  // A hard anti-phase pair would read 0 through a summed mono analyser.
  taps[0].wave = [0.4, -0.2, 0.1];
  taps[1].wave = [-0.4, 0.2, -0.1];
  approx(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0.4, 'peak is max(L, R)');
  taps[1].wave = [-0.7];
  approx(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0.7, 'the louder channel wins');
  taps[0].wave = [];
  taps[1].wave = [];
  assert.equal(engine.readMeter({ kind: 'track', trackId: 'at-main' }), 0);
  engine.dispose();
});

test('master reference keeps opposite-phase peaks after compression', () => {
  const context = new FakeContext();
  const engine = webaudioEngine(context, { value: 0 });
  const project = meterProject();
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);

  const { limiter, masterAnalyser } = masterChain(context);
  assert.ok(masterAnalyser.feeds(context.destination));
  const splitter = limiter.connections.find((connection) => connection instanceof FakeSplitter);
  assert.ok(splitter, 'the master meter samples compressed output in stereo');
  const taps = splitter.connections.filter((node) => node instanceof FakeAnalyser);
  assert.equal(taps.length, 2);
  taps[0].wave = [0.3, -0.4];
  taps[1].wave = [-0.3, 0.4];
  approx(engine.readMeter({ kind: 'master' }), 0.4, 'opposite-phase audio remains visible');
  engine.dispose();
});

test('setLocalTrackGain smooths the shared bus without restarting playback', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  const trackBus = busGains(context)[0];
  const voice = FakeAudio.created[0];

  engine.setLocalTrackGain('at-main', 12);
  const move = trackBus.gain.latest();
  assert.ok(move, 'the fader move reaches the bus');
  approx(move!.value, dbToGain(12), 'smooth target is +12 dB', 1e-6);
  assert.ok(move!.timeConstant > 0 && move!.timeConstant <= 0.05, 'hot moves are smoothed');
  assert.equal(voice.playCalls, 1, 'no restart');
  assert.equal(voice.pauseCalls, 0, 'no pause');
  assert.equal(voice.currentTime, 0, 'no seek');
  assert.equal(voice.paused, false);

  engine.setLocalTrackGain('at-main', 99);
  approx(trackBus.gain.latest()!.value, dbToGain(MAX_AUDIO_GAIN_DB), 'clamped to +15', 1e-6);
  engine.setLocalTrackGain('at-main', -90);
  approx(trackBus.gain.latest()!.value, 0, 'below -60 is silence', 1e-6);
  engine.setLocalTrackGain('at-main', 6);
  approx(trackBus.gain.latest()!.value, dbToGain(6), 'restored', 1e-6);
  engine.dispose();
});

test('setLocalTrackGain recomputes the HTMLAudio envelope in place and clamps it', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = singleClipProject({
    gainDb: 0,
    fadeIn: { duration: 1, curve: 'linear' },
    duration: 4,
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  const voice = FakeAudio.created[0];
  clock.value = 1.2;
  engine.pump();
  approx(voice.volume, 1, 'fade-in finished at 1.2 s');

  engine.setLocalTrackGain('at-main', -12);
  approx(voice.volume, dbToGain(-12), 'element volume follows the fader immediately', 1e-6);
  assert.equal(voice.playCalls, 1, 'no restart');
  assert.equal(voice.pauseCalls, 0);
  assert.equal(voice.currentTime, 0, 'no seek');
  assert.equal(FakeAudio.created.length, 1, 'the element is never recreated');

  engine.setLocalTrackGain('at-main', 30);
  approx(voice.volume, 1, 'HTMLAudio clamps +15 dB to 1.0');
  engine.setLocalTrackGain('at-main', -60);
  approx(voice.volume, 0, 'a track at -60 is silent');
  engine.dispose();
});

test('a pending clip starts with the newest fader value set after scheduling', (t) => {
  FakeAudio.created = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'pending-fader',
    name: '待播推子',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    pages: [
      page('p1', 'P1', {
        audioTracks: [{ id: 'at-main', name: '主', muted: false }],
        audioClips: [
          clip({
            id: 'clip-later',
            trackId: 'at-main',
            assetId: 'a',
            startAt: 0.05,
            duration: 1,
            volume: 1,
          }),
        ],
      }),
    ],
    assets: [audioAsset('a', 20)],
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  assert.equal(FakeAudio.created.length, 0, 'the clip is scheduled, not playing');
  engine.setLocalTrackGain('at-main', -12);
  t.mock.timers.tick(60);
  assert.equal(FakeAudio.created.length, 1);
  approx(FakeAudio.created[0].volume, dbToGain(-12), 'the new fader wins at start', 1e-6);
  assert.equal(FakeAudio.created[0].playCalls, 1);
  engine.dispose();
});

test('setLocalTrackGain is safe before startLocal and initialises from the page', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  let created = 0;
  const engine = new AudioPlaybackEngine({
    mode: 'webaudio',
    autoTick: false,
    now: () => clock.value,
    resolveAssetUrl: (_project, id) => 'book-asset://local/' + id,
    createAudio: () => new FakeAudio() as unknown as HTMLAudioElement,
    createContext: () => {
      created += 1;
      return context as unknown as AudioContext;
    },
  });
  assert.doesNotThrow(() => engine.setLocalTrackGain('at-main', 6));
  assert.equal(created, 0, 'a fader write alone never opens a context');

  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  approx(
    busGains(context)[0].gain.value,
    dbToGain(-6),
    'startLocal seeds the table from the page',
    1e-6,
  );
  engine.dispose();
});

test('per-channel preview mutes only its own bus and keeps playback progress', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  const buses = busGains(context);
  assert.equal(buses.length, 3);
  const [, bgmBus, ambienceBus] = buses;
  const bgmVoice = FakeAudio.created.find((voice) => voice.src.includes('/a'))!;
  const ambienceVoice = FakeAudio.created.find((voice) => voice.src.includes('/b'))!;
  bgmVoice.currentTime = 7;
  ambienceVoice.currentTime = 3;

  engine.setGlobalChannelPreviewEnabled('bgm', false);
  approx(bgmBus.gain.latest()!.value, 0, 'the bgm bus is muted');
  assert.equal(ambienceBus.gain.latest(), undefined, 'the ambience bus is untouched');
  assert.equal(engine.channel('bgm').playing, true, 'the voice keeps running');
  assert.equal(engine.channel('bgm').cueId, 'cue-bgm');
  assert.equal(bgmVoice.paused, false);
  assert.equal(bgmVoice.playCalls, 1);
  assert.equal(bgmVoice.currentTime, 7, 'progress is preserved');
  assert.equal(engine.channel('ambience').playing, true);

  engine.setGlobalChannelPreviewEnabled('bgm', true);
  approx(bgmBus.gain.latest()!.value, 1, 'the bus restores smoothly');
  assert.equal(bgmVoice.currentTime, 7);
  engine.dispose();
});

test('element fallback preview mutes one channel element while its envelope runs', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = validateProject({
    schemaVersion: 1,
    id: 'element-channel-preview',
    name: '元素通道监听',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    audioCues: [
      {
        id: 'cue-bgm',
        name: 'BGM',
        channel: 'bgm',
        mode: 'play',
        assetId: 'a',
        volumeDb: 0,
        fadeIn: 0.5,
        fadeOut: 0.6,
        crossfade: 0.8,
      },
      {
        id: 'cue-amb',
        name: '环境',
        channel: 'ambience',
        mode: 'play',
        assetId: 'b',
        volumeDb: 0,
        fadeIn: 0.5,
        fadeOut: 0.6,
        crossfade: 0.8,
      },
    ],
    pages: [
      page('p1', 'P1', {
        globalAudio: { bgm: { cueId: 'cue-bgm' }, ambience: { cueId: 'cue-amb' } },
      }),
    ],
    assets: [audioAsset('a', 40), audioAsset('b', 40)],
  });
  const engine = elementEngine(clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  const bgmVoice = FakeAudio.created[0];
  const ambienceVoice = FakeAudio.created[1];

  engine.setGlobalChannelPreviewEnabled('bgm', false);
  assert.equal(bgmVoice.muted, true);
  assert.equal(ambienceVoice.muted, false);
  clock.value = 0.25;
  engine.pump();
  approx(bgmVoice.volume, 0.5, 'the fade-in keeps advancing while muted');
  bgmVoice.currentTime = 4;

  engine.setGlobalChannelPreviewEnabled('bgm', true);
  assert.equal(bgmVoice.muted, false);
  assert.equal(bgmVoice.currentTime, 4);

  engine.setMuted(true);
  assert.equal(bgmVoice.muted, true);
  engine.setMuted(false);
  assert.equal(bgmVoice.muted, false);
  engine.setGlobalChannelPreviewEnabled('bgm', false);
  engine.setMuted(true);
  engine.setMuted(false);
  assert.equal(bgmVoice.muted, true, 'per-channel preview survives the master toggle');
  engine.dispose();
});

// ---------------------------------------------------------------------------
// The offline precheck describes positive gain and pan/filter in separate warnings.
// ---------------------------------------------------------------------------

test('export flags the file:// 0 dB limit only for retained audio above 0 dB', () => {
  const fixture = validateProject(exportFixture());
  fixture.pages[0].audioClips[0].audioEffects!.gainKeyframes![1].value = 2.5;
  const result = buildExportWork(fixture, '9.9.9', EXPORTED_AT);
  const boost = result.issues.find((issue) => issue.message.includes('正增益'));
  assert.ok(boost, 'the retained clip reaches +2.5 dB in its active envelope');
  assert.equal(boost.severity, 'warning');
  assert.match(boost.message, /file:\/\//);
  assert.match(boost.message, /0 dB/);
  assert.match(boost.message, /HTTP|桌面播放/);
  assert.notEqual(
    boost,
    result.issues.find((issue) => issue.message.includes('声像或声音滤镜')),
  );

  const legacy = buildExportWork(
    {
      schemaVersion: 1,
      id: 'quiet-work',
      name: '无正增益',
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
  assert.equal(
    legacy.issues.some((issue) => issue.message.includes('正增益')),
    false,
  );
});

test('positive-gain precheck ignores unreachable cards and stop cards without an asset', () => {
  /** The export fixture without its +2.5 dB clip, so only the mutated card can warn. */
  const quiet = () => {
    const fixture = exportFixture();
    const start = fixture.pages[0] as unknown as {
      audioClips: Array<{ gainDb?: number | null }>;
      audioTracks: Array<{ gainDb?: number }>;
    };
    start.audioClips[0].gainDb = 0;
    start.audioTracks[0].gainDb = -6;
    return fixture;
  };
  const warns = (fixture: unknown) =>
    buildExportWork(fixture, '9.9.9', EXPORTED_AT).issues.some((issue) =>
      issue.message.includes('正增益'),
    );

  assert.equal(warns(quiet()), false, 'baseline stays quiet');

  const unreachable = quiet();
  unreachable.audioCues[3].volumeDb = 15; // cue-unused only lives on the unreachable page-e
  assert.equal(warns(unreachable), false, 'a dropped card cannot warn');

  const stopCard = quiet();
  stopCard.audioCues[1].volumeDb = 15; // a stop card has no asset and never sounds
  assert.equal(warns(stopCard), false, 'an asset-less stop card cannot warn');

  const retained = quiet();
  retained.audioCues[0].volumeDb = 15; // cue-bgm-a is kept and inherited by page-b/page-c
  assert.equal(warns(retained), true, 'kept cards (direct or inherited) count');
});

test('usesOfflineBoostedAudio grades tracks, clip bases, keyframes and global cards', () => {
  const asset = { assetId: 'aud', volumeDb: 0 };
  assert.equal(usesOfflineBoostedAudio({ audioClips: [] }), false);
  assert.equal(
    usesOfflineBoostedAudio({ audioClips: [], audioTracks: [{ gainDb: 0 } as never] }),
    false,
  );
  assert.equal(
    usesOfflineBoostedAudio({ audioClips: [], audioTracks: [{ gainDb: 0.5 } as never] }),
    true,
  );
  assert.equal(usesOfflineBoostedAudio({ audioClips: [clip({ gainDb: 0 }) as never] }), false);
  assert.equal(usesOfflineBoostedAudio({ audioClips: [clip({ gainDb: 3 }) as never] }), true);
  assert.equal(usesOfflineReducedAudio({ audioClips: [clip({ gainDb: 3 }) as never] }), true);
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [
        clip({ gainDb: 3, audioEffects: { gainKeyframes: [{ time: 0, value: -6 }] } }) as never,
      ],
    }),
    false,
    'an active gain envelope replaces the static boost',
  );
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [
        clip({ gainDb: null, audioEffects: { gainKeyframes: [{ time: 0, value: 12 }] } }) as never,
      ],
    }),
    false,
    'a muted clip ignores its gain envelope',
  );
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [
        clip({
          gainDb: undefined,
          audioEffects: {
            gainKeyframes: [
              { time: 0, value: -6 },
              { time: 1, value: 12 },
            ],
          },
        }) as never,
      ],
    }),
    true,
  );
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [clip({ gainDb: 0, audioEffects: { volumeEnabled: false } }) as never],
    }),
    false,
    'a disabled volume envelope cannot boost the signal',
  );
  assert.equal(usesOfflineBoostedAudio({ audioClips: [] }, [asset]), false);
  assert.equal(
    usesOfflineBoostedAudio({ audioClips: [] }, [{ assetId: 'aud', volumeDb: 3 }]),
    true,
  );
  assert.equal(
    usesOfflineBoostedAudio({ audioClips: [] }, [{ assetId: null, volumeDb: 12 }]),
    false,
    'a stop card has no source to boost',
  );
  assert.equal(
    usesOfflineReducedAudio({ audioClips: [clip({ pan: -0.2 }) as never] }),
    true,
    'the existing single-argument call still detects pan',
  );
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [],
      interactionGraph: {
        nodes: [
          {
            id: 'n1',
            kind: 'action',
            action: { kind: 'play-sfx', assetId: 'aud', volumeDb: 12 },
          },
        ],
        edges: [],
      },
    }),
    true,
    'positive play-sfx interaction gain triggers the offline boost warning',
  );
  assert.equal(
    usesOfflineBoostedAudio({
      audioClips: [],
      interactionGraph: {
        nodes: [
          {
            id: 'n1',
            kind: 'action',
            action: { kind: 'play-sfx', assetId: 'aud', volumeDb: 0 },
          },
        ],
        edges: [],
      },
    }),
    false,
  );
});

test('setGlobalChannelPreviewEnabled leaves the project and the other channel alone', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const before = JSON.stringify(project);
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  engine.setGlobalChannelPreviewEnabled('ambience', false);
  engine.setGlobalChannelPreviewEnabled('ambience', true);
  assert.equal(JSON.stringify(project), before, 'preview toggles never touch the project');
  assert.equal(engine.channel('bgm').cueId, 'cue-bgm');
  engine.dispose();
});

test('syncLocalTrackAudibility toggles mute/solo on persistent buses without restarting voices', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  project.pages[0].audioTracks.push({
    id: 'at-second',
    name: '副轨',
    muted: false,
    locked: false,
    gainDb: 0,
  });
  project.pages[0].audioClips.push({
    id: 'clip-second',
    trackId: 'at-second',
    assetId: project.pages[0].audioClips[0].assetId,
    startAt: 0,
    duration: 5,
    offset: 0,
    volume: 1,
    loop: false,
    enabled: true,
    groupId: null,
  });
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startLocal(project.pages[0], 0, 1);
  assert.equal(FakeAudio.created.length, 2);
  const [firstVoice, secondVoice] = FakeAudio.created;
  const buses = busGains(context);
  assert.equal(buses.length, 2);

  // Mute first track: its bus ramps to 0 while second track keeps playing untouched.
  const mutedPage = {
    ...project.pages[0],
    audioTracks: project.pages[0].audioTracks.map((t) =>
      t.id === 'at-main' ? { ...t, muted: true } : t,
    ),
  };
  engine.syncLocalTrackAudibility(mutedPage, 1);
  assert.equal(FakeAudio.created.length, 2, 'no voice recreated on mute toggle');
  assert.equal(firstVoice.pauseCalls, 0);
  assert.equal(secondVoice.pauseCalls, 0);
  approx(buses[0].gain.latest()!.value, 0, 'muted track bus ramps to 0', 1e-6);

  // Unmute first track: bus restores stored gain without recreating any voice.
  engine.syncLocalTrackAudibility(project.pages[0], 1.5);
  assert.equal(FakeAudio.created.length, 2, 'no voice recreated on unmute');
  approx(
    buses[0].gain.latest()!.value,
    dbToGain(project.pages[0].audioTracks[0].gainDb ?? 0),
    'unmuted track bus restores stored gain',
    1e-6,
  );
  engine.dispose();
});

test('setGlobalChannelDuckPreview smoothly updates running global voice without restart', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startPage(project, project.pages[0], { includeGlobal: true });
  const beforeCount = FakeAudio.created.length;
  engine.setGlobalChannelDuckPreview('bgm', -12);
  assert.equal(FakeAudio.created.length, beforeCount, 'preview never restarts global voice');
  approx(engine.channel('bgm').gain, dbToGain(-12), 'bgm voice reflects live duck preview', 1e-6);
  engine.setGlobalChannelDuckPreview('bgm', null);
  approx(engine.channel('bgm').gain, dbToGain(0), 'clearing preview restores page gain', 1e-6);
  engine.dispose();
});

test('setGlobalChannelDuckPreview keepGain clears sticky preview so reapplyGlobal follows later override/undo', () => {
  FakeAudio.created = [];
  const context = new FakeContext();
  const clock = { value: 0 };
  const project = meterProject();
  const page = project.pages[0];
  page.globalAudio = { bgm: { cueId: 'cue-bgm', override: 'duck', duckDb: -8 } };
  const engine = webaudioEngine(context, clock);
  engine.setProject(project);
  engine.startPage(project, page, { includeGlobal: true });
  const beforeCount = FakeAudio.created.length;

  // Drag duck fader to -18 dB and commit with keepGain: true (matching usePagePlayback).
  engine.setGlobalChannelDuckPreview('bgm', -18);
  approx(engine.channel('bgm').gain, dbToGain(-18), 'live preview hits -18 dB', 1e-6);
  engine.setGlobalChannelDuckPreview('bgm', null, { keepGain: true });
  approx(
    engine.channel('bgm').gain,
    dbToGain(-18),
    'keepGain keeps -18 dB smoothly until committed snapshot arrives',
    1e-6,
  );

  // Committed snapshot switches override back to follow (0 dB); sticky preview must not hijack it.
  const nextPage = structuredClone(page);
  nextPage.globalAudio = { bgm: { cueId: 'cue-bgm', override: 'follow' } };
  const nextProject = { ...project, pages: [nextPage] };
  engine.reapplyGlobal(nextProject, nextPage);
  clock.value = 0.5;
  engine.pump();
  assert.equal(FakeAudio.created.length, beforeCount, 'reapplyGlobal never restarts global voice');
  approx(
    engine.channel('bgm').gain,
    dbToGain(0),
    'follow override reaches 0 dB after keepGain clear',
    1e-6,
  );
  engine.dispose();
});

test('HTMLAudio file:// fallback caps pre-fade +15 dB gain to 1.0 so fade-in ramps smoothly', () => {
  FakeAudio.created = [];
  const clock = { value: 0 };
  const project = meterProject();
  const page = project.pages[0];
  page.audioTracks[0].gainDb = 15;
  page.audioClips[0].fadeIn = { duration: 2, curve: 'linear' };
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
  engine.startLocal(page, 1, 1);
  assert.equal(engine.usingElementFallback, true);
  approx(
    FakeAudio.created[0].volume,
    0.5,
    '+15 dB linear fade-in at 50% stays 0.5 under file://',
    1e-2,
  );
  engine.dispose();
});
