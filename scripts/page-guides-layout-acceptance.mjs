import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-guides-layout-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
const exportParent = join(run, 'output');
await mkdir(exportParent, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const original = fixture.pages[0];
const template = original.layers.find((item) => item.type === 'image');
const sampleAsset = fixture.assets.find((item) => item.id === template.assetId);

const colors = [
  [216, 36, 33],
  [47, 177, 71],
  [47, 78, 224],
  [232, 176, 42],
];
function patchworkPng(width, height) {
  const chunk = (name, payload) => {
    const type = Buffer.from(name);
    const out = Buffer.alloc(payload.length + 12);
    out.writeUInt32BE(payload.length, 0);
    type.copy(out, 4);
    payload.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([type, payload])), 8 + payload.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = (x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2);
      raw.set(colors[color], y * row + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const mirrorAsset = {
  ...sampleAsset,
  id: randomUUID(),
  name: '四象限测试图',
  path: 'assets/geometry-patchwork.png',
  width: 48,
  height: 28,
  mime: 'image/png',
};
await writeFile(join(projectPath, mirrorAsset.path), patchworkPng(48, 28));
fixture.assets.push(mirrorAsset);

const layer = (name, x, y, width, height) => ({
  ...template,
  id: randomUUID(),
  trackId: randomUUID(),
  name,
  x,
  y,
  width,
  height,
  appearAt: 0,
  duration: null,
  enabled: true,
  visible: true,
  groupId: null,
  pivot: { x: 0.5, y: 0.5 },
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.5 },
});
const mover = layer('边缘捕捉', 140, 110, 120, 70);
const reference = layer('图层参考', 401, 340, 142, 82);
const mirror = {
  ...layer('镜像图层', 871, 210, 192, 112),
  assetId: mirrorAsset.id,
  pivot: { x: 0.25, y: 0.7 },
};
original.layers = [mover, reference, mirror];
original.objectTracks = [...original.layers].reverse().map((item, index) => ({
  id: item.trackId,
  name: '测试对象 ' + (index + 1),
  locked: false,
  visible: true,
}));
original.music = null;
original.voice = null;
await writeFile(projectFile, JSON.stringify(fixture));
const snapshotFile = await readFile(projectFile, 'utf8');

const { app, page, close } = await launchProject(run, projectPath);
const viewport = page.getByTestId('page-canvas-viewport');
const scene = viewport.locator('.page-canvas-stage-anchor .scene');
const rulerToggle = page.getByTestId('canvas-ruler-toggle');
const topRuler = page.getByTestId('canvas-ruler-horizontal');
const leftRuler = page.getByTestId('canvas-ruler-vertical');
const guideLines = page.getByTestId('canvas-reference-guide');
const guidePosition = page.getByTestId('canvas-guide-position');
const guideAxis = (axis) => guideLines.and(page.locator(`[data-axis="${axis}"]`));
const rulerRect = (locator) => locator.boundingBox();
const canvasGrid = page.getByTestId('canvas-grid-overlay');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const row = (name) => page.getByTestId('ps-layer-name').filter({ hasText: name });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let reader;

const invoke = (action, payload) =>
  page.evaluate(({ action, payload }) => window.studio.invoke(action, payload), {
    action,
    payload,
  });
const state = async () => {
  const reply = await invoke('state');
  assert.equal(reply.ok, true);
  return reply.value;
};
const activePage = (snapshot) => snapshot.project.pages.find((entry) => entry.id === original.id);
const activeLayer = (snapshot, fixtureLayer) =>
  activePage(snapshot).layers.find((entry) => entry.id === fixtureLayer.id);
const closeTo = (actual, expected, tolerance = 0.1) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
async function enterOriginal() {
  if (!(await viewport.isVisible())) {
    const node = page.locator(`.react-flow__node[data-id="${original.id}"]`);
    await node.getByRole('button', { name: '编辑页面 ↗', exact: true }).click();
  }
  await rulerToggle.waitFor({ timeout: 4000 });
}
async function point(x, y) {
  const frame = await scene.boundingBox();
  assert.ok(frame, '画布舞台应可见');
  return {
    x: frame.x + (x / fixture.width) * frame.width,
    y: frame.y + (y / fixture.height) * frame.height,
  };
}
async function drag(from, to, modifier) {
  if (modifier) await page.keyboard.down(modifier);
  try {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 9 });
    await page.mouse.up();
  } finally {
    if (modifier) await page.keyboard.up(modifier);
  }
}
async function expectRevision(revision) {
  await waitForPredicate(
    page,
    async (expected) => {
      const reply = await window.studio.invoke('state');
      return reply.value.project.revision === expected;
    },
    revision,
  );
}
async function checkGuide(axis, expected, tolerance = 0.1) {
  const item = guideAxis(axis);
  await item.waitFor({ state: 'attached' });
  closeTo(Number(await item.getAttribute('data-position')), expected, tolerance);
}
async function menuItem(trigger, name) {
  const button = page.getByTestId(trigger);
  await button.click();
  const menu = page.getByRole('menu');
  const item = menu
    .getByRole('menuitem', { name })
    .or(menu.getByRole('menuitemcheckbox', { name }))
    .or(menu.getByRole('menuitemradio', { name }))
    .or(menu.getByRole('button', { name }));
  await item.first().click();
  if ((await button.getAttribute('aria-expanded')) === 'true' || (await menu.count()))
    await page.keyboard.press('Escape');
}
async function sampleColors(renderer, locator) {
  await locator.locator('img').evaluate((image) => image.decode());
  const shot = await locator.screenshot({
    animations: 'disabled',
    scale: 'css',
    // Measure the layer pixels. Full editor evidence keeps every overlay visible.
    style:
      '.canvas-grid-overlay, .canvas-guides-layer, .page-canvas-overlay { visibility: hidden !important; }',
  });
  return renderer.evaluate(async (encoded) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const bitmap = document.createElement('canvas');
    bitmap.width = image.naturalWidth;
    bitmap.height = image.naturalHeight;
    const context = bitmap.getContext('2d');
    context.drawImage(image, 0, 0);
    return [
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ].map(([x, y]) => {
      const offsets = [-0.08, 0, 0.08];
      const samples = offsets.flatMap((dx) =>
        offsets.map(
          (dy) =>
            context.getImageData(
              Math.round((x + dx) * bitmap.width),
              Math.round((y + dy) * bitmap.height),
              1,
              1,
            ).data,
        ),
      );
      return [0, 1, 2].map(
        (channel) => samples.map((sample) => sample[channel]).sort((a, b) => a - b)[4],
      );
    });
  }, shot.toString('base64'));
}
function expectColors(actual, expected) {
  for (const [i, color] of actual.entries())
    for (const [channel, value] of color.entries()) closeTo(value, expected[i][channel], 10);
}
const mirrorLayer = (scope) => scope.locator(`[data-layer="${mirror.id}"]`);

