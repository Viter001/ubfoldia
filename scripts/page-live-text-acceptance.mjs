import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-live-text-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
const exportParent = join(run, 'output');
await mkdir(exportParent, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const sample = JSON.parse(await readFile(projectFile, 'utf8'));
const firstPage = sample.pages.find((item) => item.id === sample.startPageId);
assert.ok(firstPage);
const legacyText = firstPage.layers.find((item) => item.type === 'text');
assert.ok(legacyText);
Object.assign(legacyText, {
  x: 730,
  y: 520,
  width: 480,
  height: 140,
  appearAt: 0,
  text: '旧工程文字保持可读',
});
for (const layer of firstPage.layers) if (layer.type === 'image') layer.visible = false;
await writeFile(projectFile, JSON.stringify(sample));
const initialBytes = await readFile(projectFile, 'utf8');

const { app, page, close } = await launchProject(run, projectPath);
const viewport = page.getByTestId('page-canvas-viewport');
const scene = viewport.locator('.page-canvas-stage-anchor .scene');
const editor = viewport.getByTestId('canvas-inline-text-editor');
const ghost = viewport.getByTestId('canvas-text-box-draft');
const tools = page.getByTestId('page-tools-panel');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const redo = page.getByRole('button', { name: '重做', exact: true });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let standalone;

function invoke(key, payload) {
  return page.evaluate(([action, data]) => window.studio.invoke(action, data), [key, payload]);
}
async function snapshot() {
  const response = await invoke('state');
  assert.equal(response.ok, true);
  return response.value;
}
const activePage = (state) => state.project.pages.find((item) => item.id === firstPage.id);
const stateLayer = (state, id) => activePage(state).layers.find((item) => item.id === id);
const renderedLayer = (scope, id) => scope.locator(`[data-layer="${id}"]`);
const near = (actual, expected, tolerance = 2) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const waitRevision = (revision) =>
  waitForPredicate(
    page,
    async (expected) => (await window.studio.invoke('state')).value.project.revision === expected,
    revision,
  );

async function canvasPoint(x, y) {
  const box = await scene.boundingBox();
  assert.ok(box);
  return { x: box.x + (x / sample.width) * box.width, y: box.y + (y / sample.height) * box.height };
}

async function expectInlineFocus() {
  await editor.waitFor();
  assert.equal(await editor.evaluate((node) => document.activeElement === node), true);
}

async function newLayerAfter(before) {
  await waitRevision(before.project.revision + 1);
  const ids = new Set(activePage(before).layers.map((item) => item.id));
  const matches = activePage(await snapshot()).layers.filter((item) => !ids.has(item.id));
  assert.equal(matches.length, 1);
  return matches[0];
}

async function toolKey(key) {
  await viewport.focus();
  await page.keyboard.press(key);
}

async function openExisting(id) {
  await toolKey('v');
  const box = await renderedLayer(scene, id).boundingBox();
  assert.ok(box);
  await page.mouse.dblclick(box.x + box.width * 0.22, box.y + box.height * 0.4);
  await expectInlineFocus();
}

async function readLayerPixels(window, layer) {
  const image = await layer.screenshot({
    animations: 'disabled',
    scale: 'css',
    style:
      '.page-canvas-overlay, .canvas-guides-layer, .canvas-grid-overlay { visibility: hidden !important; }',
  });
  return window.evaluate(async (encoded) => {
    await document.fonts.ready;
    const bitmap = new Image();
    bitmap.src = 'data:image/png;base64,' + encoded;
    await bitmap.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
  }, image.toString('base64'));
}

function expectArtwork(pixels) {
  let ink = 0;
  let frame = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    if (r + g + b < 340 || r > g + 40 || b > g + 40) ink++;
    if (Math.abs(r - 244) + Math.abs(g - 227) + Math.abs(b - 165) < 12) frame++;
  }
  assert.ok(ink > 120, `预期有真实艺术字像素，请检查墨迹面积 ${ink}`);
  assert.ok(frame > 500, `预期有真实底框填充，请检查背景面积 ${frame}`);
}

