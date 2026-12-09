import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import type { Layer } from '../src/core/project.ts';
import { Scene } from '../src/ui/Scene.tsx';
import { LiveTextRenderer } from '../src/player/LiveTextRenderer.tsx';
import { PageCanvas } from '../src/ui/PageCanvas.tsx';
import { sceneClockEnd } from '../src/player/Playback.tsx';

function fixture(width = 1280, height = 720) {
  const service = new CommandService(createProject('动画渲染', width, height));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

function pageOf(service: CommandService) {
  return service.project.pages[0];
}

function layerOf(service: CommandService, id: string): Layer {
  return pageOf(service).layers.find((layer) => layer.id === id)!;
}

function addText(service: CommandService, pageId: string) {
  return service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
}

function renderScene(service: CommandService, extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    React.createElement(Scene, {
      project: service.project,
      page: pageOf(service),
      ...extra,
    } as never),
  );
}

function renderText(layer: Layer, extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(React.createElement(LiveTextRenderer, { layer, ...extra } as never));
}

/** data-text-unit -> opacity from the SSR markup (document order preserved). */
function unitOpacity(html: string): Map<string, string> {
  const units = new Map<string, string>();
  const nodes =
    html.match(/<tspan[^>]*data-text-unit="[^"]*"[^>]*>[^<]*<\/tspan>/g) ??
    html.match(/<text[^>]*data-text-unit="[^"]*"[^>]*>[^<]*<\/text>/g) ??
    [];
  for (const node of nodes) {
    const id = /data-text-unit="([^"]*)"/.exec(node)![1];
    const opacity = /opacity="([^"]*)"/.exec(node)?.[1] ?? '1';
    units.set(id, opacity);
  }
  return units;
}

function dataLayerMarkup(html: string, layerId: string): string {
  const start = html.indexOf('data-layer="' + layerId + '"');
  assert.ok(start >= 0, 'layer markup present');
  const next = html.indexOf('data-layer="', start + 1);
  return next >= 0 ? html.slice(start, next) : html.slice(start);
}

function playbackStub(time = 0) {
  return {
    time,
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

test('horizontal typewriter reveals line by line and grapheme by grapheme, ignoring line breaks', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '甲乙丙丁\n戊己庚辛',
      width: 300,
      height: 200,
      textStyle: { frameMode: 'area' },
    },
  });
  const layer = layerOf(service, id);
  const measure = (value: string) => Array.from(value).length * 30;
  const progress = (value: number) => ({
    measure,
    textProgress: { mode: 'typewriter', progress: value, softness: 0, phase: 'enter' },
  });

  const half = unitOpacity(renderText(layer, progress(0.5)));
  assert.equal(half.size, 8);
  for (let index = 0; index < 8; index += 1)
    assert.equal(half.get(String(index)), index < 4 ? '1' : '0');

  const later = unitOpacity(renderText(layer, progress(0.75)));
  assert.equal(later.get('5'), '1');
  assert.equal(later.get('6'), '0');

  // A completely revealed layer returns to the original single-text-node path.
  const full = renderText(layer, progress(1));
  assert.equal(full.includes('data-text-unit'), false);
  assert.match(full, /data-text-line="0"/);
  assert.match(full, />甲乙丙丁</);
});

test('text-line reveals whole wrapped lines (line breaks are not extra units)', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '第一行\n第二行',
      width: 300,
      height: 200,
      textStyle: { frameMode: 'area' },
    },
  });
  const layer = layerOf(service, id);
  const html = renderText(layer, {
    measure: (value: string) => Array.from(value).length * 30,
    textProgress: { mode: 'text-line', progress: 0.5, softness: 0, phase: 'enter' },
  });
  const units = unitOpacity(html);
  assert.equal(units.size, 2);
  assert.equal(units.get('0'), '1');
  assert.equal(units.get('1'), '0');
});

test('vertical reveal walks right-to-left columns and top-to-bottom graphemes', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '春眠不觉晓处处闻啼鸟',
      width: 120,
      height: 300,
      textStyle: { frameMode: 'area', writingMode: 'vertical' },
    },
  });
  const layer = layerOf(service, id);
  const html = renderText(layer, {
    measure: () => 100,
    textProgress: { mode: 'typewriter', progress: 0.5, softness: 0, phase: 'enter' },
  });
  const columns = html.match(/<text[^>]*data-text-column="[^"]*"[\s\S]*?<\/text>/g) ?? [];
  assert.equal(columns.length, 2);
  const units = unitOpacity(html);
  assert.equal(units.size, 6);
  for (let index = 0; index < 6; index += 1)
    assert.equal(units.get(String(index)), index < 3 ? '1' : '0');
  // Column 0 is the rightmost one and reveals first.
  const xs = columns.map((node) => Number(/x="([^"]*)"/.exec(node)![1]));
  assert.ok(xs[0] > xs[1]);
  assert.equal((columns[0].match(/data-text-unit=/g) ?? []).length, 3);
  assert.equal((columns[1].match(/data-text-unit=/g) ?? []).length, 3);
});

