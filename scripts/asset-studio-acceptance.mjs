import assert from 'node:assert/strict';
import { access, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

/**
 * 「素材处理」真实 Electron 验收：三模式接入、处理稿生命周期、素材库两处入口、
 * contentVersion 缓存刷新、清理保护与离开守卫。
 *
 *   node scripts/asset-studio-acceptance.mjs
 */

const RUN = resolve('.agent/runs/20261202-studio', 'acceptance-' + Date.now());
const PROJECT = join(RUN, 'project');
await mkdir(RUN, { recursive: true });
await cp('examples/林间来信', PROJECT, { recursive: true });
const disk = JSON.parse(await readFile(join(PROJECT, 'project.json'), 'utf8'));
const image = disk.assets.find((asset) => asset.kind === 'image');
const audio = disk.assets.find((asset) => asset.kind === 'audio');
if (!image || !audio) throw Error('示例工程缺少图片/音频素材');
// 一张只进入处理稿、不被任何页面引用的原图，用来验证清理保护。
const studioSource = {
  ...image,
  id: 'acceptance-studio-source',
  name: '仅处理稿引用.png',
  path: 'assets/acceptance-studio-source.png',
};
await cp(join(PROJECT, image.path), join(PROJECT, studioSource.path));
disk.assets.push(studioSource);
await writeFile(join(PROJECT, 'project.json'), JSON.stringify(disk, null, 2));
const baseAssetCount = disk.assets.length;

async function waitUntil(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out waiting for condition');
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

const { app, page, close } = await launchProject(RUN, PROJECT);
try {
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const invoke = (action, payload) =>
    page.evaluate(
      async ([name, value]) => (await window.studio.invoke(name, value)) ?? null,
      [action, payload],
    );
  const getState = async () => (await invoke('state')).value;
  const studioList = async () => (await invoke('studio-list')).value;
  const studio = page.locator('section.studio-workspace');
  const frame = page.locator('.studio-frame');
  const paper = studio.locator('.studio-canvas-paper');
  const layerOutline = studio.locator('.studio-canvas-transform-outline');
  const switchTo = async (name) => {
    await page.locator('.workspace-switch').getByRole('button', { name }).click();
  };
  const leftTab = (name) => studio.locator('.studio-tabs').getByRole('button', { name });

  await page.locator('.react-flow__node').first().waitFor();

  // 1. 顶栏四种模式按创作顺序出现，切到素材处理后没有时间线/播控。
  const switchButtons = await page
    .locator('.workspace-switch')
    .getByRole('button')
    .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));
  assert.deepEqual(switchButtons, ['流程编排', '素材处理', '页面编辑', '交互设计']);
  await switchTo('素材处理');
  await studio.waitFor({ state: 'visible' });
  assert.equal(await page.locator('.timeline').count(), 0, 'studio has no timeline host');
  assert.equal(await frame.getAttribute('hidden'), null);
  assert.equal(
    await page.getByRole('button', { name: '导入文件夹', exact: true }).evaluate((button) => {
      const tools = button.closest('.command-tools').getBoundingClientRect();
      return button.getBoundingClientRect().right <= tools.right + 1;
    }),
    true,
    'the folder import button fits the studio toolbar',
  );
  await waitUntil(async () =>
    /210px/.test(
      await frame.evaluate((node) => getComputedStyle(node).getPropertyValue('--studio-left')),
    ),
  );

  // 2. 左右栏可折叠/调宽，并恢复默认。
  await page.getByRole('button', { name: '面板' }).click();
  await page.getByRole('button', { name: '收起左侧栏' }).click();
  assert.equal(await frame.getAttribute('data-left-collapsed'), 'true');
  await waitUntil(async () =>
    /0px/.test(
      await frame.evaluate((node) => getComputedStyle(node).getPropertyValue('--studio-left')),
    ),
  );
  await page.getByRole('button', { name: '展开左侧栏' }).click();
  assert.equal(await frame.getAttribute('data-left-collapsed'), null);
  await page.keyboard.press('Escape');
  const split = page.locator('.studio-split[data-side="left"]');
  const splitBox = await split.boundingBox();
  assert.ok(splitBox);
  await page.mouse.move(splitBox.x + 2, splitBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(splitBox.x + 42, splitBox.y + 120, { steps: 6 });
  await page.mouse.up();
  const widened = await frame.evaluate((node) =>
    getComputedStyle(node).getPropertyValue('--studio-left'),
  );
  assert.notEqual(widened.trim(), '210px', 'dragging the divider changes the stored width');
  assert.match(
    widened,
    /^25\dpx$/,
    'the drag commits the dragged width, not just a transient preview',
  );
  await page.getByRole('button', { name: '面板' }).click();
  await page.getByRole('button', { name: '恢复默认栏宽' }).click();
  await waitUntil(async () =>
    /210px/.test(
      await frame.evaluate((node) => getComputedStyle(node).getPropertyValue('--studio-left')),
    ),
  );
  await page.keyboard.press('Escape');

  // 3. 新建处理稿并保存到 studio/<id>/doc.json。
  await studio
    .locator('.studio-left')
    .getByRole('button', { name: /新建处理稿/ })
    .click();
  const newDialog = page.getByRole('dialog', { name: '新建处理稿' });
  await newDialog.waitFor();
  await newDialog.getByLabel('名称').fill('验收处理稿');
  await newDialog.getByRole('button', { name: '创建处理稿' }).click();
  await newDialog.waitFor({ state: 'detached' });
  await studio.locator('.studio-center header strong').filter({ hasText: '验收处理稿' }).waitFor();
  await page.keyboard.press('Control+s');
  await waitUntil(async () => (await studioList()).some((doc) => doc.name === '验收处理稿'));
  const summary = (await studioList()).find((doc) => doc.name === '验收处理稿');
  const docPath = join(PROJECT, 'studio', summary.id, 'doc.json');
  await waitUntil(() => exists(docPath));
  let savedDoc = JSON.parse(await readFile(docPath, 'utf8'));
  assert.equal(savedDoc.version, 1);
  assert.equal(savedDoc.name, '验收处理稿');
  assert.equal(savedDoc.width, disk.width);
  assert.equal(savedDoc.height, disk.height);

  // 4. 素材库「放入当前处理稿」进入图层；撤销/重做走专属栈且不污染工程栈。
  await leftTab('素材').click();
  const panel = page.getByTestId('assets-panel');
  await panel.waitFor();
  const imageRow = panel.locator('[data-asset-id="' + image.id + '"]');
  await imageRow.waitFor();
  const sourceRow = panel.locator('[data-asset-id="' + studioSource.id + '"]');
  await sourceRow.getByLabel('放入当前处理稿').click();
  // The saved draft is still empty. Exercise the live renderer-to-cleanup path.
  await leftTab('素材').click();
  await panel.getByTestId('asset-cleanup').click();
  const cleanupDialog = page.getByRole('dialog', { name: '清理未引用素材' });
  await cleanupDialog.getByText(/被「素材处理」处理稿引用/).waitFor();
  assert.equal(await cleanupDialog.getByText(studioSource.name, { exact: true }).count(), 0);
  await cleanupDialog.getByRole('button', { name: /取消|关闭/ }).click();
  await leftTab('图层').click();
  const layerRow = studio
    .locator('.studio-left .studio-row')
    .filter({ hasText: studioSource.name });
  await layerRow.first().waitFor();
  assert.match(await studio.locator('.studio-center header').innerText(), /未保存/);
  const pageUndoBefore = (await getState()).canUndo;
  await page.keyboard.press('Control+z');
  await waitUntil(async () => (await studio.locator('.studio-left .studio-row').count()) === 0);
  await page.keyboard.press('Control+Shift+z');
  await waitUntil(async () => (await studio.locator('.studio-left .studio-row').count()) === 1);
  assert.equal((await getState()).canUndo, pageUndoBefore, 'studio history is isolated');

  // 拖动提交的是图层坐标，离开工作区后保存仍可写入严格校验的草稿。
  const xInput = studio.getByLabel('X', { exact: true });
  await xInput.waitFor();
  const oldX = Number(await xInput.inputValue());
  const layerBox = await layerOutline.boundingBox();
  assert.ok(layerBox);
  const centerX = layerBox.x + layerBox.width / 2;
  const centerY = layerBox.y + layerBox.height / 2;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 35, centerY + 13, { steps: 6 });
  await page.mouse.up();
  await waitUntil(async () => Number(await xInput.inputValue()) > oldX + 1);
  const movedX = Number(await xInput.inputValue());
  await switchTo('流程编排');
  await page.keyboard.press('Control+s');
  await waitUntil(async () => {
    const onDisk = JSON.parse(await readFile(docPath, 'utf8'));
    return onDisk.layers.length === 1 && Math.abs(onDisk.layers[0].x - movedX) < 0.01;
  });
  savedDoc = JSON.parse(await readFile(docPath, 'utf8'));
  assert.equal('patch' in savedDoc.layers[0], false);
  await switchTo('素材处理');
  await page.keyboard.press('Control+z');
  await waitUntil(async () => Number(await xInput.inputValue()) === oldX);

  // 负色温微调在真正的 Chromium Canvas 中保持原图色相。
  const surface = studio.locator('.studio-canvas-surface').first();
  const sampleCenter = () =>
    surface.evaluate((canvas, box) => {
      const viewport = canvas.getBoundingClientRect();
      const x = Math.floor(((box.x + box.width / 2 - viewport.x) * canvas.width) / viewport.width);
      const y = Math.floor(
        ((box.y + box.height / 2 - viewport.y) * canvas.height) / viewport.height,
      );
      return Array.from(canvas.getContext('2d').getImageData(x - 5, y - 5, 11, 11).data);
    }, layerBox);
  await waitUntil(async () => (await sampleCenter())[3] >= 250);
  const originalSample = await sampleCenter();
  await studio.locator('summary').getByText('调色', { exact: true }).click();
  const temperature = studio.getByLabel('色温', { exact: true });
  await temperature.fill('-1');
  await temperature.press('Enter');
  await waitUntil(async () => (await sampleCenter()).some((byte, i) => byte !== originalSample[i]));
  const cooledSample = await sampleCenter();
  const maxChange = Math.max(...cooledSample.map((byte, i) => Math.abs(byte - originalSample[i])));
  assert.ok(maxChange <= 8, 'small negative temperatures should only tint the original pixels');

  const fields = ['X', 'Y', '宽', '高', '旋转 °'];
  const oldFrame = await Promise.all(
    fields.map((label) => studio.getByLabel(label, { exact: true }).inputValue()),
  );
  async function setStudioNumber(label, value) {
    const input = studio.getByLabel(label, { exact: true });
    await input.fill(String(value));
    await input.press('Enter');
  }
  await studio.locator('summary').getByText('源图裁剪', { exact: true }).click();
  await setStudioNumber('左界 %', 25);
  await setStudioNumber('右界 %', 75);
  const frameValues = [(disk.width - 400) / 2, (disk.height - 200) / 2, 400, 200, 90];
  for (const [index, label] of fields.entries()) await setStudioNumber(label, frameValues[index]);
  const cropPaper = await paper.boundingBox();
  assert.ok(cropPaper);
  // 局部点 (100, 50) 绕 (200, 100) 旋转 90° 后，位于文档中心右 50、上 100。
  const targetX = cropPaper.x + cropPaper.width * (0.5 + 50 / disk.width);
  const targetY = cropPaper.y + cropPaper.height * (0.5 - 100 / disk.height);
  const alphaAt = (x, y) =>
    surface.evaluate(
      (canvas, point) => {
        const bounds = canvas.getBoundingClientRect();
        const cx = Math.floor(((point.x - bounds.x) * canvas.width) / bounds.width);
        const cy = Math.floor(((point.y - bounds.y) * canvas.height) / bounds.height);
        return canvas.getContext('2d').getImageData(cx, cy, 1, 1).data[3];
      },
      { x, y },
    );
  await waitUntil(async () => (await alphaAt(targetX, targetY)) > 240);
  await studio.getByRole('button', { name: '蒙版擦除', exact: true }).click();
  await page.mouse.click(targetX, targetY);
  await waitUntil(async () => (await alphaAt(targetX, targetY)) < 50);
  assert.ok((await alphaAt(targetX, targetY + (cropPaper.height * 35) / disk.height)) > 240);
  await page.keyboard.press('Control+z');
  await waitUntil(async () => (await alphaAt(targetX, targetY)) > 240);
  await studio.getByRole('button', { name: '重置裁剪' }).click();
  for (const [index, label] of fields.entries()) await setStudioNumber(label, oldFrame[index]);
  await studio.getByRole('button', { name: '选择与变换', exact: true }).click();
  // 预览时标题仍显示处理稿脏态，退出后同一处理稿仍在画布上。
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await page.locator('.player-shell').waitFor();
  assert.match(await page.locator('.player-shell').innerText(), /未保存/);
  await page.keyboard.press('Escape');
  await studio.waitFor({ state: 'visible' });
  assert.equal(await temperature.inputValue(), '-1');

  // 5. 切换工作区不丢内存草稿。
  await switchTo('流程编排');
  await page.locator('.react-flow__node').first().waitFor();
  await switchTo('素材处理');
  await studio.waitFor({ state: 'visible' });
  await leftTab('图层').click();
  assert.equal(
    await studio.locator('.studio-left .studio-row').count(),
    1,
    'draft survives mode switch',
  );

  // 6. 发布为新素材：工程出现成品、源稿关联、磁盘文件存在、素材缩略图按内容版本取图。
  await studio.locator('.studio-right').getByRole('button', { name: '发布为新素材' }).click();
  const publish = page.getByRole('dialog', { name: '发布为新素材' });
  await publish.waitFor();
  await publish.getByLabel('素材名称').fill('验收成品');
  await publish.getByRole('button', { name: '确认发布' }).click();
  await waitUntil(async () =>
    (await getState()).project.assets.some((asset) => asset.name === '验收成品'),
  );
  const publishedState = await getState();
  const published = publishedState.project.assets.find((asset) => asset.name === '验收成品');
  assert.equal(published.kind, 'image');
  assert.equal(published.sourceDocId, summary.id);
  assert.equal(publishedState.project.assets.length, baseAssetCount + 1);
  await access(join(PROJECT, published.path));

  // 7. 更新已链接成品递增 contentVersion，素材库缩略图换成新 URL。
  const firstPageId = publishedState.project.pages[0].id;
  assert.ok(
    (
      await invoke('command', {
        type: 'layer.add',
        pageId: firstPageId,
        kind: 'image',
        assetId: published.id,
      })
    ).ok,
  );
  const publishedLayer = (await getState()).project.pages[0].layers.find(
    (layer) => layer.assetId === published.id,
  );
  const opacity = {
    value: 1,
    keyframes: [
      { at: 0, value: 1 },
      { at: 1, value: 0.75 },
    ],
  };
  assert.ok(
    (
      await invoke('command', {
        type: 'layer.patch',
        pageId: firstPageId,
        layerId: publishedLayer.id,
        patch: { opacity },
      })
    ).ok,
  );
  await studio.locator('.studio-right').getByRole('button', { name: '更新已链接成品' }).click();
  const update = page.getByRole('dialog', { name: '更新已链接成品' });
  await update.waitFor();
  await update.getByRole('button', { name: '确认发布' }).click();
  await waitUntil(async () => {
    const asset = (await getState()).project.assets.find((item) => item.id === published.id);
    return asset && (asset.contentVersion ?? 0) >= 1;
  });
  await leftTab('素材').click();
  const thumb = panel.locator('[data-asset-id="' + published.id + '"] img');
  await thumb.waitFor();
  await waitUntil(async () => /\?v=1$/.test((await thumb.getAttribute('src')) ?? ''));
  const updatedLayer = (await getState()).project.pages[0].layers.find(
    (layer) => layer.id === publishedLayer.id,
  );
  assert.equal(updatedLayer.assetId, published.id);
  assert.deepEqual(updatedLayer.opacity.keyframes, opacity.keyframes);

  // 8. 素材处理禁用音频试听，素材菜单提供两个跨工作区入口。
  const audioRow = panel.locator('[data-asset-id="' + audio.id + '"]');
  assert.equal(await audioRow.getByLabel('素材处理中不支持试听').isDisabled(), true);
  await imageRow.click({ button: 'right' });
  const actions = panel.locator('.assets-actions');
  await actions.waitFor();
  for (const label of ['送入素材处理', '在外部程序中编辑'])
    assert.ok(await actions.getByRole('button', { name: label }).count(), label);
  await actions.getByRole('button', { name: '关闭操作' }).click();

  // 9. 清理未引用素材保护处理稿引用的原图。
  const preview = (await invoke('cleanup-assets-preview', { studioAssetIds: [] })).value;
  assert.ok(preview.studioProtectedCount >= 1, 'studio draft references are protected');
  assert.equal(
    preview.unusedAssets.some((item) => item.id === studioSource.id),
    false,
    'a page-unused image referenced by a studio draft is not offered for cleanup',
  );

  // 10. 页面编辑的素材库同样有两个入口；页面撤销栈不受素材处理影响。
  await switchTo('流程编排');
  await page.locator('.react-flow__node').first().click();
  await switchTo('页面编辑');
  await page.locator('.page-canvas-stage-anchor img[src*="' + published.id + '?v=1"]').waitFor();
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  const pagePanel = page.locator('[data-testid="assets-panel"]:visible');
  await pagePanel.waitFor();
  const pageImageRow = pagePanel.locator('[data-asset-id="' + image.id + '"]');
  await pageImageRow.click({ button: 'right' });
  const pageActions = pagePanel.locator('.assets-actions');
  await pageActions.waitFor();
  for (const label of ['送入素材处理', '在外部程序中编辑'])
    assert.ok(await pageActions.getByRole('button', { name: label }).count(), label);

  // Only stub dispatch to the user's default application. The filesystem watcher and decode are real.
  await app.evaluate(({ shell }) => {
    shell.openPath = async () => '';
  });
  const watch = await invoke('studio-open-external', { assetId: studioSource.id });
  assert.ok(watch.ok);
  const changedAt = Date.now();
  await writeFile(join(PROJECT, studioSource.path), await readFile(join(PROJECT, image.path)));
  await waitUntil(
    async () =>
      (await getState()).project.assets.find((a) => a.id === studioSource.id).contentVersion > 0,
    1000,
  );
  console.log('External image refresh (ms)', Date.now() - changedAt);

  // 11. 页面编辑中的「送入素材处理」切回素材处理并打开/新建对应处理稿。
  await pageActions.getByRole('button', { name: '送入素材处理' }).click();
  await studio.waitFor({ state: 'visible' });
  await studio.locator('.studio-center header strong').filter({ hasText: image.name }).waitFor();

  // 12. 处理稿脏状态下关闭窗口，离开守卫先保存处理稿再退出。
  await leftTab('素材').click();
  const studioDir = join(PROJECT, 'studio');
  const before = (await readdir(studioDir)).sort();
  await imageRow.getByLabel('放入当前处理稿').click();
  await waitUntil(async () =>
    (await studio.locator('.studio-center header').innerText()).includes('未保存'),
  );
  // Exercise actual pointer input on the paper. Closing below must persist every layer.
  await leftTab('图层').click();
  const bounds = await paper.boundingBox();
  assert.ok(bounds && bounds.width > 10 && bounds.height > 10);
  const point = (x, y) => [bounds.x + bounds.width * x, bounds.y + bounds.height * y];
  async function stroke(tool, x, y, endX, endY) {
    await studio.getByRole('button', { name: tool, exact: true }).click();
    await page.mouse.move(...point(x, y));
    await page.mouse.down();
    await page.mouse.move(...point(endX, endY), { steps: 6 });
    await page.mouse.up();
  }
  await stroke('矩形选区', 0.42, 0.42, 0.49, 0.48);
  const lock = studio
    .locator('.studio-left .studio-row')
    .first()
    .getByRole('button', { name: '锁定 ' + image.name });
  await lock.click();
  await page.keyboard.press('Delete');
  await page.getByRole('status').filter({ hasText: '图层已锁定' }).waitFor();
  await lock.click();
  await studio.getByRole('button', { name: '抠出选区', exact: true }).click();
  const part = page.getByRole('dialog', { name: '抠出选区' });
  await part.getByLabel('素材名称').fill('拆件验收');
  await part.getByRole('button', { name: '确认发布' }).click();
  await part.waitFor({ state: 'detached' });
  const piece = (await getState()).project.assets.find((a) => a.name === '拆件验收');
  assert.ok(piece && piece.width > 0 && piece.width < image.width && piece.height < image.height);
  await page.keyboard.press('Control+d');
  await stroke('蒙版擦除', 0.46, 0.48, 0.51, 0.51);
  await stroke('补色画笔', 0.41, 0.4, 0.46, 0.43);
  await stroke('简易图形', 0.3, 0.3, 0.42, 0.39);
  await studio.getByRole('button', { name: '静态文字', exact: true }).click();
  await page.mouse.click(...point(0.52, 0.55));
  const editor = studio.locator('.studio-canvas-text-editor');
  if (!(await editor.count())) {
    await studio.getByRole('button', { name: '选择与变换', exact: true }).click();
    await page.mouse.dblclick(...point(0.55, 0.57));
  }
  await editor.fill('跨重启文字');
  await page.screenshot({ path: join(RUN, 'layered-workspace.png') });
  // 从主进程发起窗口关闭，等价于用户点标题栏关闭（renderer 的 window.close()
  // 在 Electron 中不会走 BrowserWindow 的 close 事件，因此不能用于本断言）。
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const leave = page.getByRole('dialog', { name: '退出前保存更改？' });
  await leave.waitFor({ timeout: 15000 });
  await leave.getByRole('button', { name: '保存并退出' }).click();
  await waitUntil(() => page.isClosed(), 20000).catch(async (error) => {
    console.log(
      'DEBUG leave state:',
      await page
        .locator('.leave-dialog')
        .innerText()
        .catch(() => '(no dialog)'),
      'busy:',
      await page
        .locator('.leave-dialog')
        .getAttribute('aria-busy')
        .catch(() => 'n/a'),
      'dirs:',
      (await readdir(studioDir)).sort(),
    );
    throw error;
  });
  const after = (await readdir(studioDir)).sort();
  assert.deepEqual(
    after.filter((name) => !before.includes(name)).length,
    1,
    'the unsaved draft is written by the leave save barrier',
  );

  const docId = after.find((name) => !before.includes(name));
  const restarted = await launchProject(RUN, PROJECT);
  try {
    await restarted.page.locator('section.studio-workspace:visible').waitFor();
    const reopened = await restarted.page.evaluate(
      async (id) => await window.studio.invoke('studio-open', { id }),
      docId,
    );
    assert.ok(reopened.ok);
    const { doc, pixels } = reopened.value;
    for (const kind of ['image', 'paint', 'shape', 'text'])
      assert.ok(
        doc.layers.some((l) => l.type === kind),
        kind,
      );
    assert.equal(doc.layers.find((l) => l.type === 'text').style.text, '跨重启文字');
    assert.ok(
      Object.keys(pixels).some((k) => k.startsWith('masks/')),
      'mask survives restart',
    );
    assert.ok(
      Object.keys(pixels).some((k) => k.startsWith('paint/')),
      'paint survives restart',
    );
    const afterDelete = await restarted.page.evaluate(async (id) => {
      const deleted = await window.studio.invoke('studio-delete', { id });
      if (!deleted.ok) throw Error(deleted.error);
      return (await window.studio.invoke('cleanup-assets-preview', { studioAssetIds: [] })).value;
    }, summary.id);
    assert.ok(afterDelete.unusedAssets.some((asset) => asset.id === studioSource.id));
    const reopenedPage = restarted.page;
    const studioTab = reopenedPage
      .locator('.workspace-switch')
      .getByRole('button', { name: '素材处理' });
    await studioTab.click();
    const header = reopenedPage.locator('.studio-center header strong');
    await reopenedPage
      .locator('.studio-left')
      .getByRole('button', { name: /新建处理稿/ })
      .click();
    const create = reopenedPage.getByRole('dialog', { name: '新建处理稿' });
    await create.getByLabel('名称').fill('应放弃的稿');
    await create.getByRole('button', { name: '创建处理稿' }).click();
    await header.filter({ hasText: '应放弃的稿' }).waitFor();
    await restarted.app.evaluate(
      ({ dialog }, filePath) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      },
      join(PROJECT, 'project.json'),
    );
    const leavePrompt = reopenedPage.getByRole('dialog', { name: '继续前保存更改？' });
    await reopenedPage.keyboard.press('Control+o');
    await leavePrompt.getByRole('button', { name: '取消' }).click();
    await leavePrompt.waitFor({ state: 'detached' });
    assert.equal(await header.innerText(), '应放弃的稿');
    await reopenedPage.keyboard.press('Control+o');
    await leavePrompt.getByRole('button', { name: '不保存继续' }).click();
    await reopenedPage.locator('.react-flow__node').first().waitFor();
    await studioTab.click();
    await header.filter({ hasText: '素材处理' }).waitFor();
    await reopenedPage.keyboard.press('Control+s');
    const remaining = await reopenedPage.evaluate(
      async () => (await window.studio.invoke('studio-list')).value,
    );
    assert.ok(!remaining.some((doc) => doc.name === '应放弃的稿'));
  } finally {
    await restarted.close();
  }
  assert.deepEqual(errors, [], 'no renderer page errors');
  console.log('asset-studio acceptance passed:', RUN);
} finally {
  await close();
}