function expectSameArtwork(reference, comparison, name) {
  expectArtwork(comparison);
  const channels = reference.reduce(
    (sum, value, index) => sum + Math.abs(value - comparison[index]),
    0,
  );
  assert.ok(channels / reference.length < 13, `${name} 图层像素与编辑画布差异过大`);
}

try {
  await page
    .locator(`.react-flow__node[data-id="${firstPage.id}"]`)
    .getByRole('button', { name: '编辑页面 ↗', exact: true })
    .click();
  await scene.waitFor();
  const legacySvg = renderedLayer(scene, legacyText.id).locator('svg');
  await legacySvg.waitFor();
  assert.match(await legacySvg.textContent(), /旧工程文字保持可读/);
  const baseline = await snapshot();
  assert.equal(baseline.dirty, false);
  assert.equal(stateLayer(baseline, legacyText.id).textStyle, undefined);

  const point = await canvasPoint(399, 165);
  await toolKey('t');
  await page.mouse.click(point.x, point.y);
  const created = await newLayerAfter(baseline);
  assert.equal(created.type, 'text');
  near(created.width, Math.min(480, sample.width * 0.5), 0.1);
  near(created.x + created.width / 2, 399);
  await expectInlineFocus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '春日', selectionStart: 2, selectionEnd: 2 });
  assert.equal((await snapshot()).project.revision, baseline.project.revision + 1);
  await cdp.send('Input.insertText', { text: '春日' });
  await page.keyboard.press('End');
  await page.keyboard.type('vc ');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('有信从远方而来');
  assert.equal(await viewport.getAttribute('data-active-tool'), 'text');
  assert.equal((await snapshot()).project.revision, baseline.project.revision + 1);
  assert.match(await editor.inputValue(), /春日vc \n有信从远方而来/);
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  assert.equal(await viewport.evaluate((node) => document.activeElement === node), true);
  await waitRevision(baseline.project.revision + 2);
  const committed = stateLayer(await snapshot(), created.id);
  assert.equal(committed.text, '春日vc \n有信从远方而来');
  assert.ok(committed.height > created.height);
  await undo.click();
  await waitRevision(baseline.project.revision + 3);
  assert.equal(stateLayer(await snapshot(), created.id).text, created.text);
  assert.equal(stateLayer(await snapshot(), created.id).height, created.height);
  await redo.click();
  await waitRevision(baseline.project.revision + 4);

  await openExisting(created.id);
  assert.equal(await editor.inputValue(), committed.text);
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  assert.equal((await snapshot()).project.revision, baseline.project.revision + 4);
  await openExisting(created.id);
  await editor.fill('山河来信\n故事从这里开始');
  await editor.press('Control+Enter');
  await editor.waitFor({ state: 'detached' });
  await waitRevision(baseline.project.revision + 5);
  assert.equal(stateLayer(await snapshot(), created.id).text, '山河来信\n故事从这里开始');

  // A draw gesture in the other direction still creates the requested logical box.
  const beforeBox = await snapshot();
  await toolKey('t');
  const lower = await canvasPoint(643, 467);
  const upper = await canvasPoint(322, 315);
  await page.mouse.move(lower.x, lower.y);
  await page.mouse.down();
  await page.mouse.move(upper.x, upper.y, { steps: 9 });
  await ghost.waitFor();
  assert.equal((await snapshot()).project.revision, beforeBox.project.revision);
  await page.screenshot({ path: join(run, 'drawing-text-box.png') });
  await page.mouse.up();
  const box = await newLayerAfter(beforeBox);
  near(box.width, 321, 12);
  near(box.height, 152, 12);
  await expectInlineFocus();
  const wrap = '森林里的朋友写了许多信封，每一封都讲一个走过春夏的故事。';
  await editor.fill(wrap);
  const empty = await canvasPoint(1100, 80);
  await page.mouse.click(empty.x, empty.y);
  await editor.waitFor({ state: 'detached' });
  await waitRevision(beforeBox.project.revision + 2);
  const writtenBox = stateLayer(await snapshot(), box.id);
  assert.equal(writtenBox.text, wrap);
  assert.equal(writtenBox.width, box.width);
  assert.equal(writtenBox.height, box.height);
  assert.ok((await renderedLayer(scene, box.id).locator('svg text').count()) > 1);

  await toolKey('v');
  const boxBody = await canvasPoint(
    writtenBox.x + writtenBox.width * 0.25,
    writtenBox.y + writtenBox.height * 0.45,
  );
  await page.mouse.click(boxBody.x, boxBody.y);
  async function resizeBox(handleId, dx, dy) {
    const handle = page.getByTestId('canvas-handle-' + handleId);
    await handle.waitFor();
    const hit = await handle.boundingBox();
    const scale = (await scene.boundingBox()).width / sample.width;
    const point = { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 };
    await page.keyboard.down('Alt');
    try {
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + dx * scale, point.y + dy * scale, { steps: 9 });
      await page.mouse.up();
    } finally {
      await page.keyboard.up('Alt');
    }
  }
  const beforeResize = await snapshot();
  await resizeBox('e', -70, 0);
  await waitRevision(beforeResize.project.revision + 1);
  const narrowed = stateLayer(await snapshot(), box.id);
  near(narrowed.width, writtenBox.width - 70, 3);
  assert.equal(narrowed.height, writtenBox.height);
  await undo.click();
  await waitRevision(beforeResize.project.revision + 2);
  await resizeBox('se', 50, 35);
  await waitRevision(beforeResize.project.revision + 3);
  const larger = stateLayer(await snapshot(), box.id);
  assert.ok(larger.width >= writtenBox.width + 35 && larger.height >= writtenBox.height + 20);
  await undo.click();
  await waitRevision(beforeResize.project.revision + 4);
  assert.deepEqual(stateLayer(await snapshot(), box.id), writtenBox);

  const beforeVertical = await snapshot();
  await tools.getByTestId('page-tool-text').press('ArrowDown');
  const verticalOption = page.getByTestId('page-tool-text-vertical');
  assert.equal(await verticalOption.isEnabled(), true);
  await verticalOption.click();
  const right = await canvasPoint(1000, 215);
  await page.mouse.click(right.x, right.y);
  const vertical = await newLayerAfter(beforeVertical);
  assert.equal(vertical.textStyle.writingMode, 'vertical');
  await expectInlineFocus();
  await editor.fill('竹林清風\n山川入夢');
  await editor.press('Escape');
  await waitRevision(beforeVertical.project.revision + 2);
  const verticalText = renderedLayer(scene, vertical.id).locator('svg text').first();
  assert.equal(
    await verticalText.evaluate((node) => getComputedStyle(node).writingMode),
    'vertical-rl',
  );

  await toolKey('v');
  const lock = await invoke('command', {
    type: 'layer.patch',
    pageId: firstPage.id,
    layerId: legacyText.id,
    patch: { locked: true },
  });
  assert.equal(lock.ok, true);
  const lockedRevision = (await snapshot()).project.revision;
  const lockedPosition = await canvasPoint(835, 568);
  await page.mouse.dblclick(lockedPosition.x, lockedPosition.y);
  assert.equal(await editor.count(), 0);
  assert.equal((await snapshot()).project.revision, lockedRevision);
  const unlock = await invoke('command', {
    type: 'layer.patch',
    pageId: firstPage.id,
    layerId: legacyText.id,
    patch: { locked: false },
  });
  assert.equal(unlock.ok, true);

  await toolKey('v');
  await page.getByTestId('ps-layer-name').filter({ hasText: created.name }).first().waitFor();
  await openExisting(created.id);
  await editor.press('Escape');
  await editor.waitFor({ state: 'detached' });
  const beforePreset = await snapshot();
  await page.getByRole('button', { name: /鎏金/ }).click();
  await waitRevision(beforePreset.project.revision + 1);
  const preset = stateLayer(await snapshot(), created.id);
  assert.ok(preset.textStyle.presetId);
  assert.ok(preset.textStyle.gradient);
  assert.equal(preset.text, stateLayer(beforePreset, created.id).text);
  assert.equal(preset.fontSize, stateLayer(beforePreset, created.id).fontSize);
  assert.equal(preset.align, stateLayer(beforePreset, created.id).align);
  await undo.click();
  await waitRevision(beforePreset.project.revision + 2);
  assert.deepEqual(stateLayer(await snapshot(), created.id), stateLayer(beforePreset, created.id));

  // Combine fields in one patch so the same authored artwork exercises all SVG stages.
  const look = {
    ...preset.textStyle,
    lineHeight: 1.5,
    fontWeight: 'bold',
    writingMode: 'horizontal',
    strokeColor: '#181e27',
    strokeWidth: 3,
    gradient: {
      angle: 90,
      stops: [
        { offset: 0, color: '#d82e27' },
        { offset: 1, color: '#7560e9' },
      ],
    },
    shadow: { color: '#18212c', blur: 5, offsetX: 5, offsetY: 6 },
    box: {
      fill: '#f4e3a5',
      stroke: '#6a472a',
      strokeWidth: 2,
      radius: 12,
      paddingX: 12,
      paddingY: 6,
    },
  };
  const styled = await invoke('command', {
    type: 'layer.patch',
    pageId: firstPage.id,
    layerId: created.id,
    patch: { textStyle: look, width: 480, height: 145 },
  });
  assert.equal(styled.ok, true);
  const editorArtwork = renderedLayer(scene, created.id);
  const svg = editorArtwork.locator('svg');
  assert.equal(await svg.locator('linearGradient stop').count(), 2);
  assert.ok((await svg.locator('filter').count()) >= 1);
  const outline = await svg
    .locator('text')
    .first()
    .evaluate((node) => ({
      join: getComputedStyle(node).strokeLinejoin,
      order: getComputedStyle(node).paintOrder,
    }));
  assert.equal(outline.join, 'round');
  assert.match(outline.order, /^stroke/);
  const editorPixels = await readLayerPixels(page, editorArtwork);
  expectArtwork(editorPixels);
  await page.screenshot({ path: join(run, 'editor.png') });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'porcelain-cyan';
  });
  await page.screenshot({ path: join(run, 'editor-light.png') });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'tui-lime';
  });

  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const preview = page.locator('.app.player-shell');
  await preview.waitFor();
  assert.equal(await preview.locator('textarea').count(), 0);
  const previewLayer = renderedLayer(preview, created.id);
  expectSameArtwork(editorPixels, await readLayerPixels(page, previewLayer), '预览');
  await page.screenshot({ path: join(run, 'preview.png') });
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  await preview.waitFor({ state: 'detached' });

  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, exportParent);
  const target = await invoke('work-target', { format: 'directory' });
  assert.equal(target.ok, true);
  const work = await invoke('work-export', { token: target.value.token, saveFirst: false });
  assert.equal(work.ok, true);
  assert.equal(await readFile(projectFile, 'utf8'), initialBytes);
  const book = JSON.parse(await readFile(join(work.value.path, 'book.json'), 'utf8'));
  const workPage = book.pages.find((item) => item.id === firstPage.id);
  assert.deepEqual(workPage.layers.find((item) => item.id === created.id).textStyle, look);
  assert.equal(workPage.layers.find((item) => item.id === legacyText.id).textStyle, undefined);
  standalone = await chromium.launch({ channel: process.env.WORK_BROWSER_CHANNEL || 'msedge' });
  const offline = await standalone.newContext({
    offline: true,
    viewport: { width: 1280, height: 800 },
  });
  const reader = await offline.newPage();
  reader.on('pageerror', (error) => errors.push(error.message));
  await reader.goto(pathToFileURL(join(work.value.path, 'index.html')).href);
  await reader.getByRole('button', { name: '开始阅读', exact: true }).click();
  assert.equal(await reader.locator('textarea').count(), 0);
  expectSameArtwork(
    editorPixels,
    await readLayerPixels(reader, renderedLayer(reader.locator('.player'), created.id)),
    '离线阅读器',
  );
  await reader.screenshot({ path: join(run, 'offline-reader.png') });
  assert.deepEqual(errors, []);
  console.log('PASS 文字工具点字与拖框、IME 原位直编、撤销、竖排与艺术字三端实像素', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png') }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await standalone?.close();
  await close();
}
