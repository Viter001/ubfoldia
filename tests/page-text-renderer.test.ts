import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import type { Layer, LayerPatch } from '../src/core/project.ts';
import { Scene } from '../src/ui/Scene.tsx';
import {
  LiveTextRenderer,
  measureLiveText,
  withLiveTextHeight,
} from '../src/player/LiveTextRenderer.tsx';
import { PAGE_TEXT_PRESETS } from '../src/core/text-style.ts';
import {
  presetPreviewStyle,
  presetTextPatch,
  textStylePatch,
} from '../src/ui/PageTextStyleFields.tsx';
import { inlineTextareaStyle } from '../src/ui/InlinePageText.tsx';
import { LayersPanel } from '../src/ui/LayersPanel.tsx';

const noop = () => {};

function fixture() {
  const service = new CommandService(createProject('活文字渲染', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

function pageOf(service: CommandService) {
  return service.project.pages[0];
}

function layerOf(service: CommandService, id: string): Layer {
  return pageOf(service).layers.find((layer) => layer.id === id)!;
}

function addText(service: CommandService, pageId: string, textBox?: Record<string, unknown>) {
  return service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    ...(textBox ? { textBox } : {}),
  } as never).id!;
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

function textNodes(html: string) {
  return html.match(/<text[\s\S]*?<\/text>/g) ?? [];
}

function attr(html: string, name: string): string | null {
  const match = new RegExp(name + '="([^"]*)"').exec(html);
  return match ? match[1] : null;
}

function firstText(html: string): string {
  return textNodes(html)[0] ?? '';
}

test('legacy page text keeps its old font, size, colour and clipped frame through inline SVG', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { text: '旧工程文字保持可读', width: 480, height: 200 },
  });
  const html = renderScene(service);
  assert.match(html, /class="text-content live-text-content"/);
  assert.match(html, /data-live-text="legacy"/);
  assert.match(html, /class="live-text-svg"/);
  // The legacy layer has no textStyle: default Segoe UI/YaHei stack, 40px, 1.5 line height.
  assert.match(html, /font-family="[^"]*Segoe UI[^"]*"/);
  assert.match(html, /font-size="40"/);
  assert.equal(html.includes('linearGradient'), false);
  assert.equal(html.includes('paint-order'), false);
  assert.equal(html.includes('filter='), false);
  assert.match(html, /aria-label="旧工程文字保持可读"/);
  assert.match(html, /<text[^>]*>旧工程文字保持可读<\/text>/);
  // Line top 0 + half-leading (60 - 40) / 2 + 0.8 x 40 ascent = 42.
  assert.equal(attr(firstText(html), 'y'), '42');
  assert.equal(attr(html, 'width'), '480');
  // Legacy layers keep their authored frame height (fixed, clipped).
  assert.match(html, /height="200"/);
});

test('area text wraps every grapheme and only builds text nodes inside the authored frame', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '一二三四五六',
      width: 120,
      height: 200,
      textStyle: { frameMode: 'area' },
    },
  });
  const tall = renderScene(service);
  assert.equal(textNodes(tall).length, 2);
  assert.match(tall, /data-text-line="0"/);
  assert.match(tall, /data-text-line="1"/);
  assert.match(tall, />一二三</);

  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { height: 60 },
  });
  const clipped = renderScene(service);
  assert.equal(textNodes(clipped).length, 1);
  assert.match(clipped, /data-text-line="0"/);
  assert.equal(clipped.includes('data-text-line="1"'), false);

  // A deliberately narrow frame must not hang; it just clips to the visible line.
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { width: 1, height: 100, text: '一二三四五六' },
  });
  const narrow = renderScene(service);
  assert.ok(textNodes(narrow).length >= 1);
});

