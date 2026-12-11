import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PAGE_TRANSITION_TYPES,
  type Command,
  type Page,
  type Project,
  CommandService,
  createProject,
} from '../src/core/project.ts';
import { PageInspector, TransitionApplyDialog } from '../src/ui/PageInspector.tsx';
import { FlowInspector, batchPageDraftFromPages } from '../src/ui/FlowInspector.tsx';
import { backgroundModeOf, normalizeHexColor } from '../src/ui/PageBackgroundFields.tsx';
import {
  transitionPresetDirection,
  transitionPresetEasing,
  transitionPresetEnabled,
  transitionPresetType,
  transitionSupportsDirection,
  TransitionPresetPicker,
} from '../src/ui/TransitionPresetPicker.tsx';
import { normalizeLayout } from '../src/ui/workspaceLayout.ts';

const noop = () => {};

function fixture() {
  const service = new CommandService(createProject('M4.1 作者工具', 1280, 720));
  const first = service.execute({ type: 'page.add', name: '上幕' }).id!;
  const second = service.execute({ type: 'page.add', name: '林间门厅' }).id!;
  const third = service.execute({ type: 'page.add', name: '末页' }).id!;
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'img-bg',
      name: '背景.png',
      kind: 'image',
      path: 'assets/img-bg.png',
      mime: 'image/png',
    },
  });
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'aud-x',
      name: '音乐.wav',
      kind: 'audio',
      path: 'assets/aud-x.wav',
      mime: 'audio/wav',
    },
  });
  service.execute({ type: 'exit.add', pageId: first, label: '继续', target: second });
  service.execute({
    type: 'page.patch',
    pageId: first,
    patch: { transition: { type: 'push', duration: 1.2, direction: 'right', easing: 'linear' } },
  });
  service.execute({
    type: 'page.patch',
    pageId: second,
    patch: {
      backgroundStyle: { kind: 'image', assetId: 'img-bg', fit: 'contain' },
      transition: { type: 'fade-black', duration: 0.6, easing: 'ease-out' },
      endBehavior: { mode: 'auto-next', delay: 0.3 },
    },
  });
  return { service, project: service.snapshot(), first, second, third };
}

function pageOf(project: Project, id: string): Page {
  const page = project.pages.find((candidate) => candidate.id === id);
  assert.ok(page, 'fixture page exists');
  return page;
}

function hasSelectedOption(html: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, (char) => '\\' + char);
  return new RegExp('<option(?=[^>]*value="' + escaped + '")(?=[^>]*selected="")').test(html);
}

function inspector(project: Project, page: Page, onCommand: (command: Command) => void = noop) {
  return renderToStaticMarkup(React.createElement(PageInspector, { project, page, onCommand }));
}

test('the page inspector renders the nine accessible transition cards and the full background/end controls', () => {
  const { project, second } = fixture();
  const page = pageOf(project, second);
  const html = inspector(project, page);

  assert.match(html, /data-testid="transition-preset-picker"/);
  for (const type of PAGE_TRANSITION_TYPES)
    assert.match(html, new RegExp('data-testid="transition-preset-' + type + '"'), type);
  assert.match(html, /data-testid="transition-preset-fade-black"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="transition-preset-none"[^>]*aria-pressed="false"/);
  assert.match(html, /data-testid="transition-duration"[^/>]*min="0.05"[^/>]*max="5"/);
  assert.match(html, /data-testid="transition-duration"[^/>]*value="0.6"/);
  assert.match(html, /data-testid="transition-easing"/);
  assert.ok(hasSelectedOption(html, 'ease-out'), 'ease-out selected');
  // fade-black has no direction control; it only appears for directional templates.
  assert.doesNotMatch(html, /data-testid="transition-direction"/);
  assert.match(html, /data-testid="transition-preview"/);
  assert.match(html, /data-testid="transition-preview-stage"/);
  assert.doesNotMatch(html, /data-testid="page-transition-outgoing"/);
  assert.match(html, /data-testid="transition-apply"/);
  assert.doesNotMatch(html, /data-testid="transition-drag-payload"/);
  const dragPicker = renderToStaticMarkup(
    React.createElement(TransitionPresetPicker, {
      value: page.transition,
      onChange: noop,
      draggablePayload: true,
    }),
  );
  assert.match(dragPicker, /draggable="true" data-testid="transition-drag-payload"/);

  assert.match(html, /data-testid="page-background-mode"/);
  assert.ok(hasSelectedOption(html, 'image'), 'image mode selected');
  assert.match(html, /data-testid="page-background-asset"/);
  assert.ok(hasSelectedOption(html, 'img-bg'), 'image asset selected');
  assert.match(html, /data-testid="page-background-fit"/);
  assert.ok(hasSelectedOption(html, 'contain'), 'contain fit selected');
  assert.match(html, /data-testid="page-background-opacity"[^/>]*value="1"/);
  assert.doesNotMatch(html, /data-testid="page-background-gradient-mode"/);

  assert.match(html, /data-testid="page-end-mode"/);
  assert.ok(hasSelectedOption(html, 'auto-next'), 'auto-next selected');
  assert.match(html, /data-testid="page-end-delay"[^/>]*value="0.3"/);
});

