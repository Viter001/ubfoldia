import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

/**
 * Real-Electron acceptance for the assets panel and its two drag targets.
 * Covers the panel entry contract, bins/undo, browse preferences, canvas and
 * timeline drops (including the detached timeline), missing/locked refusals,
 * reference-protected deletion, and the narrow/wide container layouts.
 *
 *   node scripts/assets-panel-acceptance.mjs
 */

const RUN = resolve('.agent/runs/20261202-assets', 'acceptance-' + Date.now());
const PROJECT = join(RUN, 'project');
await mkdir(RUN, { recursive: true });
await cp('examples/林间来信', PROJECT, { recursive: true });

const disk = JSON.parse(await readFile(join(PROJECT, 'project.json'), 'utf8'));
const images = disk.assets.filter((asset) => asset.kind === 'image');
const imageA = images[0];
const imageB = images[1];
const audioAssets = disk.assets.filter((asset) => asset.kind === 'audio');
const audioA = audioAssets[0];
const audioB = audioAssets[1];
const BIN_ROLE = 'acceptance-bin-role';
const BIN_MERCHANT = 'acceptance-bin-merchant';
const BIN_SFX = 'acceptance-bin-sfx';
const MISSING_ID = 'acceptance-missing-image';

disk.assetBins = [
  { id: BIN_ROLE, name: '角色', parentId: null },
  { id: BIN_MERCHANT, name: '富商', parentId: BIN_ROLE },
  { id: BIN_SFX, name: '音效', parentId: null },
];
imageA.binId = BIN_MERCHANT;
imageB.binId = BIN_MERCHANT;
audioB.binId = BIN_SFX;
disk.assets.push({
  id: MISSING_ID,
  name: '遗失的插画.png',
  kind: 'image',
  path: 'assets/acceptance-missing-image.png',
  mime: 'image/png',
  width: 640,
  height: 360,
  binId: BIN_MERCHANT,
});
await writeFile(join(PROJECT, 'project.json'), JSON.stringify(disk, null, 2));

async function waitUntil(check, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out waiting for renderer condition');
}

