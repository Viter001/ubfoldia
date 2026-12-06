import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import { setPropertyValueAt } from '../src/core/effects.ts';
import { initialInteraction, interactionReducer } from '../src/ui/interaction.ts';
import { Scene } from '../src/player/Playback.tsx';
import { PageCanvas } from '../src/ui/PageCanvas.tsx';
import { EffectControlsPanel } from '../src/ui/EffectControlsPanel.tsx';

function pageFixture() {
  const service = new CommandService(createProject('多选页', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const a = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0 }).id!;
  const b = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0 }).id!;
  const c = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0 }).id!;
  service.execute({ type: 'layer.patch', pageId, layerId: a, patch: { x: 120, y: 90 } });
  service.execute({ type: 'layer.patch', pageId, layerId: b, patch: { x: 320, y: 110 } });
  service.execute({ type: 'layer.patch', pageId, layerId: c, patch: { x: 520, y: 130 } });
  return { service, pageId, a, b, c };
}

function playbackStub() {
  return {
    time: 0,
    duration: 6,
    playing: false,
    rate: 1,
    seek: () => {},
    togglePlay: () => {},
    pause: () => {},
    step: () => {},
    setRate: () => {},
  } as never;
}

function selected(service: CommandService, pageId: string) {
  return service.project.pages.find((item) => item.id === pageId)!;
}

test('shared layer selection keeps the active layer last and drops stale members', () => {
  const { service, pageId, a, b, c } = pageFixture();
  let state = interactionReducer(initialInteraction, { type: 'sync', project: service.snapshot() });
  state = interactionReducer(state, { type: 'edit-page', pageId });
  state = interactionReducer(state, { type: 'select-layers', ids: [c, a], activeId: a });
  assert.deepEqual(state.selectedLayerIds, [c, a]);
  assert.equal(state.layerId, a);
  assert.equal(state.layerId, state.selectedLayerIds.at(-1));

  // Promoting a member moves it to the tail instead of desyncing the primary.
  state = interactionReducer(state, { type: 'select-layers', ids: [c, a], activeId: c });
  assert.deepEqual(state.selectedLayerIds, [a, c]);
  assert.equal(state.layerId, c);

  service.execute({ type: 'layer.delete', pageId, layerId: c });
  state = interactionReducer(state, { type: 'sync', project: service.snapshot() });
  assert.deepEqual(state.selectedLayerIds, [a]);
  assert.equal(state.layerId, a, 'primary falls back to the last surviving member');

  // Undo restores the layer but never resurrects its old selection entry.
  service.undo();
  state = interactionReducer(state, { type: 'sync', project: service.snapshot() });
  assert.deepEqual(state.selectedLayerIds, [a]);
  assert.equal(state.layerId, a);
  assert.ok(selected(service, pageId).layers.some((item) => item.id === c));

  // Legacy timeline/external entries keep the one-item semantics.
  state = interactionReducer(state, { type: 'select-layer', layerId: b });
  assert.deepEqual(state.selectedLayerIds, [b]);
  assert.equal(state.layerId, b);
  state = interactionReducer(state, { type: 'select-layer', layerId: '' });
  assert.deepEqual(state.selectedLayerIds, []);
  assert.equal(state.layerId, '');
});

test('page and project switches clear the page-layer multi-selection', () => {
  const { service, pageId, a, b } = pageFixture();
  const otherPage = service.execute({ type: 'page.add', name: '第二页' }).id!;
  let state = interactionReducer(initialInteraction, { type: 'sync', project: service.snapshot() });
  state = interactionReducer(state, { type: 'edit-page', pageId });
  state = interactionReducer(state, { type: 'select-layers', ids: [a, b], activeId: b });
  state = interactionReducer(state, { type: 'edit-page', pageId: otherPage });
  assert.deepEqual(state.selectedLayerIds, []);
  assert.equal(state.layerId, '');
  state = interactionReducer(state, { type: 'select-layers', ids: [], activeId: '' });
  assert.deepEqual(state.selectedLayerIds, []);
  state = interactionReducer(state, { type: 'sync', project: createProject('另一个', 1280, 720) });
  assert.deepEqual(state.selectedLayerIds, []);
  assert.equal(state.layerId, '');
});

test('one batchPatch commits a static group move and one undo restores it', () => {
  const { service, pageId, a, b, c } = pageFixture();
  const page = selected(service, pageId);
  const layerA = page.layers.find((item) => item.id === a)!;
  const layerB = page.layers.find((item) => item.id === b)!;
  const before = service.snapshot().revision;
  const updates = [layerA, layerB].map((layer) => ({
    layerId: layer.id,
    patch: setPropertyValueAt(layer, 'position', { x: layer.x + 40, y: layer.y - 12 }, 0),
  }));
  service.execute({ type: 'layers.batchPatch', pageId, updates });
  const moved = selected(service, pageId);
  assert.equal(moved.layers.find((item) => item.id === a)!.x, 160);
  assert.equal(moved.layers.find((item) => item.id === b)!.x, 360);
  assert.equal(moved.layers.find((item) => item.id === c)!.x, 520);
  assert.equal(service.snapshot().revision, before + 1);

  service.undo();
  const restored = selected(service, pageId);
  assert.equal(restored.layers.find((item) => item.id === a)!.x, 120);
  assert.equal(restored.layers.find((item) => item.id === b)!.x, 320);
});