test('a directional push page exposes direction, keeps the legacy solid colour and stays in hold mode', () => {
  const { project, first } = fixture();
  const page = pageOf(project, first);
  const html = inspector(project, page);

  assert.match(html, /data-testid="transition-preset-push"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="transition-direction"/);
  assert.ok(hasSelectedOption(html, 'right'), 'right direction selected');
  assert.match(html, /data-testid="page-background-color"[^/>]*value="#faf8f2"/);
  assert.ok(hasSelectedOption(html, 'solid'), 'solid mode selected');
  // The page has no endBehavior yet: hold is the default and no delay field appears.
  assert.ok(hasSelectedOption(html, 'hold'), 'hold default selected');
  assert.doesNotMatch(html, /data-testid="page-end-delay"/);
});

test('the gradient background exposes linear/radial mode, angle and both colour stops', () => {
  const { service, project, third } = fixture();
  service.execute({
    type: 'page.patch',
    pageId: third,
    patch: {
      backgroundStyle: {
        kind: 'gradient',
        mode: 'linear',
        angle: 45,
        from: '#112233',
        to: '#445566',
      },
    },
  });
  const page = pageOf(service.snapshot(), third);
  const html = inspector(service.snapshot(), page);

  assert.ok(hasSelectedOption(html, 'gradient'), 'gradient mode selected');
  assert.match(html, /data-testid="page-background-gradient-mode"/);
  assert.ok(hasSelectedOption(html, 'linear'), 'linear gradient selected');
  assert.match(html, /data-testid="page-background-angle"[^/>]*value="45"/);
  assert.match(html, /data-testid="page-background-from"[^/>]*value="#112233"/);
  assert.match(html, /data-testid="page-background-to"[^/>]*value="#445566"/);
  assert.doesNotMatch(html, /data-testid="page-background-asset"/);
});

test('an image mode without a valid asset shows the picker but never invents an asset id', () => {
  const { project, first } = fixture();
  const page: Page = {
    ...pageOf(project, first),
    backgroundStyle: { kind: 'image', assetId: 'missing-image', fit: 'cover' },
  };
  const html = inspector(project, page);

  assert.ok(hasSelectedOption(html, 'image'), 'image mode selected');
  assert.match(html, /data-testid="page-background-asset"/);
  assert.ok(hasSelectedOption(html, ''), 'empty asset placeholder selected');
  assert.doesNotMatch(html, /value="missing-image"/);
  assert.match(html, /选择有效图片后才会写入背景/);
});

