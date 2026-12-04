import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/20261204-interaction', 'desktop-' + Date.now());
const source = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', source, { recursive: true });
const file = join(source, 'project.json');
const fixture = JSON.parse(await readFile(file, 'utf8'));
const [start, hall, garden, valley, ending] = fixture.pages;
const condition = (op, value) => ({ match: 'all', rules: [{ variableId: 'gold', op, value }] });
fixture.variables = [
  { id: 'gold', name: '金币', type: 'number', initialValue: 0, max: 9, note: '私有备注' },
  { id: 'foundKey', name: '钥匙', type: 'boolean', initialValue: false },
];
// Stage 1: exits with hide/disable conditions & transactional entryGuard
start.exits = [
  {
    id: 'blocked',
    label: '检查门禁',
    target: hall.id,
    effects: [{ variableId: 'gold', op: 'add', value: 1, once: true }],
  },
  { id: 'hidden', label: '隐藏选项', target: garden.id, condition: condition('gte', 2) },
  {
    id: 'locked',
    label: '锁定选项',
    target: valley.id,
    condition: condition('gte', 2),
    whenLocked: 'disable',
    lockedHint: '金币不足',
  },
];
hall.entryGuard = {
  condition: condition('gte', 3),
  onFail: 'block',
  blockedHint: '门厅需要三个金币',
};
valley.entryGuard = {
  condition: condition('gte', 8),
  onFail: 'redirect',
  fallbackPageId: ending.id,
};
// Stage 2: dialogue on hall page with typewriter & Space advance
hall.dialogue = {
  enabled: true,
  autoStart: true,
  beats: [
    { id: 'b-intro', speaker: '旅人', text: '欢迎来到林间门厅。', afterBeat: 'next' },
    { id: 'b-end', speaker: '', text: '按空格即可展开选项。', afterBeat: 'choices' },
  ],
};
// Stage 3: pure exploration garden page (0 exits, hidden layer + rect hotspot -> reveal layer + notice)
const secretTrackId = garden.objectTracks?.[0]?.id ?? 'ot-secret';
if (!garden.objectTracks?.length) {
  garden.objectTracks = [{ id: secretTrackId, name: '对象 1', visible: true, locked: false }];
}
garden.layers.push({
  id: 'layer-secret-key',
  name: '隐藏钥匙',
  type: 'text',
  text: '找到隐藏钥匙',
  x: 120,
  y: 120,
  width: 240,
  height: 60,
  visible: false,
  enabled: true,
  appearAt: 0,
  duration: null,
  trackId: secretTrackId,
  crop: null,
  pivot: { x: 0.5, y: 0.5 },
  motion: null,
  opacity: null,
  fontSize: 28,
  color: '#ffd166',
  align: 'left',
  effect: { type: 'none', duration: 0.4 },
  groupId: null,
});
garden.exits = [];
garden.hotspots = [
  {
    id: 'hs-chest',
    name: '木箱',
    kind: 'rect',
    rect: { x: 400, y: 260, width: 200, height: 140 },
    tooltip: '打开木箱',
    enabled: true,
  },
];
garden.interactionGraph = {
  nodes: [
    {
      id: 'ev-chest',
      kind: 'event',
      x: 40,
      y: 40,
      trigger: { kind: 'hotspot-click', hotspotId: 'hs-chest' },
    },
    {
      id: 'act-key',
      kind: 'action',
      x: 320,
      y: 40,
      action: { kind: 'set-layer-visible', layerId: 'layer-secret-key', mode: 'show' },
    },
    {
      id: 'act-msg',
      kind: 'action',
      x: 600,
      y: 40,
      action: { kind: 'show-notice', message: '木箱里藏着一把钥匙' },
    },
  ],
  edges: [
    { id: 'ed-1', source: 'ev-chest', sourceHandle: 'out', target: 'act-key' },
    { id: 'ed-2', source: 'act-key', sourceHandle: 'out', target: 'act-msg' },
  ],
};
await writeFile(file, JSON.stringify(fixture));

const { page, close } = await launchProject(run, source);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const button = (name) => page.getByRole('button', { name, exact: true });
const preview = () => button('从头预览').click();
const leave = () => page.getByRole('button', { name: /退出预览/ }).click();
const snapshot = () => page.evaluate(async () => (await window.studio.invoke('state')).value);

