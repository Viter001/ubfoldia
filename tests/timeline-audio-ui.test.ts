import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Asset, type Page } from '../src/core/project.ts';
import {
  fadeDurationFromDrag,
  PageTimeline,
  selectedAudioClipId,
  timelineSplitState,
} from '../src/ui/PageTimeline.tsx';
import { commitDuckDbDraft, focusAudioCue } from '../src/ui/TimelineGlobalAudio.tsx';
import {
  setAllGlobalChannelPreview,
  setGlobalAudioPreviewEnabled,
} from '../src/ui/global-audio-preview.ts';
import { computeClipGesturePreview, type Gesture } from '../src/ui/timeline-gestures.ts';
import {
  audioCueCenter,
  clampAudioCuePatch,
  mergeAudioFlowNodes,
} from '../src/ui/audio-flow-model.ts';
import {
  formatGainDb,
  gainDbToPosition,
  parseGainDbDraft,
  positionToGainDb,
} from '../src/ui/AudioGainControl.tsx';
import { AudioMixerPanel } from '../src/ui/AudioMixerPanel.tsx';
import { AudioEffectsPanel } from '../src/ui/AudioEffectsPanel.tsx';
import {
  changedTrackGains,
  pageAudioTopologySignature,
  pageTrackGains,
  type PagePlayback,
} from '../src/ui/usePagePlayback.ts';

const audio: Asset = {
  id: 'audio-timeline',
  name: '森林夜曲.mp3',
  kind: 'audio',
  path: 'assets/audio-timeline.mp3',
  mime: 'audio/mpeg',
  duration: 8,
};

function noop() {}

function render(service: CommandService, page: Page, time = 2) {
  return renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: '',
      selectedTrackId: '',
      time,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
}

function sampleWithClip() {
  const service = new CommandService(createProject('音频时间线', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: audio });
  const page = service.project.pages[0];
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audio.id,
    at: 1,
    duration: 4,
    trackId: page.audioTracks[0].id,
  }).id!;
  return { service, pageId, clipId };
}

test('timeline renders the fixed global audio rows, overrides and its source jump', () => {
  const { service, pageId } = sampleWithClip();
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: audio.id,
    name: '森林夜曲',
    id: 'cue-forest',
  }).id!;
  service.execute({
    type: 'audioCue.add',
    channel: 'ambience',
    mode: 'stop',
    name: '雨停',
    id: 'cue-rain',
  });
  service.execute({ type: 'globalAudio.assign', pageIds: [pageId], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.override',
    pageId,
    channel: 'bgm',
    override: 'duck',
    duckDb: -10,
  });
  const page = service.project.pages[0];
  const html = render(service, page);
  const count = (pattern: RegExp) => (html.match(pattern) ?? []).length;

  assert.equal(count(/data-testid="timeline-global-audio-head"/g), 2);
  assert.equal(count(/data-testid="timeline-global-audio-lane"/g), 2);
  assert.match(html, /森林夜曲/);
  assert.match(html, /来自流程音频卡/);
  assert.match(html, /data-cue-id="cue-forest"/);
  assert.match(html, /aria-label="全局 BGM 压低" aria-pressed="true"/);
  assert.match(html, /aria-label="全局 BGM 压低分贝"/);
  assert.match(html, /value="-10"/);
  assert.match(html, /data-testid="timeline-global-preview"/);
  assert.match(html, /在流程编排 → 音频视图中定位音频卡/);
  // The playhead sits inside the selected clip after the test selects it below.
  assert.match(html, /data-testid="timeline-split-audio"/);
});