test('the flow batch panel reuses the shared picker and picks up every authored transition field', () => {
  const { project, first, second } = fixture();
  const html = renderToStaticMarkup(
    React.createElement(FlowInspector, {
      project,
      page: pageOf(project, second),
      selectedPages: [pageOf(project, first), pageOf(project, second)],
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
  assert.match(html, /统一页面转场/);
  assert.match(html, /aria-label="批量转场效果"/);
  for (const type of PAGE_TRANSITION_TYPES) assert.ok(html.includes('value="' + type + '"'), type);
  assert.ok(hasSelectedOption(html, 'push'), 'push selected');
  assert.match(html, /aria-label="批量转场方向"/);
  assert.ok(hasSelectedOption(html, 'right'), 'right direction selected');
  assert.match(html, /aria-label="批量转场缓动"/);
  assert.ok(hasSelectedOption(html, 'linear'), 'linear gradient selected');
  assert.match(html, /<input type="number" min="0.05" max="5" step="0.05" value="1.2"/);
  assert.match(html, /应用转场到 2 页/);
  assert.match(html, /批量背景颜色/);
  assert.match(html, /应用背景色到 2 页/);
});

test('batchPageDraftFromPages copies the complete transition and falls back to native none', () => {
  const { project, first, second } = fixture();
  const draft = batchPageDraftFromPages([pageOf(project, first), pageOf(project, second)]);
  assert.deepEqual(draft, {
    background: pageOf(project, first).background,
    transition: pageOf(project, first).transition,
  });
  assert.deepEqual(batchPageDraftFromPages([]), {
    background: '#faf8f2',
    transition: { type: 'none', duration: 0.5 },
  });
});

test('the reuse dialog lists other pages, excludes the current page and disables an empty confirm', () => {
  const { project, second } = fixture();
  const html = renderToStaticMarkup(
    React.createElement(TransitionApplyDialog, {
      pages: project.pages,
      currentPageId: second,
      onCancel: noop,
      onConfirm: noop,
    }),
  );

  assert.match(html, /data-testid="transition-apply-dialog"/);
  assert.match(html, /role="dialog" aria-modal="true"/);
  assert.match(html, /aria-label="上幕"/);
  assert.match(html, /aria-label="末页"/);
  assert.doesNotMatch(html, /aria-label="林间门厅"/);
  assert.match(html, /全选/);
  assert.match(html, /取消全选/);
  assert.match(html, /data-testid="transition-apply-confirm"[^>]*disabled=""/);
  assert.match(html, /确认复用到 0 页/);
});

test('template edits preserve unrelated fields and re-enable a legacy disabled page', () => {
  const base = { type: 'none', duration: 0.5, direction: 'left', easing: 'linear' } as const;
  const push = transitionPresetType(base, 'push');
  assert.equal(push.type, 'push');
  assert.equal(push.duration, 0.5);
  assert.equal(push.direction, 'left');
  assert.equal(push.easing, 'linear');

  const disabled = { ...base, type: 'fade' as const, enabled: false };
  assert.equal(transitionPresetType(disabled, 'wipe').enabled, true);
  assert.equal(transitionPresetType(disabled, 'none').enabled, false);

  assert.equal(transitionPresetDirection(base, 'down').direction, 'down');
  assert.equal(transitionPresetEasing(base, 'ease-out').easing, 'ease-out');
  assert.equal(transitionPresetEnabled(base, false).enabled, false);
  assert.equal(transitionPresetEnabled(base, true).enabled, true);

  assert.equal(transitionSupportsDirection('wipe'), true);
  assert.equal(transitionSupportsDirection('fade-black'), false);
});

test('background helpers keep solid/null compatibility and reject malformed hex', () => {
  assert.equal(backgroundModeOf({ backgroundStyle: null }), 'solid');
  assert.equal(backgroundModeOf({ backgroundStyle: undefined }), 'solid');
  assert.equal(
    backgroundModeOf({
      backgroundStyle: {
        kind: 'gradient',
        mode: 'radial',
        angle: 0,
        from: '#000000',
        to: '#ffffff',
      },
    }),
    'gradient',
  );
  assert.equal(normalizeHexColor('#abc'), '#aabbcc');
  assert.equal(normalizeHexColor('112233'), '#112233');
  assert.equal(normalizeHexColor('#11223'), null);
  assert.equal(normalizeHexColor('red'), null);
});

test('the legacy transition alias still resolves to the single page panel', () => {
  const layout = normalizeLayout(
    {
      leftPanels: ['layers'],
      leftTab: 'layers',
      rightPanels: ['transition'],
      rightTab: 'transition',
    },
    'page',
  );
  assert.deepEqual(layout.rightPanels, ['page']);
  assert.equal(layout.rightTab, 'page');
});

test('easing dropdown hides dead hold/bezier for authored transitions while showing legacy values cleanly', () => {
  const { project, second } = fixture();
  const page = pageOf(project, second);
  const normal = inspector(project, page);
  const easingSelect =
    normal.match(/<select[^>]*data-testid="transition-easing"[\s\S]*?<\/select>/)?.[0] ?? '';
  assert.ok(easingSelect);
  assert.equal(easingSelect.includes('value="hold"'), false);
  assert.equal(easingSelect.includes('value="bezier"'), false);

  const legacyHold = inspector(project, {
    ...page,
    transition: { ...page.transition, easing: 'hold' },
  });
  const legacySelect =
    legacyHold.match(/<select[^>]*data-testid="transition-easing"[\s\S]*?<\/select>/)?.[0] ?? '';
  assert.ok(hasSelectedOption(legacySelect, 'hold'), 'legacy hold remains selectable/visible');
  assert.match(legacySelect, /定格（兼容回退）/);
});

test('compact transition picker exposes enabled toggle when disabled and keeps onApplyToSelected', () => {
  const html = renderToStaticMarkup(
    React.createElement(TransitionPresetPicker, {
      compact: true,
      value: { type: 'fade', duration: 0.6, enabled: false },
      onChange: noop,
      onApplyToSelected: noop,
    }),
  );
  assert.match(html, /aria-label="批量启用转场"/);
  assert.match(html, /data-testid="transition-apply"/);
});

test('page inspector forwards missing asset warnings and disables image fit/opacity when library has no images', () => {
  const { project, second } = fixture();
  const page = pageOf(project, second);
  const missingHtml = renderToStaticMarkup(
    React.createElement(PageInspector, {
      project,
      page,
      missing: ['img-bg'],
      onCommand: noop,
    }),
  );
  assert.match(missingHtml, /data-testid="page-background-missing"/);
  assert.match(missingHtml, /背景图片文件在磁盘上缺失/);
  assert.equal(missingHtml.includes('scene-background-image'), false);

  const noImagesProject: Project = {
    ...project,
    assets: project.assets.filter((asset) => asset.kind !== 'image'),
  };
  const emptyImgHtml = renderToStaticMarkup(
    React.createElement(PageInspector, {
      project: noImagesProject,
      page,
      onCommand: noop,
    }),
  );
  assert.match(emptyImgHtml, /data-testid="page-background-fit"[^>]*disabled=""/);
  assert.match(emptyImgHtml, /data-testid="page-background-opacity"[^>]*disabled=""/);
  assert.equal(normalizeHexColor('#AABBCC'), '#aabbcc');
});