try {
  // 1. Flow badges & 4-workspace switching
  await page.getByLabel('页面入口门禁', { exact: true }).first().waitFor();
  assert.ok((await page.getByLabel('出口条件', { exact: true }).count()) >= 1);

  await button('交互设计').click();
  await page.getByRole('main', { name: '交互设计工作区' }).waitFor();

  // Verify stage canvas is NOT collapsed to 0px height
  const stageBox = await page.locator('.interaction-stage .scene').boundingBox();
  assert.ok(stageBox && stageBox.width > 120 && stageBox.height > 60, '交互画布不应塌陷为 0');

  // Verify variable inspector
  await button('变量表').click();
  await button('金币 · 0').click();
  assert.match(await page.getByLabel('初值').inputValue(), /^0$/);

  // Switch to garden page (preserving workspace), verify Stage 3 hotspot + React Flow graph + bidirectional highlight
  await page.getByLabel('当前页面').selectOption(garden.id);
  await button('交互对象').click();
  const hotspotEl = page.locator('[data-design-hotspot="hs-chest"]');
  await hotspotEl.waitFor();
  const graphNodeEl = page.locator('[data-graph-node="ev-chest"]');
  await graphNodeEl.waitFor();

  // Click hotspot -> linked event node gets .linked highlight
  await hotspotEl.click();
  await waitForPredicate(page, () =>
    document.querySelector('[data-graph-node="ev-chest"]')?.classList.contains('linked'),
  );
  // Click graph node -> canvas hotspot gets .is-linked-highlight
  await graphNodeEl.click();
  await waitForPredicate(page, () =>
    document
      .querySelector('[data-design-hotspot="hs-chest"]')
      ?.classList.contains('is-linked-highlight'),
  );

  // Stage 3 topbar "+ 矩形热区" + right inspector "一步直绑" -> creates 2 connected nodes + 1-step Ctrl+Z undo
  const beforeCount = (await snapshot()).project.pages.find((p) => p.id === garden.id).hotspots
    .length;
  await button('＋ 矩形热区').click();
  await waitForPredicate(
    page,
    async ({ pageId, count }) =>
      (await window.studio.invoke('state')).value.project.pages.find((p) => p.id === pageId)
        .hotspots.length ===
      count + 1,
    { pageId: garden.id, count: beforeCount },
  );
  const nodesBeforeBind = (await snapshot()).project.pages.find((p) => p.id === garden.id)
    .interactionGraph.nodes.length;
  await button('生成逻辑连线').click();
  await waitForPredicate(
    page,
    async ({ pageId, count }) =>
      (await window.studio.invoke('state')).value.project.pages.find((p) => p.id === pageId)
        .interactionGraph.nodes.length ===
      count + 2,
    { pageId: garden.id, count: nodesBeforeBind },
  );
  await page.screenshot({ path: join(run, 'interaction-workspace.png') });

  // Undo quick-bind & added rect hotspot so fixture stays clean for preview
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await waitForPredicate(
    page,
    async ({ pageId, count }) =>
      (await window.studio.invoke('state')).value.project.pages.find((p) => p.id === pageId)
        .hotspots.length === count,
    { pageId: garden.id, count: beforeCount },
  );

  // Stage 2: PageCanvas「阅读框参考」toggle renders visible non-interactive reference box
  await page.getByLabel('当前页面').selectOption(hall.id);
  await button('页面编辑').click();
  await button('阅读框参考').click();
  const refBox = await page.locator('.dialogue-reference').boundingBox();
  assert.ok(refBox && refBox.width > 100 && refBox.height > 40, '页面编辑阅读框参考线应可见');
  await page.screenshot({ path: join(run, 'page-dialogue-ref.png') });
  await button('阅读框参考').click();

  // Switch through all 4 modes cleanly
  await button('素材处理').click();
  await button('流程编排').click();
  await button('交互设计').click();

  // Stage 1 + 2 + 3 Preview runtime
  await preview();
  const reader = page.locator('.player');
  await reader.waitFor();
  assert.equal(await reader.locator('.choices button').count(), 2);
  assert.ok(await button('锁定选项 · 金币不足').isDisabled());
  await button('检查门禁').click();
  await reader.getByRole('status').filter({ hasText: '门厅需要三个金币' }).waitFor();

  await reader.getByText('调试数值', { exact: true }).click();
  const gold = reader.getByLabel('金币', { exact: true });
  assert.equal(await gold.inputValue(), '0');
  await gold.fill('2');
  await gold.press('Enter');
  await button('隐藏选项').waitFor();
  assert.equal(await reader.locator('.choices button').count(), 3);

  // Enter hall -> Stage 2 dialogue overlay & Space key advance
  await button('检查门禁').click();
  await reader
    .locator('header')
    .getByText('/ ' + hall.name, { exact: true })
    .waitFor();
  assert.equal(await gold.inputValue(), '3');
  await reader.locator('.dialogue-overlay').waitFor();
  await page.screenshot({ path: join(run, 'interaction-dialogue-preview.png') });
  // Press Space to reveal + advance beat 1 -> beat 2 -> choices
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await reader.getByText('按空格即可展开选项。').waitFor();
  await leave();

  // Preview redirect + full reset (including triggeredOnce)
  await preview();
  await reader.getByText('调试数值', { exact: true }).click();
  await gold.fill('2');
  await gold.press('Enter');
  await button('锁定选项').click();
  await reader
    .locator('header')
    .getByText('/ ' + ending.name, { exact: true })
    .waitFor();
  await button('从头开始').click();
  await button('锁定选项 · 金币不足').waitFor();
  assert.equal(await gold.inputValue(), '0');

  // Enter garden (pure exploration page) -> shows "点击画面探索", clicking hotspot reveals hidden layer & shows notice
  await gold.fill('2');
  await gold.press('Enter');
  await button('隐藏选项').click();
  await reader
    .locator('header')
    .getByText('/ ' + garden.name, { exact: true })
    .waitFor();
  await reader.getByText('点击画面探索').waitFor();
  assert.equal(await reader.getByText('本次阅读结束').count(), 0);
  assert.equal(await reader.locator('[data-layer="layer-secret-key"]').count(), 0);
  await reader.locator('[data-hotspot="hs-chest"]').click();
  await reader.locator('[data-layer="layer-secret-key"]').waitFor();
  await reader.getByRole('status').filter({ hasText: '木箱里藏着一把钥匙' }).waitFor();
  await leave();

  assert.equal((await snapshot()).dirty, false);
  assert.deepEqual(errors, []);
  console.log('PASS 交互设计四工作区、阶段 1-3 热区/逻辑图/双向联动/对白/门禁/探索页全部通过', run);
} finally {
  await close();
}
