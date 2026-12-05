import { _electron as electron } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/workspace-presets', String(Date.now()));
const projectDir = join(run, 'project');
const profile = join(run, 'profile');
await mkdir(profile, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: profile, TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
const key = 'ubfoldia.workspace-layout.v3';
async function launch() {
  app = await electron.launch({
    ...(process.env.STUDIO_EXECUTABLE
      ? { executablePath: resolve(process.env.STUDIO_EXECUTABLE) }
      : process.env.STUDIO_ELECTRON_RUNTIME
        ? { executablePath: resolve(process.env.STUDIO_ELECTRON_RUNTIME) }
        : {}),
    args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + projectDir],
    env,
  });
  for (let n = 0; n < 150; n++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (page) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page, 'main window');
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.workspace-shell').waitFor();
}
async function state() {
  return page.evaluate(async () => {
    const r = await window.studio.invoke('state');
    if (!r.ok) throw Error(r.error);
    const { sequence: _sequence, ...snapshot } = r.value;
    return snapshot;
  });
}
async function stored() {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
}
async function workspaceMenu() {
  const dialog = page.getByRole('dialog', { name: '工作区', exact: true });
  if ((await dialog.count()) === 0) {
    await page.getByRole('button', { name: '工作区', exact: true }).click();
  }
  return dialog;
}
async function choose(id) {
  const dialog = await workspaceMenu();
  const preset = (await stored()).presets.find((item) => item.id === id);
  await dialog.getByRole('button', { name: preset ? preset.name : id, exact: true }).click();
  await page.waitForFunction(
    ({ id, key }) => {
      const store = JSON.parse(localStorage.getItem(key));
      return !!store && Object.values(store.activePreset).includes(id);
    },
    { id, key },
  );
}
async function saveLayout() {
  const dialog = await workspaceMenu();
  await dialog.getByRole('button', { name: '保存布局', exact: true }).click();
}
async function resetLayout() {
  const dialog = await workspaceMenu();
  await dialog.getByRole('button', { name: '重置当前布局', exact: true }).click();
}
const PANEL_IDS = { Agent: 'agent', 页面与出口: 'page', 页面与转场: 'page' };
const SIDE_NAMES = { left: '左侧', right: '右侧' };
async function position(title, side, keyboard = false) {
  const mode = (await stored()).lastMode;
  const id = PANEL_IDS[title] || title;
  const layout = (await stored())[mode];
  const current = layout.leftPanels.includes(id)
    ? 'left'
    : layout.rightPanels.includes(id)
      ? 'right'
      : 'hidden';
  if (side === 'hidden') {
    if (current === 'hidden') return;
    await page
      .getByRole('tablist', { name: SIDE_NAMES[current] + '面板', exact: true })
      .getByRole('tab', { name: title, exact: true })
      .click();
    const name = SIDE_NAMES[current] + '面板操作';
    await page.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await dialog.getByRole('button', { name: '关闭面板', exact: true }).click();
  } else if (current !== side) {
    const target = SIDE_NAMES[side];
    await page.getByRole('button', { name: '向' + target + '栏添加面板', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '向' + target + '栏添加面板', exact: true });
    const item = dialog.getByRole('button').filter({ hasText: title });
    assert.match(await item.innerText(), new RegExp(current === 'hidden' ? '打开' : '移至本栏'));
    if (keyboard) await item.press('Enter');
    else await item.click();
    if ((await dialog.count()) > 0) await page.keyboard.press('Escape');
  } else {
    const name = SIDE_NAMES[side] + '面板操作';
    await page.getByRole('button', { name, exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name }).count(), 0, 'Escape closes panel menu');
  }
  const after = (await stored())[mode];
  assert.equal(
    (side === 'hidden'
      ? [...after.leftPanels, ...after.rightPanels]
      : side === 'left'
        ? after.leftPanels
        : after.rightPanels
    ).includes(id),
    side !== 'hidden',
    title + ' ' + side,
  );
}
async function shot(name) {
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (
      await BrowserWindow.getAllWindows()
        .find((w) => w.isVisible())
        .webContents.capturePage()
    )
      .toPNG()
      .toString('base64'),
  );
  await writeFile(join(run, name + '.png'), Buffer.from(png, 'base64'));
}
try {
  await launch();
  let baseline = await state();
  await page.evaluate((key) => {
    localStorage.removeItem(key);
    localStorage.setItem(
      'ubfoldia.workspace-layout.v1',
      JSON.stringify({
        version: 1,
        page: { leftWidth: 280, rightWidth: 340, leftTab: 'assets', rightTab: 'audio' },
        flow: { rightWidth: 310, rightTab: 'agent' },
      }),
    );
  }, key);
  await page.reload();
  await page.getByRole('tab', { name: 'Agent', exact: true }).waitFor();
  assert.equal((await stored()).flow.rightWidth, 310, 'v1 width migrated');
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  assert.equal((await stored()).page.leftWidth, 280);
  assert.equal(await page.getByRole('tab', { name: '音频', exact: true }).count(), 0);
  assert.equal(
    await page.getByRole('tab', { name: '页面与转场', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  await choose('review');
  assert.equal(await page.getByRole('separator').count(), 0, 'review maximizes canvas');
  await choose('edit');
  assert.equal((await stored()).page.leftWidth, 240);
  await choose('flow');
  await page
    .locator('.react-flow__node')
    .first()
    .getByRole('button', { name: '编辑页面 ↗', exact: true })
    .waitFor();
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: '全选页面', exact: true }).click();
  const batchPanel = () => page.getByRole('tabpanel', { name: '页面与出口', exact: true });
  await batchPanel().getByLabel('批量背景颜色', { exact: true }).fill('#123456');
  await batchPanel().getByLabel('批量转场效果', { exact: true }).selectOption('fade');
  await batchPanel().getByLabel('时长（秒）', { exact: true }).fill('1.7');
  await batchPanel().getByLabel('时长（秒）', { exact: true }).press('Tab');
  await page.getByRole('tab', { name: 'Agent', exact: true }).click();
  await page.getByRole('tab', { name: '页面与出口', exact: true }).click();
  assert.equal(
    await batchPanel().getByLabel('批量背景颜色', { exact: true }).inputValue(),
    '#123456',
    'batch draft survives tabs',
  );
  await position('页面与出口', 'left');
  assert.equal(await batchPanel().getByLabel('批量转场效果', { exact: true }).inputValue(), 'fade');
  assert.equal(await batchPanel().getByLabel('时长（秒）', { exact: true }).inputValue(), '1.7');
  await position('页面与出口', 'right');
  await batchPanel().getByRole('button', { name: '清空选择', exact: true }).click();
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: '全选页面', exact: true }).click();
  assert.notEqual(
    await batchPanel().getByLabel('批量背景颜色', { exact: true }).inputValue(),
    '#123456',
    'selection change clears unrelated batch draft',
  );
  await batchPanel().getByRole('button', { name: '清空选择', exact: true }).click();
  await position('Agent', 'left');
  await page
    .getByRole('tablist', { name: '左侧面板' })
    .getByRole('tab', { name: 'Agent', exact: true })
    .waitFor();
  await position('页面与出口', 'hidden');
  assert.equal(await page.getByRole('tab', { name: '页面与出口', exact: true }).count(), 0);
  await position('页面与出口', 'right');
  await position('Agent', 'right', true);
  assert.deepEqual((await stored()).flow.leftPanels, []);
  await choose('edit');
  await page.getByRole('button', { name: '向右侧栏添加面板', exact: true }).click();
  await page
    .getByRole('dialog', { name: '向右侧栏添加面板', exact: true })
    .getByRole('button', { name: /音轨混合器/ })
    .click();
  await page
    .getByRole('tablist', { name: '右侧面板' })
    .getByRole('tab', { name: '页面与转场', exact: true })
    .click();
  await position('页面与转场', 'hidden');
  assert.equal(await page.getByRole('tab', { name: '页面与转场', exact: true }).count(), 0);
  await position('页面与转场', 'left');
  await page
    .getByRole('tablist', { name: '左侧面板' })
    .getByRole('tab', { name: '页面与转场', exact: true })
    .waitFor();
  await page
    .getByRole('tabpanel', { name: '页面与转场', exact: true })
    .getByRole('combobox', { name: '效果', exact: true })
    .waitFor();
  assert.deepEqual(await state(), baseline, 'preset/panel changes leave project and history alone');
  await position('页面与转场', 'right');
  await page
    .getByRole('tablist', { name: '右侧面板' })
    .getByRole('tab', { name: '页面与转场', exact: true })
    .click();
  await page
    .getByRole('tabpanel', { name: '页面与转场', exact: true })
    .getByLabel('页面名称', { exact: true })
    .fill('移动面板前的输入');
  await position('页面与转场', 'left');
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((r) => r.value.project.pages.some((p) => p.name === '移动面板前的输入')),
  );
  await page.evaluate(() => window.studio.invoke('undo'));
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((r) => !r.value.project.pages.some((p) => p.name === '移动面板前的输入')),
  );
  baseline = await state();
  const openSaveAs = async () => {
    const dialog = await workspaceMenu();
    await dialog.getByRole('button', { name: '另存为', exact: true }).click();
    return dialog;
  };
  let saveDialog = await openSaveAs();
  await saveDialog.getByRole('button', { name: '创建工作区' }).click();
  await saveDialog.getByRole('alert').waitFor();
  await saveDialog.getByLabel('工作区名称').fill('我的审稿桌');
  await saveDialog.getByRole('button', { name: '创建工作区' }).click();
  const custom = (await stored()).activePreset.page;
  assert.ok(!['edit', 'flow', 'review'].includes(custom));
  saveDialog = await openSaveAs();
  await saveDialog.getByLabel('工作区名称').fill('我的审稿桌');
  await saveDialog.getByRole('button', { name: '创建工作区' }).click();
  await saveDialog.getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog', { name: '工作区', exact: true }).count(), 0);
  const separator = page.getByTestId('page-h-left-bar');
  await separator.focus();
  await separator.press('ArrowRight');
  await saveLayout();
  const savedWidth = (await stored()).page.leftWidth;
  await separator.focus();
  await separator.press('ArrowRight');
  await resetLayout();
  assert.equal((await stored()).page.leftWidth, savedWidth, 'custom reset restores saved baseline');
  await choose('flow');
  await choose(custom);
  assert.equal((await stored()).page.leftWidth, savedWidth);
  assert.ok((await stored()).page.leftPanels.includes('page'));
  await shot('custom-workspace');
  for (const zoom of [1, 1.25, 1.5]) {
    await app.evaluate(({ BrowserWindow }, zoom) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
      win.setSize(1000, 760);
      win.webContents.setZoomFactor(zoom);
    }, zoom);
    await page.waitForTimeout(200);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await position('页面与转场', 'right', true);
    await position('页面与转场', 'left', true);
    const center = await page.getByTestId('page-h-region-top').boundingBox();
    assert.ok(center.width > 200 && center.height > 100);
    await shot('narrow-' + zoom);
  }
  await saveLayout();
  assert.deepEqual(await state(), baseline, 'saving layout does not save or alter the work');
  await app.close();
  await launch();
  assert.equal(
    (await stored()).activePreset.page,
    custom,
    'active preset and mode survive restart',
  );
  assert.equal((await stored()).page.leftWidth, savedWidth);
  await choose('edit');
  await page.getByTestId('page-h-left-bar').press('ArrowRight');
  await saveLayout();
  await choose('flow');
  await choose('edit');
  assert.equal((await stored()).page.leftWidth, 256, 'builtin saved baseline');
  await resetLayout();
  assert.equal((await stored()).page.leftWidth, 240, 'builtin reset restores factory');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: v1 migration; edit/flow/review; save/save-as/validation/reset; panel hide/restore/move; keyboard; batch draft retention/reset; blur preservation; restart; 100/125/150% narrow view; project/undo isolation. Evidence:',
    run,
  );
} catch (error) {
  await shot('failure').catch(() => {});
  console.error('Evidence:', run, 'layout:', await stored().catch(() => null));
  throw error;
} finally {
  await app?.close();
}
