import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-layer-list-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const original = fixture.pages[0];
const image = original.layers.find((item) => item.type === 'image');
const textLayer = original.layers.find((item) => item.type === 'text');
const goodAsset = fixture.assets.find((item) => item.id === image.assetId);
const missingAsset = fixture.assets.find(
  (item) => item.kind === 'image' && item.id !== goodAsset.id,
);
const makeLayer = (template, name, x, y, extra = {}) => ({
  ...template,
  id: randomUUID(),
  trackId: randomUUID(),
  name,
  x,
  y,
  width: 170,
  height: 90,
  visible: true,
  enabled: true,
  appearAt: 0,
  duration: 6,
  crop: null,
  motion: null,
  opacity: null,
  effect: { type: 'none', duration: 0.5 },
  ...extra,
});
const first = makeLayer(textLayer, '屋檐文字', 140, 150, { text: '庭院第一行\n第二行' });
const second = makeLayer(image, '窗台插图', 520, 175, {
  crop: { x: 0.12, y: 0.08, width: 0.62, height: 0.72 },
  opacity: {
    value: 1,
    keyframes: [
      { at: 0, value: 1 },
      { at: 4, value: 0.7 },
    ],
  },
});
const front = makeLayer(image, '锁定遮罩', first.x, first.y);
const missing = makeLayer(image, '待重新链接', 900, 420, { assetId: missingAsset.id });
original.layers = [first, second, missing, front];
original.objectTracks = [...original.layers].reverse().map((layer, index) => ({
  id: layer.trackId,
  name: '对象轨 ' + (index + 1),
  locked: false,
  visible: true,
}));
await unlink(join(projectPath, missingAsset.path));
await writeFile(projectFile, JSON.stringify(fixture));

const { app, page, close } = await launchProject(run, projectPath);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const viewport = page.getByTestId('page-canvas-viewport');
const scene = viewport.locator('.page-canvas-stage-anchor .scene');
const list = page.getByTestId('ps-layers-list');
const rows = list.getByTestId('ps-layer-row');
const row = (id) => rows.and(page.locator(`[data-item-id="${id}"]`));
const layerName = (id) => row(id).getByTestId('ps-layer-name');
const lock = (id) => row(id).getByTestId('ps-layer-lock');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const invoke = (action, payload) =>
  page.evaluate(({ action, payload }) => window.studio.invoke(action, payload), {
    action,
    payload,
  });
const state = async () => {
  const result = await invoke('state');
  assert.equal(result.ok, true);
  return result.value;
};
const currentPage = (snapshot) => snapshot.project.pages.find((entry) => entry.id === original.id);
const currentLayer = (snapshot, id) =>
  currentPage(snapshot).layers.find((entry) => entry.id === id);
const xy = (snapshot, id) => {
  const layer = currentLayer(snapshot, id);
  return [layer.x, layer.y];
};
const selection = () =>
  rows.evaluateAll((items) =>
    items.filter((item) => item.dataset.selected === 'true').map((item) => item.dataset.itemId),
  );
async function expectSelection(ids) {
  const wanted = [...ids].sort();
  await waitForPredicate(
    page,
    (requested) => {
      const actual = [
        ...document.querySelectorAll('[data-testid="ps-layer-row"][data-selected="true"]'),
      ]
        .map((item) => item.dataset.itemId)
        .sort();
      return JSON.stringify(actual) === JSON.stringify(requested);
    },
    wanted,
  );
  assert.deepEqual((await selection()).sort(), wanted);
}
async function canvasPoint(x, y) {
  const box = await scene.boundingBox();
  assert.ok(box, '画布页框应可见');
  return {
    x: box.x + (x / fixture.width) * box.width,
    y: box.y + (y / fixture.height) * box.height,
  };
}
async function clickAt(x, y) {
  const point = await canvasPoint(x, y);
  await page.mouse.click(point.x, point.y);
}
async function dragBetween(x1, y1, x2, y2) {
  const start = await canvasPoint(x1, y1);
  const end = await canvasPoint(x2, y2);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}
async function waitForLayer(id, key, value) {
  await waitForPredicate(
    page,
    async ({ pageId, id, key, value }) => {
      const result = await window.studio.invoke('state');
      const layer = result.value.project.pages
        .find((entry) => entry.id === pageId)
        .layers.find((entry) => entry.id === id);
      return layer?.[key] === value;
    },
    { pageId: original.id, id, key, value },
  );
}

