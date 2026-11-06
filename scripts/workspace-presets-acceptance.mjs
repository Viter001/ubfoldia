import { _electron as electron } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const run = resolve('.agent/runs/workspace-presets', String(Date.now()));
const projectDir = join(run, 'project');
const profile = join(run, 'profile');
await mkdir(profile, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: profile, TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
const key = 'ubfoldia.workspace-layout.v2';
async function launch() {
  app = await electron.launch({
    ...(process.env.STUDIO_EXECUTABLE
      ? { executablePath: resolve(process.env.STUDIO_EXECUTABLE) }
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
    return r.value;
  });
}
async function stored() {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
}
async function choose(id) {
  await page.getByRole('combobox', { name: '工作区预设', exact: true }).selectOption(id);
}
async function position(title, side, keyboard = false) {
  const menu = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^面板$/ }) });
  if (!((await menu.getAttribute('open')) !== null)) await menu.locator('summary').click();
  const select = menu.getByRole('combobox', { name: title + '位置', exact: true });
  if (keyboard) {
    await select.focus();
    await select.press('Home');
    if (side === 'right') await select.press('ArrowDown');
    if (side === 'hidden') await select.press('End');
    await select.press('Enter');
  } else await select.selectOption(side);
  await select.press('Escape');
  if ((await menu.getAttribute('open')) !== null) await select.press('Escape');
  assert.equal(await menu.getAttribute('open'), null, 'Escape closes panel menu');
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
  await page.getByRole('tab', { name: '音频', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('tab', { name: '音频', exact: true }).getAttribute('aria-selected'),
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
  await page
    .getByRole('tablist', { name: '右侧面板' })
    .getByRole('tab', { name: '音频', exact: true })
    .click();
  await position('音频', 'hidden');
  assert.equal(await page.getByRole('tab', { name: '音频', exact: true }).count(), 0);
  await position('音频', 'left');
  await page
    .getByRole('tablist', { name: '左侧面板' })
    .getByRole('tab', { name: '音频', exact: true })
    .waitFor();
  await page.getByRole('combobox', { name: '背景音频', exact: true }).waitFor();
  assert.deepEqual(await state(), baseline, 'preset/panel changes leave project and history alone');
  await page
    .getByRole('tablist', { name: '右侧面板' })
    .getByRole('tab', { name: '页面属性', exact: true })
    .click();
  await page
    .getByRole('tabpanel', { name: '页面属性', exact: true })
    .getByLabel('页面名称', { exact: true })
    .fill('移动面板前的输入');
  await position('页面属性', 'left');
  await page.waitForFunction(() =>
    window.studio
      .invoke('state')
      .then((r) => r.value.project.pages.some((p) => p.name === '移动面板前的输入')),
  );
  await page.evaluate(() => window.studio.invoke('undo'));
  await page.waitForFunction(() =>
    window.studio
      .invoke('state')
      .then((r) => !r.value.project.pages.some((p) => p.name === '移动面板前的输入')),
  );
  baseline = await state();
  const saveAs = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^另存为$/ }) });
  await saveAs.locator('summary').click();
  await saveAs.getByRole('button', { name: '创建工作区' }).click();
  await saveAs.getByRole('alert').waitFor();
  await saveAs.getByLabel('工作区名称').fill('我的审稿桌');
  await saveAs.getByRole('button', { name: '创建工作区' }).click();
  const custom = await page.getByRole('combobox', { name: '工作区预设', exact: true }).inputValue();
  assert.ok(!['edit', 'flow', 'review'].includes(custom));
  await saveAs.locator('summary').click();
  await saveAs.getByLabel('工作区名称').fill('我的审稿桌');
  await saveAs.getByRole('button', { name: '创建工作区' }).click();
  await saveAs.getByRole('alert').waitFor();
  await saveAs.getByLabel('工作区名称').press('Escape');
  const separator = page.getByRole('separator', { name: '调整左侧栏宽度' });
  await separator.focus();
  await separator.press('ArrowRight');
  await page.getByRole('button', { name: '保存布局', exact: true }).click();
  const savedWidth = (await stored()).page.leftWidth;
  await separator.focus();
  await separator.press('ArrowRight');
  await page.getByRole('button', { name: '重置当前布局' }).click();
  assert.equal((await stored()).page.leftWidth, savedWidth, 'custom reset restores saved baseline');
  await choose('flow');
  await choose(custom);
  assert.equal((await stored()).page.leftWidth, savedWidth);
  assert.ok((await stored()).page.leftPanels.includes('audio'));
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
    await position('音频', 'right', true);
    await position('音频', 'left', true);
    const center = await page.locator('.workspace-center').boundingBox();
    assert.ok(center.width > 200 && center.height > 100);
    await shot('narrow-' + zoom);
  }
  await page.getByRole('button', { name: '保存布局', exact: true }).click();
  assert.deepEqual(await state(), baseline, 'saving layout does not save or alter the work');
  await app.close();
  await launch();
  assert.equal(
    await page.getByRole('combobox', { name: '工作区预设', exact: true }).inputValue(),
    custom,
    'active preset and mode survive restart',
  );
  assert.equal((await stored()).page.leftWidth, savedWidth);
  await choose('edit');
  await page.getByRole('separator', { name: '调整左侧栏宽度' }).press('ArrowRight');
  await page.getByRole('button', { name: '保存布局', exact: true }).click();
  await choose('flow');
  await choose('edit');
  assert.equal((await stored()).page.leftWidth, 256, 'builtin saved baseline');
  await page.getByRole('button', { name: '重置当前布局' }).click();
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
