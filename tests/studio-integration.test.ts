import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import {
  STORAGE_KEY,
  defaults,
  factoryLayouts,
  isWorkspaceMode,
  patchLayout,
  readLayouts,
  writeLayouts,
} from '../src/ui/workspaceLayout.ts';
import { initialInteraction, interactionReducer } from '../src/ui/interaction.ts';
import { assetURL } from '../src/ui/api.ts';
import { AssetsPanel } from '../src/ui/AssetsPanel.tsx';
import { CommandRibbon } from '../src/ui/CommandRibbon.tsx';
import { StudioFrame } from '../src/ui/StudioFrame.tsx';
import { CleanupAssetsDialog } from '../src/ui/CleanupAssetsDialog.tsx';
import type { WorkspaceController } from '../src/ui/useWorkspaceLayout.ts';

const noop = () => {};

function sampleProject() {
  const service = new CommandService(createProject('素材集成', 1280, 720));
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'image1',
      name: '人物.png',
      kind: 'image',
      path: 'assets/image1.png',
      mime: 'image/png',
      width: 640,
      height: 360,
    },
  });
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'audio1',
      name: '脚步.mp3',
      kind: 'audio',
      path: 'assets/audio1.mp3',
      mime: 'audio/mpeg',
      duration: 2,
    },
  });
  return service.snapshot();
}

function controller(layout = defaults('studio')): WorkspaceController {
  return {
    layout,
    patch: noop,
    reset: noop,
    presets: [],
    activePresetId: '',
    modified: false,
    applyPreset: () => null,
    savePreset: noop,
    saveAs: () => null,
    placePanel: noop,
    selectPanel: noop,
    initialMode: 'studio',
    rememberMode: noop,
  };
}

function assetsPanel(context: 'page' | 'studio') {
  const project = sampleProject();
  return renderToStaticMarkup(
    React.createElement(AssetsPanel, {
      project,
      missing: [],
      playingId: null,
      onToggle: noop,
      onImport: noop,
      onImportFolder: noop,
      onAddImage: noop,
      onAddAudio: noop,
      onCommand: noop,
      onJumpPage: noop,
      context,
      onSendToStudio: noop,
      onOpenExternal: noop,
    }),
  );
}

test('studio is a first-class workspace mode with its own three-column defaults', () => {
  assert.equal(isWorkspaceMode('studio'), true);
  assert.equal(isWorkspaceMode('preview'), false);
  const studio = defaults('studio');
  assert.equal(studio.leftWidth, 210);
  assert.equal(studio.rightWidth, 265);
  assert.equal(studio.leftCollapsed, false);
  assert.equal(studio.rightCollapsed, false);
  assert.deepEqual(studio.leftPanels, []);
  assert.deepEqual(studio.rightPanels, []);
  assert.equal(studio.bottomPanels, undefined);
  // Page and flow keep their accepted defaults unchanged.
  assert.deepEqual(defaults('page').leftPanels, ['layers', 'assets']);
  assert.deepEqual(defaults('flow').rightPanels, ['page', 'agent']);
});

test('studio layout persists independently and old stores gain it without migration', () => {
  const legacy = {
    version: 2,
    page: { leftWidth: 300 },
    flow: { rightWidth: 340 },
    presets: [],
    activePreset: { page: 'edit', flow: 'flow' },
    lastMode: 'page',
  };
  const restored = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? JSON.stringify(legacy) : null),
  });
  assert.equal(restored.page.leftWidth, 300);
  assert.equal(restored.flow.rightWidth, 340);
  assert.deepEqual(restored.studio, defaults('studio'));

  let store = patchLayout(factoryLayouts(), 'studio', {
    leftWidth: 260,
    rightWidth: 300,
    rightCollapsed: true,
  });
  assert.equal(store.studio.leftWidth, 260);
  assert.equal(store.studio.rightWidth, 300);
  assert.equal(store.studio.rightCollapsed, true);
  // The other modes stay byte-for-byte on their own layouts.
  assert.deepEqual(store.page, defaults('page'));
  assert.deepEqual(store.flow, defaults('flow'));

  const writes: Array<[string, string]> = [];
  writeLayouts(
    {
      setItem: (key, value) => {
        writes.push([key, value]);
      },
    },
    store,
  );
  const reloaded = readLayouts({
    getItem: (key) => (key === STORAGE_KEY ? writes[0][1] : null),
  });
  assert.equal(reloaded.studio.leftWidth, 260);
  assert.equal(reloaded.studio.rightCollapsed, true);
  assert.deepEqual(reloaded.page, defaults('page'));
});

