import { defaults } from '../src/ui/workspaceLayout.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import { CommandRibbon } from '../src/ui/CommandRibbon.tsx';
import { ImportProgress } from '../src/ui/ImportProgress.tsx';
import { PageWorkspace } from '../src/ui/PageWorkspace.tsx';
import { PageToolsPanel, toolsLayoutFor } from '../src/ui/PageToolsPanel.tsx';
import { FlowInspector } from '../src/ui/FlowInspector.tsx';
import { WorkspaceControls } from '../src/ui/WorkspaceControls.tsx';
import { WorkspacePanelGroup } from '../src/ui/WorkspacePanelGroup.tsx';
import { PageRegionTree } from '../src/ui/PageRegionTree.tsx';
import { PageFrame } from '../src/ui/PageHFrame.tsx';
import { addLeafModule, makePanel, setLeafPanel, splitPanel } from '../src/ui/panel-lab.ts';

function sample() {
  const service = new CommandService(createProject('界面测试', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  return { project: service.snapshot(), pageId, layerId };
}

const noop = () => {};

function ribbon(
  group: Parameters<typeof CommandRibbon>[0]['group'],
  project = sample().project,
  page: Parameters<typeof CommandRibbon>[0]['page'] = null,
  mode: 'flow' | 'page' = 'flow',
  defaultCollapsed = false,
  overrides: Partial<Parameters<typeof CommandRibbon>[0]> = {},
) {
  return renderToStaticMarkup(
    React.createElement(CommandRibbon, {
      group,
      onGroup: noop,
      mode,
      page,
      layer: null,
      project,
      canUndo: false,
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
      onShowPage: noop,
      onFit: noop,
      onArrange: noop,
      defaultCollapsed,
      ...overrides,
    }),
  );
}

test('the workspace toolbar renders the single-row studio layout with file/panels menus and fixed preview', () => {
  const html = ribbon('开始');
  assert.doesNotMatch(html, /class="topbar"/);
  assert.doesNotMatch(html, /id="command-ribbon"/);
  assert.match(html, /<div class="workspace-toolbar">/);

  assert.match(html, /class="toolbar-menus" role="menubar" aria-label="主菜单"/);
  assert.match(html, /aria-haspopup="menu"[^>]*><span>文件<\/span>/);
  assert.match(html, /aria-haspopup="dialog"[^>]*><span>面板<\/span>/);
  assert.match(html, /class="command-tools" role="toolbar" aria-label="常用工具"/);
  assert.match(html, /<div class="workspace-context">/);
  assert.match(html, /<div class="workspace-actions">/);
  assert.match(html, /workspace-switch" role="group" aria-label="工作区切换"/);
  assert.match(html, /<div class="preview-control" role="group" aria-label="预览">/);
  assert.match(
    html,
    /class="preview-primary" aria-label="从头预览"[^>]*>[\s\S]*?<span>预览<\/span><\/button>/,
  );
  assert.match(html, /class="preview-toggle" aria-label="预览选项"/);
  assert.match(html, /aria-label="预览选项" aria-haspopup="menu" aria-expanded="false"/);
  assert.equal((html.match(/class="preview-primary"/g) ?? []).length, 1);
});

test('the single-row toolbar eliminates the redundant ribbon drawer and keeps contextual tools directly reachable', () => {
  const flowHtml = ribbon('开始', sample().project, null, 'flow');
  assert.doesNotMatch(flowHtml, /ribbon-toggle|id="command-ribbon"|class="command-tabs"/);
  for (const name of ['新增页面', '整理排序', '适应画布', '导入素材', '导入文件夹'])
    assert.ok(flowHtml.includes(`<span>${name}</span>`), name);
  assert.match(flowHtml, /aria-label="撤销"/);
  assert.match(flowHtml, /aria-label="重做"/);

  const s = sample();
  const pageHtml = ribbon('开始', s.project, s.project.pages[0], 'page');
  for (const name of ['添加文字', '添加图片', '导入素材', '导入文件夹', '返回流程'])
    assert.ok(pageHtml.includes(`<span>${name}</span>`), name);
});

test('the workspace control opens a named dialog and panel groups expose add and collapse menus', () => {
  const layout = defaults('page');
  const controller = {
    layout,
    patch: noop,
    reset: noop,
    presets: [{ id: 'edit', name: '编辑', mode: 'page' as const, layout, builtin: true }],
    activePresetId: 'edit',
    modified: false,
    applyPreset: () => null,
    savePreset: noop,
    saveAs: () => null,
    placePanel: noop,
    selectPanel: noop,
    initialMode: 'page' as const,
    rememberMode: noop,
  };
  const controls = renderToStaticMarkup(
    React.createElement(WorkspaceControls, { workspace: controller, onMode: noop, canEdit: true }),
  );
  assert.match(controls, /aria-label="工作区"/);
  assert.match(controls, /aria-haspopup="dialog"/);
  assert.equal(controls.includes('工作区预设'), false, 'preset combobox replaced by a dialog');
  assert.equal(controls.includes('<select'), false);

  const open = renderToStaticMarkup(
    React.createElement(WorkspacePanelGroup, {
      mode: 'page',
      side: 'left',
      panels: ['layers', 'assets'],
      active: 'layers',
      onSelect: noop,
      renderPanel: () => null,
      layout,
      onPlace: noop,
      onCollapse: noop,
    }),
  );
  assert.match(open, /data-side="left"/);
  assert.match(open, /aria-label="向左侧栏添加面板"/);
  assert.match(open, /aria-label="左侧面板操作"/);
  assert.match(open, /role="tablist" aria-label="左侧面板"/);

  const rail = renderToStaticMarkup(
    React.createElement(WorkspacePanelGroup, {
      mode: 'page',
      side: 'left',
      panels: ['layers'],
      active: 'layers',
      onSelect: noop,
      renderPanel: () => null,
      layout: { ...layout, leftCollapsed: true },
      onPlace: noop,
      onCollapse: noop,
    }),
  );
  assert.match(rail, /workspace-panel-rail/);
  assert.match(rail, /aria-label="展开左侧栏"/);
  assert.match(rail, /aria-label="向左侧栏添加面板"/);
  assert.doesNotMatch(rail, /aria-label="左侧面板操作"/);
});

test('page region leaves render a migrated module and expose blank leaves as drop targets', () => {
  const tree = setLeafPanel(
    splitPanel(
      makePanel('content-left', '左区', 1),
      'content-left',
      'down',
      makePanel('blank-1', '空白面板', 0),
      'split-left',
    ),
    'blank-1',
    'effects',
    '效果控件',
  );
  const layout = { ...defaults('page'), regionTrees: { left: tree } };
  const html = renderToStaticMarkup(
    React.createElement(PageRegionTree, {
      region: 'left',
      layout,
      patch: noop,
      renderModule: (id: string) =>
        React.createElement('div', { className: 'module-body' }, '模块 ' + id),
      children: React.createElement('div', { className: 'group-body' }, '分组'),
    }),
  );
  assert.match(html, /data-page-module="effects"/);
  assert.match(html, /class="page-region-module"/);
  assert.match(html, /模块 effects/);
  assert.match(html, /role="tablist" aria-label="左区分格"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>效果控件</);
  assert.match(html, /data-page-modules="effects"/);
  assert.doesNotMatch(html, /page-leaf-title/);
  assert.match(html, /class="group-body"/);

  // The same leaf renders every hosted module as its own tab.
  const groupTree = addLeafModule(
    addLeafModule(
      splitPanel(
        makePanel('content-left', '左区', 1),
        'content-left',
        'down',
        makePanel('blank-1', '空白面板', 0),
        'split-left',
      ),
      'blank-1',
      'effects',
      '效果',
    ),
    'blank-1',
    'page',
  );
  const group = renderToStaticMarkup(
    React.createElement(PageRegionTree, {
      region: 'left',
      layout: { ...defaults('page'), regionTrees: { left: groupTree } },
      patch: noop,
      renderModule: (id: string) =>
        React.createElement('div', { className: 'module-body' }, '模块 ' + id),
      onModuleDrop: noop,
      children: React.createElement('div', { className: 'group-body' }, '分组'),
    }),
  );
  assert.match(group, /data-page-modules="effects page"/);
  assert.match(group, /data-module-tab="effects"/);
  assert.match(group, /data-module-tab="page"/);
  assert.match(group, /role="tab"[^>]*aria-selected="true"[^>]*>页面与转场</);
  assert.match(group, /aria-controls="[^"]*panel-page"/);
  assert.match(group, /模块 page/);
  assert.doesNotMatch(group, /模块 effects/);

  const blankTree = splitPanel(
    makePanel('content-left', '左区', 1),
    'content-left',
    'down',
    makePanel('blank-2', '空白面板', 0),
    'split-left-2',
  );
  const blank = renderToStaticMarkup(
    React.createElement(PageRegionTree, {
      region: 'left',
      layout: { ...defaults('page'), regionTrees: { left: blankTree } },
      patch: noop,
      renderModule: () => null,
      children: React.createElement('div', { className: 'group-body' }, '分组'),
    }),
  );
  assert.match(blank, /data-module-drop="leaf"/);
  assert.match(blank, /data-drop-region="left"/);
  assert.match(blank, /data-drop-leaf="blank-2"/);
  assert.match(blank, /空白面板 · 从 ＋ 迁入或拖入模块标签/);
});

test('panel groups mark themselves as module drop targets when dragging is enabled', () => {
  const layout = defaults('page');
  const html = renderToStaticMarkup(
    React.createElement(WorkspacePanelGroup, {
      mode: 'page',
      side: 'left',
      panels: ['layers', 'assets'],
      active: 'layers',
      onSelect: noop,
      renderPanel: () => null,
      layout,
      onPlace: noop,
      onCollapse: noop,
      onModuleDrop: noop,
    }),
  );
  assert.match(html, /data-module-drop="group"/);
  assert.match(html, /data-module-side="left"/);
  assert.match(html, /data-module-tab="layers"/);
  assert.match(html, /class="module-tab"/);

  const quiet = renderToStaticMarkup(
    React.createElement(WorkspacePanelGroup, {
      mode: 'page',
      side: 'left',
      panels: ['layers'],
      active: 'layers',
      onSelect: noop,
      renderPanel: () => null,
      layout,
      onPlace: noop,
      onCollapse: noop,
    }),
  );
  assert.doesNotMatch(quiet, /data-module-drop/);
});

test('the single-row toolbar keeps file menu triggers, mode actions and flow canvas controls', () => {
  const flow = ribbon('开始', sample().project, null, 'flow');
  assert.match(flow, /aria-label="主菜单"/);
  assert.match(flow, /aria-label="常用工具"/);
  assert.match(flow, /<span>文件<\/span>/);
  assert.match(flow, /<span>面板<\/span>/);
  for (const name of ['新增页面', '整理排序', '适应画布', '导入素材', '导入文件夹'])
    assert.ok(flow.includes(`<span>${name}</span>`), name);
  assert.equal(flow.includes('预览当前页'), false, 'toolbar has no duplicate preview group');
  assert.match(flow, /流程工作区/);
});

test('the single-row toolbar exposes page actions in page mode without redundant tabs', () => {
  const s = sample();
  const pageHtml = ribbon('开始', s.project, s.project.pages[0], 'page');
  for (const name of ['添加文字', '添加图片', '导入素材', '导入文件夹', '返回流程'])
    assert.ok(pageHtml.includes(`<span>${name}</span>`), name);
  assert.equal((pageHtml.match(/id="command-ribbon"/g) ?? []).length, 0);
});

test('the primary preview button disables without a start page while the toggle stays available', () => {
  const { project } = sample();
  const html = ribbon('开始', { ...project, startPageId: null });
  assert.match(html, /class="preview-primary" aria-label="从头预览" disabled=""/);
  assert.match(html, /class="preview-toggle" aria-label="预览选项"/);
  assert.doesNotMatch(html, /class="preview-toggle" aria-label="预览选项"[^>]*disabled/);
});

test('page workspace and inspector keep their stable classes and controls', () => {
  const { project, pageId, layerId } = sample();
  const page = project.pages.find((item) => item.id === pageId)!;
  const layer = page.layers.find((item) => item.id === layerId)!;
  const html = renderToStaticMarkup(
    React.createElement(PageWorkspace, {
      playingId: null,
      onToggle: noop,
      onJumpPage: noop,
      project,
      page,
      layer,
      selectedLayerId: layerId,
      selectedTrackId: page.objectTracks[0].id,
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      workspace: {
        layout: { ...defaults('page'), rightTab: 'page' },
        patch: noop,
        placePanel: noop,
        selectPanel: noop,
      },
      missing: [],
      onSelectLayer: noop,
      onAddLayer: noop,
      onImport: noop,
      onImportFolder: noop,
      onPlay: noop,
      onStop: noop,
      onCommand: noop,
    }),
  );
  assert.match(html, /class="workspace-regions editor-layout"/);
  assert.match(html, /class="library"/);
  assert.match(html, /class="layer-row active"/);
  assert.match(html, /class="editor-canvas"/);
  assert.match(html, /class="inspector"/);
  assert.match(html, /<span>文字内容<\/span>/);
  assert.match(html, /role="tab"[^>]*>效果控件/);
  assert.match(html, /role="tab"[^>]*>时间线/);
  assert.match(html, /role="tab"[^>]*>音轨混合器/);
  assert.match(html, /role="tablist" aria-label="中下区面板"/);
  assert.match(html, /data-page-modules="tools"/);
  assert.match(html, /role="tab"[^>]*>工具/);
  assert.match(html, /删除图层/);
  assert.match(html, /页面与转场/);
  assert.match(html, /<span>页面名称<\/span>/);

  const effectsHtml = renderToStaticMarkup(
    React.createElement(PageWorkspace, {
      playingId: null,
      onToggle: noop,
      onJumpPage: noop,
      project,
      page,
      layer,
      selectedLayerId: layerId,
      selectedTrackId: page.objectTracks[0].id,
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      workspace: {
        layout: { ...defaults('page'), rightTab: 'page', bottomTab: 'effects' },
        patch: noop,
        placePanel: noop,
        selectPanel: noop,
      },
      missing: [],
      onSelectLayer: noop,
      onAddLayer: noop,
      onImport: noop,
      onImportFolder: noop,
      onPlay: noop,
      onStop: noop,
      onCommand: noop,
    }),
  );
  assert.match(effectsHtml, /data-testid="effects-panel"/);
  assert.match(effectsHtml, /添加效果/);
  assert.match(effectsHtml, /data-testid="stopwatch-position"/);
});

test('flow inspector still exposes page, exit and agent sections', () => {
  const { project } = sample();
  const page = project.pages[0];
  const html = renderToStaticMarkup(
    React.createElement(FlowInspector, {
      project,
      page,
      selectedPages: [page],
      hasEdge: false,
      selectedEdgeId: '',
      approvedRoots: [],
      onCommand: noop,
      onEditPage: noop,
      onDeletePage: noop,
      onSelectAll: noop,
      onClearSelection: noop,
      onApprove: noop,
    }),
  );
  assert.match(html, /class="inspector"/);
  assert.match(html, /页面与出口/);
  assert.match(html, /编辑页面 ↗/);
  assert.match(html, /删除页面/);
  assert.match(html, /class="agent-panel"/);
  assert.match(html, /授权素材文件夹/);
});

test('flow inspector exposes batch controls for a multi-page selection', () => {
  const service = new CommandService(createProject('批量面板', 1280, 720));
  const first = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const second = service.execute({ type: 'page.add', name: '第二页' }).id!;
  const project = service.snapshot();
  const html = renderToStaticMarkup(
    React.createElement(FlowInspector, {
      project,
      page: project.pages.find((item) => item.id === second)!,
      selectedPages: project.pages.filter((item) => item.id === first || item.id === second),
      hasEdge: false,
      selectedEdgeId: '',
      approvedRoots: [],
      onCommand: noop,
      onEditPage: noop,
      onDeletePage: noop,
      onSelectAll: noop,
      onClearSelection: noop,
      onApprove: noop,
    }),
  );
  assert.match(html, /批量属性 · 2 页/);
  assert.match(html, /Shift \/ Ctrl 点击卡片多选/);
  assert.match(html, /批量背景颜色/);
  assert.match(html, /应用背景色到 2 页/);
  assert.match(html, /批量转场效果/);
  assert.match(html, /应用转场到 2 页/);
  assert.match(html, /清空选择/);
});
test('both import entries share one disabled state while an import is running', () => {
  const busy = ribbon('开始', sample().project, null, 'flow', false, { importBusy: true });
  const disabled = 'title="导入进行中，请等待本次导入完成"';
  assert.match(
    busy,
    new RegExp(
      '<button type="button" class="toolbar-btn" disabled="" ' +
        disabled +
        '>[\\s\\S]*?<span>导入素材</span></button>',
    ),
  );
  assert.match(
    busy,
    new RegExp(
      '<button type="button" class="toolbar-btn" disabled="" ' +
        disabled +
        '>[\\s\\S]*?<span>导入文件夹</span></button>',
    ),
  );
  const idle = ribbon('开始');
  assert.doesNotMatch(idle, /title="导入进行中，请等待本次导入完成"[\s\S]*?<span>导入素材<\/span>/);
});

test('import progress stays visible for picking, scanning and per-file progress', () => {
  const idle = renderToStaticMarkup(
    React.createElement(ImportProgress, {
      view: {
        busy: false,
        source: null,
        phase: 'picking',
        completed: 0,
        total: 0,
        scanned: 0,
        skipped: 0,
        current: '',
      },
    }),
  );
  assert.equal(idle, '');

  const scanning = renderToStaticMarkup(
    React.createElement(ImportProgress, {
      view: {
        busy: true,
        source: 'folder',
        phase: 'scanning',
        completed: 0,
        total: 0,
        scanned: 3,
        skipped: 2,
        current: '',
      },
    }),
  );
  assert.match(scanning, /class="import-progress"/);
  assert.match(scanning, /role="status"/);
  assert.match(scanning, /role="progressbar"/);
  assert.match(scanning, /正在扫描文件夹… 已发现 3 个素材，跳过 2 项/);
  assert.match(scanning, /class="import-progress-track indeterminate"/);

  const importing = renderToStaticMarkup(
    React.createElement(ImportProgress, {
      view: {
        busy: true,
        source: 'folder',
        phase: 'importing',
        completed: 2,
        total: 4,
        scanned: 4,
        skipped: 0,
        current: 'nested/cover.png',
      },
    }),
  );
  assert.match(importing, /aria-valuenow="50"/);
  assert.match(importing, /正在导入 2\/4 个素材/);
  assert.match(importing, /nested\/cover.png/);
});

test('the center-bottom leaf hosts its module tabs with a pinned timeline', () => {
  const layout = { ...defaults('page'), bottomTab: 'effects' };
  const html = renderToStaticMarkup(
    React.createElement(PageRegionTree, {
      region: 'bottom',
      layout,
      patch: noop,
      renderModule: (id: string) =>
        React.createElement('div', { className: 'module-body' }, '模块 ' + id),
      detachedTimeline: true,
      onModuleDrop: noop,
      children: React.createElement('div', { className: 'group-body' }, '时间线'),
    }),
  );
  assert.match(html, /role="tablist" aria-label="中下区面板"/);
  assert.match(html, /data-module-tab="effects"/);
  assert.doesNotMatch(html, /data-module-tab="timeline"/);
  assert.match(html, /data-module-drop="group"/);
  assert.match(html, /data-module-side="bottom"/);
  assert.match(html, /data-page-module="effects"/);
  assert.match(html, /模块 effects/);
  assert.doesNotMatch(html, /group-body/);
});

test('detaching the timeline keeps the center-bottom host while effects remains', () => {
  const regions = {
    left: React.createElement('div', { className: 'left-body' }),
    top: React.createElement('div', { className: 'top-body' }),
    bottom: React.createElement('div', { className: 'bottom-body' }),
    right: React.createElement('div', { className: 'right-body' }),
  };
  const withEffects = renderToStaticMarkup(
    React.createElement(PageFrame, {
      layout: { ...defaults('page'), bottomTab: 'effects' },
      patch: noop,
      detachedTimeline: true,
      regions,
      renderModule: (id: string) =>
        React.createElement('div', { className: 'module-body' }, '模块 ' + id),
    }),
  );
  assert.match(withEffects, /data-testid="page-h-region-bottom"/);
  assert.match(withEffects, /data-page-module="effects"/);
  assert.match(withEffects, /模块 effects/);

  const timelineOnly = renderToStaticMarkup(
    React.createElement(PageFrame, {
      layout: {
        ...defaults('page'),
        regionTrees: undefined,
        bottomPanels: ['timeline'],
        bottomTab: 'timeline',
      },
      patch: noop,
      detachedTimeline: true,
      regions,
      renderModule: () => null,
    }),
  );
  assert.doesNotMatch(timelineOnly, /data-testid="page-h-region-bottom"/);
});

test('the tools panel and mixer shell render instead of the page inspector fallback', () => {
  const { project, pageId, layerId } = sample();
  const page = project.pages.find((item) => item.id === pageId)!;
  const html = renderToStaticMarkup(
    React.createElement(PageWorkspace, {
      playingId: null,
      onToggle: noop,
      onJumpPage: noop,
      project,
      page,
      layer: page.layers.find((item) => item.id === layerId)!,
      selectedLayerId: layerId,
      selectedTrackId: page.objectTracks[0].id,
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      workspace: {
        layout: {
          ...defaults('page'),
          leftPanels: ['layers'],
          rightPanels: [],
          bottomTab: 'mixer',
        },
        patch: noop,
        placePanel: noop,
        selectPanel: noop,
      },
      missing: [],
      onSelectLayer: noop,
      onAddLayer: noop,
      onImport: noop,
      onImportFolder: noop,
      onPlay: noop,
      onStop: noop,
      onCommand: noop,
    }),
  );
  assert.match(html, /data-testid="page-tools-panel"/);
  assert.match(html, /data-testid="page-tool-select"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="page-mixer-panel"/);
  assert.doesNotMatch(html, /class="inspector"/);
  assert.equal(html.includes('页面名称'), false);
});

test('the tools panel exposes nine tools, including the motion path groups', () => {
  const html = renderToStaticMarkup(
    React.createElement(PageToolsPanel, {
      activeTool: 'select',
      onToolChange: noop,
    }),
  );
  assert.match(html, /data-testid="page-tools-panel"/);
  assert.match(html, /data-active-tool="select"/);
  assert.match(html, /role="toolbar" aria-label="页面工具"/);
  const mainTools = [
    'select',
    'track-select',
    'razor',
    'slip',
    'crop',
    'hand',
    'text',
    'pen',
    'path-shape',
  ];
  for (const tool of mainTools) {
    assert.match(html, new RegExp('data-testid="page-tool-' + tool + '"'), tool + ' main slot');
  }
  assert.match(html, /data-testid="page-tool-select"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="page-tool-hand"[^>]*aria-pressed="false"/);
  assert.match(
    html,
    /data-testid="page-tool-pen"[^>]*data-has-menu="true"[^>]*aria-keyshortcuts="P"/,
  );
  assert.match(
    html,
    /data-testid="page-tool-path-shape"[^>]*data-has-menu="true"[^>]*aria-keyshortcuts="U"/,
  );
  assert.doesNotMatch(html, /data-testid="page-tool-(?:pen|path-shape)"[^>]*disabled=""/);
  assert.match(html, /data-testid="page-tool-hand"[^>]*title="[^"]*H[^"]*Z/);
});

test('the tool panel marks the active submenu variant while keeping the group pressed', () => {
  const zoom = renderToStaticMarkup(
    React.createElement(PageToolsPanel, { activeTool: 'zoom', onToolChange: noop }),
  );
  assert.match(zoom, /data-testid="page-tools-panel"/);
  assert.match(zoom, /data-testid="page-tool-hand"[^>]*aria-pressed="true"/);
  assert.match(zoom, /data-testid="page-tool-crop"[^>]*aria-pressed="false"/);

  const pivot = renderToStaticMarkup(
    React.createElement(PageToolsPanel, { activeTool: 'pivot', onToolChange: noop }),
  );
  assert.match(pivot, /data-testid="page-tool-crop"[^>]*aria-pressed="true"/);
});

test('the tools panel layout follows its measured content box at the minimum width', () => {
  assert.equal(toolsLayoutFor(undefined, undefined), 'column');
  assert.equal(toolsLayoutFor(38, 300), 'column');
  assert.equal(toolsLayoutFor(44, 300), 'column');
  assert.equal(toolsLayoutFor(71, 300), 'column');
  assert.equal(toolsLayoutFor(72, 300), 'grid');
  assert.equal(toolsLayoutFor(130, 300), 'grid');
  assert.equal(toolsLayoutFor(131, 300), 'flow');
  assert.equal(toolsLayoutFor(320, 180), 'flow');
  assert.equal(toolsLayoutFor(300, 71), 'row');
  assert.equal(toolsLayoutFor(300, 72), 'flow');
  assert.equal(toolsLayoutFor(60, 50), 'row');
  assert.equal(toolsLayoutFor(50, 60), 'column');
});
