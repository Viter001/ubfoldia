import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PsLayersList,
  lockTargets,
  nextSelection,
  planReorder,
  visibilityTargets,
  type PsLayerItem,
} from '../src/ui/PsLayersList.tsx';
import { LayersPanel } from '../src/ui/LayersPanel.tsx';
import { CommandService, createProject, type Project } from '../src/core/project.ts';

const noop = () => {};

function genericItems(): PsLayerItem[] {
  return [
    {
      id: 'front',
      name: '前景树',
      kind: 'image',
      thumbnailUrl: 'book-asset://demo/front?v=2',
      thumbnailCrop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
      visible: true,
      locked: false,
      badges: [{ label: '对象 3' }],
    },
    {
      id: 'caption',
      name: '旁白',
      kind: 'text',
      textPreview: '第一行旁白',
      visible: false,
      locked: true,
      badges: [{ label: '轨锁', tone: 'danger' }],
    },
  ];
}

function renderList(props: Record<string, unknown>) {
  return renderToStaticMarkup(
    React.createElement(PsLayersList, { items: genericItems() as never, ...props } as never),
  );
}

function rowSegments(html: string) {
  return html.split('data-testid="ps-layer-row"').slice(1);
}

function rowOf(html: string, id: string) {
  return rowSegments(html).find((row) => row.includes(`data-item-id="${id}"`)) ?? '';
}

function fixture() {
  const service = new CommandService(createProject('图层面板', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'img-forest',
      name: '森林.png',
      kind: 'image',
      path: 'assets/forest.png',
      mime: 'image/png',
      width: 800,
      height: 600,
    },
  });
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'img-valley',
      name: '山谷.png',
      kind: 'image',
      path: 'assets/valley.png',
      mime: 'image/png',
      width: 640,
      height: 480,
    },
  });
  const textId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: textId,
    patch: { text: '庭院第一行\n第二行', name: '屋檐文字' },
  });
  const imageId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'img-forest',
  }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: imageId,
    patch: { crop: { x: 0.1, y: 0.1, width: 0.6, height: 0.6 }, name: '窗台插图' },
  });
  const missingId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: 'img-valley',
  }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: missingId,
    patch: { name: '待重新链接', visible: false },
  });
  const project = service.project;
  const page = project.pages[0];
  return {
    service,
    project,
    page,
    pageId,
    textId,
    imageId,
    missingId,
    image: page.layers.find((layer) => layer.id === imageId)!,
    text: page.layers.find((layer) => layer.id === textId)!,
  };
}

function renderPanel(fixtureValue: ReturnType<typeof fixture>, extra: Record<string, unknown>) {
  return renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: fixtureValue.project,
      page: fixtureValue.page,
      layer: fixtureValue.image,
      selectedLayerId: fixtureValue.imageId,
      missing: ['img-valley'],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
      ...extra,
    } as never),
  );
}

test('PsLayersList stays a plain descriptor shell without page or studio model imports', () => {
  const source = readFileSync(new URL('../src/ui/PsLayersList.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from '\.\.\/core\/(project|studio-model)/);
  assert.doesNotMatch(source, /\bPage\b|StudioDocument/);
});

test('PsLayersList renders front-first rows, crop-aware thumbnails, text previews and badges', () => {
  const html = renderList({ selectedIds: ['caption'], onSelectionChange: noop, footer: 'FOOT' });
  assert.match(html, /data-testid="ps-layers-list"/);
  const rows = rowSegments(html);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes('data-item-id="front"'));
  assert.ok(rows[1].includes('data-item-id="caption"'));
  assert.match(html, /data-testid="ps-layer-name"/);
  assert.match(html, /data-testid="ps-layer-visibility"/);
  assert.match(html, /data-testid="ps-layer-lock"/);
  assert.ok(html.includes('src="book-asset://demo/front?v=2"'));
  // 28px box, crop 0.1/0.2/0.5/0.4 -> 56x70 image offset by -5.6/-14 px.
  assert.match(html, /width:56px/);
  assert.match(html, /height:70px/);
  assert.match(html, /left:-5\.6px/);
  assert.match(html, /top:-14px/);
  assert.match(rows[1], /第一行旁白/);
  assert.match(rows[1], /轨锁/);
  assert.match(rows[1], /data-selected="true"/);
  assert.match(rows[0], /data-selected="false"/);
  assert.ok(html.includes('FOOT'));
});

test('PsLayersList keeps the studio row contract, toggles lock names and reports rename commits', () => {
  const html = renderList({
    rowClassName: 'studio-row',
    selectedIds: ['caption'],
    onRename: noop,
    onToggleLock: noop,
  });
  const row = rowOf(html, 'caption');
  assert.match(html, /class="studio-row active"/);
  assert.match(row, /aria-label="锁定 旁白" aria-pressed="true"/);
  assert.match(rowOf(html, 'front'), /aria-label="锁定 前景树" aria-pressed="false"/);
  assert.match(row, /data-testid="ps-layer-visibility"[^>]*disabled=""/);
});

