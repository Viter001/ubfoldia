import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { waitForPredicate } from './lib/electron-harness.mjs';

const dir = resolve('.agent/runs/20261129-effects-panel/acceptance', 'effects-' + Date.now());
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
  x: 250,
  y: 120,
  width: 320,
  height: 180,
  appearAt: 0,
  duration: 4,
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.5 },
});
Object.assign(text, {
  x: 120,
  y: 480,
  appearAt: 0.5,
  duration: 3,
  motion: {
    delay: 0.5,
    duration: 2,
    rotation: [{ at: 0, angle: 12 }],
    translate: [],
    scale: [],
  },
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
    if (!page) await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();

  const bottom = page.getByTestId('page-h-region-bottom');
  const state = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project);
  const readImage = (snapshot) => snapshot.pages[0].layers.find((l) => l.id === image.id);
  const readText = (snapshot) => snapshot.pages[0].layers.find((l) => l.id === text.id);

  // Scenario 1: Center-bottom hosts [时间线 | 效果控件], switch to 效果控件, verify empty/selected states.
  const timelineTab = bottom.getByRole('tab', { name: '时间线', exact: true });
  const effectsTab = bottom.getByRole('tab', { name: '效果控件', exact: true });
  await timelineTab.waitFor();
  await effectsTab.waitFor();
  await effectsTab.click();
  await page.getByTestId('effects-panel').waitFor();

  await page.locator('[data-layer="' + image.id + '"]').click();
  const panel = page.getByTestId('effects-panel');
  assert.equal(await page.getByTestId('effects-write-mode').innerText(), '静态编辑');
  assert.equal(await panel.locator('[data-effect-group="motion"]').count(), 1);
  assert.equal(await panel.locator('[data-effect-group="opacity"]').count(), 1);
  assert.equal(await panel.locator('[data-effect-group="crop"]').count(), 0);
  assert.equal(await panel.locator('[data-effect-group="fade"]').count(), 0);

  // Scenario 2: Stopwatch -> animated mode, row-aligned keyframe, paused canvas drag writes keyframe, undo works.
  await page.getByTestId('stopwatch-position').click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => (reply.value.project.pages[0].layers[0].motion?.translate?.length ?? 0) === 1,
      ),
  );
  assert.equal(await page.getByTestId('effects-write-mode').innerText(), '动画写帧');
  let snapshot = await state();
  assert.equal(readImage(snapshot).x, image.x, 'turning on stopwatch does not move base X');

  // Verify left row and right keyframe center Y alignment (<= 4px).
  const posRowBox = await panel.locator('[data-effect-prop="position"]').boundingBox();
  const firstKf = panel
    .locator('[data-testid="effects-keyframe"][data-property="position"]')
    .first();
  const firstKfBox = await firstKf.boundingBox();
  assert.ok(posRowBox && firstKfBox, 'position row and keyframe marker are visible');
  const rowCenterY = posRowBox.y + posRowBox.height / 2;
  const kfCenterY = firstKfBox.y + firstKfBox.height / 2;
  assert.ok(
    Math.abs(rowCenterY - kfCenterY) <= 4,
    `row/lane aligned within 4px (got ${Math.abs(rowCenterY - kfCenterY).toFixed(2)}px)`,
  );

  // Jump playhead via bottom timecode to 1.0s and drag layer on canvas.
  const tc = page.getByTestId('effects-timecode');
  await tc.click();
  await tc.fill('1');
  await tc.press('Enter');
  await waitForPredicate(page, () => {
    const input = document.querySelector('[data-testid="effects-timecode"]');
    return input && input.value === '00:00:01.000';
  });

  const baseBefore = readImage(await state());
  const layerEl = page.locator('[data-layer="' + image.id + '"]');
  const box = await layerEl.boundingBox();
  assert.ok(box && box.width > 0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 28, box.y + box.height / 2 + 16, { steps: 6 });
  await page.mouse.up();

  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => (reply.value.project.pages[0].layers[0].motion?.translate?.length ?? 0) === 2,
      ),
  );
  const afterDrag = readImage(await state());
  assert.equal(afterDrag.x, baseBefore.x, 'paused keyframe drag keeps base X');
  assert.equal(afterDrag.y, baseBefore.y, 'paused keyframe drag keeps base Y');
  assert.ok(
    afterDrag.motion.translate.some((k) => Math.abs(k.at - 1) < 0.05 && k.x > 0),
    'second keyframe written at playhead 1.0s',
  );

  // Undo canvas drag in one step, then redo so we have 2 keyframes for Scenario 3.
  await page.evaluate(() => window.studio.invoke('undo'));
  assert.equal(
    readImage(await state()).motion.translate.length,
    1,
    'one undo removes dragged frame',
  );
  await page.evaluate(() => window.studio.invoke('redo'));
  assert.equal(readImage(await state()).motion.translate.length, 2, 'redo restores dragged frame');

  // Scenario 3: Keyframe drag retime + right-click easing + Shift multi-select + single undo.
  const secondKf = panel
    .locator('[data-testid="effects-keyframe"][data-property="position"]')
    .nth(1);
  const secondBox = await secondKf.boundingBox();
  assert.ok(secondBox);
  await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y + secondBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    secondBox.x + secondBox.width / 2 + 48,
    secondBox.y + secondBox.height / 2,
    {
      steps: 6,
    },
  );
  await page.mouse.up();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => reply.value.project.pages[0].layers[0].motion.translate[1].at > 1.05),
  );
  const retimedAt = readImage(await state()).motion.translate[1].at;
  assert.ok(retimedAt > 1.05, `keyframe retimed right (${retimedAt})`);

  // Right-click first keyframe -> set ease-in-out.
  await firstKf.click({ button: 'right' });
  await page.getByTestId('effects-kf-menu').waitFor();
  await page.locator('[data-easing-action="ease-in-out"]').click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) =>
          reply.value.project.pages[0].layers[0].motion.translate[0].easing === 'ease-in-out',
      ),
  );
  assert.equal(await firstKf.getAttribute('data-easing'), 'ease-in-out');

  // Add an opacity keyframe at 1.0s, then Shift-select across rows and nudge right with ArrowRight.
  await page.getByTestId('stopwatch-opacity').click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => (reply.value.project.pages[0].layers[0].opacity?.keyframes?.length ?? 0) === 1,
      ),
  );
  const opKf = panel.locator('[data-testid="effects-keyframe"][data-property="opacity"]').first();
  await firstKf.click();
  await opKf.click({ modifiers: ['Shift'] });
  assert.equal(
    await panel.locator('[data-testid="effects-keyframe"][data-selected="true"]').count(),
    2,
  );
  const beforeNudgePos = readImage(await state()).motion.translate[0].at;
  const beforeNudgeOp = readImage(await state()).opacity.keyframes[0].at;
  await panel.press('Shift+ArrowRight');
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => reply.value.project.pages[0].layers[0].motion.translate[0].at > 0.05),
  );
  const nudged = readImage(await state());
  assert.ok(Math.abs(nudged.motion.translate[0].at - (beforeNudgePos + 0.1)) < 0.005);
  assert.ok(Math.abs(nudged.opacity.keyframes[0].at - (beforeNudgeOp + 0.1)) < 0.005);
  await page.evaluate(() => window.studio.invoke('undo'));
  assert.equal(readImage(await state()).motion.translate[0].at, beforeNudgePos);
  assert.equal(readImage(await state()).opacity.keyframes[0].at, beforeNudgeOp);

  // Scenario 4: Non-uniform scale + add Crop + add Fade + verify DOM & save/reopen persistence.
  const uniformScale = page.getByTestId('effects-uniform-scale');
  assert.equal(await uniformScale.isChecked(), true);
  await uniformScale.click();
  await waitForPredicate(
    page,
    async (layerId) => {
      const state = (await window.studio.invoke('state')).value;
      const layer = state.project.pages[0].layers.find((item) => item.id === layerId);
      const checkbox = document.querySelector('[data-testid="effects-uniform-scale"]');
      return layer?.motion?.uniformScale === false && checkbox?.checked === false;
    },
    image.id,
  );
  const scaleXInput = page.getByTestId('effect-scale-x');
  const scaleYInput = page.getByTestId('effect-scale-y');
  await scaleXInput.click();
  await scaleXInput.fill('150');
  await scaleXInput.press('Enter');
  await scaleYInput.click();
  await scaleYInput.fill('80');
  await scaleYInput.press('Enter');
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) =>
          reply.value.project.pages[0].layers[0].motion?.staticScale === 1.5 &&
          reply.value.project.pages[0].layers[0].motion?.staticScaleY === 0.8,
      ),
  );

  // Add Crop and edit left margin to 10%.
  await page.getByTestId('effects-add-effect').click();
  await page.getByRole('menuitem', { name: /裁剪/ }).click();
  await page.getByTestId('effect-crop-left').waitFor();
  const cropLeft = page.getByTestId('effect-crop-left');
  await cropLeft.click();
  await cropLeft.fill('10');
  await cropLeft.press('Enter');
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => Math.abs((reply.value.project.pages[0].layers[0].crop?.x ?? 0) - 0.1) < 0.002,
      ),
  );

  // Add Entry Fade.
  await page.getByTestId('effects-add-effect').click();
  await page.getByRole('menuitem', { name: /进场淡入/ }).click();
  await waitForPredicate(page, () =>
    window.studio.invoke('state').then((reply) => {
      const layer = reply.value.project.pages[0].layers[0];
      return (
        layer.enterAnimation?.preset === 'fade' &&
        layer.effect.type === 'none' &&
        layer.effect.duration === 0.4
      );
    }),
  );

  // Verify canvas renders scale(1.5, 0.8) and crop wrapper.
  const sceneCheck = await page.locator('[data-layer="' + image.id + '"]').evaluate((el) => ({
    transform: el.style.transform,
    hasCrop: Boolean(el.querySelector('[data-crop="true"]')),
  }));
  assert.match(sceneCheck.transform, /scale\(1\.5, 0\.8\)/);
  assert.equal(sceneCheck.hasCrop, true);

  // Scenario 4.5 (Phase 2): Speed & Value Curve Editor, Bezier handle drag, node drag & preset bar.
  await page.getByTestId('curve-toggle-position').click();
  const posGraph = page.getByTestId('effects-graph-position');
  await posGraph.waitFor();
  assert.equal(await posGraph.getAttribute('data-graph-mode'), 'speed');
  assert.match(await page.getByTestId('graph-readout-position').innerText(), /速率：/);

  // Verify curve node X aligns horizontally with upper keyframe diamond (<= 2px).
  const upperKfBox = await firstKf.boundingBox();
  const graphNode0 = posGraph.locator('[data-testid="curve-node"]').first();
  const graphNode0Box = await graphNode0.boundingBox();
  assert.ok(upperKfBox && graphNode0Box, 'upper diamond and curve node are visible');
  const dxAlign = Math.abs(
    upperKfBox.x + upperKfBox.width / 2 - (graphNode0Box.x + graphNode0Box.width / 2),
  );
  assert.ok(
    dxAlign <= 2,
    `curve node aligns horizontally within 2px (got ${dxAlign.toFixed(2)}px)`,
  );

  // Drag P1 Bezier handle right and up in Speed Mode -> custom bezier + single undo/redo.
  const handleP1 = posGraph.locator('[data-testid="curve-handle-p1"]').first();
  const p1Box = await handleP1.boundingBox();
  assert.ok(p1Box, 'P1 Bezier handle is visible');
  await page.mouse.move(p1Box.x + p1Box.width / 2, p1Box.y + p1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(p1Box.x + p1Box.width / 2 + 28, p1Box.y + p1Box.height / 2 - 22, {
    steps: 6,
  });
  await page.mouse.up();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => reply.value.project.pages[0].layers[0].motion.translate[0].easing === 'bezier',
      ),
  );
  const customPosKey = readImage(await state()).motion.translate[0];
  assert.equal(customPosKey.easing, 'bezier');
  assert.ok(Array.isArray(customPosKey.bezier) && customPosKey.bezier.length === 4);
  assert.ok(
    customPosKey.bezier[1] > 0,
    `dragging P1 up raises start speed (y1=${customPosKey.bezier[1]})`,
  );
  await page.evaluate(() => window.studio.invoke('undo'));
  assert.equal(readImage(await state()).motion.translate[0].easing, 'ease-in-out');
  await page.evaluate(() => window.studio.invoke('redo'));
  assert.equal(readImage(await state()).motion.translate[0].easing, 'bezier');

  // Add a 2nd opacity keyframe at 2.0s (40%), open Opacity Value Graph, toggle mode, drag value node & test last-key preset bar.
  await tc.click();
  await tc.fill('2');
  await tc.press('Enter');
  await waitForPredicate(page, () => {
    const input = document.querySelector('[data-testid="effects-timecode"]');
    return input && input.value === '00:00:02.000';
  });
  const opInput = page.getByTestId('effect-opacity');
  await opInput.click();
  await opInput.fill('40');
  await opInput.press('Enter');
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) => (reply.value.project.pages[0].layers[0].opacity?.keyframes?.length ?? 0) === 2,
      ),
  );
  await page.getByTestId('curve-toggle-opacity').click();
  const opGraph = page.getByTestId('effects-graph-opacity');
  await opGraph.waitFor();
  assert.equal(await opGraph.getAttribute('data-graph-mode'), 'value');
  await page.getByTestId('graph-mode-speed-opacity').click();
  assert.equal(await opGraph.getAttribute('data-graph-mode'), 'speed');
  await page.getByTestId('graph-mode-value-opacity').click();
  assert.equal(await opGraph.getAttribute('data-graph-mode'), 'value');

  // Drag 2nd opacity node upward to raise its value, then undo in one step.
  await opGraph.scrollIntoViewIfNeeded();
  const opNode1 = opGraph.locator('[data-testid="curve-node"]').nth(1);
  const opNode1Box = await opNode1.boundingBox();
  assert.ok(opNode1Box);
  await page.mouse.move(opNode1Box.x + opNode1Box.width / 2, opNode1Box.y + opNode1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    opNode1Box.x + opNode1Box.width / 2,
    opNode1Box.y + opNode1Box.height / 2 - 28,
    { steps: 5 },
  );
  await page.mouse.up();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => reply.value.project.pages[0].layers[0].opacity.keyframes[1].value > 0.45),
  );
  await page.evaluate(() => window.studio.invoke('undo'));
  assert.ok(Math.abs(readImage(await state()).opacity.keyframes[1].value - 0.4) < 0.01);

  // Select only last opacity keyframe and click ease-in-out preset -> updates segment 0 owner.
  await opNode1.click();
  await page.getByTestId('graph-preset-opacity-ease-in-out').click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then(
        (reply) =>
          reply.value.project.pages[0].layers[0].opacity.keyframes[0].easing === 'ease-in-out',
      ),
  );
  // Collapse opacity curve and scroll back up so position curve stays cleanly framed in screenshots.
  await page.getByTestId('curve-toggle-opacity').click();
  await posGraph.scrollIntoViewIfNeeded();

  // Capture dark theme screenshots & light theme screenshots with Position speed curve expanded.
  await page.screenshot({ path: join(dir, 'effects-dark-tui-lime.png') });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'wuling-jade';
  });
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: join(dir, 'effects-dark-wuling-jade.png') });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'porcelain-cyan';
  });
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: join(dir, 'effects-light-porcelain-cyan.png') });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'claude-paper';
  });
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: join(dir, 'effects-light-claude-paper.png') });
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });

  // Save and verify persisted project.json fields including custom bezier.
  const saveResult = await page.evaluate(() => window.studio.invoke('save'));
  assert.equal(saveResult.ok, true, 'save succeeds');
  const savedDisk = JSON.parse(await readFile(json, 'utf8'));
  const diskImage = savedDisk.pages[0].layers.find((l) => l.id === image.id);
  assert.equal(diskImage.motion.uniformScale, false);
  assert.equal(diskImage.motion.staticScale, 1.5);
  assert.equal(diskImage.motion.staticScaleY, 0.8);
  assert.equal(diskImage.motion.translate[0].easing, 'bezier');
  assert.ok(Array.isArray(diskImage.motion.translate[0].bezier));
  assert.equal(diskImage.opacity.keyframes[0].easing, 'ease-in-out');
  assert.ok(Math.abs(diskImage.crop.x - 0.1) < 0.002);
  assert.equal(diskImage.enterAnimation.preset, 'fade');
  assert.deepEqual(diskImage.effect, { type: 'none', duration: 0.4 });

  // Scenario 5: Legacy motion.delay > 0 detection + one-click normalize.
  await page.locator('[data-layer="' + text.id + '"]').click();
  await page.getByTestId('effects-legacy-delay').waitFor();
  await page.getByTestId('effects-normalize-delay').click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => reply.value.project.pages[0].layers[1].motion.delay === 0),
  );
  assert.equal(readText(await state()).motion.delay, 0, 'legacy motion delay normalized to 0');

  // Scenario 6: 1000x700 @ 150% zoom layout check + detached timeline coexistence.
  await page.locator('[data-layer="' + image.id + '"]').click();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
    win.setContentSize(1000, 700);
    win.webContents.setZoomFactor(1.5);
  });
  await new Promise((r) => setTimeout(r, 250));
  const overflowCheck = await page.evaluate(() => ({
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelVisible: Boolean(document.querySelector('[data-testid="effects-panel"]')),
  }));
  assert.equal(overflowCheck.panelVisible, true);
  assert.ok(
    overflowCheck.docOverflow <= 2,
    `no horizontal page overflow at 1000px @ 150% (got ${overflowCheck.docOverflow}px)`,
  );
  await page.screenshot({ path: join(dir, 'effects-1000px-150pct.png') });

  // Restore zoom and verify detached timeline keeps center-bottom hosting effects.
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
    win.webContents.setZoomFactor(1);
    win.setContentSize(1280, 800);
  });
  await timelineTab.click();
  await bottom.getByRole('button', { name: '面板操作', exact: true }).click();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState();
  // Effects remains hosted in center-bottom while timeline runs in detached popup.
  await page.getByTestId('effects-panel').waitFor();
  assert.equal(await bottom.getByRole('tab', { name: '效果控件', exact: true }).count(), 1);
  assert.equal(await bottom.getByRole('tab', { name: '时间线', exact: true }).count(), 0);
  await popup.close();
  await timelineTab.waitFor();

  assert.deepEqual(errors, []);
  console.log(
    'PASS PR two-column effects panel (6 scenarios: bottom tabs, stopwatch/drag alignment, retime/easing/multi-select/undo, non-uniform scale/crop/fade persistence, legacy delay, 1000px@150% & detached timeline). ' +
      dir,
  );
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
}
