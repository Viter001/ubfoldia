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
import { focusAudioCue } from '../src/ui/TimelineGlobalAudio.tsx';
import { setGlobalAudioPreviewEnabled } from '../src/ui/global-audio-preview.ts';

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
  assert.match(html, /value="-6"/);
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
