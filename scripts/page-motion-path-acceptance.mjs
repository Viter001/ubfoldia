import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-motion-path-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
const exportParent = join(run, 'output');
await mkdir(exportParent, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const pageData = fixture.pages.find((item) => item.id === fixture.startPageId);
const image = pageData.layers.find((layer) => layer.type === 'image');
const legacy = pageData.layers.find((layer) => layer.type === 'text');
assert.ok(image && legacy);
Object.assign(image, {
  x: 260,
  y: 315,
  width: 150,
  height: 100,
  appearAt: 0,
  duration: 6,
  pivot: { x: 0.5, y: 0.5 },
  visible: true,
  enabled: true,
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.4 },
});
Object.assign(legacy, {
  x: 930,
  y: 110,
  width: 240,
  height: 100,
  text: '旧工程直线路径',
  appearAt: 0,
  duration: 6,
  motion: {
    delay: 0,
    duration: 2,
    rotation: [],
    scale: [],
    translate: [
      { at: 0, x: 0, y: 0 },
      { at: 2, x: 100, y: 0 },
    ],
  },
  opacity: null,
  effect: { type: 'none', duration: 0.4 },
  visible: true,
  enabled: true,
});
pageData.layers = [image, legacy];
pageData.minimumDuration = 6;
pageData.audioClips = [];
pageData.markers = [];
pageData.music = null;
pageData.voice = null;
await writeFile(projectFile, JSON.stringify(fixture));
const initialBytes = await readFile(projectFile, 'utf8');

const { app, page, close } = await launchProject(run, projectPath);
const viewport = page.getByTestId('page-canvas-viewport');
const scene = viewport.locator('.page-canvas-stage-anchor .scene');
const tools = page.getByTestId('page-tools-panel');
const timecode = page.getByTestId('canvas-timecode');
const row = page.locator('[data-testid="ps-layer-row"][data-item-id="' + image.id + '"]');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const pen = tools.getByTestId('page-tool-pen');
const shape = tools.getByTestId('page-tool-path-shape');
const trackPoint = (index) => viewport.getByTestId('canvas-motion-node-' + index);
const tangent = (side, index) => viewport.getByTestId('canvas-motion-handle-' + side + '-' + index);
const rendered = (root, id) => root.locator('[data-layer="' + id + '"]');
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
const readLayer = (value, id = image.id) =>
  value.project.pages
    .find((item) => item.id === pageData.id)
    .layers.find((layer) => layer.id === id);
const track = (value) => readLayer(value).motion.translate;
const waitRevision = (revision) =>
  waitForPredicate(
    page,
    async (n) => (await window.studio.invoke('state')).value.project.revision === n,
    revision,
  );
const waitTool = (tool) =>
  waitForPredicate(
    page,
    (id) => document.querySelector('[data-testid="page-tools-panel"]').dataset.activeTool === id,
    tool,
    3000,
  );