test('timeline renders inherited and ambiguous global audio labels', () => {
  const service = new CommandService(createProject('继承音频', 1280, 720));
  const firstId = service.execute({ type: 'page.add', name: '入林' }).id!;
  const secondId = service.execute({ type: 'page.add', name: '深处' }).id!;
  service.execute({ type: 'asset.add', asset: audio });
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: audio.id,
    name: '森林夜曲',
    id: 'cue-inherit',
  }).id!;
  service.execute({ type: 'globalAudio.assign', pageIds: [firstId], channel: 'bgm', cueId });
  service.execute({ type: 'exit.add', pageId: firstId, label: '继续', target: secondId });
  const second = service.project.pages.find((item) => item.id === secondId)!;
  const inherited = render(service, second);
  assert.match(inherited, /沿用自《入林》/);
  assert.match(inherited, /data-cue-id="cue-inherit"/);

  const thirdId = service.execute({ type: 'page.add', name: '分支甲' }).id!;
  const fourthId = service.execute({ type: 'page.add', name: '分支乙' }).id!;
  const targetId = service.execute({ type: 'page.add', name: '汇合' }).id!;
  const otherCue = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: audio.id,
    name: '夜航',
    id: 'cue-other',
  }).id!;
  service.execute({ type: 'globalAudio.assign', pageIds: [thirdId], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.assign',
    pageIds: [fourthId],
    channel: 'bgm',
    cueId: otherCue,
  });
  service.execute({ type: 'exit.add', pageId: thirdId, label: '甲', target: targetId });
  service.execute({ type: 'exit.add', pageId: fourthId, label: '乙', target: targetId });
  const target = service.project.pages.find((item) => item.id === targetId)!;
  const ambiguous = render(service, target);
  assert.match(ambiguous, /多分支汇合/);
  assert.match(ambiguous, /森林夜曲/);
  assert.match(ambiguous, /夜航/);
});

test('timeline collapses an unconfigured global area and keeps legacy clips compatible', () => {
  const { service, clipId } = sampleWithClip();
  const page = service.project.pages[0];
  const html = render(service, page);
  assert.match(html, /data-testid="timeline-global-audio-collapsed"/);
  assert.match(html, /无全局配乐/);
  assert.match(html, /在流程音频视图新建卡片后同步/);
  assert.match(html, new RegExp('data-clip-id="' + clipId + '"'));
  assert.match(html, /data-testid="timeline-audio-clip"/);
  assert.match(html, /data-testid="timeline-waveform"/);
});

test('clip fade ramps, corner handles and track solo/fader render from audio effects', () => {
  const { service, pageId, clipId } = sampleWithClip();
  service.execute({
    type: 'audio.patch',
    pageId,
    clipId,
    patch: {
      fadeIn: { duration: 1, curve: 'linear' },
      fadeOut: { duration: 0.5, curve: 'equal-power' },
    },
  });
  const initialPage = service.project.pages[0];
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: initialPage.audioTracks[0].id,
    patch: { solo: true, gainDb: -6 },
  });
  const html = render(service, service.project.pages[0]);
  assert.match(html, /data-fade="in" data-duration="1.000"/);
  assert.match(html, /data-fade="out" data-duration="0.500"/);
  assert.match(html, /style="width:25%"/);
  assert.match(html, /style="width:12.5%"/);
  assert.match(html, /aria-label="淡入 1.00 秒"/);
  assert.match(html, /aria-label="淡出 0.50 秒"/);
  assert.match(html, /data-fade-handle="in"/);
  assert.match(html, /data-fade-handle="out"/);
  assert.match(html, /aria-label="关闭独奏音频轨 1" aria-pressed="true"/);
  assert.match(html, /aria-label="音频轨 1 增益"/);
  assert.match(html, /aria-valuetext="-6.0 dB"/);
  // M1.3 replaces the head's permanent horizontal range with a compact dB chip.
  assert.match(html, /data-testid="timeline-track-gain"/);
  assert.match(html, /data-gain-db="-6"/);
  assert.doesNotMatch(html, /class="timeline-track-fader"/);
  assert.doesNotMatch(html, /type="range"/);
});

test('the split button only enables when the playhead leaves 0.05s on both sides', () => {
  const { service, clipId } = sampleWithClip();
  const page = service.project.pages[0];
  const refs = [{ kind: 'audio' as const, id: clipId }];
  assert.equal(timelineSplitState(page, refs, 2).ready, true);
  assert.equal(timelineSplitState(page, refs, 1.02).ready, false);
  assert.equal(timelineSplitState(page, refs, 4.98).ready, false);
  assert.equal(timelineSplitState(page, [], 2).ready, false);
  service.execute({
    type: 'track.patch',
    pageId: page.id,
    group: 'audio',
    trackId: page.audioTracks[0].id,
    patch: { locked: true },
  });
  assert.equal(timelineSplitState(service.project.pages[0], refs, 2).ready, false);
  const html = render(service, service.project.pages[0]);
  assert.match(html, /data-testid="timeline-split-audio"[^>]*disabled/);
});

