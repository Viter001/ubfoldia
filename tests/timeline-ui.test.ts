import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Asset } from '../src/core/project.ts';
import { PageTimeline } from '../src/ui/PageTimeline.tsx';
import { snapEdges } from '../src/ui/timeline-snap.ts';
import { uniformShift } from '../src/ui/timeline-move.ts';

const audio: Asset = {
  id: 'audio-ui',
  name: '环境声.mp3',
  kind: 'audio',
  path: 'assets/audio-ui.mp3',
  mime: 'audio/mpeg',
  duration: 8,
};

function sample() {
  const service = new CommandService(createProject('时间线界面', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: audio });
  const page = service.project.pages[0];
  const frontTrack = page.objectTracks[0].id;
  const backTrack = page.objectTracks[1].id;
  const textId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 3,
    trackId: frontTrack,
  }).id!;
  const imageId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 4,
    duration: 5,
    trackId: backTrack,
  }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: textId,
    patch: {
      motion: {
        delay: 0,
        duration: 2,
        rotation: [],
        translate: [
          { at: 0, x: 0, y: 0 },
          { at: 2, x: 60, y: 0 },
        ],
        scale: [],
      },
    },
  });
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audio.id,
    at: 1,
    duration: 6,
    loop: true,
    trackId: page.audioTracks[0].id,
  }).id!;
  return { service, pageId, textId, imageId, clipId };
}

function noop() {}

test('the formal timeline renders three plus three tracks, clips, bars and controls', () => {
  const { service, textId, imageId, clipId } = sample();
  const page = service.project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: textId,
      selectedTrackId: page.objectTracks[0].id,
      time: 1,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
  const count = (pattern: RegExp) => (html.match(pattern) ?? []).length;
  assert.equal(count(/data-testid="timeline-object-track-head"/g), 3);
  assert.equal(count(/data-testid="timeline-audio-track-head"/g), 3);
  assert.equal(count(/data-testid="timeline-object-track"/g), 3);
  assert.equal(count(/data-testid="timeline-audio-track"/g), 3);
  assert.equal(count(/data-testid="timeline-object-clip"/g), 2);
  assert.equal(count(/data-testid="timeline-audio-clip"/g), 1);
  assert.equal(count(/data-testid="timeline-keyframe"/g), 2);
  assert.match(html, /data-testid="timeline-range-horizontal"/);
  assert.match(html, /data-testid="timeline-vbar-object"/);
  assert.match(html, /data-testid="timeline-vbar-audio"/);
  assert.match(html, /data-testid="timeline-divider"/);
  assert.match(html, /data-testid="timeline-playhead"/);
  assert.match(html, /aria-label="时间范围"/);
  assert.match(html, /aria-label="隐藏对象轨 3"/);
  assert.match(html, /aria-label="锁定对象轨 3"/);
  assert.match(html, /aria-label="静音音频轨 1"/);
  assert.doesNotMatch(html, /在音频轨 1 插入音频|选择音频素材|选择音轨|🔒|🔓/);
  assert.match(html, new RegExp('data-layer-id="' + textId + '"'));
  assert.match(html, new RegExp('data-layer-id="' + imageId + '"'));
  assert.match(html, new RegExp('data-clip-id="' + clipId + '"'));
  assert.doesNotMatch(html, /＋ 对象轨|＋ 音频轨|页内时间线|编辑态/);
  assert.match(html, /data-testid="timeline-timecode"/);
  assert.match(html, /timeline-subtick/);
  assert.match(html, /aria-label="时间线工具"/);
  assert.doesNotMatch(html, /时间线属性/);
  assert.match(html, /4s|5s/);
});

test('the timeline stays readable with a compact toolbar and no persistent track controls', () => {
  const { service } = sample();
  const page = service.project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: '',
      selectedTrackId: '',
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
  assert.doesNotMatch(html, /选择对象或音频片段/);
  assert.doesNotMatch(html, /timeline-shortcuts/);
  assert.match(html, /data-testid="timeline-timecode"/);
  assert.doesNotMatch(html, /timeline-add-object-track|timeline-add-audio-track/);
});