test('two layers and two Scene renders get independent gradient/filter ids', () => {
  const { service, pageId } = fixture();
  for (const text of ['第一处', '第二处']) {
    const id = addText(service, pageId);
    service.execute({
      type: 'layer.patch',
      pageId,
      layerId: id,
      patch: {
        text,
        textStyle: {
          gradient: {
            angle: 90,
            stops: [
              { offset: 0, color: '#fff3b0' },
              { offset: 1, color: '#a06a1f' },
            ],
          },
          shadow: { color: '#2b1a06', blur: 12, offsetX: 0, offsetY: 4 },
        },
      },
    });
  }
  const html = renderScene(service);
  const gradientIds = [...html.matchAll(/id="(lt_[^"]*_gradient)"/g)].map((match) => match[1]);
  const filterIds = [...html.matchAll(/id="(lt_[^"]*_shadow)"/g)].map((match) => match[1]);
  assert.equal(new Set(gradientIds).size, 2);
  assert.equal(new Set(filterIds).size, 2);
  for (const id of gradientIds) assert.ok(html.includes('fill="url(#' + id + ')"'));
  for (const id of filterIds) assert.ok(html.includes('filter="url(#' + id + ')"'));
  // The player mounts two Scene trees at once (outgoing + incoming): same-page
  // duplicates must still get independent ids inside one document.
  const pair = renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(Scene, { project: service.project, page: pageOf(service) } as never),
      React.createElement(Scene, { project: service.project, page: pageOf(service) } as never),
    ),
  );
  const pairGradients = [...pair.matchAll(/id="(lt_[^"]*_gradient)"/g)].map((m) => m[1]);
  assert.equal(pairGradients.length, 4);
  assert.equal(new Set(pairGradients).size, 4);
});

test('gradient stops, round outer stroke, shadow and box render together in one SVG', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '鎏金标题',
      width: 480,
      height: 145,
      textStyle: {
        fontWeight: 'bold',
        fontStyle: 'italic',
        letterSpacing: 2,
        gradient: {
          angle: 90,
          stops: [
            { offset: 0, color: '#d82e27' },
            { offset: 1, color: '#7560e9' },
          ],
        },
        strokeColor: '#181e27',
        strokeWidth: 3,
        shadow: { color: '#18212c', blur: 5, offsetX: 5, offsetY: 6 },
        box: {
          fill: '#f4e3a5',
          stroke: '#6a472a',
          strokeWidth: 2,
          radius: 12,
          paddingX: 12,
          paddingY: 6,
        },
      },
    },
  });
  const html = renderScene(service);
  assert.equal((html.match(/<stop /g) ?? []).length, 2);
  assert.match(html, /offset="0" stop-color="#d82e27"/);
  assert.match(html, /offset="1" stop-color="#7560e9"/);
  const x1 = Number(attr(html, 'x1'));
  const x2 = Number(attr(html, 'x2'));
  const y1 = Number(attr(html, 'y1'));
  const y2 = Number(attr(html, 'y2'));
  assert.ok(Number.isFinite(x1) && Number.isFinite(y1));
  // CSS convention: 90deg is left-to-right, so the axis is horizontal.
  assert.ok(x1 < x2);
  assert.equal(y1, y2);
  assert.match(html, /paint-order="stroke fill"/);
  assert.match(html, /stroke-linejoin="round"/);
  assert.match(html, /stroke-width="3"/);
  assert.match(html, /stroke="#181e27"/);
  assert.match(html, /font-weight="bold"/);
  assert.match(html, /font-style="italic"/);
  assert.match(html, /letter-spacing="2"/);
  assert.match(html, /<filter[^>]*filterUnits="userSpaceOnUse"[^>]*x="-18"/);
  assert.match(html, /<feDropShadow[^>]*dx="5"[^>]*dy="6"/);
  assert.match(html, /stdDeviation="2.5"/);
  assert.match(html, /data-text-box="true"/);
  assert.match(html, /<rect[^>]*x="1"[^>]*rx="11"[^>]*stroke-width="2"/);
  assert.match(html, /fill="#f4e3a5"/);
  assert.match(html, /stroke="#6a472a"/);
  // Box padding moves the first line to x/y padding, not the frame corner.
  const line = firstText(html);
  assert.equal(attr(line, 'x'), '12');
  assert.ok(Number(attr(line, 'y')) > 6);
});

