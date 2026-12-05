import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

async function waitUntil(check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for condition');
}

const dir = resolve('.agent/runs/20261130-page-canvas/acceptance', 'page-canvas-' + Date.now());
const projectDir = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const json = join(projectDir, 'project.json');
const project = JSON.parse(await readFile(json, 'utf8'));
const pageProject = project.pages[0];
const image = pageProject.layers.find((layer) => layer.type === 'image');
const text = pageProject.layers.find((layer) => layer.type === 'text');
pageProject.layers = [image, text];
Object.assign(image, {
  x: 240,
  y: 120,
  width: 320,
  height: 180,
  pivot: { x: 0.5, y: 0.5 },
  appearAt: 0,
  duration: 4,
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.5 },
});
Object.assign(text, {
  x: 120,
  y: 440,
  width: 360,
  height: 90,
  pivot: { x: 0.5, y: 0.5 },
  appearAt: 0,
  duration: 4,
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.5 },
});
await writeFile(json, JSON.stringify(project));

const env = { ...process.env, STUDIO_USER_DATA: join(dir, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const executable = process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME;
const app = await electron.launch({
  ...(executable ? { executablePath: executable } : {}),
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + projectDir],
  env,
});

try {
  let page;
  for (let n = 0; n < 120 && !page; n++) {
    page = app.windows().find((window) => window.url().includes('index.html'));
    if (!page) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();

  const getState = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
  const readImage = (snap) => snap.project.pages[0].layers.find((l) => l.id === image.id);
  const bottom = page.getByTestId('page-h-region-bottom');

  // 1. Switch bottom tab to Effects (PageTimeline unmounted) and verify PageCanvas playback/step/rate.
  await bottom.getByRole('tab', { name: '效果控件', exact: true }).click();
  await page.getByTestId('effects-panel').waitFor();
  await page.getByTestId('page-canvas').waitFor();

  const timecode = page.getByTestId('canvas-timecode');
  assert.equal(await timecode.inputValue(), '00:00:00.000');

  await page.getByTestId('canvas-step-forward').click();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:01.000');

  await page.getByTestId('canvas-step-back').click({ modifiers: ['Shift'] });
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:00.900');

  // Edge-to-edge scrubber drag must reach exact duration and exact 0 without sticking.
  const scrubTrack = await page.getByTestId('canvas-scrubber-track').boundingBox();
  await page.mouse.move(
    scrubTrack.x + scrubTrack.width * 0.5,
    scrubTrack.y + scrubTrack.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    scrubTrack.x + scrubTrack.width + 24,
    scrubTrack.y + scrubTrack.height / 2,
    {
      steps: 4,
    },
  );
  await page.mouse.up();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:06.000');

  await page.mouse.move(
    scrubTrack.x + scrubTrack.width * 0.5,
    scrubTrack.y + scrubTrack.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(scrubTrack.x - 24, scrubTrack.y + scrubTrack.height / 2, { steps: 4 });
  await page.mouse.up();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:00.000');

  // Multi-speed playback rate menu (0.25x .. 4x) + double-click reset to 1x.
  const rateBtn = page.getByTestId('canvas-rate');
  assert.match(await rateBtn.innerText(), /1×/);
  await rateBtn.click();
  await page.getByRole('menuitemradio', { name: '2×', exact: true }).click();
  assert.match(await rateBtn.innerText(), /2×/);

  await page.getByTestId('canvas-play').click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="canvas-timecode"]')?.value !== '00:00:00.000' &&
      document.querySelector('[data-testid="canvas-play"]')?.getAttribute('aria-pressed') ===
        'true',
    null,
    { timeout: 3000 },
  );
  await page.keyboard.press('Space');
  assert.equal(await page.getByTestId('canvas-play').getAttribute('aria-pressed'), 'false');
  await rateBtn.dblclick();
  assert.match(await rateBtn.innerText(), /1×/);
  await page.getByTestId('canvas-jump-start').click();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:00.000');

  // 2. Zoom & hand pan must NOT dirty the project or change revision.
  const beforeView = await getState();
  await page.getByTestId('canvas-zoom-trigger').click();
  await page.getByRole('menuitemradio', { name: '50%', exact: true }).click();
  assert.match(await page.getByTestId('canvas-zoom-trigger').innerText(), /50%/);
  await page.getByTestId('page-tool-hand').click();
  const vpBox = await page.getByTestId('page-canvas-viewport').boundingBox();
  await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(vpBox.x + vpBox.width / 2 + 40, vpBox.y + vpBox.height / 2 + 25, {
    steps: 4,
  });
  await page.mouse.up();
  await page.getByTestId('page-canvas-viewport').press('v');
  await page.getByTestId('canvas-zoom-trigger').click();
  await page.getByRole('menuitemradio', { name: /适配画布/ }).click();
  const afterView = await getState();
  assert.equal(afterView.dirty, beforeView.dirty, 'zoom/pan keeps dirty false');
  assert.equal(afterView.project.revision, beforeView.project.revision, 'zoom/pan keeps revision');

  // 3. Option 1A: dragging exact center of selected layer moves the layer (NOT pivot).
  const imgLoc = page.locator('[data-layer="' + image.id + '"]');
  await imgLoc.click();
  const imgBox = await imgLoc.boundingBox();
  const beforeMove = readImage(await getState());
  await page.mouse.move(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(imgBox.x + imgBox.width / 2 + 30, imgBox.y + imgBox.height / 2 + 12, {
    steps: 5,
  });
  await page.mouse.up();
  await waitUntil(async () => readImage(await getState()).x > beforeMove.x + 10);
  const afterMove = readImage(await getState());
  assert.equal(afterMove.pivot.x, 0.5, 'center drag leaves pivot untouched');
  assert.equal(afterMove.pivot.y, 0.5, 'center drag leaves pivot untouched');

  // 4. Scheme 2: static 8-way resize modifies width/height; animated scale writes scale keyframe.
  const seHandle = await page.getByTestId('canvas-handle-se').boundingBox();
  await page.mouse.move(seHandle.x + seHandle.width / 2, seHandle.y + seHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    seHandle.x + seHandle.width / 2 + 32,
    seHandle.y + seHandle.height / 2 + 18,
    {
      steps: 5,
    },
  );
  await page.mouse.up();
  await waitUntil(async () => readImage(await getState()).width > afterMove.width + 10);
  const afterStaticResize = readImage(await getState());
  assert.equal(afterStaticResize.motion?.scale?.length ?? 0, 0, 'static resize writes no scale kf');

  // Enable scale stopwatch in Effects -> badge appears -> drag SE handle writes scale keyframe.
  await page.getByTestId('stopwatch-scale').click();
  await page.getByTestId('canvas-mode-badge').waitFor();
  assert.equal(await page.getByTestId('canvas-mode-badge').innerText(), '关键帧缩放');
  await page.getByTestId('canvas-step-forward').click();
  const seAnim = await page.getByTestId('canvas-handle-se').boundingBox();
  await page.mouse.move(seAnim.x + seAnim.width / 2, seAnim.y + seAnim.height / 2);
  await page.mouse.down();
  await page.mouse.move(seAnim.x + seAnim.width / 2 + 28, seAnim.y + seAnim.height / 2 + 16, {
    steps: 5,
  });
  await page.mouse.up();
  await waitUntil(async () => (readImage(await getState()).motion?.scale?.length ?? 0) >= 2);
  const afterAnimScale = readImage(await getState());
  assert.equal(
    afterAnimScale.width,
    afterStaticResize.width,
    'animated scale keeps base width intact',
  );

  // Undo animated scale keyframe + stopwatch so static crop tests cleanly.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.getByTestId('canvas-jump-start').click();

  // 5. Rotation handle with Shift snaps to 15-degree increments.
  const rotBox = await page.getByTestId('canvas-rotate-handle').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(rotBox.x + rotBox.width / 2, rotBox.y + rotBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rotBox.x + rotBox.width / 2 + 45, rotBox.y + rotBox.height / 2 + 18, {
    steps: 5,
  });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await waitUntil(async () => (readImage(await getState()).motion?.staticAngle ?? 0) !== 0);
  const rotatedAngle = readImage(await getState()).motion.staticAngle;
  assert.equal(rotatedAngle % 15, 0, 'Shift+rotate snaps to 15 deg: ' + rotatedAngle);
  await page.keyboard.press('Control+z');

  // 6. Anchor Mode (Option 1A) moves pivot + single undo restores.
  await page.getByTestId('page-canvas-viewport').press('g');
  const pivotBox = await page.getByTestId('canvas-pivot-handle').boundingBox();
  await page.mouse.move(pivotBox.x + pivotBox.width / 2, pivotBox.y + pivotBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(pivotBox.x + pivotBox.width / 2 + 30, pivotBox.y + pivotBox.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await waitUntil(async () => readImage(await getState()).pivot.x > 0.55);
  await page.keyboard.press('Control+z');
  await waitUntil(async () => Math.abs(readImage(await getState()).pivot.x - 0.5) < 0.01);
  await page.getByTestId('page-canvas-viewport').press('v');

  // 7. Image Crop Mode updates crop & syncs to Effects, single undo restores.
  await page.getByTestId('page-tool-crop').click();
  const wCrop = await page.getByTestId('canvas-handle-w').boundingBox();
  await page.mouse.move(wCrop.x + wCrop.width / 2, wCrop.y + wCrop.height / 2);
  await page.mouse.down();
  await page.mouse.move(wCrop.x + wCrop.width / 2 + 24, wCrop.y + wCrop.height / 2, { steps: 5 });
  await page.mouse.up();
  await waitUntil(async () => (readImage(await getState()).crop?.x ?? 0) > 0.02);
  assert.equal(readImage(await getState()).crop.enabled, true);
  await page.keyboard.press('Enter');
  await waitUntil(
    async () =>
      (await page.getByTestId('page-canvas').getAttribute('data-active-tool')) === 'select',
  );
  await page.keyboard.press('Control+z');
  await waitUntil(async () => !readImage(await getState()).crop?.enabled);

  // 8. Motion path nodes appear with >=2 position keyframes and dragging node updates keyframe.
  await page.getByTestId('stopwatch-position').click();
  await waitUntil(async () => readImage(await getState()).motion?.translate?.length === 1);
  await page.getByTestId('canvas-step-forward').click();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:01.000');
  await page.getByTestId('canvas-step-forward').click();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:02.000');
  const imgBox2 = await imgLoc.boundingBox();
  await page.mouse.move(imgBox2.x + imgBox2.width / 2, imgBox2.y + imgBox2.height / 2);
  await page.mouse.down();
  await page.mouse.move(imgBox2.x + imgBox2.width / 2 + 80, imgBox2.y + imgBox2.height / 2 - 30, {
    steps: 6,
  });
  await page.mouse.up();
  await waitUntil(async () => (readImage(await getState()).motion?.translate?.length ?? 0) >= 2);
  await page.getByTestId('canvas-motion-node-0').waitFor();
  await page.getByTestId('canvas-motion-node-1').waitFor();

  const beforeNodeDrag = readImage(await getState()).motion.translate[1].x;
  const node1Box = await page.getByTestId('canvas-motion-node-1').boundingBox();
  await page.mouse.move(node1Box.x + node1Box.width / 2, node1Box.y + node1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(node1Box.x + node1Box.width / 2 + 28, node1Box.y + node1Box.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await waitUntil(
    async () => readImage(await getState()).motion.translate[1].x > beforeNodeDrag + 10,
  );

  // 9. Off-window jump pill when seeking past duration (4s -> 5s).
  await page.getByTestId('canvas-jump-end').click();
  await page.getByTestId('canvas-offwindow-pill').waitFor();
  await page.getByRole('button', { name: '跳到出现时刻' }).click();
  await waitUntil(async () => (await timecode.inputValue()) === '00:00:00.000');

  // 10. Keyboard nudge (ArrowRight +1px, Shift+ArrowRight +10px).
  await page.getByTestId('page-canvas-viewport').focus();
  const beforeNudge = readImage(await getState()).motion.translate[0].x;
  const firstNode = page.getByTestId('canvas-motion-node-0');
  const beforeNodeX = (await firstNode.boundingBox()).x;
  await page.keyboard.press('ArrowRight');
  await waitUntil(
    async () =>
      Math.abs(readImage(await getState()).motion.translate[0].x - (beforeNudge + 1)) < 0.01,
  );
  await waitUntil(async () => (await firstNode.boundingBox()).x > beforeNodeX);
  await page.keyboard.press('Shift+ArrowRight');
  await waitUntil(
    async () =>
      Math.abs(readImage(await getState()).motion.translate[0].x - (beforeNudge + 11)) < 0.01,
  );

  // 11. Multi-theme visual screenshots (2 dark + 2 light, settled 200ms) with 1.5x rate active to verify contrast.
  await page.getByTestId('canvas-step-forward').click();
  await page.getByTestId('canvas-rate').click();
  await page.getByRole('menuitemradio', { name: '1.5×', exact: true }).click();
  for (const [themeId, filename] of [
    ['tui-lime', 'canvas-dark-tui-lime.png'],
    ['wuling-jade', 'canvas-dark-wuling-jade.png'],
    ['claude-paper', 'canvas-light-claude-paper.png'],
    ['porcelain-cyan', 'canvas-light-porcelain-cyan.png'],
  ]) {
    await page.evaluate((id) => {
      document.documentElement.dataset.theme = id;
    }, themeId);
    await page.waitForTimeout(220);
    await page.screenshot({ path: join(dir, filename) });
  }
  await page.getByTestId('canvas-rate').dblclick();

  // 12. Locked track blocks canvas drag and displays floating notice.
  const trackId = readImage(await getState()).trackId;
  await page.evaluate(
    async ({ pageId, targetTrackId }) => {
      await window.studio.invoke('command', {
        type: 'track.patch',
        pageId,
        group: 'object',
        trackId: targetTrackId,
        patch: { locked: true },
      });
    },
    { pageId: pageProject.id, targetTrackId: trackId },
  );
  const lockedPos = readImage(await getState()).motion.translate[0].x;
  await page.getByTestId('canvas-jump-start').click();
  const lockedBox = await imgLoc.boundingBox();
  await page.mouse.move(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    lockedBox.x + lockedBox.width / 2 + 40,
    lockedBox.y + lockedBox.height / 2,
    {
      steps: 4,
    },
  );
  await page.mouse.up();
  await page.getByTestId('canvas-notice').waitFor();
  assert.match(await page.getByTestId('canvas-notice').innerText(), /锁定/);
  assert.equal(readImage(await getState()).motion.translate[0].x, lockedPos);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS page-canvas acceptance', dir);
} finally {
  await app.evaluate(({ app: isolated }) => isolated.exit(0)).catch(() => {});
}
