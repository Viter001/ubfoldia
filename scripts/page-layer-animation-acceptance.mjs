import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-layer-animation-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
const exportParent = join(run, 'output');
await mkdir(exportParent, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const fixturePage = fixture.pages.find((item) => item.id === fixture.startPageId);
const textLayer = fixturePage.layers.find((item) => item.type === 'text');
const imageLayer = fixturePage.layers.find((item) => item.type === 'image');
assert.ok(textLayer && imageLayer);
Object.assign(textLayer, {
  x: 140,
  y: 140,
  width: 500,
  height: 160,
  text: 'Á山🙂河\n竹水风月',
  fontSize: 54,
  color: '#a51c31',
  appearAt: 0,
  duration: 9,
  effect: { type: 'fade', duration: 2 },
  motion: null,
  opacity: null,
  visible: true,
  enabled: true,
});
Object.assign(imageLayer, {
  x: 740,
  y: 320,
  width: 320,
  height: 220,
  appearAt: 0,
  duration: null,
  effect: { type: 'none', duration: 0.4 },
  crop: { x: 0.1, y: 0.1, width: 0.75, height: 0.7 },
  motion: null,
  opacity: null,
  visible: true,
  enabled: true,
});
fixturePage.layers = [imageLayer, textLayer];
fixturePage.minimumDuration = 12;
fixturePage.markers = [];
fixturePage.audioClips = [];
fixturePage.voice = null;
fixturePage.music = null;
await writeFile(projectFile, JSON.stringify(fixture));
const initialBytes = await readFile(projectFile, 'utf8');

const { app, page, close } = await launchProject(run, projectPath);
const viewport = page.getByTestId('page-canvas-viewport');
const canvas = viewport.locator('.page-canvas-stage-anchor .scene');
const timecode = page.getByTestId('canvas-timecode');
const timeline = page.getByTestId('page-timeline');
const tab = (name) => page.getByRole('tab', { name, exact: true });
const effects = page.getByTestId('effects-panel');
const group = (phase) => effects.getByTestId('effect-animation-' + phase);
const row = (id) => page.locator('[data-testid="ps-layer-row"][data-item-id="' + id + '"]');
const object = (id) =>
  timeline.locator('[data-testid="timeline-object-clip"][data-layer-id="' + id + '"]');
const layerNode = (scope, id) => scope.locator('[data-layer="' + id + '"]');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const redo = page.getByRole('button', { name: '重做', exact: true });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let standalone;

function invoke(key, payload) {
  return page.evaluate(([action, data]) => window.studio.invoke(action, data), [key, payload]);
}
async function state() {
  const result = await invoke('state');
  assert.equal(result.ok, true);
  return result.value;
}
const dataLayer = (value, id) =>
  value.project.pages
    .find((item) => item.id === fixturePage.id)
    .layers.find((item) => item.id === id);
const waitRevision = (revision) =>
  waitForPredicate(
    page,
    async (expected) => (await window.studio.invoke('state')).value.project.revision === expected,
    revision,
  );
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);

async function seek(seconds) {
  const stamp = new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
  await timecode.fill(stamp);
  await timecode.press('Enter');
  await waitForPredicate(
    page,
    (expected) => document.querySelector('[data-testid="canvas-timecode"]').value === expected,
    stamp,
  );
}
async function selectLayer(id) {
  await row(id).getByTestId('ps-layer-name').click();
  await viewport
    .locator('[data-selection-id="' + id + '"]')
    .first()
    .waitFor();
}
async function setDuration(phase, duration) {
  const input = group(phase).getByTestId('effect-animation-' + phase + '-duration');
  await input.fill(String(duration));
  await input.press('Enter');
}
async function patch(id, fields) {
  const result = await invoke('command', {
    type: 'layer.patch',
    pageId: fixturePage.id,
    layerId: id,
    patch: fields,
  });
  assert.equal(result.ok, true, result.error);
}
async function dragDuration(id, phase, secondFraction) {
  const clip = object(id);
  await clip.scrollIntoViewIfNeeded();
  const handle = clip.getByTestId('timeline-object-animation-' + phase + '-handle');
  const handleBox = await handle.boundingBox();
  const clipBox = await clip.boundingBox();
  assert.ok(handleBox && clipBox && clipBox.width > 100);
  const x = handleBox.x + handleBox.width / 2;
  const y = handleBox.y + handleBox.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + clipBox.width * secondFraction, y, { steps: 8 });
  await page.mouse.up();
}
async function visualState(node) {
  return node.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      opacity: Number(computed.opacity),
      transform: computed.transform,
      clipPath: computed.clipPath,
      crop: Boolean(element.querySelector('[data-crop="true"]')),
    };
  });
}
async function visibleUnits(node) {
  return node.locator('[data-text-unit]').evaluateAll((units) =>
    units.map((unit) => ({
      text: unit.textContent,
      visible: Number(getComputedStyle(unit).opacity) > 0.1,
    })),
  );
}
async function countInk(window, node) {
  const png = await node.screenshot({
    animations: 'disabled',
    scale: 'css',
    style: '.page-canvas-overlay, .canvas-guides-layer { visibility: hidden !important; }',
  });
  return window.evaluate(async (encoded) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + encoded;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 140;
    canvas.height = 45;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > pixels[i + 1] + 28 && pixels[i] > pixels[i + 2] + 18) count++;
    }
    return count;
  }, png.toString('base64'));
}