test('fade handle drags clamp to the clip timeline and round to milliseconds', () => {
  assert.equal(fadeDurationFromDrag(1, 0.5, 4), 1.5);
  assert.equal(fadeDurationFromDrag(1, -2, 4), 0);
  assert.equal(fadeDurationFromDrag(1, 10, 4), 4);
  assert.equal(fadeDurationFromDrag(0.2, 0.1234, 4), 0.323);
  assert.equal(fadeDurationFromDrag(1, Number.NaN, 4), 1);
});

test('selectedAudioClipId reports a valid primary audio clip and clears for everything else', () => {
  const { service, clipId } = sampleWithClip();
  const page = service.project.pages[0];
  assert.equal(selectedAudioClipId(page, { kind: 'audio', id: clipId }), clipId);
  assert.equal(selectedAudioClipId(page, { kind: 'audio', id: 'missing' }), '');
  assert.equal(selectedAudioClipId(page, { kind: 'layer', id: 'layer' }), '');
  assert.equal(selectedAudioClipId(page, null), '');
});

function audioGesture(page: Page, clipId: string, mode: 'trim-start' | 'trim-end'): Gesture {
  const clip = page.audioClips.find((item) => item.id === clipId)!;
  return {
    refs: [{ kind: 'audio', id: clipId }],
    kind: 'audio',
    id: clipId,
    mode,
    startX: 0,
    startY: 0,
    pps: 100,
    originalStart: clip.startAt,
    originalEnd: clip.startAt + clip.duration,
    originalTrackId: clip.trackId,
    offset: clip.offset,
    loop: true,
    assetDuration: 8,
    openEnded: false,
    moved: false,
    preview: {
      kind: 'audio',
      id: clipId,
      trackId: clip.trackId,
      start: clip.startAt,
      end: clip.startAt + clip.duration,
      offset: clip.offset,
    },
  };
}

test('audio edge gestures stop at the 0.05s minimum piece instead of 0.1s', () => {
  const { service, clipId } = sampleWithClip();
  const page = service.project.pages[0];
  const trimStart = computeClipGesturePreview({
    page,
    duration: 10,
    time: 2,
    snapEnabled: false,
    cssPx: 1,
    gesture: audioGesture(page, clipId, 'trim-start'),
    clientX: 1000,
    hoveredTrackId: null,
  });
  assert.ok(trimStart);
  assert.ok(
    Math.abs(trimStart!.preview.start - 4.95) < 1e-9,
    'left trim keeps a legal 0.05s piece, got ' + trimStart!.preview.start,
  );

  const trimEnd = computeClipGesturePreview({
    page,
    duration: 10,
    time: 2,
    snapEnabled: false,
    cssPx: 1,
    gesture: audioGesture(page, clipId, 'trim-end'),
    clientX: -1000,
    hoveredTrackId: null,
  });
  assert.ok(trimEnd);
  assert.ok(
    Math.abs(trimEnd!.preview.end - 1.05) < 1e-9,
    'right trim keeps a legal 0.05s piece, got ' + trimEnd!.preview.end,
  );
});

test('audio flow geometry clamps to schema and keeps drag/resize state', () => {
  assert.deepEqual(clampAudioCuePatch({ x: Number.NaN, y: Infinity, width: 9999 }), {
    x: 0,
    y: 0,
    width: 2400,
  });
  assert.deepEqual(clampAudioCuePatch({ width: 10, volumeDb: -100, fadeIn: 99 }), {
    width: 180,
    volumeDb: -60,
    fadeIn: 15,
  });
  assert.deepEqual(audioCueCenter({ x: 100, y: 20, width: 320 }), { x: 260, y: 60 });
  assert.deepEqual(audioCueCenter({ x: 100, y: 20, width: 320 }, 640), { x: 420, y: 60 });

  type TestNode = {
    id: string;
    position: { x: number; y: number };
    width?: number;
    measured?: { width?: number; height?: number };
    dragging?: boolean;
    data: { label: string };
  };
  const current: TestNode[] = [
    {
      id: 'cue',
      position: { x: 50, y: 70 },
      width: 500,
      measured: { width: 500, height: 80 },
      dragging: true,
      data: { label: 'old' },
    },
    { id: 'page', position: { x: 0, y: 0 }, data: { label: 'old' } },
  ];
  const initial: TestNode[] = [
    {
      id: 'cue',
      position: { x: 10, y: 10 },
      width: 320,
      data: { label: 'new' },
    },
    { id: 'page', position: { x: 30, y: 40 }, data: { label: 'new' } },
  ];
  const merged = mergeAudioFlowNodes(current, initial);
  assert.equal(merged[0].position.x, 50, 'a dragging card keeps its live position');
  assert.equal(merged[0].width, 500);
  assert.deepEqual(merged[0].measured, { width: 500, height: 80 });
  assert.deepEqual(merged[0].data, { label: 'new' });
  assert.equal(merged[1].position.x, 30, 'page nodes follow the project');
  assert.equal(merged.length, 2);
});