const { app, page, close } = await launchProject(RUN, PROJECT);
try {
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const getState = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
  const getProject = async () => (await getState()).project;
  const getPage = async () => (await getProject()).pages[0];
  const undo = async () => {
    await page.getByRole('button', { name: '撤销', exact: true }).click();
  };
  const openEditor = async () => {
    const node = page.locator('.react-flow__node').first();
    if (await node.isVisible().catch(() => false)) await node.click();
    const edit = page.getByRole('button', { name: /页面编辑/ });
    if (await edit.isVisible().catch(() => false)) await edit.click();
    await page.getByRole('tab', { name: '素材', exact: true }).waitFor();
  };
  const openAssets = async () => {
    await page.getByRole('tab', { name: '素材', exact: true }).click();
    const panel = page.getByTestId('assets-panel');
    await panel.waitFor();
    return panel;
  };

  await page.locator('.react-flow__node').first().waitFor();
  await openEditor();
  let panel = await openAssets();

  // 1. Panel entry contract: agreed testids, Chinese labels and typed rows.
  assert.equal(await panel.getAttribute('aria-label'), '素材库');
  assert.equal(await page.locator('[data-testid="assets-panel"]').count(), 1);
  const binRows = panel.locator('[data-bin-id]');
  assert.ok((await binRows.count()) >= 2, 'fixture bins visible at the root');
  const assetRows = panel.locator('[data-asset-id]');
  assert.ok((await assetRows.count()) >= 3, 'asset rows visible');
  const kinds = await assetRows.evaluateAll((nodes) =>
    [...new Set(nodes.map((node) => node.dataset.kind))].sort(),
  );
  assert.deepEqual(kinds, ['audio', 'image']);
  const chineseLabels = await panel
    .locator('button[aria-label]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  assert.ok(chineseLabels.some((label) => /[\u4e00-\u9fff]/.test(label || '')));
  assert.ok(await panel.getByLabel('搜索素材').count());
  assert.ok(await panel.getByTestId('asset-import').count());
  assert.ok(await panel.getByTestId('asset-import-folder').count());
  assert.ok(await panel.getByTestId('asset-cleanup').count());

  // Searching reaches into nested bins. Audition and filters leave project history intact.
  const baseline = await getState();
  await panel.getByLabel('搜索素材').fill(imageA.name);
  assert.ok(await panel.locator('[data-asset-id="' + imageA.id + '"]').isVisible());
  await panel.getByRole('button', { name: /正在全库筛选/ }).click();
  await panel.getByRole('button', { name: '缺失', exact: true }).click();
  assert.equal(await assetRows.count(), 1);
  assert.equal(await assetRows.first().getAttribute('data-asset-id'), MISSING_ID);
  await panel.getByRole('button', { name: /正在全库筛选/ }).click();
  const auditionRow = panel.locator('[data-asset-id="' + audioA.id + '"]');
  await auditionRow.getByRole('button', { name: '试听', exact: true }).click();
  await auditionRow.getByRole('button', { name: '停止试听', exact: true }).click();
  await auditionRow.getByRole('button', { name: '试听', exact: true }).click();
  await auditionRow.getByRole('button', { name: '停止试听', exact: true }).waitFor();
  await auditionRow.getByRole('button', { name: '试听', exact: true }).waitFor();
  const transport = page.getByTestId('canvas-play');
  await transport.click();
  await auditionRow.click();
  await auditionRow.press('Escape');
  assert.equal(await transport.getAttribute('aria-pressed'), 'true');
  await auditionRow.press('Escape');
  assert.equal(await transport.getAttribute('aria-pressed'), 'false');
  assert.equal(
    await panel.getByRole('button', { name: '缺失', exact: true }).getAttribute('aria-description'),
    '1 个素材',
  );
  const afterAudition = await getState();
  assert.equal(afterAudition.dirty, baseline.dirty);
  assert.equal(afterAudition.canUndo, baseline.canUndo);
  assert.equal(afterAudition.project.revision, baseline.project.revision);
  await panel.screenshot({ path: join(RUN, 'assets-panel-list.png') });
  // 2. Browse preferences are local-only, survive reload and never dirty the project.
  const revisionBefore = (await getProject()).revision;
  await panel.getByRole('button', { name: '缩略图网格' }).click();
  await panel.getByLabel('排序方式').selectOption('name');
  await panel.getByRole('button', { name: '切换排序方向' }).click();
  assert.equal(await panel.locator('.assets-items.grid').count(), 1);
  await waitUntil(async () => {
    const pref = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('ubfoldia.assets.view.v1')),
    );
    return pref?.viewMode === 'grid' && pref?.sortBy === 'name' && pref?.sortDir === 'desc';
  });
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('ubfoldia.assets.view.v1')),
  );
  assert.deepEqual(stored, { viewMode: 'grid', sortBy: 'name', sortDir: 'desc' });
  assert.equal((await getProject()).revision, revisionBefore);
  await page.reload();
  await page.waitForFunction(() => {
    const node = document.querySelector('.react-flow__node');
    const frame = document.querySelector('[data-testid="page-h-frame"]');
    return Boolean(
      (node && node.getClientRects().length) || (frame && frame.getClientRects().length),
    );
  });
  await openEditor();
  panel = await openAssets();
  assert.equal(
    await panel.getByRole('button', { name: '缩略图网格' }).getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(await panel.getByLabel('排序方式').inputValue(), 'name');
  assert.equal((await panel.getByRole('button', { name: '切换排序方向' }).innerText()).trim(), '↓');
  assert.equal((await getProject()).revision, revisionBefore);

  // 3. Narrow left rail uses breadcrumbs, hides the tree and never overflows.
  let panelBox = await panel.boundingBox();
  assert.ok(panelBox.width < 520, 'default left rail is narrow');
  assert.equal(await panel.locator('.assets-tree').isVisible(), false);
  assert.ok(
    await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    'narrow panel has no horizontal overflow',
  );

  await panel.screenshot({ path: join(RUN, 'assets-panel-narrow.png') });

  // 4. Create a bin with one command and one undo.
  const binsBefore = (await getProject()).assetBins.length;
  await panel.getByTestId('asset-bin-add').click();
  await panel.getByLabel('名称', { exact: true }).fill('验收素材箱');
  await panel.getByLabel('名称', { exact: true }).press('Enter');
  await waitUntil(async () => (await getProject()).assetBins.length === binsBefore + 1);
  assert.ok((await panel.innerText()).includes('验收素材箱'));
  await undo();
  await waitUntil(async () => (await getProject()).assetBins.length === binsBefore);

  // 5. Enter a nested bin and drag an asset onto the parent breadcrumb; one undo.
  const crumbs = panel.getByRole('navigation', { name: '素材箱路径' });
  await crumbs.getByRole('button', { name: '全部素材', exact: true }).click();
  await panel.locator('.assets-bin[data-bin-id="' + BIN_ROLE + '"]').dblclick();
  await panel.locator('.assets-bin[data-bin-id="' + BIN_MERCHANT + '"]').dblclick();
  const merchantAsset = panel.locator('[data-asset-id="' + imageB.id + '"]');
  await merchantAsset.waitFor();
  const revisionBeforeMove = (await getProject()).revision;
  await merchantAsset.click({ button: 'right' });
  await panel.getByRole('button', { name: '移动到素材箱' }).click();
  assert.equal(await panel.getByLabel('目标素材箱').inputValue(), BIN_MERCHANT);
  await panel.getByRole('button', { name: '确认移动' }).click();
  assert.equal((await getProject()).revision, revisionBeforeMove);
  await merchantAsset.dragTo(crumbs.getByRole('button', { name: /角色/ }));
  await waitUntil(
    async () =>
      (await getProject()).assets.find((asset) => asset.id === imageB.id).binId === BIN_ROLE,
  );
  await undo();
  await waitUntil(
    async () =>
      (await getProject()).assets.find((asset) => asset.id === imageB.id).binId === BIN_MERCHANT,
  );

  // 6. A referenced asset cannot be removed; the panel lists every page and offers a jump.
  const referenced = panel.locator('[data-asset-id="' + imageA.id + '"]');
  await referenced.click({ button: 'right' });
  let actions = panel.getByRole('group', { name: '素材操作' });
  await actions.getByRole('button', { name: '移出素材库' }).click();
  await actions.getByText(/正被以下页面或全局音频卡引用/).waitFor();
  assert.ok((await actions.getByRole('button', { name: /跳往页面/ }).count()) >= 1);
  await actions.getByRole('button', { name: '关闭操作' }).click();
  assert.ok((await getProject()).assets.some((asset) => asset.id === imageA.id));

  // 7. A missing file is refused by the canvas with the media-missing notice.
  await waitUntil(async () => (await getState()).missing.includes(MISSING_ID));
  const missing = panel.locator('[data-asset-id="' + MISSING_ID + '"]');
  assert.match(await missing.innerText(), /缺失/);
  const viewport = page.getByTestId('page-canvas-viewport');
  let viewportBox = await viewport.boundingBox();
  const layersBeforeMissing = (await getPage()).layers.length;
  await missing.dragTo(viewport, {
    targetPosition: { x: viewportBox.width * 0.5, y: viewportBox.height * 0.5 },
  });
  await page.getByText(/素材文件缺失/).waitFor();
  assert.equal((await getPage()).layers.length, layersBeforeMissing);

  // 8. Image to canvas: hover preview, centre-under-pointer placement and one undo.
  const scene = page.locator('.page-canvas-stage-anchor .scene');
  const sceneBox = await scene.boundingBox();
  viewportBox = await viewport.boundingBox();
  const ratioX = 0.62;
  const ratioY = 0.45;
  const beforeCanvas = await getPage();
  await merchantAsset.scrollIntoViewIfNeeded();
  const thumb = await merchantAsset.locator('.assets-thumb').boundingBox();
  const x = thumb.x + thumb.width / 2,
    y = thumb.y + thumb.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 4 });
  await page.mouse.move(
    viewportBox.x + viewportBox.width * ratioX,
    viewportBox.y + viewportBox.height * ratioY,
    { steps: 16 },
  );
  const preview = page.getByTestId('canvas-drop-preview');
  await preview.waitFor();
  const previewBox = await preview.boundingBox();
  await page.mouse.up();
  await waitUntil(async () => (await getPage()).layers.length === beforeCanvas.layers.length + 1);
  const afterCanvas = await getPage();
  const canvasLayer = afterCanvas.layers.find(
    (layer) => !beforeCanvas.layers.some((item) => item.id === layer.id),
  );
  assert.equal(canvasLayer.assetId, imageB.id);
  const { width: projectWidth, height: projectHeight } = await getProject();
  assert.ok(
    Math.abs(previewBox.width - (canvasLayer.width * sceneBox.width) / projectWidth) < 4,
    'native hover width matches the created layer',
  );
  assert.ok(
    Math.abs(previewBox.height - (canvasLayer.height * sceneBox.height) / projectHeight) < 4,
    'native hover height matches the created layer',
  );
  const pointerPageX =
    ((viewportBox.x + viewportBox.width * ratioX - sceneBox.x) / sceneBox.width) * projectWidth;
  const pointerPageY =
    ((viewportBox.y + viewportBox.height * ratioY - sceneBox.y) / sceneBox.height) * projectHeight;
  assert.ok(Math.abs(canvasLayer.x + canvasLayer.width / 2 - pointerPageX) < 10);
  assert.ok(Math.abs(canvasLayer.y + canvasLayer.height / 2 - pointerPageY) < 10);
  await undo();
  await waitUntil(async () => (await getPage()).layers.length === beforeCanvas.layers.length);

  // 9. Timeline image drop lands on the object track at the playhead; locked tracks refuse.
  await page.getByTestId('timeline-fit').click();
  const clock = page.getByTestId('timeline-timecode');
  await clock.fill('00:00:05.000');
  await clock.press('Enter');
  await waitUntil(
    async () => (await page.getByTestId('canvas-timecode').inputValue()) === '00:00:05.000',
  );
  const playhead = await page.getByTestId('timeline-playhead').boundingBox();
  assert.ok(playhead, 'playhead is visible after fitting the timeline');
  const stateAtFive = await getPage();
  const busyTracks = new Set(
    stateAtFive.layers
      .filter((layer) => {
        const end = layer.duration == null ? Infinity : layer.appearAt + layer.duration;
        return layer.appearAt <= 5 && end > 5;
      })
      .map((layer) => layer.trackId),
  );
  const freeTrack = stateAtFive.objectTracks.find((track) => !busyTracks.has(track.id));
  assert.ok(freeTrack, 'fixture keeps one free object track at 5s');
  let trackRow = page.locator(
    '[data-testid="timeline-object-track"][data-track-id="' + freeTrack.id + '"]',
  );
  let trackBox = await trackRow.boundingBox();
  assert.ok(trackBox, 'target object track row has a box');
  const beforeTimeline = await getPage();
  await merchantAsset.dragTo(trackRow, {
    targetPosition: {
      x: Math.max(2, Math.min(trackBox.width - 2, playhead.x - trackBox.x)),
      y: trackBox.height / 2,
    },
  });
  await waitUntil(async () => (await getPage()).layers.length === beforeTimeline.layers.length + 1);
  const timelineLayer = (await getPage()).layers.find(
    (layer) => !beforeTimeline.layers.some((item) => item.id === layer.id),
  );
  assert.equal(timelineLayer.assetId, imageB.id);
  assert.equal(timelineLayer.trackId, freeTrack.id);
  assert.ok(Math.abs(timelineLayer.appearAt - 5) < 0.2, 'clip starts at the playhead time');
  await undo();
  await waitUntil(async () => (await getPage()).layers.length === beforeTimeline.layers.length);

  const head = page.locator(
    '[data-testid="timeline-object-track-head"][data-track-id="' + freeTrack.id + '"]',
  );
  await head.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '锁定轨道' }).click();
  const layersBeforeLock = (await getPage()).layers.length;
  await merchantAsset.dragTo(trackRow, {
    targetPosition: {
      x: Math.max(2, Math.min(trackBox.width - 2, playhead.x - trackBox.x)),
      y: trackBox.height / 2,
    },
  });
  await page.getByText(/对象轨已锁定/).waitFor();
  assert.equal((await getPage()).layers.length, layersBeforeLock);
  await head.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '解锁轨道' }).click();

  // 10. Audio keeps the existing audio-track drop; the canvas refuses it.
  await crumbs.getByRole('button', { name: '全部素材', exact: true }).click();
  const audioRow = panel.locator('[data-asset-id="' + audioA.id + '"]');
  await audioRow.waitFor();
  const layersBeforeAudio = (await getPage()).layers.length;
  await audioRow.dragTo(viewport, {
    targetPosition: { x: viewportBox.width * 0.4, y: viewportBox.height * 0.4 },
  });
  await page.getByText(/只能把音频素材拖到音频轨/).waitFor();
  assert.equal((await getPage()).layers.length, layersBeforeAudio);
  const audioTrack = page.getByTestId('timeline-audio-track').first();
  const audioTrackBox = await audioTrack.boundingBox();
  const audioBefore = await getPage();
  await audioRow.dragTo(audioTrack, {
    targetPosition: {
      x: Math.max(2, Math.min(audioTrackBox.width - 2, playhead.x - audioTrackBox.x)),
      y: audioTrackBox.height / 2,
    },
  });
  await waitUntil(
    async () => (await getPage()).audioClips.length === audioBefore.audioClips.length + 1,
  );
  const audioClip = (await getPage()).audioClips.find(
    (clip) => !audioBefore.audioClips.some((item) => item.id === clip.id),
  );
  assert.equal(audioClip.assetId, audioA.id);
  assert.equal(audioClip.trackId, (await getPage()).audioTracks[0].id);
  assert.ok(Math.abs(audioClip.startAt - 5) < 0.2, 'audio starts at the playhead time');
  await undo();
  await waitUntil(
    async () => (await getPage()).audioClips.length === audioBefore.audioClips.length,
  );

  // 11. The detached timeline receives the same image drop through its own DOM.
  const bottom = page.getByTestId('page-h-region-bottom');
  const created = app.waitForEvent('window');
  await bottom
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const child = await created;
  child.on('pageerror', (error) => errors.push(error.message));
  await child.getByRole('button', { name: '回停时间线' }).waitFor();
  const beforeDetached = (await getPage()).layers.length;
  const dispatched = await child.evaluate(
    ({ assetId, trackId }) => {
      const row = document.querySelector(
        '[data-testid="timeline-object-track"][data-track-id="' + trackId + '"]',
      );
      if (!row) return 'missing-row';
      const transfer = new DataTransfer();
      transfer.setData('application/x-ubfoldia-asset', assetId);
      transfer.setData('application/x-ubfoldia-image', assetId);
      transfer.setData('text/plain', assetId);
      const box = row.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        clientX: box.left + box.width * 0.5,
        clientY: box.top + box.height / 2,
        dataTransfer: transfer,
      };
      row.dispatchEvent(new DragEvent('dragover', init));
      row.dispatchEvent(new DragEvent('drop', init));
      return 'ok';
    },
    { assetId: imageB.id, trackId: freeTrack.id },
  );
  assert.equal(dispatched, 'ok');
  await waitUntil(async () => (await getPage()).layers.length === beforeDetached + 1);
  await undo();
  await waitUntil(async () => (await getPage()).layers.length === beforeDetached);
  await child.getByRole('button', { name: '回停时间线' }).click();
  await page.getByTestId('page-timeline').waitFor();

  // 12. Deleting a non-empty bin lifts its assets to the parent; one undo restores both.
  await crumbs.getByRole('button', { name: '全部素材', exact: true }).click();
  await panel.locator('.assets-bin[data-bin-id="' + BIN_SFX + '"]').click({ button: 'right' });
  actions = panel.getByRole('group', { name: '素材操作' });
  await actions.getByRole('button', { name: '删除素材箱' }).click();
  await actions.getByRole('button', { name: '确认删除素材箱' }).click();
  await waitUntil(async () => !(await getProject()).assetBins.some((bin) => bin.id === BIN_SFX));
  assert.equal(
    (await getProject()).assets.find((asset) => asset.id === audioB.id).binId ?? null,
    null,
  );
  await undo();
  await waitUntil(async () => (await getProject()).assetBins.some((bin) => bin.id === BIN_SFX));
  assert.equal((await getProject()).assets.find((asset) => asset.id === audioB.id).binId, BIN_SFX);

  // 13. Wide container: move the panel to the centre-bottom tab group, tree appears, no overflow.
  await bottom.getByRole('button', { name: '添加分格' }).click();
  await page
    .getByRole('dialog', { name: '添加分格' })
    .getByRole('button', { name: /素材/ })
    .click();
  await bottom.getByRole('tab', { name: '素材', exact: true }).click();
  assert.equal(await page.getByTestId('page-timeline').isVisible(), false);
  await bottom.getByRole('tab', { name: '时间线', exact: true }).click();
  await page.getByTestId('page-timeline').waitFor();
  await bottom.getByRole('tab', { name: '效果控件', exact: true }).click();
  assert.equal(await page.getByTestId('page-timeline').isVisible(), false);
  await bottom.getByRole('tab', { name: '素材', exact: true }).click();
  panel = page.getByTestId('assets-panel');
  await panel.waitFor();
  assert.equal(
    await page.getByTestId('assets-panel').count(),
    1,
    'the panel moved, not duplicated',
  );
  panelBox = await panel.boundingBox();
  assert.ok(panelBox.width >= 520, 'bottom tab group is a wide container');
  assert.equal(await panel.locator('.assets-tree').isVisible(), true);
  assert.ok(
    await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    'wide panel has no horizontal overflow',
  );
  await page.screenshot({ path: join(RUN, 'assets-panel-wide.png') });

  // 14. Keyboard removal is reversible. Renaming a nested bin persists across reopening.
  await panel.getByRole('button', { name: '缺失', exact: true }).click();
  const missingRow = panel.locator('[data-asset-id="' + MISSING_ID + '"]');
  await missingRow.focus();
  await missingRow.press('Delete');
  await panel.getByRole('button', { name: '确认移出素材库' }).click();
  await waitUntil(async () => !(await getProject()).assets.some((a) => a.id === MISSING_ID));
  await undo();
  await missingRow.waitFor();
  await panel.getByRole('button', { name: /正在全库筛选/ }).click();
  await panel.locator('[data-bin-id="' + BIN_ROLE + '"]').dblclick();
  const nestedBin = panel.locator('[data-bin-id="' + BIN_MERCHANT + '"]');
  await nestedBin.focus();
  await nestedBin.press('F2');
  await panel.getByLabel('名称', { exact: true }).fill('富商插画');
  await panel.getByLabel('名称', { exact: true }).press('Enter');
  await waitUntil(
    async () =>
      (await getProject()).assetBins.find((b) => b.id === BIN_MERCHANT)?.name === '富商插画',
  );
  const save = await page.evaluate(() => window.studio.invoke('save'));
  assert.ok(save.ok);
  const saved = JSON.parse(await readFile(join(PROJECT, 'project.json'), 'utf8'));
  assert.equal(saved.assetBins.find((b) => b.id === BIN_MERCHANT).parentId, BIN_ROLE);
  assert.equal(saved.assets.find((a) => a.id === imageA.id).binId, BIN_MERCHANT);
  const reopened = await page.evaluate(
    (root) => window.studio.invoke('recent-open', root),
    PROJECT,
  );
  assert.ok(reopened.ok);
  assert.equal(
    reopened.value.project.assetBins.find((b) => b.id === BIN_MERCHANT).name,
    '富商插画',
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS assets panel contract, bins/undo, preferences, canvas/timeline drops, ' +
      'detached timeline, missing/locked refusals, reference guard and wide/narrow layout.',
  );
  console.log('Run directory:', RUN);
} catch (error) {
  await page.screenshot({ path: join(RUN, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await close();
}