// Test-only clock for the actual preview and reader. Advance the callback
// registered by the product, so both surfaces sample the same authored seconds.
function installFrameClock() {
  const origin = performance.now();
  let now = origin;
  let id = 0;
  const callbacks = new Map();
  window.requestAnimationFrame = (callback) => {
    callbacks.set(++id, callback);
    return id;
  };
  window.cancelAnimationFrame = (key) => callbacks.delete(key);
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  window.hasAnimationFixtureFrame = () => callbacks.size > 0;
  window.advanceAnimationFixture = (seconds) => {
    now = origin + seconds * 1000;
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const callback of pending) callback(now);
  };
}
async function advance(window, seconds) {
  await waitForPredicate(window, () => window.hasAnimationFixtureFrame());
  await window.evaluate((at) => window.advanceAnimationFixture(at), seconds);
}

async function waitForPlayerUnits(window, id, expected) {
  await waitForPredicate(
    window,
    ({ id, expected }) => {
      const layer = document.querySelector('.player [data-layer="' + id + '"]');
      const units = [...(layer?.querySelectorAll('[data-text-unit]') ?? [])];
      const visible = units
        .filter((unit) => Number(getComputedStyle(unit).opacity) > 0.1)
        .map((unit) => unit.textContent);
      return JSON.stringify(visible) === JSON.stringify(expected);
    },
    { id, expected },
  );
}

async function waitForPlayerWipe(window, id, clipPath) {
  await waitForPredicate(
    window,
    ({ id, clipPath }) => {
      const layer = document.querySelector('.player [data-layer="' + id + '"]');
      return layer && getComputedStyle(layer).clipPath === clipPath;
    },
    { id, clipPath },
  );
}