test('duck dB draft keeps minus/empty input while typing and clamps on commit', () => {
  assert.equal(commitDuckDbDraft('-', -8), -8);
  assert.equal(commitDuckDbDraft('', -8), -8);
  assert.equal(commitDuckDbDraft('  ', -8), -8);
  assert.equal(commitDuckDbDraft('-12.6', -8), -13);
  assert.equal(commitDuckDbDraft('-100', -8), -40);
  assert.equal(commitDuckDbDraft('5', -8), 0);
  assert.equal(commitDuckDbDraft('abc', -8), -8);
});

test('jump and preview session events expose the runtime contract', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const events: CustomEvent[] = [];
  const stub = {
    dispatchEvent(event: Event) {
      events.push(event as CustomEvent);
      return true;
    },
  };
  try {
    (globalThis as { window?: unknown }).window = stub;
    focusAudioCue('cue-forest');
    setGlobalAudioPreviewEnabled(false);
    assert.equal(events[0]?.type, 'studio:focus-audio-cue');
    assert.equal(events[0]?.detail, 'cue-forest');
    assert.equal(events[1]?.type, 'studio:global-audio-preview');
    assert.deepEqual(events[1]?.detail, { enabled: false });
  } finally {
    if (originalWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

// --- M1.3B: segmented fader scale, compact track gain, standard global rows, mixer ---

function playbackStub(overrides: Partial<PagePlayback> = {}): PagePlayback {
  return {
    time: 2,
    duration: 10,
    playing: false,
    rate: 1,
    audioNotice: null,
    clearAudioNotice: noop,
    seek: noop,
    togglePlay: noop,
    pause: noop,
    step: noop,
    setRate: noop,
    readMeter: () => 0,
    setTrackGainPreview: noop,
    ...overrides,
  };
}

test('the PR fader scale places the printed stops on equal segments', () => {
  const stops = [15, 6, 0, -6, -12, -24, -48, -60];
  assert.equal(positionToGainDb(0), 15);
  assert.equal(positionToGainDb(1), -60);
  assert.equal(positionToGainDb(-0.5), 15);
  assert.equal(positionToGainDb(1.5), -60);
  assert.ok(Math.abs(gainDbToPosition(0) - 2 / 7) < 1e-9, '0 dB sits two segments down');
  for (let index = 1; index < stops.length; index += 1) {
    assert.ok(
      gainDbToPosition(stops[index]) > gainDbToPosition(stops[index - 1]),
      'lower dB must sit further down: ' + stops[index],
    );
  }
  for (const db of stops) {
    assert.ok(Math.abs(positionToGainDb(gainDbToPosition(db)) - db) < 1e-9, 'roundtrip ' + db);
  }
});

test('gain text keeps -Infinity semantics and ignores empty or invalid drafts', () => {
  assert.equal(parseGainDbDraft('-∞', 3), -60);
  assert.equal(parseGainDbDraft('−∞', 3), -60);
  assert.equal(parseGainDbDraft('-inf', 3), -60);
  assert.equal(parseGainDbDraft('', 3), 3);
  assert.equal(parseGainDbDraft('  ', 3), 3);
  assert.equal(parseGainDbDraft('-', 3), 3);
  assert.equal(parseGainDbDraft('abc', 3), 3);
  assert.equal(parseGainDbDraft('6.5', 0), 6.5);
  assert.equal(parseGainDbDraft('+6.5', 0), 6.5);
  assert.equal(parseGainDbDraft('20', 0), 15);
  assert.equal(parseGainDbDraft('-100', 0), -60);
  assert.equal(formatGainDb(-60), '-∞');
  assert.equal(formatGainDb(0), '0.0');
  assert.equal(formatGainDb(6), '+6.0');
  assert.equal(formatGainDb(-12.44), '-12.4');
});

test('global audio heads and lanes live inside the shared audio scrollers', () => {
  const { service, pageId } = sampleWithClip();
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: audio.id,
    name: '森林夜曲',
    id: 'cue-scroll',
  }).id!;
  service.execute({ type: 'globalAudio.assign', pageIds: [pageId], channel: 'bgm', cueId });
  const html = render(service, service.project.pages[0]);
  const scrollAt = html.indexOf('timeline-heads-scroll');
  const globalHeadAt = html.indexOf('data-testid="timeline-global-audio-head"');
  const localHeadAt = html.indexOf('data-testid="timeline-audio-track-head"');
  assert.ok(scrollAt > 0 && globalHeadAt > scrollAt, 'global heads join the audio head scroller');
  assert.ok(localHeadAt > globalHeadAt, 'global heads precede local heads');
  const lanesAt = html.indexOf('timeline-audio-lanes');
  const globalLaneAt = html.indexOf('data-testid="timeline-global-audio-lane"');
  const localLaneAt = html.indexOf('data-testid="timeline-audio-track"');
  assert.ok(lanesAt > 0 && globalLaneAt > lanesAt, 'global lanes join the audio lane scroller');
  assert.ok(localLaneAt > globalLaneAt, 'global lanes precede local lanes');
  assert.doesNotMatch(html, /timeline-global-heads/);
  assert.doesNotMatch(html, /timeline-global-lanes/);
  assert.match(html, /timeline-global-audio-collapse-toggle[^>]*aria-expanded="true"/);
});

test('an unbound global area collapses to one row and expands without dirtying the project', () => {
  const { service } = sampleWithClip();
  const page = service.project.pages[0];
  const revision = service.project.revision;
  const html = render(service, page);
  assert.match(html, /data-testid="timeline-global-audio-collapsed"/);
  assert.match(
    html,
    /data-testid="timeline-global-audio-collapse-toggle"[^>]*aria-expanded="false"/,
  );
  assert.match(html, /全局音轨（未绑定）/);
  assert.doesNotMatch(html, /data-testid="timeline-global-audio-head"/);
  assert.equal(service.project.revision, revision);
});

test('the mixer renders PR channel strips with faders, meters and a read-only master', () => {
  const { service, pageId } = sampleWithClip();
  const initial = service.project.pages[0];
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: initial.audioTracks[0].id,
    patch: { gainDb: -6 },
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: initial.audioTracks[2].id,
    patch: { locked: true },
  });
  const page = service.project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(AudioMixerPanel, {
      project: service.project,
      page,
      playback: playbackStub(),
      onCommand: noop,
    }),
  );
  assert.match(html, /data-testid="page-mixer-panel"/);
  assert.equal((html.match(/data-testid="mixer-track"/g) ?? []).length, page.audioTracks.length);
  assert.match(
    html,
    new RegExp('data-testid="mixer-track" data-track-id="' + page.audioTracks[0].id + '"'),
  );
  assert.match(html, /data-testid="mixer-track-fader"/);
  assert.match(html, /data-testid="mixer-track-gain-input"/);
  assert.match(html, /aria-valuenow="-6"/);
  assert.match(html, /aria-valuetext="-6.0 dB"/);
  assert.match(html, /data-testid="mixer-master"/);
  assert.match(html, /data-testid="mixer-meter" data-peak="0"/);
  assert.match(html, /class="mixer-strip-meter-fill"/);
  // A locked track keeps its strip but refuses the fader and the exact input.
  const lockedAt = html.indexOf('data-track-id="' + page.audioTracks[2].id + '"');
  const lockedChunk = html.slice(lockedAt, html.indexOf('data-testid="mixer-master"'));
  assert.match(lockedChunk, /data-testid="mixer-track-fader"[^>]*aria-disabled="true"/);
  assert.match(lockedChunk, /data-testid="mixer-track-gain-input"[^>]*disabled/);
  // No global strips until the book owns a cue.
  assert.doesNotMatch(html, /data-testid="mixer-global-track"/);
});