try {
  await enterOriginal();
  const baseline = await state();
  assert.equal(baseline.dirty, false);
  assert.equal(baseline.canUndo, false);
  await rulerToggle.click();
  await topRuler.waitFor();
  await leftRuler.waitFor();
  const top = await rulerRect(topRuler);
  const left = await rulerRect(leftRuler);
  assert.ok(top && left);
  closeTo(top.height, 20, 0.5);
  closeTo(left.width, 20, 0.5);
  await menuItem('canvas-guides-menu', /中心十字/);
  await checkGuide('x', fixture.width / 2);
  await checkGuide('y', fixture.height / 2);
  await menuItem('canvas-guides-menu', /清除本页参考线|清除参考线/);
  await guideLines.first().waitFor({ state: 'detached' });
  const third = await point(740, 237);
  await drag({ x: third.x, y: top.y + top.height / 2 }, third, 'Shift');
  await checkGuide('y', 240, 0.25);
  await drag(await point(735, 240), await point(735, 280));
  await checkGuide('y', 280, 2);
  const vertical = await point(410, 280);
  await drag({ x: left.x + left.width / 2, y: vertical.y }, vertical);
  await guideAxis('x').waitFor({ state: 'attached' });
  const roughX = Number(await guideAxis('x').getAttribute('data-position'));
  const guideClick = await point(roughX, 505);
  await page.mouse.dblclick(guideClick.x, guideClick.y);
  await guidePosition.fill('402');
  await guidePosition.press('Enter');
  await checkGuide('x', 402);
  const cancelFrom = await point(402, 526);
  const cancelTo = await point(465, 526);
  await page.mouse.move(cancelFrom.x, cancelFrom.y);
  await page.mouse.down();
  await page.mouse.move(cancelTo.x, cancelTo.y, { steps: 6 });
  await page.getByTestId('canvas-guide-readout').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await checkGuide('x', 402);
  await menuItem('canvas-guides-menu', /锁定参考线/);
  await drag(await point(402, 570), await point(470, 570));
  await checkGuide('x', 402);
  await page.getByTestId('canvas-guides-menu').click();
  assert.equal(await page.getByTestId('canvas-guides-clear').isDisabled(), true);
  await page.keyboard.press('Escape');
  await menuItem('canvas-guides-menu', /锁定参考线|解除参考线锁定/);
  await drag(await point(760, 280), { x: (await point(760, 280)).x, y: top.y + top.height / 2 });
  await guideAxis('y').waitFor({ state: 'detached' });
  await menuItem('canvas-grid-menu', /显示方格|显示网格|像素方格/);
  await canvasGrid.waitFor({ state: 'attached' });
  await menuItem('canvas-grid-menu', /吸附网格/);
  await menuItem('canvas-grid-menu', /三分法|三分构图/);
  assert.equal(await canvasGrid.locator('[data-composition-line]').count(), 4);
  const beforeGeometry = await state();
  assert.deepEqual(beforeGeometry.project, baseline.project);
  assert.equal(beforeGeometry.dirty, false);
  assert.equal(beforeGeometry.canUndo, false);
  assert.equal(await readFile(projectFile, 'utf8'), snapshotFile);

  await page.reload();
  await enterOriginal();
  await topRuler.waitFor();
  await checkGuide('x', 402);
  await canvasGrid.waitFor({ state: 'attached' });
  assert.deepEqual((await state()).project, baseline.project);
  await page.getByTestId('page-flow-next').click();
  await guideAxis('x').waitFor({ state: 'detached' });
  await topRuler.waitFor();
  await page.getByRole('button', { name: '返回流程', exact: true }).click();
  await viewport.waitFor({ state: 'hidden' });
  await enterOriginal();
  await checkGuide('x', 402);

  async function waitStableScene() {
    let previous = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await scene.boundingBox();
      if (
        current &&
        previous &&
        Math.abs(current.x - previous.x) < 0.5 &&
        Math.abs(current.y - previous.y) < 0.5 &&
        Math.abs(current.width - previous.width) < 0.5
      ) {
        return;
      }
      previous = current;
      await page.waitForTimeout(40);
    }
  }
  async function dragMover(modifier) {
    // At fit zoom the small fixture layer's centre is also its active pivot hit area.
    await waitStableScene();
    const empty = await point(700, 600);
    await page.mouse.click(empty.x, empty.y);
    const from = await point(mover.x + 55, mover.y + 30);
    const raw = await point(396 + 55, mover.y + 30);
    await drag(from, raw, modifier);
  }
  await dragMover();
  await expectRevision(baseline.project.revision + 1);
  closeTo(activeLayer(await state(), mover).x, 402);
  await undo.click();
  await expectRevision(baseline.project.revision + 2);
  await dragMover('Alt');
  await expectRevision(baseline.project.revision + 3);
  closeTo(activeLayer(await state(), mover).x, 396, 1.5);
  await undo.click();
  await expectRevision(baseline.project.revision + 4);
  await menuItem('canvas-guides-menu', /显示参考线/);
  await dragMover();
  await expectRevision(baseline.project.revision + 5);
  closeTo(activeLayer(await state(), mover).x, 401);
  await undo.click();
  await expectRevision(baseline.project.revision + 6);
  await menuItem('canvas-guides-menu', /显示参考线/);

  // Continue with the same document snapshot after each one-step undo.
  await row(mover.name).click();
  await page.getByTestId('arrange-align-horizontal-center').click();
  await expectRevision(baseline.project.revision + 7);
  closeTo(activeLayer(await state(), mover).x, (fixture.width - mover.width) / 2);
  await undo.click();
  await expectRevision(baseline.project.revision + 8);
  await row(reference.name).click({ modifiers: ['Control'] });
  await row(mirror.name).click({ modifiers: ['Control'] });
  await page.getByTestId('arrange-align-left').click();
  await expectRevision(baseline.project.revision + 9);
  for (const item of [mover, reference, mirror])
    closeTo(activeLayer(await state(), item).x, mover.x);
  await undo.click();
  await expectRevision(baseline.project.revision + 10);
  await page.getByTestId('arrange-distribute-horizontal').click();
  await expectRevision(baseline.project.revision + 11);
  const distributed = await state();
  closeTo(activeLayer(distributed, mover).x, mover.x);
  closeTo(activeLayer(distributed, mirror).x, mirror.x);
  const equalX = (mover.x + mover.width + mirror.x - reference.width) / 2;
  closeTo(activeLayer(distributed, reference).x, equalX);
  await undo.click();
  await expectRevision(baseline.project.revision + 12);

  await menuItem('canvas-guides-menu', /显示参考线/);
  const hiddenLayer = await invoke('command', {
    type: 'layer.patch',
    pageId: original.id,
    layerId: reference.id,
    patch: { visible: false },
  });
  assert.equal(hiddenLayer.ok, true);
  await scene.locator(`[data-layer="${reference.id}"]`).waitFor({ state: 'detached' });
  const beforeGridDrag = await state();
  await dragMover();
  await expectRevision(beforeGridDrag.project.revision + 1);
  closeTo(activeLayer(await state(), mover).x, 400);
  await undo.click();
  await expectRevision(beforeGridDrag.project.revision + 2);
  await undo.click();
  await expectRevision(beforeGridDrag.project.revision + 3);
  await menuItem('canvas-guides-menu', /显示参考线/);

  const locked = await invoke('command', {
    type: 'layer.patch',
    pageId: original.id,
    layerId: reference.id,
    patch: { locked: true },
  });
  assert.equal(locked.ok, true);
  await row(mover.name).click();
  await row(reference.name).click({ modifiers: ['Control'] });
  await row(mirror.name).click({ modifiers: ['Control'] });
  const beforeLockedAlign = await state();
  await menuItem('canvas-arrange-menu', '左对齐');
  await expectRevision(beforeLockedAlign.project.revision + 1);
  closeTo(activeLayer(await state(), mirror).x, mover.x);
  assert.deepEqual(
    activeLayer(await state(), reference),
    activeLayer(beforeLockedAlign, reference),
  );
  await undo.click();
  await expectRevision(beforeLockedAlign.project.revision + 2);
  assert.deepEqual(activePage(await state()).layers, activePage(beforeLockedAlign).layers);

  await row(mirror.name).click();
  for (const [name, factor] of [
    ['contain', Math.min(fixture.width / mirror.width, fixture.height / mirror.height)],
    ['cover', Math.max(fixture.width / mirror.width, fixture.height / mirror.height)],
  ]) {
    const prev = await state();
    await page.getByTestId('arrange-' + name).click();
    await expectRevision(prev.project.revision + 1);
    const artboard = await scene.boundingBox();
    const arranged = await mirrorLayer(scene).boundingBox();
    const scale = artboard.width / fixture.width;
    closeTo(arranged.width / scale, mirror.width * factor, 0.3);
    closeTo(arranged.height / scale, mirror.height * factor, 0.3);
    closeTo((arranged.x - artboard.x + arranged.width / 2) / scale, fixture.width / 2, 0.3);
    closeTo((arranged.y - artboard.y + arranged.height / 2) / scale, fixture.height / 2, 0.3);
    await undo.click();
    await expectRevision(prev.project.revision + 2);
    assert.deepEqual(activeLayer(await state(), mirror), activeLayer(prev, mirror));
  }

  // The T tool must honor the same guide setting, including an Alt bypass.
  const clickForText = await point(397, 160);
  for (const [modifier, expectedX] of [
    [null, 402],
    ['Alt', 397],
  ]) {
    const beforeText = await state();
    await viewport.focus();
    await page.keyboard.press('t');
    assert.equal(await viewport.getAttribute('data-active-tool'), 'text');
    if (modifier) await page.keyboard.down(modifier);
    try {
      await page.mouse.click(clickForText.x, clickForText.y);
    } finally {
      if (modifier) await page.keyboard.up(modifier);
    }
    await expectRevision(beforeText.project.revision + 1);
    const oldIds = new Set(activePage(beforeText).layers.map((item) => item.id));
    const added = activePage(await state()).layers.find((item) => !oldIds.has(item.id));
    assert.equal(added?.type, 'text');
    closeTo(added.x + added.width / 2, expectedX, modifier ? 1.5 : 0.1);
    const inline = viewport.getByTestId('canvas-inline-text-editor');
    await inline.waitFor();
    await inline.press('Escape');
    await inline.waitFor({ state: 'detached' });
    await viewport.focus();
    await page.keyboard.press('v');
    await undo.click();
    await expectRevision(beforeText.project.revision + 2);
    assert.deepEqual(activePage(await state()).layers, activePage(beforeText).layers);
  }
  await row(mirror.name).click();

  // Keep guides enabled and prove they never ship to either read-only surface.
  const editorMirror = mirrorLayer(scene);
  await editorMirror.waitFor();
  expectColors(await sampleColors(page, editorMirror), colors);
  const originalBox = await editorMirror.boundingBox();
  const renderScale = (await scene.boundingBox()).width / fixture.width;
  await page.getByTestId('arrange-flip-x').click();
  await waitForPredicate(
    page,
    () =>
      document.querySelector('[data-testid="arrange-flip-x"]')?.getAttribute('aria-pressed') ===
      'true',
  );
  assert.equal(await page.getByTestId('ps-layer-scale').inputValue(), '100');
  expectColors(await sampleColors(page, editorMirror), [
    colors[1],
    colors[0],
    colors[3],
    colors[2],
  ]);
  const xFlippedBox = await editorMirror.boundingBox();
  closeTo(
    (xFlippedBox.x - originalBox.x) / renderScale,
    (2 * mirror.pivot.x - 1) * mirror.width,
    0.3,
  );
  closeTo(xFlippedBox.y, originalBox.y, 0.2);
  await page.getByTestId('arrange-flip-y').click();
  await waitForPredicate(
    page,
    () =>
      document.querySelector('[data-testid="arrange-flip-y"]')?.getAttribute('aria-pressed') ===
      'true',
  );
  const mirrored = [...colors].reverse();
  expectColors(await sampleColors(page, editorMirror), mirrored);
  const flippedBox = await editorMirror.boundingBox();
  closeTo(
    (flippedBox.y - originalBox.y) / renderScale,
    (2 * mirror.pivot.y - 1) * mirror.height,
    0.3,
  );
  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((id) => (document.documentElement.dataset.theme = id), theme);
    await page.screenshot({ path: join(run, `editor-${theme}.png`), animations: 'disabled' });
  }
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const preview = page.locator('.app.player-shell');
  await preview.waitFor();
  assert.equal(await preview.getByTestId('canvas-reference-guide').count(), 0);
  assert.equal(await preview.getByTestId('canvas-grid-overlay').count(), 0);
  assert.equal(await preview.getByTestId('canvas-ruler-horizontal').count(), 0);
  expectColors(await sampleColors(page, mirrorLayer(preview)), mirrored);
  await page.screenshot({ path: join(run, 'preview.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  await preview.waitFor({ state: 'detached' });

  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, exportParent);
  const destination = await invoke('work-target', { format: 'directory' });
  assert.equal(destination.ok, true);
  assert.ok(destination.value.token);
  const exported = await invoke('work-export', {
    token: destination.value.token,
    saveFirst: false,
  });
  assert.equal(exported.ok, true);
  assert.equal(await readFile(projectFile, 'utf8'), snapshotFile);
  const bookText = await readFile(join(exported.value.path, 'book.json'), 'utf8');
  assert.doesNotMatch(bookText, /canvasGuide|gridSpacing|rulerVisible|referenceGuide|"locked"/);
  const carried = JSON.parse(bookText)
    .pages.find((entry) => entry.id === original.id)
    .layers.find((entry) => entry.id === mirror.id);
  assert.deepEqual([carried.flipX, carried.flipY, carried.pivot], [true, true, mirror.pivot]);

  reader = await chromium.launch({ channel: process.env.WORK_BROWSER_CHANNEL || 'msedge' });
  const offline = await reader.newContext({
    offline: true,
    viewport: { width: 1200, height: 720 },
  });
  const webPage = await offline.newPage();
  webPage.on('pageerror', (error) => errors.push(error.message));
  await webPage.goto(pathToFileURL(join(exported.value.path, 'index.html')).href);
  await webPage.getByRole('button', { name: '开始阅读', exact: true }).click();
  assert.equal(await webPage.getByTestId('canvas-reference-guide').count(), 0);
  assert.equal(await webPage.getByTestId('canvas-grid-overlay').count(), 0);
  expectColors(await sampleColors(webPage, mirrorLayer(webPage.locator('.player'))), mirrored);
  await webPage.screenshot({ path: join(run, 'offline-reader.png'), animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.log('PASS 标尺参考线与网格、逐级吸附、排版单步撤销、镜像三端像素一致', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png'), animations: 'disabled' }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await reader?.close();
  await close();
}
