import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-tools-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const project = JSON.parse(await readFile(projectFile, 'utf8'));
const bookPage = project.pages[0];
const image = bookPage.layers.find((layer) => layer.type === 'image');
const audio = project.assets.find((asset) => asset.kind === 'audio');
const audioTrack = (id, locked = false) => ({ id, name: id, muted: false, locked });
const clip = (id, trackId, startAt, duration) => ({
  id,
  trackId,
  startAt,
  duration,
  assetId: audio.id,
  offset: 0.2,
});
bookPage.music = null;
bookPage.voice = null;
bookPage.objectTracks = [{ id: 'tool-object', name: '工具对象', visible: true, locked: false }];
bookPage.audioTracks = [
  audioTrack('tool-main'),
  audioTrack('tool-later'),
  audioTrack('tool-lock', true),
];
bookPage.layers = [
  { ...image, trackId: 'tool-object', appearAt: 0.4, duration: 1, groupId: 'tool-group' },
];
bookPage.audioClips = [
  {
    ...clip('tool-audio', 'tool-main', 2, 0.9),
    groupId: 'tool-group',
    audioEffects: { gainKeyframes: [{ time: 2.6, value: -3 }] },
  },
  clip('tool-future', 'tool-later', 3.5, 0.7),
  clip('tool-locked', 'tool-lock', 2.7, 0.7),
];
await writeFile(projectFile, JSON.stringify(project));

const { app, page, close } = await launchProject(run, projectPath);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const panel = page.getByTestId('page-tools-panel');
const canvas = page.getByTestId('page-canvas-viewport');
const timeline = page.getByTestId('page-timeline');
const audioClip = (host, id) =>
  host.locator(`[data-testid="timeline-audio-clip"][data-clip-id="${id}"]`);
const state = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
const documentPage = async () =>
  (await state()).project.pages.find((item) => item.id === bookPage.id);
const savedClip = async (id) => (await documentPage()).audioClips.find((item) => item.id === id);

async function waitFor(check, label) {
  const end = Date.now() + 7000;
  do {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 40));
  } while (Date.now() < end);
  throw new Error(label);
}

async function enterPage() {
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await panel.waitFor();
  await timeline.waitFor();
}

async function expectTool(host, id) {
  await waitFor(
    async () => (await host.getAttribute('data-active-tool')) === id,
    `工具未切换到 ${id}`,
  );
}

async function hit(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box, 'timeline clip is visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
}

async function drag(point, delta) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + delta, point.y, { steps: 8 });
  await page.mouse.up();
}

async function dockTools(destination) {
  const tab = await hit(page.getByRole('tab', { name: '工具', exact: true }));
  const dock = await hit(destination);
  await page.mouse.move(tab.x, tab.y);
  await page.mouse.down();
  await page.mouse.move(dock.x, dock.y, { steps: 18 });
  await page.mouse.up();
  await destination.getByTestId('page-tools-panel').waitFor();
}

const selected = () =>
  timeline
    .locator('.timeline-clip.selected')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.clipId ?? node.dataset.layerId).sort(),
    );

async function undo() {
  await page.getByRole('button', { name: '撤销', exact: true }).click();
}