test('the mixer exposes the per-channel override, monitor and source label', () => {
  setAllGlobalChannelPreview(true);
  const { service, pageId } = sampleWithClip();
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    assetId: audio.id,
    name: '混音配乐',
    id: 'cue-mixer',
    volumeDb: 15,
  }).id!;
  service.execute({ type: 'globalAudio.assign', pageIds: [pageId], channel: 'bgm', cueId });
  service.execute({
    type: 'globalAudio.override',
    pageId,
    channel: 'bgm',
    override: 'duck',
    duckDb: -10,
  });
  const page = service.project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(AudioMixerPanel, {
      project: service.project,
      page,
      playback: playbackStub({ playing: true }),
      onCommand: noop,
    }),
  );
  assert.equal((html.match(/data-testid="mixer-global-track"/g) ?? []).length, 2);
  assert.match(html, /data-testid="mixer-global-track" data-channel="bgm"/);
  assert.match(html, /data-testid="mixer-global-track" data-channel="ambience"/);
  assert.match(
    html,
    /<select[^>]*data-testid="mixer-global-override"|<select[^>]*aria-label="全局 BGM 覆写"/,
  );
  assert.match(html, /<option value="follow"/);
  assert.match(html, /<option value="duck" selected=""/);
  assert.match(html, /<option value="ignore"/);
  assert.match(html, /data-testid="mixer-global-monitor"[^>]*aria-pressed="true"/);
  assert.match(html, /value="-10/);
  assert.match(html, /来自流程音频卡/);
  assert.match(html, /data-testid="mixer-meter"/);
});