test('grapheme reveal keeps ZWJ emoji and combining accents as one unit', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  const text = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}e\u0301';
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { text, width: 400, height: 200, textStyle: { frameMode: 'area' } },
  });
  const html = renderText(layerOf(service, id), {
    measure: () => 20,
    textProgress: { mode: 'text-fade-char', progress: 0.5, softness: 0.5, phase: 'enter' },
  });
  const units = [...unitOpacity(html).entries()];
  assert.equal(units.length, 2);
  assert.equal(units[0][0], '0');
  assert.equal(units[1][0], '1');
  const nodes = html.match(/<tspan[^>]*>[^<]*<\/tspan>/g) ?? [];
  assert.equal(nodes[0]!.replace(/<[^>]+>/g, ''), '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}');
  assert.equal(nodes[1]!.replace(/<[^>]+>/g, ''), 'e\u0301');

  // softness widens the boundary: the trailing unit sits in a partial fade.
  const soft = unitOpacity(
    renderText(layerOf(service, id), {
      measure: () => 20,
      textProgress: { mode: 'text-fade-char', progress: 0.75, softness: 1, phase: 'enter' },
    }),
  );
  assert.equal(soft.get('0'), '1');
  assert.equal(soft.get('1'), '0.5');
});

test('Scene composes an enter preset with base motion, signed flip, opacity and non-destructive crop', () => {
  const { service, pageId } = fixture();
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'image-1',
      name: '手臂',
      kind: 'image',
      path: 'assets/image-1.png',
      mime: 'image/png',
      width: 1000,
      height: 500,
    },
  });
  const id = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'image-1',
    duration: 10,
  }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      width: 400,
      height: 200,
      flipX: true,
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 },
      motion: {
        delay: 0,
        duration: 2,
        rotation: [],
        translate: [],
        scale: [],
        staticScale: 2,
        staticAngle: 10,
      },
      enterAnimation: {
        preset: 'zoom',
        duration: 1,
        scaleFrom: 0.5,
        easing: 'linear',
        angleFrom: 30,
      },
    } as never,
  });
  const html = renderScene(service, { elapsed: 0.5 });
  const layerMarkup = dataLayerMarkup(html, id);
  assert.match(layerMarkup, /transform:rotate\(25deg\) scale\(-1\.5, 1\.5\)/);
  assert.match(layerMarkup, /opacity:0\.5/);
  // Non-destructive crop survives the composed layer transform.
  assert.match(layerMarkup, /data-crop="true"/);
  assert.match(layerMarkup, /width:500px/);
  assert.match(layerMarkup, /height:400px/);
  assert.match(layerMarkup, /left:-50px/);
});

test('fly presets measure their default travel against the real stage size', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '飞入',
      width: 200,
      height: 120,
      enterAnimation: { preset: 'fly', duration: 1, direction: 'up', easing: 'linear' },
    } as never,
  });
  // The text frame is 720 + 120 tall; without the real stage it would fall
  // back to 1080 + 120.
  const layerMarkup = dataLayerMarkup(renderScene(service, { elapsed: 0 }), id);
  assert.match(layerMarkup, /transform:translate\(0px, 840px\)/);
});

test('a wipe preset clips the layer container without dropping the base pose', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '擦除',
      width: 200,
      height: 120,
      enterAnimation: { preset: 'wipe', duration: 2, direction: 'right' },
    } as never,
  });
  const html = renderScene(service, { elapsed: 0 });
  const layerMarkup = dataLayerMarkup(html, id);
  // Enter 'right' clips the right side at t=0 so the layer reveals left-to-right.
  assert.match(layerMarkup, /clip-path:inset\(0% 100% 0% 0%\)/);
  assert.match(layerMarkup, /left:\d+px/);
});