test('studio mode is reachable without pages and page mode still requires one', () => {
  const project = sampleProject();
  let state = interactionReducer(initialInteraction, { type: 'sync', project });
  state = interactionReducer(state, { type: 'mode', mode: 'studio' });
  assert.equal(state.mode, 'studio');
  state = interactionReducer(state, { type: 'mode', mode: 'page' });
  assert.equal(state.mode, 'studio', 'page editing stays unavailable until a page is selected');
  state = interactionReducer(state, { type: 'mode', mode: 'studio' });
  // 保存/发布等工程状态广播不能把无页面选中的用户踢回流程。
  const revision = { ...project, revision: project.revision + 1 };
  state = interactionReducer(state, { type: 'sync', project: revision });
  assert.equal(state.mode, 'studio');
  state = interactionReducer(state, { type: 'mode', mode: 'flow' });
  assert.equal(state.mode, 'flow');
});

test('asset URLs carry contentVersion so updated images bypass renderer caches', () => {
  const project = sampleProject();
  assert.equal(assetURL(project, 'image1'), 'book-asset://' + project.id + '/image1');
  const versioned = {
    ...project,
    assets: project.assets.map((asset) =>
      asset.id === 'image1' ? { ...asset, contentVersion: 3 } : asset,
    ),
  };
  assert.equal(assetURL(versioned, 'image1'), 'book-asset://' + project.id + '/image1?v=3');
  assert.equal(assetURL(versioned, 'audio1'), 'book-asset://' + project.id + '/audio1');
});

test('studio assets panel reuses the page library but disables audio audition', () => {
  const studio = assetsPanel('studio');
  assert.match(studio, /data-asset-id="image1"/);
  assert.match(studio, /aria-label="放入当前处理稿"/);
  assert.match(studio, /aria-label="素材处理中不支持试听"/);
  assert.match(
    studio,
    /aria-label="素材处理中不支持试听"[^>]*disabled|disabled[^>]*aria-label="素材处理中不支持试听"/,
  );

  const page = assetsPanel('page');
  assert.match(page, /aria-label="添加到页面"/);
  assert.match(page, /aria-label="试听"/);
  assert.doesNotMatch(page, /素材处理中不支持试听/);
});

test('the ribbon exposes the three-workspace order and studio-only actions', () => {
  const project = sampleProject();
  const html = renderToStaticMarkup(
    React.createElement(CommandRibbon, {
      mode: 'studio',
      page: null,
      layer: null,
      project,
      canUndo: true,
      canRedo: false,
      onCommand: noop,
      onNew: noop,
      onOpen: noop,
      onSave: noop,
      onUndo: noop,
      onRedo: noop,
      onAddPage: noop,
      onAddText: noop,
      onAddImage: noop,
      onImport: noop,
      onImportFolder: noop,
      onPreview: noop,
      onShowFlow: noop,
      onShowStudio: noop,
      onShowPage: noop,
      onNewDoc: noop,
      onExternalEdit: noop,
      onPublish: noop,
      studioDirty: true,
      onFit: noop,
      onArrange: noop,
    }),
  );
  const order = ['流程编排', '素材处理', '页面编辑'].map((label) =>
    html.indexOf('<span>' + label + '</span>'),
  );
  assert.ok(
    order.every((index) => index >= 0),
    'all three workspace buttons render',
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
    'buttons follow creation order',
  );
  for (const label of ['新建处理稿', '外部编辑', '发布到素材库'])
    assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /添加文字/, 'page tools do not leak into studio');
  assert.match(html, /class="pill"[^>]*>未保存/);
});

test('studio frame persists widths, hides collapsed sides and exposes drag separators', () => {
  const open = renderToStaticMarkup(
    React.createElement(StudioFrame, {
      workspace: controller(),
      children: React.createElement('span', null, 'canvas'),
    }),
  );
  assert.match(open, /class="studio-frame"/);
  assert.match(open, /--studio-left:210px/);
  assert.match(open, /--studio-right:265px/);
  assert.match(open, /aria-label="调整素材处理左侧栏宽度"/);
  assert.match(open, /aria-label="调整素材处理右侧栏宽度"/);

  const collapsed = renderToStaticMarkup(
    React.createElement(StudioFrame, {
      workspace: controller({ ...defaults('studio'), leftCollapsed: true, rightCollapsed: true }),
      children: React.createElement('span', null, 'canvas'),
    }),
  );
  assert.match(collapsed, /data-left-collapsed="true"/);
  assert.match(collapsed, /data-right-collapsed="true"/);
  assert.match(collapsed, /--studio-left:0px/);
  assert.doesNotMatch(collapsed, /调整素材处理左侧栏宽度/);
});

test('cleanup dialog reports assets that only the studio drafts still reference', () => {
  const html = renderToStaticMarkup(
    React.createElement(CleanupAssetsDialog, {
      preview: {
        confirmation: 'studio',
        unusedAssets: [],
        orphanFiles: [],
        protectedCount: 0,
        studioProtectedCount: 2,
        totalBytes: 0,
        dirty: false,
      },
      busy: false,
      onCancel: noop,
      onConfirm: noop,
    }),
  );
  assert.match(html, /另有 2 个素材被「素材处理」处理稿引用/);
});