test('the local mix signature separates hot gain moves from clip and M/S rebuilds', () => {
  const { service, pageId, clipId } = sampleWithClip();
  const first = service.project.pages[0];
  const topology = pageAudioTopologySignature(first);
  const gains = pageTrackGains(first);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: first.audioTracks[0].id,
    patch: { gainDb: 6 },
  });
  const moved = service.project.pages[0];
  assert.equal(pageAudioTopologySignature(moved), topology, 'a pure gain move must not rebuild');
  assert.deepEqual(changedTrackGains(gains, pageTrackGains(moved)), [
    { trackId: first.audioTracks[0].id, gainDb: 6 },
  ]);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: first.audioTracks[0].id,
    patch: { name: '改名' },
  });
  assert.equal(
    pageAudioTopologySignature(service.project.pages[0]),
    topology,
    'names and locks never rebuild audio',
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: first.audioTracks[0].id,
    patch: { muted: true },
  });
  assert.notEqual(pageAudioTopologySignature(service.project.pages[0]), topology);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: first.audioTracks[0].id,
    patch: { muted: false },
  });
  service.execute({ type: 'audio.patch', pageId, clipId, patch: { duration: 3 } });
  assert.notEqual(
    pageAudioTopologySignature(service.project.pages[0]),
    topology,
    'clip edits still restart local voices',
  );
});

test('the clip gain envelope and cue cards share the +15 dB ceiling', () => {
  const { service, clipId } = sampleWithClip();
  const page = service.project.pages[0];
  const clip = page.audioClips.find((item) => item.id === clipId)!;
  service.execute({ type: 'audio.patch', pageId: page.id, clipId, patch: { gainDb: 12 } });
  const patched = service.project.pages[0];
  const nextClip = patched.audioClips.find((item) => item.id === clipId)!;
  const html = renderToStaticMarkup(
    React.createElement(AudioEffectsPanel, {
      clip: nextClip,
      track: patched.audioTracks[0],
      name: '森林夜曲.mp3',
      time: 2,
      seek: noop,
      patch: noop,
      remove: noop,
      play: noop,
      stop: noop,
    }),
  );
  assert.match(html, /aria-label="音量推子" type="range" min="-60" max="15"/);
  assert.match(html, /增益（dB）/);
  assert.match(html, /max="15"/);
  assert.match(html, /data-testid="timeline-audio-controls"/);
  assert.equal(clampAudioCuePatch({ volumeDb: 20 }).volumeDb, 15);
  assert.equal(clampAudioCuePatch({ volumeDb: -100 }).volumeDb, -60);
  assert.equal(clip.gainDb ?? 0, 0, 'the stored snapshot stays untouched by SSR');
});
