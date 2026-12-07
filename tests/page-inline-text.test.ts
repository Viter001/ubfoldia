import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Command, type Layer } from '../src/core/project.ts';
import { StudioRouter } from '../src/electron/router.ts';
import type { ProjectSession } from '../src/electron/session.ts';
import type { State } from '../src/shared/studio.ts';
import {
  clampTextPoint,
  inlineTextPatch,
  inlineTextareaStyle,
  InlinePageText,
  isMeaningfulTextBox,
  normalizeTextBoxFrame,
  TEXT_BOX_MIN_EXTENT,
} from '../src/ui/InlinePageText.tsx';

function fixture() {
  const service = new CommandService(createProject('行内文字', 640, 480));
  const pageId = service.execute({ type: 'page.add', name: '页' }).id!;
  return { service, pageId };
}

function addText(
  service: CommandService,
  pageId: string,
  textBox?: {
    writingMode?: 'horizontal' | 'vertical';
    frame?: { x: number; y: number; width: number; height: number };
  },
) {
  const id = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    ...(textBox ? { textBox } : {}),
  } as Command).id!;
  return service.project.pages
    .find((item) => item.id === pageId)!
    .layers.find((item) => item.id === id)!;
}

function noop() {}

test('T drag frames normalise any direction and clip to the stage', () => {
  const start = { x: 600, y: 400 };
  const end = { x: 100, y: 50 };
  assert.deepEqual(normalizeTextBoxFrame(start, end, 640, 480), {
    x: 100,
    y: 50,
    width: 500,
    height: 350,
  });
  assert.deepEqual(normalizeTextBoxFrame(start, { x: -20, y: 900 }, 640, 480), {
    x: 0,
    y: 400,
    width: 600,
    height: 80,
  });
  assert.equal(normalizeTextBoxFrame(start, start, 640, 480), null);
  assert.deepEqual(clampTextPoint({ x: -5, y: 999 }, 640, 480), { x: 0, y: 480 });
});

test('tiny T drags stay point boxes instead of degenerate areas', () => {
  assert.equal(TEXT_BOX_MIN_EXTENT, 8);
  assert.equal(isMeaningfulTextBox(null), false);
  assert.equal(isMeaningfulTextBox({ x: 0, y: 0, width: 7, height: 50 }), false);
  assert.equal(isMeaningfulTextBox({ x: 0, y: 0, width: 8, height: 8 }), true);
});

test('inline commit is one patch: unchanged draft is zero revision, point height grows', () => {
  const { service, pageId } = fixture();
  const point = addText(service, pageId, { writingMode: 'vertical' });
  assert.equal(inlineTextPatch(point, ''), null);

  const patch = inlineTextPatch(point, '竹林清風\n山川入夢');
  assert.equal(patch?.text, '竹林清風\n山川入夢');
  assert.ok(typeof patch?.height === 'number' && patch.height > point.height);

  const area = addText(service, pageId, {
    writingMode: 'horizontal',
    frame: { x: 40, y: 50, width: 200, height: 120 },
  });
  const areaPatch = inlineTextPatch(area, '自动换行文本框');
  assert.deepEqual(areaPatch, { text: '自动换行文本框' });
});

test('legacy frames keep their authored height on inline commit', () => {
  const { service, pageId } = fixture();
  const legacy = addText(service, pageId);
  assert.equal(legacy.textStyle, undefined);
  const patch = inlineTextPatch(legacy, '旧工程文字');
  assert.deepEqual(patch, { text: '旧工程文字' });
});

test('closing an untouched CRLF layer does not change its original line endings', () => {
  const { service, pageId } = fixture();
  const legacy = { ...addText(service, pageId), text: '旧工程\r\n第二行' };
  assert.equal(inlineTextPatch(legacy, '旧工程\n第二行'), null);
  assert.deepEqual(inlineTextPatch(legacy, '旧工程\r\n新内容'), { text: '旧工程\n新内容' });
});

test('textarea styling follows resolved direction, font and padding', () => {
  const { service, pageId } = fixture();
  const point = addText(service, pageId, { writingMode: 'vertical' });
  const style = inlineTextareaStyle(point, '竖排', null);
  assert.equal(style.writingMode, 'vertical-rl');
  assert.equal(style.background, 'transparent');
  assert.equal(style.position, 'absolute');
  assert.equal(style.width, point.width);
  assert.ok(Number(style.height) >= point.fontSize);
  assert.match(String(style.fontFamily), /Segoe|YaHei|system-ui/);
});

test('the inline textarea exposes the stable test id, length cap and orientation', () => {
  const { service, pageId } = fixture();
  const point = addText(service, pageId, { writingMode: 'vertical' });
  const html = renderToStaticMarkup(
    React.createElement(InlinePageText, {
      layer: point,
      value: '竹林',
      onChange: noop,
      onCommit: noop,
    }),
  );
  assert.match(html, /data-testid="canvas-inline-text-editor"/);
  assert.match(html, /maxLength="100000"/);
  assert.match(html, /aria-label="画布文字编辑"/);
  assert.match(html, /writing-mode:vertical-rl/);
  assert.match(html, /background:transparent/);
});

test('command ack carries the new text layer id only for layer.add + textBox', async () => {
  const { service, pageId } = fixture();
  const session = {
    active: () => service,
    projectRoot: '',
    clearMediaCache: () => undefined,
  };
  const publish = async () =>
    ({
      project: service.snapshot(),
      root: '',
      dirty: false,
      canUndo: service.canUndo,
      canRedo: service.canRedo,
      missing: [],
      approvedRoots: [],
    }) as State;
  const router = new StudioRouter({
    session: session as unknown as ProjectSession,
    recent: { takeWarning: () => '' } as never,
    assets: {} as never,
    agent: { reset: () => undefined } as never,
    leave: { mayLeave: async () => true },
    dialogs: {
      pickNewProjectDirectory: async () => null,
      pickProjectFile: async () => null,
      pickImportFiles: async () => null,
      pickImportDirectory: async () => null,
      pickApprovedDirectory: async () => null,
    },
    publish,
  });

  const created = await router.handle('command', {
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    textBox: { writingMode: 'horizontal' },
    center: { x: 100, y: 100 },
  });
  const page = created.project!.pages.find((item) => item.id === pageId)!;
  assert.equal(page.layers.length, 1);
  assert.equal(created.commandResultId, page.layers[0].id);
  assert.equal(page.layers[0].textStyle?.frameMode, 'point');

  const legacy = await router.handle('command', { type: 'layer.add', pageId, kind: 'text', at: 0 });
  assert.equal(legacy.commandResultId, undefined);
  assert.equal(legacy.project!.pages[0].layers.length, 2);
});