test('batchPatch writes one playhead keyframe per member when animated', () => {
  const { service, pageId, a, b } = pageFixture();
  const motion = {
    delay: 0,
    duration: 1,
    rotation: [],
    scale: [],
    translate: [{ at: 0, x: 0, y: 0 }],
  };
  for (const layerId of [a, b])
    service.execute({ type: 'layer.patch', pageId, layerId, patch: { motion } });
  const page = selected(service, pageId);
  const updates = [a, b].map((layerId) => {
    const layer = page.layers.find((item) => item.id === layerId)!;
    return {
      layerId,
      patch: setPropertyValueAt(layer, 'position', { x: layer.x + 25, y: layer.y }, 0.5),
    };
  });
  service.execute({ type: 'layers.batchPatch', pageId, updates });
  for (const layerId of [a, b]) {
    const layer = selected(service, pageId).layers.find((item) => item.id === layerId)!;
    assert.ok(
      layer.motion!.translate!.some((key) => Math.abs(key.at - 0.5) < 1e-6),
      'the current playhead gets its own keyframe',
    );
  }
});

test('a locked member is skipped by the batch instead of failing the group', () => {
  const { service, pageId, a, b } = pageFixture();
  service.execute({ type: 'layer.patch', pageId, layerId: b, patch: { locked: true } });
  const page = selected(service, pageId);
  const layerA = page.layers.find((item) => item.id === a)!;
  service.execute({
    type: 'layers.batchPatch',
    pageId,
    updates: [
      {
        layerId: a,
        patch: setPropertyValueAt(layerA, 'position', { x: 200, y: 100 }, 0),
      },
      { layerId: b, patch: { x: 999 } },
    ],
  });
  const moved = selected(service, pageId);
  assert.equal(moved.layers.find((item) => item.id === a)!.x, 200);
  assert.equal(moved.layers.find((item) => item.id === b)!.x, 320);
});

test('Scene applies every group draft for a live preview and leaves readers alone', () => {
  const { service, pageId, a, b, c } = pageFixture();
  const page = selected(service, pageId);
  const markup = renderToStaticMarkup(
    React.createElement(Scene, {
      resolveAssetUrl: () => '',
      project: service.project,
      page,
      editing: true,
      elapsed: 0,
      clipToPage: false,
      scaleOverride: 1,
      drafts: [
        { id: a, patch: { x: 411 } },
        { id: b, patch: { x: 622 } },
      ],
    } as never),
  );
  assert.match(markup, /left:411px/);
  assert.match(markup, /left:622px/);
  assert.match(markup, /left:520px/);
  assert.equal(markup.split('data-layer="').length - 1, 3);
});

test('PageCanvas exposes one canvas-layer-selection marker per selected layer', () => {
  const { service, pageId, a, b } = pageFixture();
  const page = selected(service, pageId);
  const markup = renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page,
      selectedLayerId: b,
      selectedLayerIds: [a, b],
      missing: [],
      playback: playbackStub(),
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
    }),
  );
  const markers = markup.match(/data-testid="canvas-layer-selection"/g) ?? [];
  assert.equal(markers.length, 2);
  assert.match(markup, new RegExp('data-selection-id="' + a + '"'));
  assert.match(markup, new RegExp('data-selection-id="' + b + '"'));
  assert.match(markup, /data-primary="true"/);
  assert.match(markup, /data-primary="false"/);
});

test('effect panel names the primary layer and shows the selected count and lock', () => {
  const { service, pageId, a } = pageFixture();
  const page = selected(service, pageId);
  const layer = page.layers.find((item) => item.id === a)!;
  const html = renderToStaticMarkup(
    React.createElement(EffectControlsPanel, {
      project: service.project,
      page,
      layer,
      missing: [],
      time: 0,
      onTime: () => {},
      onCommand: () => {},
      selectedCount: 3,
    }),
  );
  assert.match(html, /data-testid="effects-multi-count"/);
  assert.match(html, /已选 3 个/);
  assert.match(html, /data-effect-prop="position"/);

  const lockedHtml = renderToStaticMarkup(
    React.createElement(EffectControlsPanel, {
      project: service.project,
      page,
      layer: { ...layer, locked: true },
      missing: [],
      time: 0,
      onTime: () => {},
      onCommand: () => {},
      selectedCount: 1,
    }),
  );
  assert.match(lockedHtml, /已锁定/);
});