try {
  await enterPage();
  for (const tool of [
    'select',
    'track-select',
    'razor',
    'slip',
    'pen',
    'path-shape',
    'crop',
    'hand',
    'text',
  ]) {
    assert.equal(await panel.getByTestId(`page-tool-${tool}`).count(), 1);
  }
  const select = panel.getByTestId('page-tool-select');
  const hand = panel.getByTestId('page-tool-hand');
  for (const [id, key] of [
    ['pen', 'P'],
    ['path-shape', 'U'],
  ]) {
    const button = panel.getByTestId(`page-tool-${id}`);
    assert.equal(await button.isEnabled(), true);
    assert.equal(await button.getAttribute('aria-keyshortcuts'), key);
    assert.equal(await button.getAttribute('data-has-menu'), 'true');
  }
  assert.equal(await select.getAttribute('aria-pressed'), 'true');
  const first = await select.boundingBox();
  const second = await panel.getByTestId('page-tool-track-select').boundingBox();
  assert.ok(Math.abs(first.width - 32) < 0.1 && Math.abs(first.height - 32) < 0.1);
  assert.ok(Math.abs(first.x - second.x) < 0.1 && first.y < second.y, 'default tools are vertical');
  const divider = page.locator('[data-testid="lab-divider"][data-split-id="split-bottom-tools"]');
  for (let count = 0; count < 5; count++) await divider.press('Shift+ArrowRight');
  await waitFor(async () => {
    const [firstColumn, nextColumn] = await Promise.all([
      select.boundingBox(),
      panel.getByTestId('page-tool-track-select').boundingBox(),
    ]);
    return (
      firstColumn &&
      nextColumn &&
      nextColumn.x > firstColumn.x &&
      Math.abs(firstColumn.y - nextColumn.y) < 0.1
    );
  }, 'tool panel did not reflow into two columns');
  await page.getByRole('button', { name: '面板', exact: true }).click();
  await page.getByTestId('page-h-reset').click();
  await page.keyboard.press('Escape');

  const pristine = await state();
  await hand.click();
  await expectTool(timeline, 'hand');
  await canvas.press('Space');
  const play = page.getByTestId('canvas-play');
  await waitFor(
    async () => (await play.getAttribute('aria-pressed')) === 'true',
    'Space starts playback',
  );
  await canvas.press('Space');
  await waitFor(
    async () => (await play.getAttribute('aria-pressed')) === 'false',
    'Space pauses playback',
  );
  await canvas.press('v');
  await expectTool(timeline, 'select');
  assert.equal((await state()).project.revision, pristine.project.revision);
  assert.equal((await state()).dirty, pristine.dirty);

  await page.getByTestId('timeline-fit').click();
  const mainClip = audioClip(timeline, 'tool-audio');
  const ruler = timeline.getByTestId('timeline-ruler');
  await timeline
    .getByTestId('timeline-object-track')
    .first()
    .click({ position: { x: 2, y: 5 } });
  assert.deepEqual(await selected(), [], 'the select tool leaves an empty lane unselected');
  await mainClip.press('Space');
  await waitFor(
    async () => (await play.getAttribute('aria-pressed')) === 'true',
    'Space also plays from a focused clip',
  );
  await mainClip.press('Space');
  await waitFor(
    async () => (await play.getAttribute('aria-pressed')) === 'false',
    'Space pauses from a focused clip',
  );
  await ruler.press('a');
  await expectTool(timeline, 'track-select');
  await mainClip.click();
  assert.deepEqual(await selected(), [image.id, 'tool-audio', 'tool-future'].sort());
  await ruler.press('Shift+a');
  await expectTool(timeline, 'track-select-current');
  await mainClip.click();
  assert.deepEqual(await selected(), [image.id, 'tool-audio'].sort());
  const beforeMove = (await state()).project.revision;
  const movePoint = await hit(mainClip);
  await drag(movePoint, movePoint.width / 3);
  await waitFor(async () => (await savedClip('tool-audio')).startAt > 2, 'group did not move');
  const movedPage = await documentPage();
  const moved = movedPage.audioClips.find((item) => item.id === 'tool-audio');
  const companion = movedPage.layers.find((item) => item.id === image.id);
  assert.ok(Math.abs(moved.startAt - 2 - (companion.appearAt - 0.4)) < 0.002);
  assert.equal((await savedClip('tool-future')).startAt, 3.5);
  assert.equal((await state()).project.revision, beforeMove + 1);
  await undo();
  await waitFor(
    async () => (await savedClip('tool-audio')).startAt === 2,
    'one undo restores group',
  );

  await ruler.press('c');
  await expectTool(timeline, 'razor');
  const beforeRazor = (await state()).project.revision;
  const objectClip = timeline.locator(
    `[data-testid="timeline-object-clip"][data-layer-id="${image.id}"]`,
  );
  const objectPoint = await hit(objectClip);
  await drag(objectPoint, objectPoint.width / 3);
  assert.equal(
    (await state()).project.revision,
    beforeRazor,
    'Razor leaves object clips untouched',
  );
  const cutPoint = await hit(mainClip);
  await page.mouse.move(cutPoint.x, cutPoint.y);
  await timeline.getByTestId('timeline-razor-guide').waitFor();
  await page.mouse.click(cutPoint.x, cutPoint.y);
  await waitFor(async () => (await documentPage()).audioClips.length === 4, 'razor did not cut');
  const cut = (await documentPage()).audioClips.filter((item) => item.trackId === 'tool-main');
  assert.equal(cut.length, 2);
  assert.ok(Math.abs(cut[1].startAt - 2.45) <= 0.035, 'cut followed the pointer');
  assert.equal((await state()).project.revision, beforeRazor + 1);
  await undo();
  await waitFor(
    async () => (await documentPage()).audioClips.length === 3,
    'one undo restores cut',
  );

  await ruler.press('y');
  await expectTool(timeline, 'slip');
  const beforeSlip = (await state()).project.revision;
  const originalClip = await savedClip('tool-audio');
  const slipPoint = await hit(mainClip);
  await drag(slipPoint, slipPoint.width / 4);
  await waitFor(
    async () => (await savedClip('tool-audio')).offset !== originalClip.offset,
    'slip did not change offset',
  );
  const slipped = await savedClip('tool-audio');
  assert.equal(slipped.startAt, originalClip.startAt);
  assert.equal(slipped.duration, originalClip.duration);
  assert.equal(slipped.trackId, originalClip.trackId);
  assert.ok(
    Math.abs(slipped.audioEffects.gainKeyframes[0].time - (2.6 - (slipped.offset - 0.2))) < 0.002,
  );
  assert.equal((await state()).project.revision, beforeSlip + 1);
  await undo();
  await waitFor(
    async () => (await savedClip('tool-audio')).offset === 0.2,
    'one undo restores slip',
  );

  const cancelBase = (await state()).project.revision;
  await page.mouse.move(slipPoint.x, slipPoint.y);
  await page.mouse.down();
  await page.mouse.move(slipPoint.x + slipPoint.width / 4, slipPoint.y, { steps: 5 });
  await page.keyboard.press('v');
  await page.mouse.up();
  await expectTool(timeline, 'select');
  assert.equal((await savedClip('tool-audio')).offset, 0.2);
  assert.equal((await state()).project.revision, cancelBase);

  const childPromise = app.waitForEvent('window');
  await page
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const child = await childPromise;
  child.on('pageerror', (error) => errors.push(error.message));
  await hand.click();
  await expectTool(child.getByTestId('page-timeline'), 'hand');
  await child.getByTestId('timeline-ruler').press('c');
  await expectTool(child.getByTestId('page-timeline'), 'razor');
  assert.equal(await panel.getByTestId('page-tool-razor').getAttribute('aria-pressed'), 'true');
  const beforePathTool = (await state()).project.revision;
  await canvas.press('p');
  await expectTool(child.getByTestId('page-timeline'), 'pen');
  await child.getByTestId('timeline-ruler').press('u');
  await expectTool(panel, 'path-shape');
  await expectTool(child.getByTestId('page-timeline'), 'path-shape');
  assert.equal((await state()).project.revision, beforePathTool);
  await child.getByTestId('timeline-ruler').press('a');
  await expectTool(child.getByTestId('page-timeline'), 'track-select');
  assert.equal(
    await panel.getByTestId('page-tool-track-select').getAttribute('aria-pressed'),
    'true',
  );
  await child.getByRole('button', { name: '回停时间线' }).click();
  await expectTool(timeline, 'track-select');

  const textRevision = (await state()).project.revision;
  await canvas.press('t');
  const scene = page.locator('.page-canvas-stage-anchor .scene');
  const sceneBox = await scene.boundingBox();
  assert.ok(sceneBox, 'canvas scene is visible');
  await page.mouse.click(sceneBox.x + sceneBox.width * 0.65, sceneBox.y + sceneBox.height * 0.6);
  await waitFor(
    async () => (await documentPage()).layers.some((item) => item.type === 'text'),
    'text tool did not add text',
  );
  const createdText = (await documentPage()).layers.find((item) => item.type === 'text');
  assert.ok(Math.abs(createdText.x + createdText.width / 2 - project.width * 0.65) < 8);
  assert.ok(Math.abs(createdText.y + createdText.height / 2 - project.height * 0.6) < 8);
  assert.equal((await state()).project.revision, textRevision + 1);
  await undo();
  await waitFor(async () => (await documentPage()).layers.length === 1, 'one undo removes text');

  const noEdit = (await state()).project.revision;
  await canvas.press('z');
  await page.mouse.click(sceneBox.x + sceneBox.width * 0.5, sceneBox.y + sceneBox.height * 0.5);
  const zoom = page.getByTestId('canvas-zoom-trigger');
  await waitFor(
    async () => /\d+%/.test(await zoom.innerText()),
    'zoom tool did not zoom the canvas',
  );
  const zoomPercent = async () => Number.parseInt(await zoom.innerText(), 10);
  const zoomedIn = await zoomPercent();
  await page.keyboard.down('Alt');
  await page.mouse.click(sceneBox.x + sceneBox.width * 0.5, sceneBox.y + sceneBox.height * 0.5);
  await page.keyboard.up('Alt');
  await waitFor(async () => (await zoomPercent()) < zoomedIn, 'Alt-click did not zoom out');
  const smaller = await zoomPercent();
  const viewport = await canvas.boundingBox();
  assert.ok(viewport, 'canvas viewport is visible');
  await page.mouse.move(viewport.x + viewport.width * 0.4, viewport.y + viewport.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(viewport.x + viewport.width * 0.62, viewport.y + viewport.height * 0.63, {
    steps: 9,
  });
  await page.mouse.up();
  await waitFor(async () => (await zoomPercent()) > smaller, 'drag box did not zoom to its area');
  assert.equal((await state()).project.revision, noEdit);
  await canvas.press('v');
  await expectTool(timeline, 'select');

  await hand.click({ button: 'right' });
  await page.getByTestId('page-tool-zoom').click();
  await expectTool(timeline, 'zoom');
  await canvas.press('v');
  await expectTool(timeline, 'select');

  const handPoint = await hit(hand);
  await page.mouse.move(handPoint.x, handPoint.y);
  await page.mouse.down();
  const zoomItem = page.getByTestId('page-tool-zoom');
  await zoomItem.waitFor();
  await page.mouse.up();
  await zoomItem.waitFor();
  await zoomItem.click();
  await expectTool(timeline, 'zoom');
  await canvas.press('v');
  await expectTool(timeline, 'select');

  await page.locator('.page-canvas-notice').waitFor({ state: 'hidden' });
  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((id) => {
      document.documentElement.dataset.theme = id;
    }, theme);
    await page.screenshot({ path: join(run, `tools-${theme}.png`), animations: 'disabled' });
  }

  const rightDock = page.getByTestId('page-h-region-right').locator('.workspace-panel-group');
  const bottomDock = page.locator('[data-page-leaf="content-bottom"]');
  await dockTools(rightDock);
  await dockTools(bottomDock);
  const middle = page.getByTestId('page-h-middle-bar');
  for (let count = 0; count < 10; count++) await middle.press('Shift+ArrowDown');
  await waitFor(async () => {
    const [panelBox, firstButton, lastButton] = await Promise.all([
      panel.boundingBox(),
      select.boundingBox(),
      panel.getByTestId('page-tool-text').boundingBox(),
    ]);
    return (
      panelBox &&
      panelBox.height < 72 &&
      panelBox.width > panelBox.height &&
      firstButton &&
      lastButton &&
      lastButton.x > firstButton.x &&
      Math.abs(lastButton.y - firstButton.y) < 0.1
    );
  }, 'the short panel did not show one horizontal tool row');
  await page.screenshot({ path: join(run, 'tools-horizontal.png'), animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.log(
    'PASS page tools, group selection, razor, slip/undo/cancel, main/subwindow, text and zoom',
    run,
  );
} finally {
  await close();
}