test('the compact toolbar keeps play, fit, snap, marker and display settings within reach', () => {
  const { service } = sample();
  const page = service.project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: '',
      selectedTrackId: '',
      time: 1.375,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
  const count = (pattern: RegExp) => (html.match(pattern) ?? []).length;
  assert.match(html, /data-testid="timeline-play"/);
  assert.match(html, /aria-label="播放"/);
  assert.match(html, /data-testid="timeline-fit"/);
  assert.match(html, /aria-label="适应整页"/);
  assert.match(html, /aria-label="关闭吸附"/);
  assert.match(html, /aria-label="添加页面标记"/);
  assert.match(html, /data-testid="timeline-settings"/);
  assert.match(html, /value="00:00:01.375"/);
  assert.doesNotMatch(html, /timeline-zoom|＋ 对象轨|＋ 音频轨/);
  // The initial overview covers five minutes with four minor ticks per minute.
  const labels = Array.from(html.matchAll(/class="timeline-tick"[^>]*>([^<]+)</g), (m) => m[1]);
  assert.deepEqual(labels, [
    '00:00:00',
    '00:01:00',
    '00:02:00',
    '00:03:00',
    '00:04:00',
    '00:05:00',
  ]);
  assert.equal(count(/timeline-subtick/g), (labels.length - 1) * 4);
});

test('page markers and disabled clips stay visible on the timeline', () => {
  const { service, pageId, textId } = sample();
  service.execute({ type: 'marker.add', pageId, at: 1.5, label: '人物登场', note: '配音起' });
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [{ kind: 'layer', id: textId }],
    enabled: false,
  });
  const page = service.project.pages[0];
  assert.equal(page.markers.length, 1);
  const html = renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: textId,
      selectedTrackId: page.objectTracks[0].id,
      time: 1.5,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
  assert.match(html, /class="timeline-page-marker"/);
  assert.match(html, /data-marker-id="[^"]+"/);
  assert.match(html, /aria-label="页面标记 人物登场 1.5s"/);
  assert.match(html, /timeline-clip object-clip[^"]*disabled/);
});

test('snapping lands an edge exactly on a marker and leaves far edges free', () => {
  const threshold = 8 / 60;
  const hit = snapEdges({
    start: 2.371,
    end: 7.371,
    minimum: 0,
    maximum: 10,
    mode: 'move',
    candidates: [2.375],
    threshold,
  });
  assert.equal(hit.start, 2.375);
  assert.equal(hit.guide, 2.375);
  const miss = snapEdges({
    start: 2.2,
    end: 7.2,
    minimum: 0,
    maximum: 10,
    mode: 'move',
    candidates: [2.375],
    threshold,
  });
  assert.equal(miss.start, 2.2);
  assert.equal(miss.guide, null);
});

test('a moved clip snaps its end without changing its length', () => {
  const result = snapEdges({
    start: 1,
    end: 3,
    minimum: 0,
    maximum: 20,
    mode: 'move',
    candidates: [3.01],
    threshold: 0.02,
  });
  assert.equal(result.start, 1);
  assert.equal(result.end, 3.01);
  assert.equal(result.end - result.start, 2.01);
});

test('trims snap only the edge under the pointer and honour their bounds', () => {
  const left = snapEdges({
    start: 2.37,
    end: 3,
    minimum: 0,
    maximum: 2.99,
    mode: 'trim-start',
    candidates: [2.375, 3],
    threshold: 0.02,
  });
  assert.equal(left.start, 2.375);
  assert.equal(left.end, 3);
  const right = snapEdges({
    start: 1,
    end: 3.01,
    minimum: 1.001,
    maximum: 4,
    mode: 'trim-end',
    candidates: [3],
    threshold: 0.02,
  });
  assert.equal(right.start, 1);
  assert.equal(right.end, 3);
  // A candidate outside the allowed edge range must not be used.
  const bounded = snapEdges({
    start: 1,
    end: 3.01,
    minimum: 3.5,
    maximum: 4,
    mode: 'trim-end',
    candidates: [3],
    threshold: 0.02,
  });
  assert.equal(bounded.end, 3.01);
});

test('a group shift is clamped once so member spacing survives the page edges', () => {
  assert.equal(uniformShift([0.5, 2], -1, 10), -0.5);
  assert.equal(uniformShift([8, 9], 3, 10), 1);
  assert.equal(uniformShift([1, 2], 0.4, 10), 0.4);
  assert.equal(uniformShift([], 5, 10), 5);
  assert.ok(Math.abs(uniformShift([9.5, 9.9], 0.4, 10) - 0.1) < 1e-9);
});
