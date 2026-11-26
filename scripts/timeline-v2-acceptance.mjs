import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { waitForPredicate } from './lib/electron-harness.mjs';

/**
 * Focused desktop acceptance for the formal page timeline. Run from the project
 * root in a normal desktop session:
 *   node scripts/timeline-v2-acceptance.mjs
 * It copies the sample project, drives the real Electron entry and leaves a
 * screenshot plus the saved project under .agent/runs/20261116-timeline-v2.
 */
const run = resolve('.agent/runs/20261116-timeline-v2', 'acceptance-' + Date.now());
const project = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const fixture = JSON.parse(await readFile(join(project, 'project.json'), 'utf8'));
Object.assign(fixture.pages[0], { layers: [], music: null, voice: null });
await writeFile(join(project, 'project.json'), JSON.stringify(fixture));
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: env.STUDIO_EXECUTABLE || env.STUDIO_ELECTRON_RUNTIME,
  args: [...(env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + project],
  env,
});
try {
  let page;
  for (let index = 0; index < 150 && !page; index += 1) {
    page = app.windows().find((window) => window.url().includes('index.html'));
    if (!page) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  const timeline = page.getByTestId('page-timeline');
  await timeline.waitFor();
  // Show the outer tracks as well as the two tracks anchored to the divider.
  const dockBar = await page.getByTestId('page-h-middle-bar').boundingBox();
  await page.mouse.move(dockBar.x + dockBar.width / 2, dockBar.y + dockBar.height / 2);
  await page.mouse.down();
  await page.mouse.move(dockBar.x + dockBar.width / 2, dockBar.y - 240, { steps: 8 });
  await page.mouse.up();
  const state = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
  const projectState = async () => (await state()).project;
  const currentPage = async () => (await projectState()).pages[0];

  // 1. Default three object and three audio tracks, with numbered heads.
  assert.equal(await page.locator('[data-testid="timeline-object-track-head"]').count(), 3);
  assert.equal(await page.locator('[data-testid="timeline-audio-track-head"]').count(), 3);
  assert.match(await timeline.innerText(), /对象 3[\s\S]*对象 1/);
  assert.match(await timeline.innerText(), /音频 1[\s\S]*音频 3/);

  assert.equal(await timeline.locator('.timeline-controls, .timeline-insert').count(), 0);
  const firstHead = page.getByTestId('timeline-object-track-head').first();
  await firstHead.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '添加对象轨' }).click();
  await page.getByTestId('timeline-object-track-head').nth(3).waitFor();
  await firstHead.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除轨道' }).click();
  await page.getByTestId('timeline-object-track-head').nth(3).waitFor({ state: 'detached' });
  // 2. Add tracks: object at the top, audio at the bottom.
  await page.getByTestId('timeline-object-track-head').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '添加对象轨' }).click();
  await page.getByTestId('timeline-object-track-head').nth(3).waitFor();
  assert.equal(await page.locator('[data-testid="timeline-object-track-head"]').count(), 4);
  assert.match(
    await page.locator('[data-testid="timeline-object-track-head"]').first().innerText(),
    /对象 4/,
  );
  await page.getByTestId('timeline-audio-track-head').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '添加音频轨' }).click();
  await page.getByTestId('timeline-audio-track-head').nth(3).waitFor();
  assert.equal(await page.locator('[data-testid="timeline-audio-track-head"]').count(), 4);
  assert.match(
    await page.locator('[data-testid="timeline-audio-track-head"]').last().innerText(),
    /音频 4/,
  );

  // 3. Keep the four-second playhead and insert text twice; both clips start at
  // 4s, the second finds another track and both get the five-second default.
  const ruler = page.getByTestId('timeline-ruler');
  await ruler.focus();
  await ruler.press('Home');
  for (let index = 0; index < 4; index += 1) await ruler.press('Shift+ArrowRight');
  assert.ok(Math.abs(Number(await ruler.getAttribute('aria-valuenow')) - 4) < 0.05);
  const before = await currentPage();
  await page.locator('button:visible').filter({ hasText: '添加文字' }).first().click();
  await waitForPredicate(
    page,
    (count) =>
      window.studio
        .invoke('state')
        .then((reply) => reply.value.project.pages[0].layers.length > count),
    before.layers.length,
  );
  let pageState = await currentPage();
  const firstText = pageState.layers.find(
    (layer) => !before.layers.some((item) => item.id === layer.id),
  );
  assert.ok(firstText, 'first text inserted');
  assert.ok(Math.abs(firstText.appearAt - 4) < 0.1);
  assert.equal(firstText.duration, 5);
  await page.locator('button:visible').filter({ hasText: '添加文字' }).first().click();
  await waitForPredicate(
    page,
    (count) =>
      window.studio
        .invoke('state')
        .then((reply) => reply.value.project.pages[0].layers.length > count),
    pageState.layers.length,
  );
  pageState = await currentPage();
  const secondText = pageState.layers.find(
    (layer) => !before.layers.some((item) => item.id === layer.id) && layer.id !== firstText.id,
  );
  assert.ok(secondText, 'second text inserted');
  assert.notEqual(secondText.trackId, firstText.trackId);

  // 4. Drag the first clip, trim its right edge, then move it across tracks.
  const clip = page.locator(
    '[data-testid="timeline-object-clip"][data-layer-id="' + firstText.id + '"]',
  );
  await page.getByRole('button', { name: '适应整页' }).click();
  await clip.scrollIntoViewIfNeeded();
  let box = await clip.boundingBox();
  assert.ok(box && box.width > 20);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  pageState = await currentPage();
  const moved = pageState.layers.find((layer) => layer.id === firstText.id);
  assert.ok(moved.appearAt >= firstText.appearAt, 'move keeps or advances the clip');
  assert.equal(moved.duration, 5, 'middle drag keeps the duration');

  await page.getByRole('button', { name: '适应整页' }).click();
  box = await clip.boundingBox();
  const endHandle = clip.locator('.timeline-clip-handle.end');
  const handleBox = await endHandle.boundingBox();
  assert.ok(handleBox && box);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    handleBox.x + handleBox.width / 2 - 50,
    handleBox.y + handleBox.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  pageState = await currentPage();
  const trimmed = pageState.layers.find((layer) => layer.id === firstText.id);
  assert.ok(trimmed.duration < 5, 'right trim shortens the clip without moving its start');

  const rows = page.locator('[data-testid="timeline-object-track"]');
  const targetRow = rows.filter({ hasNot: page.getByTestId('timeline-object-clip') }).first();
  await targetRow.scrollIntoViewIfNeeded();
  const targetBox = await targetRow.boundingBox();
  box = await clip.boundingBox();
  assert.ok(targetBox && box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, targetBox.y + targetBox.height / 2, { steps: 8 });
  await page.mouse.up();
  pageState = await currentPage();
  const dropped = pageState.layers.find((layer) => layer.id === firstText.id);
  assert.notEqual(dropped.trackId, trimmed.trackId, 'cross-track drag changes z-band');
  const targetTrackIndex = pageState.objectTracks.findIndex(
    (track) => track.id === dropped.trackId,
  );
  assert.ok(targetTrackIndex >= 0);

  // 5. Track eye, lock and audio mute affect the workspace/project state.
  const head = page.locator(
    '[data-testid="timeline-object-track-head"][data-track-id="' + dropped.trackId + '"]',
  );
  await head.getByRole('button', { name: /隐藏对象轨/ }).click();
  pageState = await currentPage();
  assert.equal(pageState.objectTracks.find((track) => track.id === dropped.trackId).visible, false);
  assert.equal(await page.locator('.page-stage [data-layer="' + firstText.id + '"]').count(), 0);
  await head.getByRole('button', { name: /显示对象轨/ }).click();
  await head.getByRole('button', { name: /锁定对象轨/ }).click();
  const lockedAt = (await currentPage()).layers.find((layer) => layer.id === firstText.id).appearAt;
  box = await clip.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  assert.equal(
    (await currentPage()).layers.find((layer) => layer.id === firstText.id).appearAt,
    lockedAt,
    'locked track refuses clip moves',
  );
  await head.getByRole('button', { name: /解锁对象轨/ }).click();

  // 6. Drag an audio asset into a generic track, toggle per-clip loop, mute track.
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  const audioAsset = page.locator('.asset-item[draggable="true"]').first();
  const audioName = (await audioAsset.locator('strong').innerText()).trim();
  const audioTrack = page.locator('[data-testid="timeline-audio-track"]').first();
  const audioBox = await audioTrack.boundingBox();
  await audioAsset.dragTo(audioTrack, {
    targetPosition: { x: Math.floor(audioBox.width * 0.4), y: Math.floor(audioBox.height / 2) },
  });
  pageState = await currentPage();
  const projectAsset = (await projectState()).assets.find((asset) => asset.name === audioName);
  const audioClip = pageState.audioClips.find((clip) => clip.assetId === projectAsset?.id);
  assert.ok(audioClip, 'audio clip saved on a track');
  await page
    .locator('[data-testid="timeline-audio-clip"][data-clip-id="' + audioClip.id + '"]')
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: '循环播放片段' }).click();
  assert.equal(
    (await currentPage()).audioClips.find((clip) => clip.id === audioClip.id).loop,
    true,
  );
  await page
    .locator('[data-testid="timeline-audio-track-head"]')
    .first()
    .getByRole('button', { name: /静音音频轨/ })
    .click();
  assert.equal((await currentPage()).audioTracks[0].muted, true);

  // 7. Range bars and the splitter never dirty the project or add undo steps.
  const revision = (await state()).project.revision;
  const playhead = Number(await ruler.getAttribute('aria-valuenow'));
  const range = page.getByTestId('timeline-range-horizontal');
  const rangeBefore = await range.getAttribute('aria-valuetext');
  const rangeEnd = range.locator('.timeline-range-handle.end');
  await rangeEnd.scrollIntoViewIfNeeded();
  const rangeBox = await rangeEnd.boundingBox();
  assert.ok(
    await rangeEnd.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }),
    JSON.stringify(
      await rangeEnd.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return [
          b.toJSON(),
          document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.outerHTML.slice(0, 250),
          innerWidth,
        ];
      }),
    ),
  );
  await page.mouse.move(rangeBox.x + rangeBox.width / 2, rangeBox.y + rangeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rangeBox.x + rangeBox.width / 2 - 60, rangeBox.y + rangeBox.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  assert.notEqual(await range.getAttribute('aria-valuetext'), rangeBefore);
  await page.getByRole('button', { name: '适应整页' }).click();
  assert.equal(Number(await ruler.getAttribute('aria-valuenow')), playhead);
  const objectGroup = page.getByTestId('timeline-object-group');
  const objectHeight = (await objectGroup.boundingBox()).height;
  const divider = page.getByTestId('timeline-divider');
  const dividerBox = await divider.boundingBox();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 2);
  await page.mouse.down();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y - 24, { steps: 5 });
  await page.mouse.up();
  assert.ok((await objectGroup.boundingBox()).height < objectHeight);
  assert.equal((await state()).project.revision, revision);

  // 8. Undo and save round trip include tracks, clips and durations.
  await page.getByTestId('timeline-object-track-head').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '添加对象轨' }).click();
  await page.getByTestId('timeline-object-track-head').nth(4).waitFor();
  const afterAdd = await page.locator('[data-testid="timeline-object-track-head"]').count();
  if (!(await page.getByRole('button', { name: /撤销/ }).first().isVisible()))
    await page.getByRole('tab', { name: '开始', exact: true }).click();
  await page.getByRole('button', { name: /撤销/ }).first().click();
  await page
    .getByTestId('timeline-object-track-head')
    .nth(afterAdd - 1)
    .waitFor({ state: 'detached' });
  assert.equal(
    await page.locator('[data-testid="timeline-object-track-head"]').count(),
    afterAdd - 1,
  );
  // 9. Millisecond time entry, page markers, multi-select and clip menus.
  const timecode = page.getByTestId('timeline-timecode');
  await timecode.fill('00:00:02.375');
  await timecode.press('Enter');
  assert.equal(
    await page.getByTestId('timeline-ruler').getAttribute('aria-valuetext'),
    '00:00:02.375',
  );
  await page.getByTestId('timeline-ruler').press('m');
  await page.locator('[data-marker-id]').first().waitFor();
  const marker = page.locator('[data-marker-id]').first();
  await marker.dblclick();
  await page.getByRole('dialog', { name: '编辑页面标记' }).getByLabel('名称').fill('人物登场');
  await page.getByRole('button', { name: '保存标记' }).click();
  await page.locator('[data-marker-id][title*=人物登场]').waitFor();

  const groupedLayer = page.locator('[data-testid="timeline-object-clip"]').first();
  const groupedAudio = page.locator('[data-testid="timeline-audio-clip"]').first();
  await groupedLayer.click();
  await groupedAudio.click({ modifiers: ['Shift'] });
  await groupedLayer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '编组' }).click();
  let groupedState = await currentPage();
  const layerId = await groupedLayer.getAttribute('data-layer-id');
  const audioId = await groupedAudio.getAttribute('data-clip-id');
  const groupedLayerState = groupedState.layers.find((item) => item.id === layerId);
  const groupedAudioState = groupedState.audioClips.find((item) => item.id === audioId);
  assert.ok(groupedLayerState.groupId);
  assert.equal(groupedLayerState.groupId, groupedAudioState.groupId);
  await groupedLayer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '停用' }).click();
  assert.equal((await currentPage()).layers.find((item) => item.id === layerId).enabled, false);
  await groupedLayer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '启用' }).click();
  assert.equal((await currentPage()).layers.find((item) => item.id === layerId).enabled, true);

  // 10. A grouped drag moves both members by the same delta in one step.
  await page.getByRole('button', { name: '适应整页' }).click();
  const groupLayer = page.locator(
    '[data-testid="timeline-object-clip"][data-layer-id="' + layerId + '"]',
  );
  await groupLayer.scrollIntoViewIfNeeded();
  const beforeGroupDrag = await currentPage();
  const beforeLayerStart = beforeGroupDrag.layers.find((item) => item.id === layerId).appearAt;
  const beforeAudioStart = beforeGroupDrag.audioClips.find((item) => item.id === audioId).startAt;
  let groupBox = await groupLayer.boundingBox();
  assert.ok(groupBox && groupBox.width > 10);
  await page.mouse.move(groupBox.x + groupBox.width / 2, groupBox.y + groupBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(groupBox.x + groupBox.width / 2 + 40, groupBox.y + groupBox.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  const afterGroupDrag = await currentPage();
  const draggedLayer = afterGroupDrag.layers.find((item) => item.id === layerId);
  const draggedAudio = afterGroupDrag.audioClips.find((item) => item.id === audioId);
  assert.ok(draggedLayer.appearAt > beforeLayerStart + 0.01, 'group drag moves the layer');
  assert.ok(
    Math.abs(draggedAudio.startAt - beforeAudioStart - (draggedLayer.appearAt - beforeLayerStart)) <
      0.002,
    'group members keep their spacing',
  );

  // 11. Snap to the page marker, then free-adjust with snapping off.
  const snapMarker = (await currentPage()).markers[0];
  assert.ok(snapMarker, 'the page marker exists');
  const rulerBox = await page.getByTestId('timeline-ruler').boundingBox();
  const rangeText = await page
    .getByTestId('timeline-range-horizontal')
    .getAttribute('aria-valuetext');
  const [viewStart, viewEnd] = rangeText.split(' 至 ').map((value) => parseFloat(value));
  const pxPerSecond = rulerBox.width / (viewEnd - viewStart);
  const audioClipLocator = page.locator(
    '[data-testid="timeline-audio-clip"][data-clip-id="' + audioId + '"]',
  );
  await audioClipLocator.scrollIntoViewIfNeeded();
  const beforeSnap = (await currentPage()).audioClips.find((item) => item.id === audioId).startAt;
  let snapBox = await audioClipLocator.boundingBox();
  const snapDelta = (snapMarker.at - beforeSnap) * pxPerSecond - 4;
  await page.mouse.move(snapBox.x + snapBox.width / 2, snapBox.y + snapBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(snapBox.x + snapBox.width / 2 + snapDelta, snapBox.y + snapBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  const snappedStart = (await currentPage()).audioClips.find((item) => item.id === audioId).startAt;
  assert.ok(
    Math.abs(snappedStart - snapMarker.at) < 0.001,
    'the clip edge snaps onto the marker: ' + snappedStart + ' vs ' + snapMarker.at,
  );

  await page.getByRole('button', { name: '关闭吸附' }).click();
  snapBox = await audioClipLocator.boundingBox();
  await page.mouse.move(snapBox.x + snapBox.width / 2, snapBox.y + snapBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(snapBox.x + snapBox.width / 2 - 14, snapBox.y + snapBox.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  const freeStart = (await currentPage()).audioClips.find((item) => item.id === audioId).startAt;
  assert.ok(
    Math.abs(freeStart - snapMarker.at) > 0.01,
    'with snapping off the clip moves freely: ' + freeStart,
  );
  await page.getByRole('button', { name: '开启吸附' }).click();

  // 12. Display settings hide and restore the markers without moving them.
  await page.getByTestId('timeline-settings').click();
  const displayMenu = page.getByRole('group', { name: '时间线显示设置' });
  await displayMenu.waitFor();
  await displayMenu.getByLabel('页面标记').uncheck();
  assert.equal(await page.locator('[data-marker-id]').count(), 0);
  await displayMenu.getByLabel('页面标记').check();
  assert.equal(await page.locator('[data-marker-id]').count(), 1);
  assert.equal((await currentPage()).markers[0].at, snapMarker.at);
  await page.keyboard.press('Escape');

  // 13. Copy the group, paste at 8 s and undo the whole paste once.
  await groupLayer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制' }).click();
  await page.getByTestId('timeline-ruler').focus();
  await page.getByTestId('timeline-ruler').press('Home');
  for (let index = 0; index < 8; index += 1)
    await page.getByTestId('timeline-ruler').press('Shift+ArrowRight');
  assert.ok(
    Math.abs(Number(await page.getByTestId('timeline-ruler').getAttribute('aria-valuenow')) - 8) <
      0.05,
  );
  const beforePaste = await currentPage();
  const earliest = Math.min(
    ...beforePaste.layers
      .filter((item) => item.groupId === groupedLayerState.groupId)
      .map((item) => item.appearAt),
    ...beforePaste.audioClips
      .filter((item) => item.groupId === groupedLayerState.groupId)
      .map((item) => item.startAt),
  );
  const sourceLayer = beforePaste.layers.find((item) => item.id === layerId);
  const sourceAudio = beforePaste.audioClips.find((item) => item.id === audioId);
  await page.getByTestId('timeline-object-track-head').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '粘贴' }).click();
  await waitForPredicate(
    page,
    (count) =>
      window.studio
        .invoke('state')
        .then((reply) => reply.value.project.pages[0].layers.length > count),
    beforePaste.layers.length,
  );
  const afterPaste = await currentPage();
  const pastedLayers = afterPaste.layers.filter(
    (item) => !beforePaste.layers.some((other) => other.id === item.id),
  );
  const pastedAudio = afterPaste.audioClips.filter(
    (item) => !beforePaste.audioClips.some((other) => other.id === item.id),
  );
  assert.equal(pastedLayers.length, 1, 'one pasted layer');
  assert.equal(pastedAudio.length, 1, 'one pasted audio clip');
  assert.ok(
    Math.abs(pastedLayers[0].appearAt - (8 + sourceLayer.appearAt - earliest)) < 0.002,
    'the pasted copy keeps its offset from the earliest member',
  );
  assert.ok(
    Math.abs(pastedAudio[0].startAt - (8 + sourceAudio.startAt - earliest)) < 0.002,
    'the pasted audio keeps the group spacing',
  );
  assert.ok(pastedLayers[0].groupId, 'the pasted group gets its own id');
  assert.notEqual(pastedLayers[0].groupId, sourceLayer.groupId);
  await page.getByRole('tab', { name: '开始', exact: true }).click();
  await page.getByRole('tab', { name: '开始', exact: true }).click();
  await page.getByRole('button', { name: /撤销/ }).first().click();
  await waitForPredicate(
    page,
    (count) =>
      window.studio
        .invoke('state')
        .then((reply) => reply.value.project.pages[0].layers.length === count),
    beforePaste.layers.length,
  );
  const undone = await currentPage();
  assert.equal(undone.audioClips.length, beforePaste.audioClips.length);
  assert.equal(
    undone.audioClips.find((item) => item.id === audioId).startAt,
    sourceAudio.startAt,
    'one undo also rolls back the pushed clip',
  );

  // 14. A narrow dock still reaches the tools, the clock and the display menu.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setSize(940, 780);
  });
  await page.waitForTimeout(600);
  const narrowBox = await page.getByTestId('page-timeline').boundingBox();
  assert.ok(narrowBox && narrowBox.width < 560, 'the dock is narrow: ' + JSON.stringify(narrowBox));
  await page.getByTestId('timeline-ruler').focus();
  await page.getByTestId('timeline-ruler').press('Home');
  await page.getByTestId('timeline-play').click();
  await page.getByTestId('timeline-play').click();
  await page.getByTestId('timeline-fit').click();
  await page.getByTestId('timeline-settings').click();
  await page.getByRole('group', { name: '时间线显示设置' }).waitFor();
  await page.keyboard.press('Escape');

  await page.evaluate(() => window.studio.invoke('save'));
  const disk = JSON.parse(await readFile(join(project, 'project.json'), 'utf8'));
  assert.equal(disk.pages[0].objectTracks.length, afterAdd - 1);
  assert.ok(disk.pages[0].audioClips.length >= 1);
  assert.ok(disk.pages[0].layers.some((layer) => layer.duration === 5));

  await page.screenshot({ path: join(run, 'timeline-v2.png') });
  assert.deepEqual(errors, []);
  console.log(
    'PASS timeline v2 tracks, insert, drag/trim, track controls, audio, ranges, ms time,' +
      ' markers, multi-select, grouping, clipboard paste, snapping, display settings,' +
      ' narrow dock and save. ' +
      run,
  );
} finally {
  await app.evaluate(({ app: isolatedApp }) => isolatedApp.exit(0)).catch(() => {});
}