test('nextSelection covers plain, Ctrl/Meta toggle and Shift range from the anchor', () => {
  const order = ['front', 'missing', 'second', 'first'];
  assert.deepEqual(nextSelection(order, ['first', 'second'], 'second', 'front', 'single'), [
    'front',
  ]);
  assert.deepEqual(nextSelection(order, ['first', 'second'], 'second', 'front', 'toggle'), [
    'first',
    'second',
    'front',
  ]);
  assert.deepEqual(nextSelection(order, ['first', 'second'], 'second', 'first', 'toggle'), [
    'second',
  ]);
  // Range replaces the selection and keeps the clicked row as the primary item.
  assert.deepEqual(nextSelection(order, ['first', 'second'], 'second', 'front', 'range'), [
    'missing',
    'second',
    'front',
  ]);
  assert.deepEqual(nextSelection(order, [], null, 'first', 'range'), ['first']);
});

test('planReorder returns the final visual index or null for no-ops', () => {
  const order = ['front', 'missing', 'second', 'first'];
  assert.equal(planReorder(order, 'first', 'second', true), 2);
  assert.equal(planReorder(order, 'first', 'front', true), 0);
  assert.equal(planReorder(order, 'front', 'first', false), 3);
  assert.equal(planReorder(order, 'first', 'second', false), null);
  assert.equal(planReorder(order, 'first', 'first', true), null);
  assert.equal(planReorder(order, 'first', 'absent', true), null);
});

test('batch targets skip locked rows and only unlock layer-level locks', () => {
  const items: PsLayerItem[] = [
    { id: 'open', name: '开放', kind: 'image', visible: true, locked: false },
    { id: 'layer-lock', name: '图层锁', kind: 'text', visible: true, locked: true },
    { id: 'track-lock', name: '轨锁', kind: 'image', visible: true, locked: false, readOnly: true },
  ];
  assert.deepEqual(visibilityTargets(items, ['open', 'layer-lock', 'track-lock']), {
    ids: ['open'],
    skipped: 2,
  });
  assert.deepEqual(visibilityTargets(items, ['layer-lock']), { ids: [], skipped: 1 });
  assert.deepEqual(lockTargets(items, ['open', 'layer-lock', 'track-lock'], true), {
    ids: ['open'],
    trackBlocked: 1,
  });
  // Unlock ignores the track lock and only touches layer-level locks.
  assert.deepEqual(lockTargets(items, ['open', 'layer-lock', 'track-lock'], false), {
    ids: ['layer-lock'],
    trackBlocked: 0,
  });
  // The asset studio keeps its historical ability to hide a locked layer.
  assert.deepEqual(visibilityTargets(items, ['open', 'layer-lock', 'track-lock'], false), {
    ids: ['open', 'layer-lock'],
    skipped: 1,
  });
});

test('LayersPanel keeps the legacy library shell, drops the replace select and relinks only missing images', () => {
  const value = fixture();
  const html = renderPanel(value, {});
  assert.match(html, /class="library"/);
  assert.match(html, /class="layer-row active"/);
  assert.match(html, /class="layer-name"/);
  assert.match(html, /data-testid="ps-layers-list"/);
  assert.equal(html.includes('替换图片'), false);
  assert.equal((html.match(/data-testid="ps-layer-relink"/g) ?? []).length, 1);
  assert.ok(rowOf(html, value.missingId).includes('data-testid="ps-layer-relink"'));
  assert.ok(rowOf(html, value.missingId).includes('缺失'));
  assert.equal(rowOf(html, value.imageId).includes('ps-layer-relink'), false);
  // Front-first order follows page.layers reversed.
  assert.deepEqual(
    rowSegments(html).map((row) => /data-item-id="([^"]+)"/.exec(row)?.[1]),
    [...value.page.layers].reverse().map((layer) => layer.id),
  );
  assert.match(html, /删除图层/);
  assert.match(html, /<span>宽度<\/span>/);
  const textPanel = renderPanel(value, {
    selectedLayerId: value.textId,
    layer: value.text,
  });
  assert.match(textPanel, /<span>文字内容<\/span>/);
  assert.match(textPanel, /<span>字号<\/span>/);
  assert.match(html, /data-testid="ps-layer-opacity"/);
  // Cropped image thumbnails reuse the versioned asset URL.
  assert.ok(html.includes('book-asset://'));
  assert.ok(html.includes('?v=') === false, 'no contentVersion means no query suffix');
});

