import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type AudioClip,
  type Project,
} from '../src/core/project.ts';
import {
  MAX_AUDIO_GAIN_DB,
  MIN_AUDIO_GAIN_DB,
  MIN_AUDIO_SPLIT_SECONDS,
  canSplitAudioClip,
  clampAudioDb,
  dbToGain,
  gainToDb,
  resolvePageGlobalAudio,
  sampleAudioClip,
  splitAudioClip,
} from '../src/core/audio-effects.ts';
import {
  assetUsageInPages,
  referencedAssetIdsInPages,
  scanUnusedAssets,
} from '../src/core/assets-cleanup.ts';
import { buildAssetUsageMap } from '../src/core/assets-model.ts';
import { captureClipboard } from '../src/core/timeline-clipboard.ts';
import { audioClipPlayable } from '../src/core/timeline-model.ts';
import { pagePlaybackDuration } from '../src/core/timeline.ts';

const close = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`);

const audioAsset = (id: string, duration = 30) => ({
  id,
  name: id + '.mp3',
  kind: 'audio' as const,
  path: 'assets/' + id + '.mp3',
  mime: 'audio/mpeg',
  duration,
});

const imageAsset = (id: string) => ({
  id,
  name: id + '.png',
  kind: 'image' as const,
  path: 'assets/' + id + '.png',
  mime: 'image/png',
  width: 8,
  height: 8,
});

const clip = (overrides: Partial<AudioClip> = {}): AudioClip => ({
  id: 'clip-1',
  trackId: 'track-1',
  assetId: 'aud-bgm',
  startAt: 1,
  duration: 4,
  offset: 0,
  volume: 1,
  loop: false,
  enabled: true,
  groupId: null,
  ...overrides,
});

function makeService() {
  const service = new CommandService(createProject('音频模型', 1280, 720));
  service.execute({ type: 'asset.add', asset: audioAsset('aud-bgm') });
  service.execute({ type: 'asset.add', asset: audioAsset('aud-rain', 20) });
  service.execute({ type: 'asset.add', asset: imageAsset('img-cover') });
  return service;
}

const addPage = (service: CommandService, name: string) =>
  service.execute({ type: 'page.add', name }).id!;

test('legacy projects without audio fields validate unchanged', () => {
  const legacy = {
    schemaVersion: 1,
    id: 'legacy-project',
    name: '旧工程',
    revision: 3,
    width: 1280,
    height: 720,
    startPageId: 'pg-1',
    pages: [
      {
        id: 'pg-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [audioAsset('aud-legacy')],
  };
  const project = validateProject(legacy);
  assert.deepEqual(project.audioCues, []);
  assert.deepEqual(project.assetBins, []);
  assert.equal(project.pages[0].globalAudio, undefined);
  assert.equal(project.pages[0].audioTracks.length, 3);
  assert.equal(project.assets[0].id, 'aud-legacy');
  // A legacy clip without gainDb keeps sampling from its linear volume.
  const sampled = sampleAudioClip(clip({ volume: 0.5, startAt: 0 }), 0);
  close(sampled.baseGain, 0.5);
  close(sampled.gain, 0.5);
});

test('decibel helpers match the documented conversion table', () => {
  close(dbToGain(0), 1);
  close(dbToGain(6), Math.pow(10, 6 / 20), 1e-9);
  close(dbToGain(-6), Math.pow(10, -6 / 20), 1e-9);
  assert.equal(dbToGain(-60), 0);
  assert.equal(dbToGain(-80), 0);
  assert.equal(dbToGain(null), 0);
  assert.equal(gainToDb(1), 0);
  close(gainToDb(0.5)!, -6.0206, 1e-3);
  assert.equal(gainToDb(0), null);
  assert.equal(gainToDb(0.0005), null);
  close(gainToDb(4)!, 20 * Math.log10(4), 1e-9);
});

test('gain ceiling is +15 dB across helpers, project schema and command schema', () => {
  assert.equal(MAX_AUDIO_GAIN_DB, 15);
  assert.equal(MIN_AUDIO_GAIN_DB, -60);
  close(dbToGain(15), Math.pow(10, 15 / 20), 1e-9);
  close(dbToGain(15), 5.623413251903491, 1e-9);
  close(dbToGain(20), dbToGain(15), 1e-9);
  close(dbToGain(Number.POSITIVE_INFINITY), dbToGain(15), 1e-9);
  assert.equal(dbToGain(Number.NEGATIVE_INFINITY), 0);
  assert.equal(dbToGain(Number.NaN), 0);
  assert.equal(clampAudioDb(15), 15);
  assert.equal(clampAudioDb(15.1), 15);
  assert.equal(clampAudioDb(99), 15);
  assert.equal(clampAudioDb(-60), -60);
  assert.equal(clampAudioDb(-200), -60);
  assert.equal(clampAudioDb(Number.NaN), 0);
  close(gainToDb(Math.pow(10, 15 / 20))!, 15, 1e-9);
  assert.equal(gainToDb(100), 15);

  const levelClip = (gainDb: number) => ({
    id: 'clip-level',
    trackId: 'at-loud',
    assetId: 'aud-bgm',
    startAt: 0,
    duration: 2,
    offset: 0,
    volume: 1,
    loop: false,
    enabled: true,
    gainDb,
  });
  const loud = () => ({
    schemaVersion: 1 as const,
    id: 'loud-work',
    name: '响度',
    revision: 0,
    width: 800,
    height: 600,
    startPageId: 'p1',
    audioCues: [
      {
        id: 'cue-loud',
        name: '响度',
        channel: 'bgm' as const,
        mode: 'play' as const,
        assetId: 'aud-bgm',
        volumeDb: 15,
      },
    ],
    pages: [
      {
        id: 'p1',
        name: 'P1',
        position: { x: 0, y: 0 },
        layers: [],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none' as const, duration: 0.5 },
        background: '#ffffff',
        audioTracks: [{ id: 'at-loud', name: '大电平', muted: false, gainDb: 15 }],
        audioClips: [levelClip(15)],
      },
    ],
    assets: [audioAsset('aud-bgm')],
  });

  const valid = validateProject(loud());
  assert.equal(valid.pages[0].audioTracks[0].gainDb, 15);
  assert.equal(valid.pages[0].audioClips[0].gainDb, 15);
  assert.equal(valid.audioCues[0].volumeDb, 15);

  const overTrack = structuredClone(loud());
  overTrack.pages[0].audioTracks[0].gainDb = 15.1;
  assert.throws(() => validateProject(overTrack));
  const overClip = structuredClone(loud());
  overClip.pages[0].audioClips[0].gainDb = 15.1;
  assert.throws(() => validateProject(overClip));
  const overCue = structuredClone(loud());
  overCue.audioCues[0].volumeDb = 15.1;
  assert.throws(() => validateProject(overCue));

  // Gain keyframes share one unbounded schema field (pan reuses it), so the
  // sampler keeps clamping them to the new ceiling instead of rejecting them.
  const keyed = clip({
    gainDb: 0,
    audioEffects: { gainKeyframes: [{ time: 0, value: 20 }] },
  });
  close(sampleAudioClip(keyed, 0).baseGain, dbToGain(15), 1e-9);
  const panKeyed = clip({
    gainDb: 0,
    audioEffects: { panKeyframes: [{ time: 0, value: 0.5 }] },
  });
  close(sampleAudioClip(panKeyed, 0).pan, 0.5, 1e-9);

  const service = makeService();
  const pageId = addPage(service, 'A');
  const trackId = service.project.pages[0].audioTracks[0].id;
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId,
    patch: { gainDb: 15 },
  });
  assert.equal(service.project.pages[0].audioTracks[0].gainDb, 15);
  assert.throws(
    () =>
      service.execute({
        type: 'track.patch',
        pageId,
        group: 'audio',
        trackId,
        patch: { gainDb: 15.1 },
      }),
    /INVALID_COMMAND/,
  );

  const clipId = service.execute({ type: 'audio.add', pageId, assetId: 'aud-bgm', at: 0 }).id!;
  service.execute({ type: 'audio.patch', pageId, clipId, patch: { gainDb: 15 } });
  assert.equal(service.project.pages[0].audioClips[0].gainDb, 15);
  assert.throws(
    () => service.execute({ type: 'audio.patch', pageId, clipId, patch: { gainDb: 15.1 } }),
    /INVALID_COMMAND/,
  );

  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    volumeDb: 15,
  }).id!;
  assert.equal(service.project.audioCues.find((cue) => cue.id === cueId)?.volumeDb, 15);
  assert.throws(
    () =>
      service.execute({
        type: 'audioCue.add',
        channel: 'bgm',
        assetId: 'aud-bgm',
        volumeDb: 15.1,
      }),
    /INVALID_COMMAND/,
  );
});

test('audioCue.add applies defaults and rejects invalid asset/channel combinations', () => {
  const service = makeService();
  const bgmId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    name: '森林夜曲',
  }).id!;
  const bgm = service.project.audioCues.find((cue) => cue.id === bgmId)!;
  assert.equal(bgm.mode, 'play');
  assert.equal(bgm.volumeDb, 0);
  assert.equal(bgm.loop, true);
  assert.equal(bgm.fadeIn, 0.4);
  assert.equal(bgm.fadeOut, 0.6);
  assert.equal(bgm.crossfade, 0.8);
  assert.equal(bgm.width, 320);
  assert.equal(bgm.assetId, 'aud-bgm');

  assert.throws(
    () => service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'img-cover' }),
    /INVALID_AUDIO/,
  );
  assert.throws(() => service.execute({ type: 'audioCue.add', channel: 'bgm' }), /INVALID_AUDIO/);

  const stopId = service.execute({
    type: 'audioCue.add',
    channel: 'ambience',
    mode: 'stop',
    assetId: 'aud-rain',
    name: '雨停',
  }).id!;
  const stop = service.project.audioCues.find((cue) => cue.id === stopId)!;
  assert.equal(stop.assetId, null);
  assert.equal(stop.mode, 'stop');

  // Switching back to play requires an asset again.
  assert.throws(
    () => service.execute({ type: 'audioCue.patch', cueId: stopId, patch: { mode: 'play' } }),
    /INVALID_AUDIO/,
  );
  service.execute({
    type: 'audioCue.patch',
    cueId: stopId,
    patch: { mode: 'play', assetId: 'aud-rain' },
  });
  assert.equal(service.project.audioCues.find((cue) => cue.id === stopId)!.assetId, 'aud-rain');

  // A blank name is refused by the command layer (schema allows whitespace).
  assert.throws(
    () => service.execute({ type: 'audioCue.patch', cueId: stopId, patch: { name: '   ' } }),
    /INVALID_CUE_NAME/,
  );
  assert.throws(
    () => service.execute({ type: 'audioCue.patch', cueId: 'missing', patch: { name: 'x' } }),
    /AUDIO_CUE_NOT_FOUND/,
  );
});

test('audioCue.patch switches channel and drops old-channel page bindings atomically', () => {
  const service = makeService();
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
  }).id!;
  const pageA = addPage(service, 'A');
  const pageB = addPage(service, 'B');
  service.execute({ type: 'globalAudio.assign', pageIds: [pageA, pageB], channel: 'bgm', cueId });

  service.execute({ type: 'audioCue.patch', cueId, patch: { channel: 'ambience' } });
  const project = service.project;
  for (const id of [pageA, pageB]) {
    const page = project.pages.find((item) => item.id === id)!;
    assert.equal(page.globalAudio?.bgm?.cueId, undefined);
  }
  // One undo restores both the card channel and both bindings.
  service.undo();
  const restored = service.project;
  assert.equal(restored.audioCues[0].channel, 'bgm');
  assert.equal(restored.pages.find((item) => item.id === pageA)!.globalAudio?.bgm?.cueId, cueId);
  assert.equal(restored.pages.find((item) => item.id === pageB)!.globalAudio?.bgm?.cueId, cueId);
});

test('globalAudio.assign binds batches in one undo step and enforces channel matching', () => {
  const service = makeService();
  const bgmId = service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'aud-bgm' }).id!;
  const ambienceId = service.execute({
    type: 'audioCue.add',
    channel: 'ambience',
    assetId: 'aud-rain',
  }).id!;
  const pageA = addPage(service, 'A');
  const pageB = addPage(service, 'B');
  const pageC = addPage(service, 'C');

  service.execute({
    type: 'globalAudio.assign',
    pageIds: [pageA, pageB, pageC],
    channel: 'bgm',
    cueId: bgmId,
  });
  for (const id of [pageA, pageB, pageC])
    assert.equal(
      service.project.pages.find((page) => page.id === id)!.globalAudio?.bgm?.cueId,
      bgmId,
    );

  // A single Ctrl+Z clears the whole box selection.
  service.undo();
  for (const id of [pageA, pageB, pageC])
    assert.equal(
      service.project.pages.find((page) => page.id === id)!.globalAudio?.bgm?.cueId,
      undefined,
    );
  service.redo();
  assert.equal(
    service.project.pages.find((page) => page.id === pageA)!.globalAudio?.bgm?.cueId,
    bgmId,
  );

  assert.throws(
    () =>
      service.execute({
        type: 'globalAudio.assign',
        pageIds: [pageA],
        channel: 'bgm',
        cueId: ambienceId,
      }),
    /INVALID_AUDIO_CUE/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'globalAudio.assign',
        pageIds: [pageA, pageA],
        channel: 'bgm',
        cueId: bgmId,
      }),
    /DUPLICATE_PAGE/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'globalAudio.assign',
        pageIds: ['missing-page'],
        channel: 'bgm',
        cueId: bgmId,
      }),
    /页面不存在/,
  );

  service.execute({ type: 'globalAudio.assign', pageIds: [pageA], channel: 'bgm', cueId: null });
  assert.equal(
    service.project.pages.find((page) => page.id === pageA)!.globalAudio?.bgm,
    undefined,
  );
  assert.equal(
    service.project.pages.find((page) => page.id === pageB)!.globalAudio?.bgm?.cueId,
    bgmId,
  );
});

test('globalAudio.override stores duck policy without touching the binding', () => {
  const service = makeService();
  const cueId = service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'aud-bgm' }).id!;
  const pageId = addPage(service, 'A');
  service.execute({ type: 'globalAudio.assign', pageIds: [pageId], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.override',
    pageId,
    channel: 'bgm',
    override: 'duck',
    duckDb: -8,
  });
  let slot = service.project.pages[0].globalAudio?.bgm;
  assert.equal(slot?.cueId, cueId);
  assert.equal(slot?.override, 'duck');
  assert.equal(slot?.duckDb, -8);

  service.execute({ type: 'globalAudio.override', pageId, channel: 'bgm', override: 'ignore' });
  slot = service.project.pages[0].globalAudio?.bgm;
  assert.equal(slot?.override, 'ignore');
  assert.equal(slot?.duckDb, -8);
  assert.throws(
    () =>
      service.execute({
        type: 'globalAudio.override',
        pageId: 'missing',
        channel: 'bgm',
        override: 'follow',
      }),
    /页面不存在/,
  );
});

test('audioCue.delete clears every page binding in the same undo step', () => {
  const service = makeService();
  const cueId = service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'aud-bgm' }).id!;
  const pageA = addPage(service, 'A');
  const pageB = addPage(service, 'B');
  service.execute({ type: 'globalAudio.assign', pageIds: [pageA, pageB], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.override',
    pageId: pageA,
    channel: 'bgm',
    override: 'duck',
    duckDb: -6,
  });

  service.execute({ type: 'audioCue.delete', cueId });
  assert.equal(service.project.audioCues.length, 0);
  assert.equal(
    service.project.pages.find((page) => page.id === pageA)!.globalAudio?.bgm?.cueId,
    undefined,
  );
  // The override survived because the slot still carries a policy.
  assert.equal(
    service.project.pages.find((page) => page.id === pageA)!.globalAudio?.bgm?.override,
    'duck',
  );
  assert.equal(
    service.project.pages.find((page) => page.id === pageB)!.globalAudio?.bgm,
    undefined,
  );

  service.undo();
  assert.equal(service.project.audioCues[0].id, cueId);
  assert.equal(
    service.project.pages.find((page) => page.id === pageB)!.globalAudio?.bgm?.cueId,
    cueId,
  );
});

test('resolvePageGlobalAudio reports direct, inherited, ambiguous and none', () => {
  const service = makeService();
  const cueA = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    name: '森林夜曲',
  }).id!;
  const cueB = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-rain',
    name: '雨声',
  }).id!;
  const p1 = addPage(service, '入林');
  const p2 = addPage(service, '小径');
  const p3 = addPage(service, '岔路');
  const p4 = addPage(service, '汇合');
  service.execute({ type: 'exit.add', pageId: p1, label: '进', target: p2 });
  service.execute({ type: 'exit.add', pageId: p2, label: '进', target: p4 });
  service.execute({ type: 'exit.add', pageId: p3, label: '进', target: p4 });
  service.execute({ type: 'globalAudio.assign', pageIds: [p1], channel: 'bgm', cueId: cueA });
  service.execute({ type: 'globalAudio.assign', pageIds: [p2], channel: 'bgm', cueId: cueA });

  let resolved = resolvePageGlobalAudio(service.project, p1, 'bgm');
  assert.equal(resolved.kind, 'direct');
  if (resolved.kind === 'direct') assert.equal(resolved.cue.id, cueA);

  resolved = resolvePageGlobalAudio(service.project, p2, 'bgm');
  assert.equal(resolved.kind, 'direct');

  // p2 (cueA) is the only upstream card; p3 is unbound, so the merge inherits.
  resolved = resolvePageGlobalAudio(service.project, p4, 'bgm');
  assert.equal(resolved.kind, 'inherited');
  if (resolved.kind === 'inherited') {
    assert.equal(resolved.cue.id, cueA);
    assert.equal(resolved.fromPageName, '小径');
  }

  // A third branch carrying a different card makes the merge ambiguous.
  service.execute({ type: 'globalAudio.assign', pageIds: [p3], channel: 'bgm', cueId: cueB });
  resolved = resolvePageGlobalAudio(service.project, p4, 'bgm');
  assert.equal(resolved.kind, 'ambiguous');
  if (resolved.kind === 'ambiguous')
    assert.deepEqual(
      resolved.candidates.map((candidate) => candidate.cue.id).sort(),
      [cueA, cueB].sort(),
    );

  service.execute({ type: 'globalAudio.assign', pageIds: [p2], channel: 'bgm', cueId: null });
  assert.equal(resolvePageGlobalAudio(service.project, p4, 'bgm').kind, 'ambiguous');
  service.execute({ type: 'globalAudio.assign', pageIds: [p2], channel: 'bgm', cueId: cueA });
  // Same card from two branches converges back to inherited.
  service.execute({ type: 'globalAudio.assign', pageIds: [p3], channel: 'bgm', cueId: cueA });
  resolved = resolvePageGlobalAudio(service.project, p4, 'bgm');
  assert.equal(resolved.kind, 'inherited');
  if (resolved.kind === 'inherited') {
    assert.equal(resolved.cue.id, cueA);
    assert.equal(resolved.fromPageName, '小径');
  }

  // Nearest binding wins over a farther different card: insert p5 between p2
  // and p4 carrying cueB while p2 keeps cueA -> p4 now comes from p5 only.
  const p5 = addPage(service, '远路');
  service.execute({ type: 'globalAudio.assign', pageIds: [p3], channel: 'bgm', cueId: null });
  service.execute({
    type: 'exit.patch',
    pageId: p2,
    exitId: service.project.pages[1].exits[0].id,
    target: p5,
  });
  service.execute({ type: 'exit.add', pageId: p5, label: '进', target: p4 });
  service.execute({ type: 'globalAudio.assign', pageIds: [p5], channel: 'bgm', cueId: cueB });
  resolved = resolvePageGlobalAudio(service.project, p4, 'bgm');
  assert.equal(resolved.kind, 'inherited');
  if (resolved.kind === 'inherited') assert.equal(resolved.cue.id, cueB);

  // No binding anywhere upstream.
  const lone = addPage(service, '孤页');
  resolved = resolvePageGlobalAudio(service.project, lone, 'bgm');
  assert.equal(resolved.kind, 'none');
  assert.deepEqual(resolved.slot, {});

  // Cycles must terminate instead of looping forever.
  const c1 = addPage(service, '环一');
  const c2 = addPage(service, '环二');
  service.execute({ type: 'exit.add', pageId: c1, label: 'a', target: c2 });
  service.execute({ type: 'exit.add', pageId: c2, label: 'b', target: c1 });
  assert.equal(resolvePageGlobalAudio(service.project, c2, 'bgm').kind, 'none');
});

test('sampleAudioClip resolves legacy volume, dB, fades, keyframes, pan and track fader', () => {
  const legacy = clip({ volume: 0.5, startAt: 0 });
  close(sampleAudioClip(legacy, 0).baseGain, 0.5);

  const staticDb = clip({ gainDb: -6, startAt: 0 });
  close(sampleAudioClip(staticDb, 0).baseGain, Math.pow(10, -6 / 20), 1e-9);
  assert.equal(sampleAudioClip(clip({ gainDb: null, startAt: 0 }), 0).gain, 0);

  const linearIn = clip({
    startAt: 10,
    duration: 4,
    fadeIn: { duration: 1, curve: 'linear' },
  });
  assert.equal(sampleAudioClip(linearIn, 10).inRange, true);
  close(sampleAudioClip(linearIn, 10).gain, 0);
  close(sampleAudioClip(linearIn, 10.5).gain, 0.5);
  close(sampleAudioClip(linearIn, 11).gain, 1);
  assert.equal(sampleAudioClip(linearIn, 9.9).inRange, false);
  assert.equal(sampleAudioClip(linearIn, 9.9).gain, 0);
  assert.equal(sampleAudioClip(linearIn, 14.1).inRange, false);

  const equalPower = clip({
    startAt: 0,
    duration: 4,
    fadeIn: { duration: 2, curve: 'equal-power' },
  });
  close(sampleAudioClip(equalPower, 1).gain, Math.sin(Math.PI / 4), 1e-9);

  const fadeOut = clip({ startAt: 0, duration: 4, fadeOut: { duration: 1, curve: 'linear' } });
  close(sampleAudioClip(fadeOut, 3).gain, 1);
  close(sampleAudioClip(fadeOut, 4).gain, 0);

  const keyed = clip({
    startAt: 0,
    duration: 4,
    audioEffects: {
      gainKeyframes: [
        { time: 0, value: 0 },
        { time: 2, value: -6, easing: 'linear' },
      ],
    },
  });
  close(sampleAudioClip(keyed, 1).gainDb!, -3, 1e-6);
  close(sampleAudioClip(keyed, 1).gain, Math.pow(10, -3 / 20), 1e-9);
  // Keyframe times are page seconds (design 3.3), not clip-local seconds.
  const lateStart = clip({
    startAt: 5,
    duration: 4,
    audioEffects: {
      gainKeyframes: [
        { time: 5, value: 0 },
        { time: 7, value: -6, easing: 'linear' },
      ],
    },
  });
  close(sampleAudioClip(lateStart, 6).gainDb!, -3, 1e-6);
  close(sampleAudioClip(lateStart, 5).gainDb!, 0, 1e-6);
  // A bypassed group contributes unity gain or centered pan.
  assert.equal(sampleAudioClip({ ...keyed, gainDb: null }, 1).gain, 0);
  assert.ok(sampleAudioClip(clip({ untilPageExit: true, startAt: 0, duration: 1 }), 4).gain > 0);
  const bypassed = clip({
    ...keyed,
    gainDb: -12,
    audioEffects: { ...keyed.audioEffects, volumeEnabled: false },
  });
  close(sampleAudioClip(bypassed, 1).baseGain, 1, 1e-9);

  const panned = clip({
    startAt: 0,
    pan: 0.25,
    audioEffects: {
      panKeyframes: [
        { time: 0, value: -1 },
        { time: 4, value: 1 },
      ],
    },
  });
  close(sampleAudioClip(panned, 2).pan, 0);
  const bypassedPan = clip({
    ...panned,
    audioEffects: { ...panned.audioEffects, panEnabled: false },
  });
  close(sampleAudioClip(bypassedPan, 2).pan, 0);
  assert.equal(sampleAudioClip(clip({ pan: 5 }), 1).pan, 1);

  close(
    sampleAudioClip(clip({ startAt: 0, gainDb: 0 }), 0, { trackGainDb: -6 }).gain,
    Math.pow(10, -6 / 20),
    1e-9,
  );
});

test('splitAudioClip splits fades, offsets, loop wrap and keyframes', () => {
  const legacy = splitAudioClip(clip({ startAt: 0, duration: 4, untilPageExit: true }), 2);
  assert.ok(!legacy.left.untilPageExit && legacy.right.untilPageExit);
  const source = clip({
    startAt: 2,
    duration: 6,
    offset: 1,
    fadeIn: { duration: 1, curve: 'linear' },
    fadeOut: { duration: 1.5, curve: 'linear' },
    pan: 0.2,
    filter: { type: 'muffled', mix: 0.5, enabled: true },
    groupId: 'group-1',
    audioEffects: {
      gainKeyframes: [
        { time: 2, value: 0 },
        { time: 8, value: 6, easing: 'linear' },
      ],
    },
  });
  assert.equal(canSplitAudioClip(source, 2 + MIN_AUDIO_SPLIT_SECONDS), true);
  assert.equal(canSplitAudioClip(source, 2.049), false);
  assert.equal(canSplitAudioClip(source, 2.01), false);
  assert.equal(canSplitAudioClip(source, 7.99), false);
  assert.throws(() => splitAudioClip(source, 2.01), /INVALID_SPLIT/);
  assert.throws(() => splitAudioClip(source, 7.98), /INVALID_SPLIT/);

  const { left, right } = splitAudioClip(source, 5);
  assert.equal(left.id, source.id);
  assert.equal(left.startAt, 2);
  assert.equal(left.duration, 3);
  assert.equal(left.fadeIn?.duration, 1);
  assert.equal(left.fadeOut, undefined);
  assert.equal(left.groupId, null);
  assert.equal(right.startAt, 5);
  assert.equal(right.duration, 3);
  assert.equal(right.offset, 4);
  assert.equal(right.fadeIn, undefined);
  assert.equal(right.fadeOut?.duration, 1.5);
  assert.equal(right.groupId, null);
  assert.notEqual(right.id, left.id);
  assert.equal(right.filter?.type, 'muffled');
  assert.equal(right.pan, 0.2);

  const leftKeys = left.audioEffects?.gainKeyframes ?? [];
  const rightKeys = right.audioEffects?.gainKeyframes ?? [];
  assert.deepEqual(
    leftKeys.map((key) => key.time),
    [2, 5],
  );
  assert.deepEqual(
    rightKeys.map((key) => key.time),
    [5, 8],
  );
  close(leftKeys[1].value, 3, 1e-6);
  close(rightKeys[0].value, 3, 1e-6);
  close(rightKeys[1].value, 6, 1e-6);

  const looped = clip({ startAt: 0, duration: 6, offset: 1, loop: true });
  const loopedSplit = splitAudioClip(looped, 3, { assetDuration: 2 });
  assert.equal(loopedSplit.right.offset, 0);
  assert.equal(loopedSplit.left.duration, 3);
});

test('page-time audio keyframes follow clip moves and clipboard pastes', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 2,
    duration: 6,
  }).id!;
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: {
      audioEffects: {
        gainKeyframes: [
          { time: 2, value: 0 },
          { time: 8, value: -6, easing: 'linear' },
        ],
      },
    },
  });
  const times = () =>
    (service.project.pages[0].audioClips[0].audioEffects?.gainKeyframes ?? []).map(
      (key) => key.time,
    );
  assert.deepEqual(times(), [2, 8]);

  // Property-panel move shifts page-time keys with the clip.
  service.execute({ type: 'audio.patch', pageId, clipId, patch: { startAt: 4 } });
  assert.deepEqual(times(), [4, 10]);

  // Timeline drag uses clips.move and must shift them too.
  service.execute({
    type: 'clips.move',
    pageId,
    moves: [{ clip: { kind: 'audio', id: clipId }, start: 1 }],
  });
  assert.deepEqual(times(), [1, 7]);

  // Copy/paste re-bases the frozen page times to the pasted start.
  const clipboard = captureClipboard(service.project.pages[0], service.project.id, [
    { kind: 'audio', id: clipId },
  ])!;
  service.execute({ type: 'clips.paste', pageId, at: 20, clipboard });
  const pasted = service.project.pages[0].audioClips.find((clip) => clip.id !== clipId)!;
  assert.equal(pasted.startAt, 20);
  assert.deepEqual(
    (pasted.audioEffects?.gainKeyframes ?? []).map((key) => key.time),
    [20, 26],
  );

  service.undo();
  assert.equal(service.project.pages[0].audioClips.length, 1);
});

test('audio.split command returns the new right clip id and undoes in one step', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 2,
    duration: 6,
    volume: 1,
  }).id!;
  const before = service.project.pages[0].audioClips.length;
  const rightId = service.execute({ type: 'audio.split', pageId, clipId, at: 5 }).id!;
  const clips = service.project.pages[0].audioClips;
  assert.equal(clips.length, before + 1);
  const left = clips.find((item) => item.id === clipId)!;
  const right = clips.find((item) => item.id === rightId)!;
  assert.equal(left.duration, 3);
  assert.equal(right.startAt, 5);
  assert.equal(right.duration, 3);
  assert.equal(right.offset, 3);
  // Undo restores the original single clip in one step.
  service.undo();
  assert.equal(service.project.pages[0].audioClips.length, before);
  assert.equal(service.project.pages[0].audioClips[0].duration, 6);

  // The smallest legal piece (0.05 s) still validates and undoes atomically.
  const tinyRight = service.execute({ type: 'audio.split', pageId, clipId, at: 2.05 }).id!;
  const tinyPieces = service.project.pages[0].audioClips;
  assert.equal(tinyPieces.find((item) => item.id === clipId)!.duration, 0.05);
  assert.equal(tinyPieces.find((item) => item.id === tinyRight)!.duration, 5.95);
  service.undo();
  assert.equal(service.project.pages[0].audioClips.length, before);

  assert.throws(
    () => service.execute({ type: 'audio.split', pageId, clipId, at: 2.01 }),
    /INVALID_SPLIT/,
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: left.trackId,
    patch: { locked: true },
  });
  assert.throws(
    () => service.execute({ type: 'audio.split', pageId, clipId, at: 5 }),
    /LOCKED_TRACK/,
  );
});

test('audio.patch accepts effect fields and keeps volume and gainDb in sync', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 0,
    duration: 4,
  }).id!;

  service.execute({ type: 'audio.patch', pageId, clipId, patch: { gainDb: -6 } });
  let clip = service.project.pages[0].audioClips[0];
  assert.equal(clip.gainDb, -6);
  close(clip.volume, Math.pow(10, -6 / 20), 1e-9);

  service.execute({ type: 'audio.patch', pageId, clipId, patch: { volume: 0.25 } });
  clip = service.project.pages[0].audioClips[0];
  close(clip.gainDb!, -12.0412, 1e-3);

  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: {
      fadeIn: { duration: 0.5, curve: 'linear' },
      fadeOut: { duration: 0.75, curve: 'linear' },
      pan: -0.4,
      filter: { type: 'phone', mix: 0.3, enabled: true },
      audioEffects: {
        gainKeyframes: [
          { time: 0, value: 0 },
          { time: 2, value: -12, easing: 'ease-in' },
        ],
      },
    },
  });
  clip = service.project.pages[0].audioClips[0];
  assert.equal(clip.fadeIn?.curve, 'linear');
  assert.equal(clip.fadeOut?.curve, 'linear');
  assert.equal(clip.pan, -0.4);
  assert.equal(clip.filter?.type, 'phone');
  assert.equal(clip.audioEffects?.gainKeyframes?.length, 2);

  const sampled = sampleAudioClip(clip, 0);
  close(sampled.baseGain, dbToGain(0));
  close(sampled.gain, 0); // fade-in starts at zero

  // Strict command schema rejects unsupported or out-of-order values.
  assert.throws(
    () =>
      service.execute({
        type: 'audio.patch',
        pageId,
        clipId,
        patch: { fadeIn: { duration: 4000, curve: 'linear' } },
      }),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'audio.patch',
        pageId,
        clipId,
        patch: {
          audioEffects: {
            gainKeyframes: [
              { time: 2, value: 0 },
              { time: 1, value: -3 },
            ],
          },
        },
      }),
    /INVALID_COMMAND/,
  );

  // Undo returns the previous effect payload untouched.
  service.undo();
  assert.equal(service.project.pages[0].audioClips[0].filter, undefined);
});

test('track.patch exposes solo and the dB fader for audio tracks only', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const trackId = service.project.pages[0].audioTracks[0].id;
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId,
    patch: { solo: true, gainDb: -12 },
  });
  const track = service.project.pages[0].audioTracks[0];
  assert.equal(track.solo, true);
  assert.equal(track.gainDb, -12);

  const objectTrackId = service.project.pages[0].objectTracks[0].id;
  assert.throws(
    () =>
      service.execute({
        type: 'track.patch',
        pageId,
        group: 'object',
        trackId: objectTrackId,
        patch: { solo: true },
      }),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'track.patch',
        pageId,
        group: 'audio',
        trackId,
        patch: { visible: true },
      }),
    /INVALID_COMMAND/,
  );
});

test('global audio cards protect their assets from delete, prune and cleanup scans', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    name: '森林夜曲',
  }).id!;

  assert.deepEqual(
    [...referencedAssetIdsInPages(service.project.pages, service.project.audioCues)].sort(),
    ['aud-bgm'],
  );
  const usage = assetUsageInPages(service.project.pages, service.project.audioCues);
  assert.equal(usage.get('aud-bgm')?.totalRefs, 1);
  assert.deepEqual(usage.get('aud-bgm')?.cues, [{ cueId, cueName: '森林夜曲', channel: 'bgm' }]);
  const map = buildAssetUsageMap(service.project);
  assert.equal(map.get('aud-bgm')?.totalRefs, 1);

  const scan = scanUnusedAssets({ current: service.project, history: service.historyVersions });
  assert.equal(
    scan.unused.some((asset) => asset.id === 'aud-bgm'),
    false,
  );
  assert.equal(scan.protectedAssetPaths.has('assets/aud-bgm.mp3'), true);

  assert.throws(
    () => service.execute({ type: 'asset.delete', assetIds: ['aud-bgm'] }),
    /正被全局音频卡「森林夜曲」使用/,
  );
  assert.deepEqual(service.pruneAssets(['aud-bgm']), []);

  // Stop cards carry no asset, so the same file is genuinely unused with one.
  service.execute({ type: 'audioCue.add', channel: 'ambience', mode: 'stop' });
  const unusedScan = scanUnusedAssets({
    current: service.project,
    history: [],
  });
  assert.equal(
    unusedScan.unused.some((asset) => asset.id === 'aud-bgm'),
    false,
  );

  // Deleting the card makes the asset collectable again, and history still
  // protects the file while the deletion can be undone.
  service.execute({ type: 'audioCue.delete', cueId });
  assert.equal(
    scanUnusedAssets({ current: service.project }).unused.some((asset) => asset.id === 'aud-bgm'),
    true,
  );
  const historyScan = scanUnusedAssets({
    current: service.project,
    history: service.historyVersions,
  });
  assert.equal(
    historyScan.protectedByHistory.some((asset) => asset.id === 'aud-bgm'),
    true,
  );
  assert.equal(
    historyScan.unused.some((asset) => asset.id === 'aud-bgm'),
    false,
  );
  assert.equal(pageId.length > 0, true);
});

test('project schema keeps audio cues in sync across save/validate round trips', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    volumeDb: 3,
    width: 640,
  }).id!;
  service.execute({ type: 'globalAudio.assign', pageIds: [pageId], channel: 'bgm', cueId });
  const serialized = JSON.parse(JSON.stringify(service.project)) as Project;
  const reparsed = validateProject(serialized);
  assert.equal(reparsed.audioCues[0].width, 640);
  assert.equal(reparsed.audioCues[0].volumeDb, 3);
  assert.equal(reparsed.pages[0].globalAudio?.bgm?.cueId, cueId);

  // Removing the cue must fail validation: page bindings would dangle.
  const dangling = structuredClone(serialized);
  dangling.audioCues = [];
  assert.throws(() => validateProject(dangling), /INVALID_AUDIO_CUE/);

  // A play card cannot point at an image asset or a missing one.
  const wrongAsset = structuredClone(serialized);
  wrongAsset.audioCues[0].assetId = 'img-cover';
  assert.throws(() => validateProject(wrongAsset), /INVALID_AUDIO/);

  // A stop card must carry no asset.
  const stopAsset = structuredClone(serialized);
  stopAsset.audioCues[0].mode = 'stop';
  stopAsset.audioCues[0].assetId = 'aud-bgm';
  assert.throws(() => validateProject(stopAsset), /INVALID_AUDIO_CUE/);

  // Duplicate cue ids are refused by the global id table.
  const duplicate = structuredClone(serialized);
  duplicate.audioCues.push({ ...duplicate.audioCues[0] });
  assert.throws(() => validateProject(duplicate), /DUPLICATE_ID/);
});

test('old projects stay byte-compatible apart from the default cue list', () => {
  const service = new CommandService(createProject('空', 1280, 720));
  addPage(service, 'A');
  const page = service.project.pages[0];
  assert.equal(page.globalAudio, undefined);
  assert.deepEqual(service.project.audioCues, []);
  assert.throws(
    () => service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'missing' }),
    /INVALID_AUDIO/,
  );
  const saved = JSON.parse(JSON.stringify(service.project));
  assert.deepEqual(saved.audioCues, []);
  assert.equal('globalAudio' in saved.pages[0], false);
});

test('trim-start keeps page-time keyframes on the same content while moves shift them', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 2,
    duration: 6,
  }).id!;
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: {
      audioEffects: {
        gainKeyframes: [
          { time: 2, value: 0 },
          { time: 8, value: -6, easing: 'linear' },
        ],
      },
    },
  });
  const keys = () =>
    (service.project.pages[0].audioClips[0].audioEffects?.gainKeyframes ?? []).map(
      (key) => key.time,
    );

  // Dragging the left edge moves startAt and offset by the same amount: the
  // audible content does not move, so the page-time keys must stay put.
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: { startAt: 3, offset: 1 },
  });
  assert.deepEqual(keys(), [2, 8]);
  assert.equal(service.project.pages[0].audioClips[0].duration, 6);

  // A real move (startAt changes without offset) still carries the curves.
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: { startAt: 5 },
  });
  assert.deepEqual(keys(), [4, 10]);
});

test('writing a volume keyframe clears a previous -Infinity mute', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 0,
    duration: 4,
  }).id!;
  service.execute({ type: 'audio.patch', pageId, clipId, patch: { gainDb: null } });
  assert.equal(sampleAudioClip(service.project.pages[0].audioClips[0], 0).gain, 0);

  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: {
      audioEffects: {
        gainKeyframes: [{ time: 0, value: 0, easing: 'linear' }],
      },
    },
  });
  const clip = service.project.pages[0].audioClips[0];
  assert.notEqual(clip.gainDb, null);
  assert.ok(sampleAudioClip(clip, 0).gain > 0.99);
});

test('an ignore override stops reverse inheritance from that page onward', () => {
  const service = makeService();
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: 'aud-bgm',
    name: '森林夜曲',
  }).id!;
  const p1 = addPage(service, '入林');
  const p2 = addPage(service, '静默');
  const p3 = addPage(service, '深处');
  service.execute({ type: 'exit.add', pageId: p1, label: '进', target: p2 });
  service.execute({ type: 'exit.add', pageId: p2, label: '进', target: p3 });
  service.execute({ type: 'globalAudio.assign', pageIds: [p1], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.override',
    pageId: p2,
    channel: 'bgm',
    override: 'ignore',
  });

  assert.equal(resolvePageGlobalAudio(service.project, p2, 'bgm').kind, 'none');
  // Real playback fades the channel at p2; p3 must not resurrect the card that
  // the ignored page deliberately silenced.
  assert.equal(resolvePageGlobalAudio(service.project, p3, 'bgm').kind, 'none');
});

test('audio clips on a non-solo track do not count toward page playback duration', () => {
  const service = makeService();
  const pageId = addPage(service, 'A');
  const page = service.project.pages[0];
  const [soloTrack, otherTrack] = page.audioTracks;
  service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 0,
    duration: 30,
    trackId: otherTrack.id,
  });
  service.execute({
    type: 'audio.add',
    pageId,
    assetId: 'aud-bgm',
    at: 0,
    duration: 1,
    trackId: soloTrack.id,
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: soloTrack.id,
    patch: { solo: true },
  });
  const current = service.project.pages[0];
  const longClip = current.audioClips.find((item) => item.trackId === otherTrack.id)!;
  const soloClip = current.audioClips.find((item) => item.trackId === soloTrack.id)!;
  assert.equal(audioClipPlayable(current, longClip), false);
  assert.equal(audioClipPlayable(current, soloClip), true);
  assert.equal(pagePlaybackDuration(service.project, current), 1);
});

test('re-selecting follow is a no-op and never creates an undo step', () => {
  const service = new CommandService(createProject('空撤销', 1280, 720));
  const pageId = addPage(service, 'A');
  const before = service.project.revision;
  service.execute({
    type: 'globalAudio.override',
    pageId,
    channel: 'bgm',
    override: 'follow',
  });
  assert.equal(service.project.revision, before);
  assert.equal(service.project.pages[0].globalAudio, undefined);
});
