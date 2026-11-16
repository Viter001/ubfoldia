import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Asset } from '../src/core/project.ts';
import { PageTimeline } from '../src/ui/PageTimeline.tsx';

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
  assert.match(html, /＋ 对象轨/);
  assert.match(html, /＋ 音频轨/);
  assert.doesNotMatch(html, /时间线属性/);
  assert.match(html, /4s|5s/);
});

test('the timeline stays readable with no selection and shows the add-track affordances', () => {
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
  assert.match(html, /data-testid="timeline-add-object-track"/);
  assert.match(html, /data-testid="timeline-add-audio-track"/);
});