test('vertical area text lays out right-to-left columns and vertical point text grows naturally', () => {
  const { service, pageId } = fixture();
  const measure = (value: string) => Array.from(value).length * 20;
  const areaId = addText(service, pageId, { writingMode: 'vertical' });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: areaId,
    patch: {
      text: '春眠不觉晓处处闻啼鸟',
      width: 200,
      height: 120,
      textStyle: { writingMode: 'vertical', frameMode: 'area' },
    },
  });
  const area = renderText(layerOf(service, areaId), { measure });
  const columns = area.match(/<text[^>]*data-text-column="[^"]*"[\s\S]*?<\/text>/g) ?? [];
  assert.equal(columns.length, 2);
  assert.match(area, /writing-mode:\s*vertical-rl/);
  assert.equal(
    columns.map((node) => node.replace(/<[^>]+>/g, '')).join(''),
    '春眠不觉晓处处闻啼鸟',
  );
  const xs = columns.map((node) => Number(attr(node, 'x')));
  assert.ok(xs[0] > xs[1], 'first column must sit to the right');
  assert.equal(area.includes('data-text-line='), false);

  const pointId = addText(service, pageId, { writingMode: 'vertical' });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: pointId,
    patch: { text: '林间清风', width: 200, height: 30 },
  });
  const point = renderText(layerOf(service, pointId), { measure });
  assert.equal((point.match(/data-text-column=/g) ?? []).length, 1);
  // Point text uses the longest logical column (4 x 20px), never the 30px placeholder.
  assert.match(point, /height="80"/);
  assert.match(point, /data-live-text="point"/);
});

test('point text height is computed in the same patch while area and legacy frames stay fixed', () => {
  const { service, pageId } = fixture();
  const pointId = addText(service, pageId, { writingMode: 'horizontal' });
  const areaId = addText(service, pageId, { frame: { x: 10, y: 10, width: 300, height: 200 } });
  const legacyId = addText(service, pageId);
  const text = '点文字会随正文自动增高，但区域文字与旧图层保持作者框。';
  const pointBefore = layerOf(service, pointId);
  const patch = withLiveTextHeight({ ...pointBefore, text }, { text });
  assert.ok(typeof patch.height === 'number');
  const measured = measureLiveText({ ...pointBefore, ...patch } as Layer);
  assert.equal(patch.height, Math.round(measured.height * 100) / 100);
  assert.ok((patch.height ?? 0) > pointBefore.height);

  service.execute({ type: 'layer.patch', pageId, layerId: pointId, patch });
  assert.equal(layerOf(service, pointId).height, patch.height);

  const areaBefore = layerOf(service, areaId);
  assert.deepEqual(withLiveTextHeight({ ...areaBefore, text }, { text }), { text });
  const legacyBefore = layerOf(service, legacyId);
  assert.deepEqual(withLiveTextHeight({ ...legacyBefore, text }, { text }), { text });

  // Non-text layers never get a height patch from the live text helper.
  const imageId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: service.execute({
      type: 'asset.add',
      asset: {
        id: 'img-1',
        name: '插图',
        kind: 'image',
        path: 'assets/img-1.png',
        mime: 'image/png',
        width: 100,
        height: 100,
      },
    }).id!,
  }).id!;
  assert.deepEqual(withLiveTextHeight(layerOf(service, imageId), { x: 1 }), { x: 1 });
});

test('preset application is one layer.patch that keeps text, size, alignment and frame semantics', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId, {
    writingMode: 'vertical',
    frame: { x: 20, y: 30, width: 260, height: 320 },
  });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { text: '竹林清風', fontSize: 56, align: 'center' },
  });
  const before = layerOf(service, id);
  const patch = presetTextPatch(before, 'gilt-title');
  assert.ok(patch);
  assert.equal(patch!.color, '#f3c76b');
  assert.equal((patch!.textStyle as Record<string, unknown>).presetId, 'gilt-title');
  assert.equal((patch!.textStyle as Record<string, unknown>).writingMode, 'vertical');
  assert.equal((patch!.textStyle as Record<string, unknown>).frameMode, 'area');
  assert.equal('text' in patch!, false);
  assert.equal('fontSize' in patch!, false);
  assert.equal('align' in patch!, false);
  assert.equal('width' in patch!, false);
  assert.equal('height' in patch!, false);

  const revision = service.project.revision;
  service.execute({ type: 'layer.patch', pageId, layerId: id, patch: patch! });
  assert.equal(service.project.revision, revision + 1);
  const after = layerOf(service, id);
  assert.equal(after.color, '#f3c76b');
  assert.equal(after.textStyle?.presetId, 'gilt-title');
  assert.equal(after.textStyle?.writingMode, 'vertical');
  assert.equal(after.textStyle?.frameMode, 'area');
  assert.equal(after.text, before.text);
  assert.equal(after.fontSize, before.fontSize);
  assert.equal(after.align, before.align);
  assert.equal(after.width, before.width);
  assert.equal(after.height, before.height);
  assert.equal(after.textStyle?.gradient?.stops.length, 3);
  service.undo();
  assert.deepEqual(layerOf(service, id), before);
});

