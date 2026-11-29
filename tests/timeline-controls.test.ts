import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Asset } from '../src/core/project.ts';
import {
  buildTimelineTicks,
  chooseTickStep,
  formatSeconds,
  formatTimecode,
  parseTimecode,
} from '../src/ui/timeline-scale.ts';
import { AudioClipControls } from '../src/ui/TimelineInspectorControls.tsx';
import { EffectControlsPanel } from '../src/ui/EffectControlsPanel.tsx';
import { computeClipGesturePreview } from '../src/ui/timeline-gestures.ts';

test('timecode helpers format and parse seconds and HH:MM:SS.mmm strings', () => {
  assert.equal(formatSeconds(5), '5s');
  assert.equal(formatSeconds(1.3756), '1.376s');
  assert.equal(formatTimecode(0), '00:00:00.000');
  assert.equal(formatTimecode(3661.25), '01:01:01.250');
  assert.equal(parseTimecode('12.5'), 12.5);
  assert.equal(parseTimecode('01:02:03.45'), 3723.45);
  assert.equal(parseTimecode('bad'), null);
});

test('tick builder aligns major and minor ticks for 5-minute overview and zoomed scales', () => {
  assert.equal(chooseTickStep(640 / 300), 60);
  const overview = buildTimelineTicks(0, 300, 640 / 300);
  assert.deepEqual(overview.ticks, [0, 60, 120, 180, 240, 300]);
  assert.equal(overview.minorTicks.length, 20);

  const zoomed = buildTimelineTicks(0, 6, 120);
  assert.equal(zoomed.tickStep, 1);
  assert.deepEqual(zoomed.ticks, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(zoomed.minorTicks.length, 24);
});

test('extracted inspector controls render layer effects, keyframes and audio controls', () => {
  const audio: Asset = {
    id: 'a-ctrl',
    name: '风声.mp3',
    kind: 'audio',
    path: 'assets/a-ctrl.mp3',
    mime: 'audio/mpeg',
    duration: 5,
  };
  const service = new CommandService(createProject('控件', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: audio });
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 3,
  }).id!;
  const clipId = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audio.id,
    at: 1,
    duration: 2,
  }).id!;
  const page = service.project.pages[0];
  const layer = page.layers.find((item) => item.id === layerId)!;
  const clip = page.audioClips.find((item) => item.id === clipId)!;

  const emptyEffectsHtml = renderToStaticMarkup(
    React.createElement(EffectControlsPanel, {
      project: service.project,
      page,
      layer: undefined,
      missing: [],
      time: 0.5,
      onTime: () => {},
      onCommand: () => {},
    }),
  );
  assert.match(emptyEffectsHtml, /data-testid="effects-empty"/);
  assert.match(emptyEffectsHtml, /未选中图层/);

  const effectsHtml = renderToStaticMarkup(
    React.createElement(EffectControlsPanel, {
      project: service.project,
      page,
      layer,
      missing: [],
      time: 0.5,
      onTime: () => {},
      onCommand: () => {},
    }),
  );
  assert.match(effectsHtml, /data-testid="effects-panel"/);
  assert.match(effectsHtml, /data-testid="effects-add-effect"/);
  assert.match(effectsHtml, /data-testid="stopwatch-position"/);
  assert.match(effectsHtml, /data-testid="effects-uniform-scale"/);
  assert.match(effectsHtml, /data-testid="effects-ruler"/);
  assert.match(effectsHtml, /data-testid="effects-timecode"/);
  assert.match(effectsHtml, /静态编辑/);

  const audioHtml = renderToStaticMarkup(
    React.createElement(AudioClipControls, {
      clip,
      trackName: '音频 1',
      assetName: audio.name,
      muted: false,
      locked: true,
      onPatch: () => {},
      onRemove: () => {},
    }),
  );
  assert.match(audioHtml, /data-testid="timeline-audio-controls"/);
  assert.match(audioHtml, /所在音频轨已锁定/);
});

test('clip gesture preview computes bounded snapped move across tracks', () => {
  const service = new CommandService(createProject('手势', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P1' }).id!;
  const page = service.project.pages[0];
  const trackA = page.objectTracks[0].id;
  const trackB = page.objectTracks[1].id;
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 1,
    duration: 2,
    trackId: trackA,
  }).id!;
  const updatedPage = service.project.pages[0];
  const result = computeClipGesturePreview({
    page: updatedPage,
    duration: 10,
    time: 5,
    snapEnabled: true,
    cssPx: 100,
    gesture: {
      refs: [{ kind: 'layer', id: layerId }],
      kind: 'layer',
      id: layerId,
      mode: 'move',
      startX: 100,
      startY: 0,
      pps: 100,
      originalStart: 1,
      originalEnd: 3,
      originalTrackId: trackA,
      offset: 0,
      loop: false,
      assetDuration: 0,
      openEnded: false,
      moved: true,
      preview: { kind: 'layer', id: layerId, trackId: trackA, start: 1, end: 3 },
    },
    clientX: 498,
    hoveredTrackId: trackB,
  });
  assert.ok(result);
  assert.equal(result.preview.trackId, trackB);
  assert.equal(result.preview.start, 5);
  assert.equal(result.preview.end, 7);
  assert.equal(result.guide, 5);
});