function near(actual, expected, tolerance = 2) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
}
async function seek(seconds) {
  const expected = new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
  await timecode.fill(expected);
  await timecode.press('Enter');
  await waitForPredicate(
    page,
    (value) => document.querySelector('[data-testid="canvas-timecode"]').value === value,
    expected,
  );
}
async function screen(point) {
  const box = await scene.boundingBox();
  assert.ok(box);
  return {
    x: box.x + (point.x / fixture.width) * box.width,
    y: box.y + (point.y / fixture.height) * box.height,
  };
}
async function center(locator) {
  const box = await locator.boundingBox();
  assert.ok(box);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function click(point) {
  const at = await screen(point);
  await page.mouse.click(at.x, at.y);
}
async function drag(from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}
async function choose(control, variantId) {
  await control.click({ button: 'right' });
  await page.getByTestId(variantId).click();
}
async function setTheme(name, id) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByRole('tab', { name: /外观/ }).click();
  await dialog.locator('.theme-option').filter({ hasText: name }).click();
  await dialog.waitFor({ state: 'hidden' });
  await waitForPredicate(page, (theme) => document.documentElement.dataset.theme === theme, id);
}
function pointsFrom(left, right) {
  return [
    { x: left.x, y: left.y },
    { x: left.x + (left.outHandle?.dx ?? 0), y: left.y + (left.outHandle?.dy ?? 0) },
    { x: right.x + (right.inHandle?.dx ?? 0), y: right.y + (right.inHandle?.dy ?? 0) },
    { x: right.x, y: right.y },
  ];
}
function cubic(points, t) {
  const weights = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t ** 2 * (1 - t), t ** 3];
  return points.reduce(
    (out, p, i) => ({ x: out.x + p.x * weights[i], y: out.y + p.y * weights[i] }),
    { x: 0, y: 0 },
  );
}
function absolute(p, layer = image) {
  return {
    x: p.x + layer.x + layer.pivot.x * layer.width,
    y: p.y + layer.y + layer.pivot.y * layer.height,
  };
}
function dense(points) {
  return Array.from({ length: 321 }, (_, i) => cubic(points, i / 320));
}
function withinShape(point, samples) {
  return Math.min(...samples.map((sample) => Math.hypot(sample.x - point.x, sample.y - point.y)));
}
async function offset(locator) {
  return locator.evaluate((element) => {
    const transform = getComputedStyle(element).transform;
    const matrix =
      transform === 'none' ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
    return [matrix.m41, matrix.m42];
  });
}
async function expectRenderOffset(locator, expected) {
  const deadline = Date.now() + 10000;
  do {
    const actual = await offset(locator);
    if (actual.every((value, index) => Math.abs(value - expected[index]) < 0.015)) return;
    await new Promise((done) => setTimeout(done, 50));
  } while (Date.now() < deadline);
  assert.deepEqual(await offset(locator), expected);
}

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
  window.hasMotionFixtureFrame = () => callbacks.size > 0;
  window.advanceMotionFixture = (seconds) => {
    now = origin + seconds * 1000;
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const callback of pending) callback(now);
  };
}
async function advance(window, seconds) {
  await waitForPredicate(window, () => window.hasMotionFixtureFrame());
  await window.evaluate((at) => window.advanceMotionFixture(at), seconds);
}