test('manual style edits merge into one patch and retain the last applied preset', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { textStyle: presetTextPatch(layerOf(service, id), 'neon-night')!.textStyle },
  });
  const preset = layerOf(service, id);
  const patch = textStylePatch(preset, { letterSpacing: 4 });
  const next = patch.textStyle as Record<string, unknown>;
  assert.equal(next.presetId, 'neon-night');
  assert.equal(next.letterSpacing, 4);
  assert.equal(next.fontWeight, 'bold');
  assert.deepEqual(next.gradient, preset.textStyle?.gradient);
  const revision = service.project.revision;
  service.execute({ type: 'layer.patch', pageId, layerId: id, patch });
  assert.equal(service.project.revision, revision + 1);
  assert.equal(layerOf(service, id).textStyle?.presetId, 'neon-night');
  assert.equal(layerOf(service, id).textStyle?.letterSpacing, 4);
  service.undo();
  assert.deepEqual(layerOf(service, id).textStyle, preset.textStyle);
});

test('LayersPanel exposes the six preset cards and the full style controls, disabled when locked', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({ type: 'layer.patch', pageId, layerId: id, patch: { text: '标题' } });
  const renderPanel = (readOnly: boolean) =>
    renderToStaticMarkup(
      React.createElement(LayersPanel, {
        project: service.project,
        page: pageOf(service),
        layer: layerOf(service, id),
        selectedLayerId: id,
        missing: [],
        onSelectLayer: noop,
        onCommand: (command: never) => service.execute(command),
        time: 0,
      } as never),
    );
  const html = renderPanel(false);
  assert.match(html, /data-testid="ps-text-style"/);
  assert.equal((html.match(/data-testid="ps-text-preset-/g) ?? []).length, 6);
  for (const name of [
    '鎏金绘本标题',
    '贴纸粗白边',
    '暖墨宣纸楷',
    '深夜霓虹发光',
    '复古报刊底框',
    '柔和手账标',
  ])
    assert.ok(html.includes(name));
  assert.match(html, /data-testid="ps-text-font-family"/);
  assert.match(html, /data-testid="ps-text-font-weight"/);
  assert.match(html, /data-testid="ps-text-italic"/);
  assert.match(html, /data-testid="ps-text-line-height"/);
  assert.match(html, /data-testid="ps-text-letter-spacing"/);
  assert.match(html, /data-testid="ps-text-writing-mode"/);
  assert.match(html, /data-testid="ps-text-gradient-add"/);
  assert.match(html, /data-testid="ps-text-stroke-add"/);
  assert.match(html, /data-testid="ps-text-shadow-add"/);
  assert.match(html, /data-testid="ps-text-box-add"/);
  // Existing responsibilities stay in place below the preset cards.
  assert.match(html, /<span>文字内容<\/span>/);
  assert.match(html, /<span>字号<\/span>/);
  assert.match(html, /<span>文字颜色<\/span>/);
  assert.match(html, /<span>对齐<\/span>/);

  service.execute({ type: 'layer.patch', pageId, layerId: id, patch: { locked: true } });
  const locked = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: service.project,
      page: pageOf(service),
      layer: layerOf(service, id),
      selectedLayerId: id,
      missing: [],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
      selectedLayerIds: [id],
    } as never),
  );
  assert.match(locked, /data-testid="ps-text-preset-gilt-title"[^>]*disabled=""/);
  assert.match(locked, /data-testid="ps-text-font-family"[^>]*disabled=""/);
});