test('open-ended exit animations use the real page playback duration', () => {
  const { service, pageId } = fixture();
  service.execute({ type: 'page.patch', pageId, patch: { minimumDuration: 4 } });
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '开放尾',
      duration: null,
      width: 200,
      height: 120,
      exitAnimation: { preset: 'fade', duration: 1, easing: 'linear' },
    } as never,
  });
  const mid = dataLayerMarkup(renderScene(service, { elapsed: 3.5 }), id);
  assert.match(mid, /opacity:0\.5/);
  const beforeExit = dataLayerMarkup(renderScene(service, { elapsed: 1.5 }), id);
  assert.equal(beforeExit.includes('opacity:'), false);
});

test('static scenes keep the legacy pose without ever starting an enter preset', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '静态',
      width: 200,
      height: 120,
      enterAnimation: { preset: 'fly', duration: 1, distance: 200 },
    } as never,
  });
  const html = renderScene(service);
  const layerMarkup = dataLayerMarkup(html, id);
  assert.equal(layerMarkup.includes('translate('), false);
  assert.equal(layerMarkup.includes('clip-path'), false);
  assert.equal(layerMarkup.includes('opacity:'), false);
});

test('typewriter waits for the next complete character interval and stays hard', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { text: '甲乙丙丁', width: 380, height: 160 },
  });
  const html = renderText(layerOf(service, id), {
    measure: () => 30,
    textProgress: { mode: 'typewriter', progress: 0.501, softness: 0.8, phase: 'enter' },
  });
  assert.deepEqual([...unitOpacity(html).values()], ['1', '1', '0', '0']);
});

test('a transition keeps the sampled legacy fade at the frozen frame', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { effect: { type: 'fade', duration: 2 } },
  });
  const frozen = dataLayerMarkup(renderScene(service, { elapsed: 1, animate: false }), id);
  assert.match(frozen, /opacity:0\.5/);
});

test('Scene feeds the live text renderer the sampled reveal progress', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '逐字浮现',
      width: 400,
      height: 120,
      enterAnimation: { preset: 'typewriter', duration: 1, easing: 'linear' },
    } as never,
  });
  const html = renderScene(service, { elapsed: 0.5 });
  const units = unitOpacity(html);
  assert.equal(units.size, 4);
  assert.deepEqual(
    [0, 1, 2, 3].map((index) => units.get(String(index))),
    ['1', '1', '0', '0'],
  );
});

test('the reader clock follows the real page length and never shortens authored markers', () => {
  const { service, pageId } = fixture();
  service.execute({ type: 'page.patch', pageId, patch: { minimumDuration: 8 } });
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { text: '短片段', duration: 2 },
  });
  assert.equal(sceneClockEnd(service.project, pageOf(service)), 8);
  service.execute({ type: 'marker.add', pageId, at: 9.5, label: '尾标记' });
  assert.equal(sceneClockEnd(service.project, pageOf(service)), 9.5);
});

test('PageCanvas keeps a dashed base-pose hit frame when the animated body cannot be clicked', () => {
  const { service, pageId } = fixture();
  const wipeId = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: wipeId,
    patch: {
      text: '擦除中',
      width: 200,
      height: 120,
      enterAnimation: { preset: 'wipe', duration: 2, direction: 'right' },
    } as never,
  });
  const markup = renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page: pageOf(service),
      selectedLayerId: wipeId,
      selectedLayerIds: [wipeId],
      missing: [],
      playback: playbackStub(0),
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
    } as never),
  );
  assert.match(markup, /data-testid="canvas-layer-selection"/);
  assert.match(markup, /data-base-hit="true"/);
  assert.match(markup, /page-canvas-selection-poly[^"]*base-frame/);
  assert.match(markup, /page-canvas-selection-poly[^"]*base-hit/);

  // The first enter frame is transparent but its body is still clickable: keep
  // the dashed frame without stealing clicks from the layers above it.
  const fadeId = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: fadeId,
    patch: {
      text: '淡入首帧',
      width: 200,
      height: 120,
      enterAnimation: { preset: 'fade', duration: 1, easing: 'linear' },
    } as never,
  });
  const fade = renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page: pageOf(service),
      selectedLayerId: fadeId,
      selectedLayerIds: [fadeId],
      missing: [],
      playback: playbackStub(0),
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
    } as never),
  );
  assert.match(fade, /page-canvas-selection-poly[^"]*base-frame/);
  assert.equal(fade.includes('data-base-hit'), false);

  const staticId = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: staticId,
    patch: { text: '普通层', width: 200, height: 120 },
  });
  const plain = renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page: pageOf(service),
      selectedLayerId: staticId,
      selectedLayerIds: [staticId],
      missing: [],
      playback: playbackStub(0),
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
    } as never),
  );
  assert.equal(plain.includes('data-base-hit'), false);
});
