import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import { Scene } from '../src/ui/Scene.tsx';

function sceneService() {
  const service = new CommandService(createProject('预览', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'image-1',
      name: '手臂',
      kind: 'image',
      path: 'assets/image-1.png',
      mime: 'image/png',
      width: 2000,
      height: 1000,
    },
  });
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'image-1',
    duration: 10,
  }).id!;
  return { service, pageId, layerId };
}

function render(service: CommandService, elapsed?: number) {
  const page = service.project.pages[0];
  return renderToStaticMarkup(
    React.createElement(Scene, {
      project: service.project,
      page,
      animate: elapsed !== undefined,
      elapsed,
    }),
  );
}

test('preview maps a normalized crop onto the layer frame without touching the asset', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      x: 100,
      y: 50,
      width: 800,
      height: 400,
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 },
      pivot: { x: 0.25, y: 0.75 },
    },
  });
  const html = render(service, 0);
  assert.match(html, /data-crop="true"/);
  assert.match(html, /overflow:hidden/);
  // Full image is 800 / .8 = 1000 wide and 400 / .5 = 800 tall.
  assert.match(html, /width:1000px/);
  assert.match(html, /height:800px/);
  assert.match(html, /left:-100px/);
  assert.match(html, /top:-160px/);
  assert.match(html, /transform-origin:25% 75%/);
  assert.match(html, /src="book-asset:\/\/.+\/image-1"/);
});

test('appearAt hides a layer before its playback start and shows it afterwards', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { appearAt: 2 } });
  const layerIdAttr = new RegExp('data-layer="' + layerId + '"');
  assert.doesNotMatch(render(service, 1.9), layerIdAttr);
  assert.match(render(service, 2), layerIdAttr);
  // The editor does not use a playback clock: appearance timing is preview-only.
  assert.match(render(service), layerIdAttr);
});

test('delayed rotation and translation keyframes reach the preview transform', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      motion: {
        delay: 1,
        duration: 2,
        rotation: [
          { at: 0, angle: 0 },
          { at: 2, angle: 90 },
        ],
        translate: [
          { at: 0, x: 0, y: 0 },
          { at: 2, x: 100, y: 50 },
        ],
        scale: [],
      },
    },
  });
  const before = render(service, 0.5);
  assert.match(before, /data-layer=/);
  assert.doesNotMatch(before, /rotate\(/);

  const during = render(service, 2.5);
  assert.match(during, /transform:translate\(75px, 37.5px\) rotate\(67.5deg\)/);

  const after = render(service, 3.5);
  assert.match(after, /transform:translate\(100px, 50px\) rotate\(90deg\)/);
});

test('delayed motion starts after the layer appears, not at page entry', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      appearAt: 2,
      motion: {
        delay: 1,
        duration: 2,
        rotation: [
          { at: 0, angle: 0 },
          { at: 2, angle: 90 },
        ],
        translate: [
          { at: 0, x: 0, y: 0 },
          { at: 2, x: 100, y: 50 },
        ],
        scale: [],
      },
    },
  });
  assert.doesNotMatch(render(service, 2.5), /rotate\(/);
  assert.match(render(service, 4.5), /rotate\(67.5deg\)/);
  assert.match(render(service, 6), /rotate\(90deg\)/);
});

test('scale keyframes and the opacity effect reach the rendered layer', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      opacity: { value: 0.45 },
      motion: {
        delay: 0,
        duration: 2,
        rotation: [],
        translate: [],
        scale: [
          { at: 0, value: 0.5 },
          { at: 2, value: 1.5 },
        ],
      },
    },
  });
  const style = render(service, 1);
  assert.match(style, /scale\(1\)/);
  assert.match(style, /opacity:0\.45/);
});

test('hidden layers stay hidden in preview regardless of timing', () => {
  const { service, pageId, layerId } = sceneService();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { visible: false, appearAt: 0 },
  });
  assert.doesNotMatch(render(service, 10), /data-layer=/);
});