test('only editing Scenes mount the editor and replace the targeted SVG', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({ type: 'layer.patch', pageId, layerId: id, patch: { text: '正文' } });
  const plain = renderScene(service);
  assert.equal(plain.includes('<textarea'), false);
  const textEditor = {
    layerId: id,
    element: React.createElement('textarea', { 'data-testid': 'inline-editor' }),
  };
  const preview = renderScene(service, { editing: false, textEditor });
  assert.equal(preview.includes('data-testid="inline-editor"'), false);
  assert.match(preview, /class="live-text-svg"/);
  const editing = renderScene(service, { editing: true, textEditor });
  assert.match(editing, /data-testid="inline-editor"/);
  assert.ok(
    editing.indexOf('data-testid="inline-editor"') > editing.indexOf('data-layer="' + id + '"'),
  );
  assert.equal(editing.includes('class="live-text-svg"'), false);
});

test('locked layer patches still refuse preset and style writes', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId);
  service.execute({ type: 'layer.patch', pageId, layerId: id, patch: { locked: true } });
  const layer = layerOf(service, id);
  assert.throws(() =>
    service.execute({
      type: 'layer.patch',
      pageId,
      layerId: id,
      patch: presetTextPatch(layer, 'gilt-title')!,
    }),
  );
  assert.throws(() =>
    service.execute({
      type: 'layer.patch',
      pageId,
      layerId: id,
      patch: textStylePatch(layer, { lineHeight: 2 }),
    }),
  );
  assert.equal(layerOf(service, id).textStyle, undefined);
});

test('LiveTextRenderer avoids clipping non-overflowing strokes/glows and hides box at textProgress=0', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId, { writingMode: 'horizontal' });
  const preset = presetTextPatch(layerOf(service, id), 'gilt-title')!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: { ...preset, text: '标题' },
  });
  const pointHtml = renderText(layerOf(service, id));
  assert.equal(pointHtml.includes('<clipPath'), false);

  const boxId = addText(service, pageId, { writingMode: 'horizontal' });
  const boxedPreset = presetTextPatch(layerOf(service, boxId), 'handbook-tape')!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: boxId,
    patch: { ...boxedPreset, text: '标题' },
  });
  const hiddenBox = renderText(layerOf(service, boxId), {
    textProgress: { mode: 'typewriter', progress: 0, softness: 0, phase: 'exit' },
  });
  assert.match(hiddenBox, /data-text-box="true"[^>]*opacity="0"/);

  // Gradient preset preview uses filter drop-shadow instead of text-shadow so
  // background-clip:text never gets covered by dark shadows in Chromium.
  const gilt = PAGE_TEXT_PRESETS.find((item) => item.id === 'gilt-title')!;
  const preview = presetPreviewStyle(gilt);
  assert.equal(preview.textShadow, undefined);
  assert.match(String(preview.filter ?? ''), /drop-shadow\(/);
});

test('inline editing stays un-mirrored, visible at opacity 0, and preserves box/overflow', () => {
  const { service, pageId } = fixture();
  const id = addText(service, pageId, { frame: { x: 40, y: 40, width: 240, height: 120 } });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: id,
    patch: {
      text: '镜像文字',
      flipX: true,
      opacity: { value: 0 },
      textStyle: {
        frameMode: 'area',
        box: {
          fill: '#f4e3a5',
          stroke: '#6a472a',
          strokeWidth: 2,
          radius: 8,
          paddingX: 8,
          paddingY: 6,
        },
      },
    },
  });
  const layer = layerOf(service, id);
  const style = inlineTextareaStyle(layer, layer.text ?? '');
  assert.equal(style.background, '#f4e3a5');
  assert.equal(style.overflow, 'auto');

  const html = renderScene(service, {
    editing: true,
    elapsed: 0,
    textEditor: {
      layerId: id,
      element: React.createElement('textarea', { 'data-testid': 'inline-editor' }),
    },
  });
  // Un-mirrored while editing (no negative scaleX) and minimum legible opacity.
  assert.equal(html.includes('scale(-1'), false);
  assert.match(html, /opacity:0\.35/);
});