try {
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await viewport.waitFor();
  const editorText = layerNode(canvas, textLayer.id);
  const editorImage = layerNode(canvas, imageLayer.id);
  await seek(1);
  near((await visualState(editorText)).opacity, 0.5, 0.008);
  await selectLayer(textLayer.id);
  await tab('效果控件').click();
  await effects.waitFor();
  await group('enter').waitFor({ timeout: 3000 });
  assert.equal(await effects.locator('[data-effect-group="fade"]').count(), 0);
  const legacy = await state();
  const oldLayer = dataLayer(legacy, textLayer.id);
  assert.equal(oldLayer.enterAnimation, undefined);
  await group('enter').getByRole('button', { name: '逐字浮现', exact: true }).click();
  await waitRevision(legacy.project.revision + 1);
  const migrated = dataLayer(await state(), textLayer.id);
  assert.equal(migrated.enterAnimation.preset, 'typewriter');
  assert.deepEqual(migrated.effect, { type: 'none', duration: 0.4 });
  await undo.click();
  await waitRevision(legacy.project.revision + 2);
  assert.deepEqual(dataLayer(await state(), textLayer.id), oldLayer);
  near((await visualState(editorText)).opacity, 0.5, 0.008);
  await redo.click();
  await waitRevision(legacy.project.revision + 3);
  assert.deepEqual(dataLayer(await state(), textLayer.id), migrated);

  await setDuration('enter', 4);
  await waitRevision(legacy.project.revision + 4);
  const firstTiming = dataLayer(await state(), textLayer.id);
  near(firstTiming.enterAnimation.duration, 4, 0.001);
  await tab('时间线').click();
  await timeline.getByTestId('timeline-fit').click();
  const snap = timeline.getByRole('button', { name: '关闭吸附', exact: true });
  if (await snap.isVisible()) await snap.click();
  await dragDuration(textLayer.id, 'enter', -0.1);
  await waitRevision(legacy.project.revision + 5);
  const trimmed = dataLayer(await state(), textLayer.id);
  assert.ok(trimmed.enterAnimation.duration < firstTiming.enterAnimation.duration - 0.4);
  assert.ok(trimmed.enterAnimation.duration > 1);
  assert.equal(trimmed.appearAt, firstTiming.appearAt);
  assert.equal(trimmed.duration, firstTiming.duration);
  assert.equal(trimmed.trackId, firstTiming.trackId);
  await undo.click();
  await waitRevision(legacy.project.revision + 6);
  assert.deepEqual(dataLayer(await state(), textLayer.id), firstTiming);
  await redo.click();
  await waitRevision(legacy.project.revision + 7);
  await tab('效果控件').click();
  near(
    Number(await group('enter').getByTestId('effect-animation-enter-duration').inputValue()),
    trimmed.enterAnimation.duration,
    0.02,
  );

  // An open tail uses the 12s playback duration, not the end of another clip.
  await selectLayer(imageLayer.id);
  await group('enter').getByRole('button', { name: '弹入', exact: true }).click();
  await waitRevision(legacy.project.revision + 8);
  const pop = dataLayer(await state(), imageLayer.id);
  assert.equal(pop.enterAnimation.preset, 'pop');
  const angle = group('enter').getByTestId('effect-animation-enter-angle');
  await angle.fill('20');
  await angle.press('Enter');
  await waitRevision(legacy.project.revision + 9);
  assert.equal(dataLayer(await state(), imageLayer.id).enterAnimation.angleFrom, 20);
  await group('exit').getByRole('button', { name: /擦除/ }).click();
  await waitRevision(legacy.project.revision + 10);
  const both = dataLayer(await state(), imageLayer.id);
  assert.equal(both.exitAnimation.preset, 'wipe');
  assert.equal(both.duration, null);
  // Verify custom bezier 2x2 inputs stay inside the effects left column without clipping.
  const easingSelect = group('enter').getByTestId('effect-animation-enter-easing');
  await easingSelect.selectOption('bezier');
  await waitRevision(legacy.project.revision + 11);
  const bezierY2 = group('enter').getByTestId('effect-animation-enter-bezier-y2');
  await bezierY2.waitFor();
  const colBox = await effects.locator('.effects-subhead-left').boundingBox();
  const y2Box = await bezierY2.boundingBox();
  assert.ok(colBox && y2Box && y2Box.x + y2Box.width <= colBox.x + colBox.width + 2);
  await page.screenshot({ path: join(run, 'effects-animation-bezier.png') });
  await undo.click();
  await waitRevision(legacy.project.revision + 12);
  await patch(imageLayer.id, {
    exitAnimation: { ...both.exitAnimation, duration: 2, direction: 'right', easing: 'linear' },
  });
  const beforeExitDrag = await state();
  await tab('时间线').click();
  await timeline.getByTestId('timeline-fit').click();
  await dragDuration(imageLayer.id, 'exit', 0.07);
  await waitRevision(beforeExitDrag.project.revision + 1);
  const shortenedExit = dataLayer(await state(), imageLayer.id);
  assert.ok(shortenedExit.exitAnimation.duration < 1.6);
  assert.equal(shortenedExit.duration, null);
  assert.deepEqual(shortenedExit.enterAnimation, both.enterAnimation);
  await undo.click();
  await waitRevision(beforeExitDrag.project.revision + 2);
  const beforeResize = await state();
  assert.deepEqual(
    dataLayer(beforeResize, imageLayer.id),
    dataLayer(beforeExitDrag, imageLayer.id),
  );
  await seek(0);
  assert.notEqual((await visualState(editorImage)).transform, 'none');
  const bounds = viewport.locator(
    '[data-testid="canvas-layer-selection"][data-selection-id="' + imageLayer.id + '"]',
  );
  const baselineFrame = await bounds.getAttribute('points');
  assert.ok(baselineFrame);
  await viewport.getByTestId('canvas-rotate-handle').waitFor();
  const resize = await viewport.getByTestId('canvas-handle-e').boundingBox();
  assert.ok(resize);
  const anchor = { x: resize.x + resize.width / 2, y: resize.y + resize.height / 2 };
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.down();
  await page.mouse.move(anchor.x + 18, anchor.y, { steps: 7 });
  await page.mouse.up();
  await waitRevision(beforeResize.project.revision + 1);
  const resized = dataLayer(await state(), imageLayer.id);
  assert.ok(resized.width > both.width + 18);
  assert.equal(resized.x, both.x);
  assert.deepEqual(resized.enterAnimation, both.enterAnimation);
  await undo.click();
  await waitRevision(beforeResize.project.revision + 2);
  await seek(6);
  assert.equal((await visualState(editorImage)).transform, 'none');
  assert.equal(await bounds.getAttribute('points'), baselineFrame);
  await seek(11);
  const editorWipe = await visualState(editorImage);
  assert.equal(editorWipe.crop, true);
  assert.match(editorWipe.clipPath, /50%/);
  await page.screenshot({ path: join(run, 'open-tail-wipe.png') });

  const beforeLine = await state();
  await patch(textLayer.id, {
    enterAnimation: { preset: 'text-line', duration: 4, easing: 'linear', textSoftness: 0 },
  });
  await waitRevision(beforeLine.project.revision + 1);
  await seek(2.01);
  const lineUnits = await visibleUnits(editorText);
  assert.equal(lineUnits.length, 2);
  assert.deepEqual(
    lineUnits.filter((unit) => unit.visible).map((unit) => unit.text),
    ['Á山🙂河'],
  );
  await undo.click();
  await waitRevision(beforeLine.project.revision + 2);

  const half = trimmed.enterAnimation.duration / 2 + 0.004;
  await seek(half);
  near((await visualState(editorText)).opacity, 1, 0.001);
  const halfUnits = await visibleUnits(editorText);
  assert.equal(halfUnits.length, 8);
  assert.deepEqual(
    halfUnits.filter((unit) => unit.visible).map((unit) => unit.text),
    ['Á', '山', '🙂', '河'],
  );
  const inkAtHalf = await countInk(page, editorText);
  assert.ok(inkAtHalf > 60);
  await page.screenshot({ path: join(run, 'editor-half.png') });
  await seek(5);
  assert.ok((await countInk(page, editorText)) > inkAtHalf * 1.25);

  await page.evaluate(installFrameClock);
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const preview = page.locator('.app.player-shell');
  await preview.waitFor();
  await advance(page, half);
  const expectedText = halfUnits.filter((unit) => unit.visible).map((unit) => unit.text);
  await waitForPlayerUnits(page, textLayer.id, expectedText);
  const previewText = layerNode(preview, textLayer.id);
  assert.deepEqual(await visibleUnits(previewText), halfUnits);
  near(await countInk(page, previewText), inkAtHalf, inkAtHalf * 0.25);
  await page.screenshot({ path: join(run, 'preview-half.png') });
  await advance(page, 11);
  await waitForPlayerWipe(page, imageLayer.id, editorWipe.clipPath);
  assert.deepEqual(await visualState(layerNode(preview, imageLayer.id)), editorWipe);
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
  const exportedPage = book.pages.find((item) => item.id === fixturePage.id);
  const exportedText = exportedPage.layers.find((item) => item.id === textLayer.id);
  assert.deepEqual(exportedText.enterAnimation, trimmed.enterAnimation);
  assert.deepEqual(exportedText.effect, { type: 'none', duration: 0.4 });
  assert.equal(exportedPage.layers.find((item) => item.id === imageLayer.id).duration, null);

  standalone = await chromium.launch({ channel: process.env.WORK_BROWSER_CHANNEL || 'msedge' });
  const reader = await standalone.newPage({
    offline: true,
    viewport: { width: 1280, height: 800 },
  });
  reader.on('pageerror', (error) => errors.push(error.message));
  await reader.goto(pathToFileURL(join(work.value.path, 'index.html')).href);
  await reader.evaluate(installFrameClock);
  await reader.getByRole('button', { name: '开始阅读', exact: true }).click();
  const workScene = reader.locator('.player');
  await workScene.waitFor();
  await advance(reader, half);
  await waitForPlayerUnits(reader, textLayer.id, expectedText);
  const offlineText = layerNode(workScene, textLayer.id);
  assert.deepEqual(await visibleUnits(offlineText), halfUnits);
  near(await countInk(reader, offlineText), inkAtHalf, inkAtHalf * 0.25);
  await reader.screenshot({ path: join(run, 'offline-half.png') });
  await advance(reader, 11);
  await waitForPlayerWipe(reader, imageLayer.id, editorWipe.clipPath);
  assert.deepEqual(await visualState(layerNode(workScene, imageLayer.id)), editorWipe);
  assert.deepEqual(errors, []);
  console.log('PASS 图层进出场、旧淡入迁移、时间线标段、开放尾与三端同帧像素', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png') }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await standalone?.close();
  await close();
}
