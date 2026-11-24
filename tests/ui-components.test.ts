import { defaults } from '../src/ui/workspaceLayout.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import { CommandRibbon } from '../src/ui/CommandRibbon.tsx';
import { ImportProgress } from '../src/ui/ImportProgress.tsx';
import { PageWorkspace } from '../src/ui/PageWorkspace.tsx';
import { FlowInspector } from '../src/ui/FlowInspector.tsx';
import { WorkspaceControls } from '../src/ui/WorkspaceControls.tsx';
import { WorkspacePanelGroup } from '../src/ui/WorkspacePanelGroup.tsx';
import { PageRegionTree } from '../src/ui/PageRegionTree.tsx';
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
  page = null,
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

test('the workspace toolbar keeps the tablist pure and preview beside the workspace menu', () => {
  const html = ribbon('开始');
  assert.doesNotMatch(html, /class="topbar"/);
  assert.match(html, /<div class="workspace-toolbar">/);

  const nav =
    html.match(
      /<nav class="command-tabs" role="tablist" aria-label="命令分组">([\s\S]*?)<\/nav>/,
    )?.[1] ?? '';
  assert.equal(
    (nav.match(/<button/g) ?? []).length,
    7,
    'only the seven tab buttons live in the tablist',
  );
  assert.doesNotMatch(nav, /workspace-context|workspace-switch|preview-control/);

  assert.match(html, /<\/nav><div class="workspace-context">/);
  assert.match(html, /<div class="workspace-actions">/);
  assert.match(html, /workspace-switch" role="group" aria-label="工作区切换"/);
  assert.match(html, /<div class="preview-control" role="group" aria-label="预览">/);
  assert.match(html, /class="preview-primary" aria-label="从头预览">▶ 预览<\/button>/);
  assert.match(html, /class="preview-toggle" aria-label="预览选项"/);
  assert.match(html, /aria-label="预览选项" aria-haspopup="menu" aria-expanded="false"/);
  assert.equal((html.match(/class="preview-primary"/g) ?? []).length, 1);
});

test('the active command tab owns ribbon collapse without a separate toolbar button', () => {
  const html = ribbon('开始');
  assert.doesNotMatch(html, /ribbon-toggle|>收起工具区<|>展开工具区</);
  assert.match(html, /id="command-tab-开始"[^>]*aria-expanded="true"/);
  assert.match(html, /id="command-ribbon"[^>]*class="command-ribbon"/);
  assert.doesNotMatch(html, /id="command-ribbon"[^>]*hidden/);
  assert.match(html, /aria-label="预览"/);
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
    'animation',
    '效果',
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
  assert.match(html, /data-page-module="animation"/);
  assert.match(html, /class="page-region-module"/);
  assert.match(html, /模块 animation/);
  assert.match(html, /role="tablist" aria-label="左区分格"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>效果</);
  assert.match(html, /data-page-modules="animation"/);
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
      'animation',
      '效果',
    ),
    'blank-1',
    'audio',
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
  assert.match(group, /data-page-modules="animation audio"/);
  assert.match(group, /data-module-tab="animation"/);
  assert.match(group, /data-module-tab="audio"/);
  assert.match(group, /role="tab"[^>]*aria-selected="true"[^>]*>音频</);
  assert.match(group, /aria-controls="[^"]*panel-audio"/);
  assert.match(group, /模块 audio/);
  assert.doesNotMatch(group, /模块 animation/);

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

test('the ribbon keeps tab ids, group labels and the original file controls', () => {
  const start = ribbon('开始');
  assert.match(start, /id="command-tab-开始"/);
  assert.match(start, /id="command-ribbon"/);
  assert.match(start, /aria-label="开始命令"/);
  assert.match(start, /role="group" aria-label="编辑历史"/);
  for (const name of ['撤销', '重做', '＋ 新增页面', '导入素材', '导入文件夹'])
    assert.ok(start.includes(name), name);
  assert.equal(start.includes('预览当前页'), false, '开始 has no duplicate preview group');
  assert.match(start, /流程工作区/);

  const file = ribbon('文件');
  for (const name of ['新建', '打开', '保存']) assert.ok(file.includes(name), name);
});

test('view ribbon exposes one-click arrange and fit without adding a duplicate tab', () => {
  const html = ribbon('视图');
  assert.match(html, /<button type="button">整理排序<\/button>/);
  assert.match(html, /<button type="button">适应画布<\/button>/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 7);
});

test('preview groups are gone from 开始/转场/动画 while their edit controls remain', () => {
  const expected = {
    文件: ['工程'],
    开始: ['编辑历史', '页面', '素材'],
    插入: ['内容', '素材', '页面'],
    转场: ['页面转场', '计时', '换页方式'],
    动画: ['对象动画', '计时', '触发与排序'],
    视图: ['工作区', '画布'],
  } as const;
  for (const [group, labels] of Object.entries(expected)) {
    const html = ribbon(group as keyof typeof expected);
    for (const label of labels) {
      assert.match(
        html,
        new RegExp('class="ribbon-group" role="group" aria-label="' + label + '"'),
      );
    }
    if (group !== '开始' && group !== '插入') {
      assert.equal(
        html.includes('<div class="ribbon-group-title">预览</div>'),
        false,
        group + ' has no preview group',
      );
    }
  }
  assert.equal(ribbon('转场').includes('预览当前页'), false);
  assert.equal(ribbon('动画').includes('预览当前页'), false);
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
      project,
      page,
      layer,
      selectedLayerId: layerId,
      selectedTrackId: page.objectTracks[0].id,
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      workspace: {
        layout: { ...defaults('page'), rightTab: 'layer' },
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
  assert.match(html, /role="tab"[^>]*>效果/);
  assert.match(html, /aria-label="效果组件"/);
  assert.match(html, /添加效果/);
  assert.match(html, /删除图层/);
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
    new RegExp('<button type="button" disabled="" ' + disabled + '>导入素材</button>'),
  );
  assert.match(
    busy,
    new RegExp('<button type="button" disabled="" ' + disabled + '>导入文件夹</button>'),
  );
  const idle = ribbon('开始');
  assert.doesNotMatch(idle, /title="导入进行中，请等待本次导入完成">导入素材/);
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