test('LayersPanel hides the single-layer static fields for a multi-selection', () => {
  const value = fixture();
  const html = renderPanel(value, {
    selectedLayerIds: [value.textId, value.imageId],
    onSelectLayers: noop,
  });
  assert.match(html, /已选 2 个图层/);
  assert.match(html, /窗台插图/);
  assert.equal(html.includes('<span>宽度</span>'), false);
  assert.equal(html.includes('<span>文字内容</span>'), false);
});

test('LayersPanel reads the shared opacity property at the playhead and flags animation', () => {
  const value = fixture();
  value.service.execute({
    type: 'layer.patch',
    pageId: value.pageId,
    layerId: value.imageId,
    patch: { opacity: { value: 0.4 } },
  });
  const staticHtml = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: value.service.project,
      page: value.service.project.pages[0],
      layer: value.service.project.pages[0].layers.find((l) => l.id === value.imageId)!,
      selectedLayerId: value.imageId,
      missing: [],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
    } as never),
  );
  assert.match(staticHtml, /data-testid="ps-layer-opacity"[^>]*value="40"/);
  assert.equal(staticHtml.includes('data-testid="ps-layer-opacity-animated"'), false);

  value.service.execute({
    type: 'layer.patch',
    pageId: value.pageId,
    layerId: value.imageId,
    patch: {
      opacity: {
        value: 1,
        keyframes: [
          { at: 0, value: 0 },
          { at: 2, value: 1 },
        ],
      },
    },
  });
  const animatedHtml = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: value.service.project,
      page: value.service.project.pages[0],
      layer: value.service.project.pages[0].layers.find((l) => l.id === value.imageId)!,
      selectedLayerId: value.imageId,
      missing: [],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
      onOpenEffect: noop,
    } as never),
  );
  assert.match(animatedHtml, /data-testid="ps-layer-opacity-animated"/);
});

test('LayersPanel exposes the add-text entry only when the host wires it', () => {
  const value = fixture();
  assert.equal(renderPanel(value, {}).includes('添加文字图层'), false);
  const html = renderPanel(value, { onAddText: noop, selectedLayerIds: [value.imageId] });
  assert.match(html, /aria-label="添加文字图层"/);
});

test('LayersPanel static area preserves decimal scale, guards bypassed motion, and reflects flip/lock states', () => {
  const value = fixture();
  value.service.execute({
    type: 'layer.patch',
    pageId: value.pageId,
    layerId: value.imageId,
    patch: {
      flipX: true,
      motion: {
        enabled: true,
        delay: 0,
        duration: 1,
        staticScale: 1.255,
        translate: [],
        scale: [],
        rotation: [],
      },
    },
  });
  const html = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: value.service.project,
      page: value.service.project.pages[0],
      layer: value.service.project.pages[0].layers.find((l) => l.id === value.imageId)!,
      selectedLayerId: value.imageId,
      missing: [],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
    } as never),
  );
  assert.match(html, /class="ps-layer-size-row"/);
  assert.match(html, /data-testid="ps-layer-scale"[^>]*value="125\.5"/);
  assert.match(html, /data-testid="arrange-flip-x"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="arrange-flip-y"[^>]*aria-pressed="false"/);

  // Bypassed motion disables scale/rotation scrubbers, and 1 locked + 1 unlocked disables canvas-align toggle.
  value.service.execute({
    type: 'layer.patch',
    pageId: value.pageId,
    layerId: value.textId,
    patch: { locked: true },
  });
  value.service.execute({
    type: 'layer.patch',
    pageId: value.pageId,
    layerId: value.imageId,
    patch: {
      motion: {
        enabled: false,
        delay: 0,
        duration: 1,
        staticScale: 1.255,
        translate: [],
        scale: [],
        rotation: [],
      },
    },
  });
  const bypassedHtml = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: value.service.project,
      page: value.service.project.pages[0],
      layer: value.service.project.pages[0].layers.find((l) => l.id === value.imageId)!,
      selectedLayerId: value.imageId,
      selectedLayerIds: [value.textId, value.imageId],
      missing: [],
      onSelectLayer: noop,
      onSelectLayers: noop,
      onCommand: noop,
      time: 0,
    } as never),
  );
  assert.match(bypassedHtml, /data-testid="arrange-align-to-canvas"[^>]*disabled=""/);
  const singleBypassed = renderToStaticMarkup(
    React.createElement(LayersPanel, {
      project: value.service.project,
      page: value.service.project.pages[0],
      layer: value.service.project.pages[0].layers.find((l) => l.id === value.imageId)!,
      selectedLayerId: value.imageId,
      missing: [],
      onSelectLayer: noop,
      onCommand: noop,
      time: 0,
    } as never),
  );
  assert.match(singleBypassed, /data-testid="ps-layer-scale"[^>]*disabled=""/);
  assert.match(singleBypassed, /data-testid="ps-layer-rotation"[^>]*disabled=""/);
});