try {
  await page.getByText('流程工作区', { exact: true }).waitFor();
  const clean = await state();
  assert.equal(clean.dirty, false);
  assert.ok(clean.missing.includes(missingAsset.id));
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await list.waitFor({ timeout: 4000 });
  assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.dataset.itemId)), [
    front.id,
    missing.id,
    second.id,
    first.id,
  ]);
  const picture = row(second.id).locator('img');
  await picture.waitFor();
  assert.ok(
    await picture.evaluate(async (img) => {
      await img.decode();
      return img.naturalWidth > 0;
    }),
  );
  assert.match(await row(first.id).innerText(), /庭院第一行/);
  assert.equal(await list.getByRole('combobox', { name: '替换图片' }).count(), 0);
  assert.equal(await row(second.id).getByTestId('ps-layer-relink').count(), 0);
  assert.match(await row(missing.id).innerText(), /缺失/);
  await row(missing.id).getByTestId('ps-layer-relink').waitFor();
  assert.equal(await page.getByRole('tab', { name: '图层属性', exact: true }).count(), 0);

  await layerName(first.id).click();
  await layerName(second.id).click({ modifiers: ['Control'] });
  await expectSelection([first.id, second.id]);
  const canvasSelection = viewport.getByTestId('canvas-layer-selection');
  assert.deepEqual(
    (
      await canvasSelection.evaluateAll((items) => items.map((item) => item.dataset.selectionId))
    ).sort(),
    [first.id, second.id].sort(),
  );
  await layerName(front.id).click({ modifiers: ['Shift'] });
  await expectSelection([second.id, missing.id, front.id]);
  await clickAt(780, 350);
  await expectSelection([]);
  assert.equal((await state()).dirty, false);
  assert.equal((await state()).project.revision, clean.project.revision);

  await lock(front.id).click();
  await waitForLayer(front.id, 'locked', true);
  await lock(front.id).and(page.locator('[aria-pressed="true"]')).waitFor();
  const manualEdit = {
    type: 'layer.patch',
    pageId: original.id,
    layerId: front.id,
    patch: { x: 900 },
  };
  const forbidden = await invoke('command', manualEdit);
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.error, /LOCKED_LAYER/);
  await clickAt(first.x + 65, first.y + 45);
  await expectSelection([first.id]);
  const secondPoint = await canvasPoint(second.x + 65, second.y + 45);
  await page.keyboard.down('Shift');
  await page.mouse.click(secondPoint.x, secondPoint.y);
  await expectSelection([first.id, second.id]);
  await page.mouse.click(secondPoint.x, secondPoint.y);
  await page.keyboard.up('Shift');
  await expectSelection([first.id]);
  await dragBetween(105, 115, 735, 300);
  await expectSelection([first.id, second.id]);
  await page.getByRole('tab', { name: '效果控件', exact: true }).click();
  const effects = page.getByTestId('effects-panel');
  await effects.waitFor();
  assert.match(await effects.innerText(), /多选|已选/);
  await page.getByRole('tab', { name: '时间线', exact: true }).click();

  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
    await page.screenshot({ path: join(run, `page-layers-${theme}.png`), animations: 'disabled' });
  }
  await page.getByTestId('canvas-toggle-snap').click();
  const beforeMove = await state();
  await dragBetween(first.x + 65, first.y + 45, first.x + 122, first.y + 73);
  await waitForPredicate(
    page,
    async (revision) => {
      const result = await window.studio.invoke('state');
      return result.value.project.revision === revision + 1;
    },
    beforeMove.project.revision,
  );
  const moved = await state();
  const firstDelta = xy(moved, first.id).map(
    (value, index) => value - xy(beforeMove, first.id)[index],
  );
  const secondDelta = xy(moved, second.id).map(
    (value, index) => value - xy(beforeMove, second.id)[index],
  );
  assert.ok(firstDelta[0] > 40 && firstDelta[1] > 14, '整组拖动应产生可见位移');
  assert.ok(firstDelta.every((value, index) => Math.abs(value - secondDelta[index]) < 0.02));
  assert.deepEqual(xy(moved, front.id), xy(beforeMove, front.id));
  await undo.click();
  await waitForLayer(first.id, 'x', first.x);
  const restored = await state();
  assert.deepEqual(xy(restored, second.id), xy(beforeMove, second.id));
  assert.equal(restored.project.revision, moved.project.revision + 1);
  assert.equal(currentLayer(restored, front.id).locked, true);

  await layerName(first.id).dblclick();
  const rename = row(first.id).getByRole('textbox');
  await rename.fill('庭院字幕');
  await rename.press('Escape');
  assert.equal((await state()).project.revision, restored.project.revision);
  await layerName(first.id).dblclick();
  await rename.fill('庭院字幕');
  await rename.press('Enter');
  await waitForLayer(first.id, 'name', '庭院字幕');
  await undo.click();
  await waitForLayer(first.id, 'name', first.name);

  await row(missing.id).getByTestId('ps-layer-relink').click();
  await page.getByRole('button', { name: goodAsset.name, exact: true }).click();
  await waitForLayer(missing.id, 'assetId', goodAsset.id);
  assert.equal(await row(missing.id).getByTestId('ps-layer-relink').count(), 0);
  await undo.click();
  await waitForLayer(missing.id, 'assetId', missingAsset.id);

  const beforeVisibility = await state();
  const firstEye = await row(first.id).getByTestId('ps-layer-visibility').boundingBox();
  const secondEye = await row(second.id).getByTestId('ps-layer-visibility').boundingBox();
  assert.ok(firstEye && secondEye);
  await page.mouse.move(firstEye.x + firstEye.width / 2, firstEye.y + firstEye.height / 2);
  await page.mouse.down();
  await page.mouse.move(secondEye.x + secondEye.width / 2, secondEye.y + secondEye.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await waitForLayer(first.id, 'visible', false);
  await waitForLayer(second.id, 'visible', false);
  assert.equal((await state()).project.revision, beforeVisibility.project.revision + 1);
  await undo.click();
  await waitForLayer(first.id, 'visible', true);
  await waitForLayer(second.id, 'visible', true);

  const beforeCancel = await state();
  await page.evaluate(() => {
    window.addEventListener(
      'pointerdown',
      (event) => {
        window.__layerListPointer = event.pointerId;
      },
      { capture: true, once: true },
    );
  });
  await page.mouse.move(firstEye.x + firstEye.width / 2, firstEye.y + firstEye.height / 2);
  await page.mouse.down();
  await page.mouse.move(secondEye.x + secondEye.width / 2, secondEye.y + secondEye.height / 2);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PointerEvent('pointercancel', { pointerId: window.__layerListPointer }),
    ),
  );
  await page.mouse.up();
  assert.deepEqual((await state()).project, beforeCancel.project);
  const keyboardEye = row(first.id).getByTestId('ps-layer-visibility');
  await keyboardEye.press('Space');
  await waitForLayer(first.id, 'visible', false);
  await undo.click();
  await waitForLayer(first.id, 'visible', true);

  await layerName(second.id).click();
  const clock = page.getByTestId('canvas-timecode');
  await clock.fill('00:00:02.000');
  await clock.press('Enter');
  const opacity = list.getByTestId('ps-layer-opacity');
  await opacity.fill('64');
  await opacity.press('Enter');
  await waitForPredicate(
    page,
    async (ids) => {
      const result = await window.studio.invoke('state');
      const layer = result.value.project.pages
        .find((entry) => entry.id === ids.pageId)
        .layers.find((entry) => entry.id === ids.layerId);
      return layer.opacity.keyframes.some((key) => key.at === 2 && key.value === 0.64);
    },
    { pageId: original.id, layerId: second.id },
  );
  assert.equal(currentLayer(await state(), second.id).opacity.value, 1);
  await list.getByTestId('ps-layer-opacity-animated').click();
  await effects.waitFor();
  assert.equal(await effects.evaluate((panel) => panel.contains(document.activeElement)), true);
  await undo.click();
  await waitForPredicate(
    page,
    async (ids) => {
      const result = await window.studio.invoke('state');
      const layer = result.value.project.pages
        .find((entry) => entry.id === ids.pageId)
        .layers.find((entry) => entry.id === ids.layerId);
      return !layer.opacity.keyframes.some((key) => key.at === 2);
    },
    { pageId: original.id, layerId: second.id },
  );
  await clock.fill('00:00:00.000');
  await clock.press('Enter');
  await page.getByRole('tab', { name: '时间线', exact: true }).click();
  await list.getByTestId('ps-layer-duplicate').click();
  await waitForPredicate(
    page,
    async (pageId) => {
      const result = await window.studio.invoke('state');
      return result.value.project.pages.find((entry) => entry.id === pageId).layers.length === 5;
    },
    original.id,
  );
  const copy = currentPage(await state()).layers.find(
    (entry) => !original.layers.some((layer) => entry.id === layer.id),
  );
  assert.equal(copy.assetId, second.assetId);
  assert.deepEqual(copy.crop, second.crop);
  assert.deepEqual(copy.opacity, second.opacity);
  assert.equal(copy.appearAt, second.appearAt);
  await undo.click();
  await waitForPredicate(
    page,
    async (pageId) => {
      const result = await window.studio.invoke('state');
      return result.value.project.pages.find((entry) => entry.id === pageId).layers.length === 4;
    },
    original.id,
  );

  // All fixture layers overlap in time, so visual reorder needs a safe new track.
  const beforeOrder = await state();
  const dragHandle = row(first.id).getByTestId('ps-layer-reorder-handle');
  const target = row(second.id);
  const targetBox = await target.boundingBox();
  assert.ok(targetBox);
  await dragHandle.dragTo(target, {
    targetPosition: { x: targetBox.width / 2, y: Math.min(6, targetBox.height / 4) },
  });
  await waitForPredicate(
    page,
    async (before) => {
      const result = await window.studio.invoke('state');
      return result.value.project.revision === before + 1;
    },
    beforeOrder.project.revision,
  );
  const order = currentPage(await state());
  const ids = order.layers.map((layer) => layer.id);
  assert.ok(ids.indexOf(first.id) > ids.indexOf(second.id));
  assert.equal(order.objectTracks.length, original.objectTracks.length + 1);
  await undo.click();
  await waitForLayer(first.id, 'trackId', first.trackId);
  assert.deepEqual(currentPage(await state()).objectTracks, currentPage(beforeOrder).objectTracks);

  await lock(front.id).click();
  await waitForLayer(front.id, 'locked', false);
  // The main-process state can advance before React renders the new hit target.
  await lock(front.id).and(page.locator('[aria-pressed="false"]')).waitFor();
  await clickAt(first.x + 65, first.y + 45);
  await expectSelection([front.id]);

  // Docking the list across the editor preserves the shared canvas selection.
  const authoring = await state();
  const left = page.getByTestId('page-h-region-left');
  const right = page.getByTestId('page-h-region-right');
  const source = await left.getByRole('tab', { name: '图层', exact: true }).boundingBox();
  const destination = await right.locator('.workspace-panel-group').boundingBox();
  assert.ok(source && destination);
  const startX = source.x + source.width / 2;
  const startY = source.y + source.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 8, { steps: 2 });
  await page.mouse.move(
    destination.x + destination.width / 2,
    destination.y + destination.height / 2,
    {
      steps: 16,
    },
  );
  await page.mouse.up();
  await right.getByTestId('ps-layers-list').waitFor();
  await expectSelection([front.id]);
  assert.equal(await left.getByRole('tab', { name: '图层', exact: true }).count(), 0);
  await layerName(second.id).click();
  await expectSelection([second.id]);
  assert.deepEqual(
    await canvasSelection.evaluateAll((items) => items.map((item) => item.dataset.selectionId)),
    [second.id],
  );
  assert.deepEqual((await state()).project, authoring.project);

  // The same list shell also mounts against Studio's local draft and undo.
  await page.getByRole('button', { name: '素材处理', exact: true }).click();
  const studio = page.getByTestId('studio-workspace');
  await studio.waitFor();
  const studioTab = (name) =>
    studio.locator('.studio-tabs').getByRole('button', { name, exact: true });
  const createDoc = studio.locator('.studio-left').getByRole('button', { name: /新建处理稿/ });
  if (await createDoc.isVisible()) {
    await createDoc.click();
    const newDialog = page.getByRole('dialog', { name: '新建处理稿' });
    await newDialog.waitFor();
    await newDialog.getByRole('button', { name: '创建处理稿', exact: true }).click();
    await newDialog.waitFor({ state: 'detached' });
  }
  await studioTab('素材').click();
  const asset = studio.locator(`[data-asset-id="${goodAsset.id}"]`);
  if (!(await asset.isVisible())) await studio.getByLabel('搜索素材').fill(goodAsset.name);
  await asset.getByLabel('放入当前处理稿').click();
  await studioTab('图层').click();
  const studioList = studio.getByTestId('ps-layers-list');
  const studioRow = studioList.getByTestId('ps-layer-row').filter({ hasText: goodAsset.name });
  await studioRow.waitFor();
  const studioLock = studioRow.getByRole('button', { name: '锁定 ' + goodAsset.name });
  await studioLock.click();
  assert.equal(await studioLock.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Control+z');
  assert.equal(await studioLock.getAttribute('aria-pressed'), 'false');
  assert.deepEqual((await state()).project, authoring.project);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(run, 'studio-shared-list.png'), animations: 'disabled' });
  console.log('PASS 图层共享列表、锁定穿透、双向多选、整组拖动、撤销、重新链接和素材处理复用', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png'), animations: 'disabled' }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await close();
}