try {
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await viewport.waitFor();
  await seek(1);
  assert.deepEqual(await offset(rendered(scene, legacy.id)), [50, 0]);
  const before = await state();
  assert.equal(Object.hasOwn(readLayer(before, legacy.id).motion.translate[0], 'outHandle'), false);
  await seek(0);
  const pathToggle = page.getByTestId('canvas-toggle-path');
  assert.equal(await pathToggle.getAttribute('aria-pressed'), 'true');
  await pathToggle.click();
  assert.equal(await pathToggle.getAttribute('aria-pressed'), 'false');
  await row.getByTestId('ps-layer-name').click();
  await timecode.press('p');
  await waitTool('select');
  await seek(0);
  await viewport.focus();
  await page.keyboard.press('p');
  await waitTool('pen');
  assert.equal(await pen.isEnabled(), true);
  assert.equal((await state()).project.revision, before.project.revision);
  const body = await screen({ x: image.x + 30, y: image.y + 30 });
  await page.mouse.dblclick(body.x, body.y);
  await waitTool('pen');
  assert.equal((await state()).project.revision, before.project.revision);

  const start = { x: 215, y: 190 };
  const end = { x: 610, y: 240 };
  await click(start);
  await waitRevision(before.project.revision + 1);
  await trackPoint(0).waitFor();
  const first = track(await state());
  assert.equal(first.length, 1);
  near(absolute(first[0]).x, start.x);
  near(absolute(first[0]).y, start.y);
  await seek(4);
  const penAnchor = await screen(end);
  const penHandle = await screen({ x: 705, y: 375 });
  await page.keyboard.down('Alt');
  await page.mouse.move(penAnchor.x, penAnchor.y);
  await page.mouse.down();
  await page.mouse.move(penHandle.x, penHandle.y, { steps: 10 });
  await trackPoint(1).waitFor();
  assert.equal((await state()).project.revision, before.project.revision + 1);
  await page.screenshot({ path: join(run, 'pen-drag.png') });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitRevision(before.project.revision + 2);
  const originalCurve = track(await state());
  assert.equal(originalCurve.length, 2);
  assert.ok(Math.abs(originalCurve[1].outHandle.dx) > 50);
  near(originalCurve[1].inHandle.dx, -originalCurve[1].outHandle.dx, 0.01);
  near(originalCurve[1].inHandle.dy, -originalCurve[1].outHandle.dy, 0.01);
  await seek(2);
  const curveOffset = await offset(rendered(scene, image.id));
  assert.ok(absolute({ x: curveOffset[0], y: curveOffset[1] }).y < 208);
  await page.screenshot({ path: join(run, 'pen-curve.png') });

  const sourceControls = pointsFrom(...originalCurve);
  const insertAt = await screen(absolute(cubic(sourceControls, 0.49)));
  await page.mouse.move(insertAt.x, insertAt.y);
  await page.mouse.click(insertAt.x, insertAt.y);
  await waitRevision(before.project.revision + 3);
  const splitTrack = track(await state());
  assert.equal(splitTrack.length, 3);
  assert.ok(splitTrack[1].at > splitTrack[0].at && splitTrack[1].at < splitTrack[2].at);
  const originalPoints = dense(sourceControls);
  const resultPoints = [
    ...dense(pointsFrom(splitTrack[0], splitTrack[1])),
    ...dense(pointsFrom(splitTrack[1], splitTrack[2])),
  ];
  assert.ok(resultPoints.every((point) => withinShape(point, originalPoints) < 1.6));
  await page.screenshot({ path: join(run, 'pen-insert.png') });
  await setTheme('冰瓷青白', 'porcelain-cyan');
  await trackPoint(1).waitFor();
  await tangent('out', 1).waitFor();
  await page.screenshot({ path: join(run, 'pen-insert-light.png') });
  await setTheme('TUI 酸黄', 'tui-lime');

  const middle = await center(trackPoint(1));
  await page.keyboard.down('Alt');
  await page.mouse.click(middle.x, middle.y);
  await page.keyboard.up('Alt');
  await waitRevision(before.project.revision + 4);
  const corner = track(await state())[1];
  assert.ok(!corner.inHandle && !corner.outHandle);
  await choose(pen, 'page-tool-pen-convert');
  await waitTool('pen-convert');
  await trackPoint(1).click();
  await waitRevision(before.project.revision + 5);
  const smooth = track(await state())[1];
  assert.ok(smooth.inHandle && smooth.outHandle);
  await viewport.focus();
  await page.keyboard.press('p');
  await waitTool('pen');
  const handle = await center(tangent('out', 1));
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x + 12, handle.y + 6, { steps: 4 });
  await page.keyboard.down('Alt');
  await page.mouse.move(handle.x + 20, handle.y + 12, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitRevision(before.project.revision + 6);
  assert.deepEqual(track(await state())[1].inHandle, smooth.inHandle);
  assert.notDeepEqual(track(await state())[1].outHandle, smooth.outHandle);
  await undo.click();
  await waitRevision(before.project.revision + 7);
  assert.deepEqual(track(await state())[1], smooth);

  const dragStart = await center(trackPoint(1));
  await page.mouse.move(dragStart.x, dragStart.y);
  await page.mouse.down();
  await page.mouse.move(dragStart.x + 18, dragStart.y + 24, { steps: 4 });
  await page.mouse.move(dragStart.x, dragStart.y, { steps: 4 });
  await page.mouse.up();
  assert.equal((await state()).project.revision, before.project.revision + 7);
  const dragTarget = absolute({ x: smooth.x + 18, y: smooth.y + 24 });
  await drag(dragStart, await screen(dragTarget));
  await waitRevision(before.project.revision + 8);
  const moved = track(await state())[1];
  near(absolute(moved).x, dragTarget.x);
  near(absolute(moved).y, dragTarget.y);
  assert.deepEqual(moved.inHandle, smooth.inHandle);
  assert.deepEqual(moved.outHandle, smooth.outHandle);
  await viewport.focus();
  await page.keyboard.press('Control+z');
  await waitRevision(before.project.revision + 9);
  assert.deepEqual(track(await state())[1], smooth);
  await page.keyboard.press('v');
  await waitTool('select');
  await trackPoint(1).waitFor({ state: 'hidden' });
  assert.equal(await pathToggle.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('p');
  await waitTool('pen');
  await trackPoint(1).waitFor();

  const locked = row.getByTestId('ps-layer-lock');
  await locked.click();
  await lockState(true);
  const beforeLockTrial = await state();
  await click({ x: 500, y: 610 });
  assert.deepEqual(readLayer(await state()), readLayer(beforeLockTrial));
  await viewport.focus();
  await page.keyboard.press('u');
  await waitTool('path-shape');
  await drag(await screen({ x: 250, y: 280 }), await screen({ x: 500, y: 570 }));
  assert.equal((await state()).project.revision, beforeLockTrial.project.revision);
  await viewport.focus();
  await page.keyboard.press('p');
  await waitTool('pen');
  await locked.click();
  await lockState(false);

  const legacyRow = page.locator('[data-testid="ps-layer-row"][data-item-id="' + legacy.id + '"]');
  await legacyRow.getByTestId('ps-layer-name').click({ modifiers: ['Shift'] });
  assert.equal(await row.getAttribute('data-selected'), 'true');
  assert.equal(await legacyRow.getAttribute('data-selected'), 'true');
  const beforeMultiTrial = await state();
  await click({ x: 500, y: 610 });
  assert.equal((await state()).project.revision, beforeMultiTrial.project.revision);
  await row.getByTestId('ps-layer-name').click();
  assert.equal(await legacyRow.getAttribute('data-selected'), 'false');

  await viewport.focus();
  await page.keyboard.press('u');
  await waitTool('path-shape');
  assert.equal(await shape.isEnabled(), true);
  const beforeShape = await state();
  const from = await screen({ x: 660, y: 590 });
  const to = await screen({ x: 375, y: 330 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal((await state()).project.revision, beforeShape.project.revision);
  await viewport.focus();
  await page.keyboard.press('u');
  await waitTool('path-shape');
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await viewport.getByTestId('canvas-motion-shape-draft').waitFor();
  await page.screenshot({ path: join(run, 'ellipse-drag.png') });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await waitRevision(beforeShape.project.revision + 1);
  const ellipse = track(await state());
  assert.equal(ellipse.length, 5);
  near(ellipse[0].x, ellipse[4].x, 0.001);
  near(ellipse[0].y, ellipse[4].y, 0.001);
  const width = Math.max(...ellipse.map((key) => key.x)) - Math.min(...ellipse.map((key) => key.x));
  const height =
    Math.max(...ellipse.map((key) => key.y)) - Math.min(...ellipse.map((key) => key.y));
  near(width, height, 1.5);
  assert.ok(width > 220);
  near(Math.hypot(ellipse[0].outHandle.dx, ellipse[0].outHandle.dy), (width / 2) * 0.55228475, 1);

  await choose(shape, 'page-tool-path-shape-rectangle');
  await waitTool('path-rectangle');
  await page.getByTestId('canvas-guides-menu').click();
  await page.getByRole('menuitem', { name: '中心十字参考线' }).click();
  const verticalGuide = page.locator('[data-testid="canvas-reference-guide"][data-axis="x"]');
  await verticalGuide.waitFor();
  const guideEdit = await screen({ x: fixture.width / 2, y: fixture.height * 0.7 });
  await page.mouse.dblclick(guideEdit.x, guideEdit.y);
  const guideX = Math.round(fixture.width * 0.43);
  const guideInput = page.getByTestId('canvas-guide-position');
  await guideInput.fill(String(guideX));
  await guideInput.press('Enter');
  assert.equal(Number(await verticalGuide.getAttribute('data-position')), guideX);
  assert.equal((await state()).project.revision, beforeShape.project.revision + 1);
  const nearGuide = { x: guideX - 7, y: fixture.height * 0.56 };
  const rectangleStart = await screen({ x: guideX - 175, y: fixture.height * 0.28 });
  await drag(rectangleStart, await screen(nearGuide));
  await waitRevision(beforeShape.project.revision + 2);
  const rectangle = track(await state());
  assert.equal(rectangle.length, 5);
  assert.ok(rectangle.every((key) => !key.inHandle && !key.outHandle));
  near(Math.max(...rectangle.map((key) => absolute(key).x)), guideX, 1.5);
  await page.keyboard.down('Alt');
  await drag(rectangleStart, await screen(nearGuide));
  await page.keyboard.up('Alt');
  await waitRevision(beforeShape.project.revision + 3);
  const unsnapped = track(await state());
  near(Math.max(...unsnapped.map((key) => absolute(key).x)), nearGuide.x, 1.5);
  await undo.click();
  await waitRevision(beforeShape.project.revision + 4);
  assert.deepEqual(track(await state()), rectangle);
  await page.getByTestId('canvas-guides-menu').click();
  await page.getByTestId('canvas-guides-clear').click();
  await choose(shape, 'page-tool-path-shape-arc');
  await waitTool('path-arc');
  await drag(from, to);
  await waitRevision(beforeShape.project.revision + 5);
  const arc = track(await state());
  assert.ok(arc.length >= 3);
  assert.ok(arc[0].x !== arc.at(-1).x && arc.some((key) => key.outHandle));
  await undo.click();
  await waitRevision(beforeShape.project.revision + 6);
  assert.deepEqual(track(await state()), rectangle);
  await undo.click();
  await waitRevision(beforeShape.project.revision + 7);
  assert.deepEqual(track(await state()), ellipse);

  const halfway = Math.round(((ellipse[0].at + ellipse[1].at) / 2) * 1000) / 1000;
  const quarter = ellipse[1].at;
  const editorLayer = rendered(scene, image.id);
  await seek(halfway);
  const interiorOffset = await offset(editorLayer);
  const centerpoint = {
    x: (ellipse[0].x + ellipse[2].x) / 2,
    y: (ellipse[1].y + ellipse[3].y) / 2,
  };
  near(
    Math.hypot(interiorOffset[0] - centerpoint.x, interiorOffset[1] - centerpoint.y),
    width / 2,
    2,
  );
  await page.screenshot({ path: join(run, 'editor-ellipse.png') });
  await seek(quarter);
  const keyOffset = await offset(editorLayer);
  near(keyOffset[0], ellipse[1].x, 0.01);
  near(keyOffset[1], ellipse[1].y, 0.01);

  await page.evaluate(installFrameClock);
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const preview = page.locator('.app.player-shell');
  await preview.waitFor();
  await advance(page, halfway);
  await expectRenderOffset(rendered(preview, image.id), interiorOffset);
  await page.screenshot({ path: join(run, 'preview-ellipse.png') });
  await advance(page, quarter);
  await expectRenderOffset(rendered(preview, image.id), keyOffset);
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
  const exported = book.pages.find((item) => item.id === pageData.id).layers;
  assert.deepEqual(exported.find((item) => item.id === image.id).motion.translate, ellipse);
  assert.deepEqual(
    exported.find((item) => item.id === legacy.id).motion.translate,
    legacy.motion.translate,
  );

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
  await advance(reader, halfway);
  await expectRenderOffset(rendered(workScene, image.id), interiorOffset);
  await reader.screenshot({ path: join(run, 'offline-ellipse.png') });
  await advance(reader, quarter);
  await expectRenderOffset(rendered(workScene, image.id), keyOffset);
  assert.deepEqual(errors, []);
  console.log('PASS 钢笔点画与手柄、保形插点、三种形状、锁定撤销与三端同路径', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png') }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await standalone?.close();
  await close();
}

async function lockState(value) {
  await waitForPredicate(
    page,
    ({ id, locked }) =>
      document
        .querySelector('[data-item-id="' + id + '"] [data-testid="ps-layer-lock"]')
        .getAttribute('aria-pressed') === String(locked),
    { id: image.id, locked: value },
  );
}
