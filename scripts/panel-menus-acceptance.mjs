import { _electron as electron } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const run = resolve('.agent/runs/20261106-panel-design/visual-' + Date.now());
await mkdir(run, { recursive: true });
await cp('examples/林间来信', join(run, 'project'), { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile'), TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME,
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + join(run, 'project')],
  env,
});
let page;
for (let i = 0; i < 150; i++) {
  page = app.windows().find((w) => w.url().includes('index.html'));
  if (page) break;
  await new Promise((r) => setTimeout(r, 100));
}
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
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
async function popup(name) {
  await page.getByRole('button', { name, exact: true }).click();
  return page.getByRole('dialog', { name, exact: true });
}
try {
  await page.locator('.workspace-shell').waitFor();
  assert.equal(await page.locator('.layout-toolbar').count(), 0);
  assert.equal(await page.getByRole('button', { name: /^(收起|展开)工具区$/ }).count(), 0);
  await shot('flow');
  let menu = await popup('工作区');
  await shot('workspace-menu');
  await menu.getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('.workspace-shell[data-workspace="page"]').waitFor();
  await shot('page');
  menu = await popup('向左侧栏添加面板');
  await shot('add-menu');
  await menu.getByRole('button', { name: '页面与转场 移至本栏' }).click();
  await page.getByRole('tabpanel', { name: '页面与转场', exact: true }).waitFor();
  menu = await popup('左侧面板操作');
  await shot('panel-menu');
  await menu.getByRole('button', { name: '关闭面板', exact: true }).click();
  menu = await popup('向左侧栏添加面板');
  await menu.getByRole('button', { name: '页面与转场 打开' }).click();
  menu = await popup('左侧面板操作');
  await menu.getByRole('button', { name: '收起左侧栏', exact: true }).click();
  await page.getByRole('button', { name: '面板', exact: true }).click();
  await page.getByTestId('page-h-toggle-left').click();
  await page.keyboard.press('Escape');
  await page.getByRole('tabpanel', { name: '页面与转场', exact: true }).waitFor();
  const trigger = page.getByRole('button', { name: '工作区', exact: true });
  await trigger.focus();
  await trigger.press('Enter');
  await page.getByRole('dialog', { name: '工作区', exact: true }).press('Escape');
  assert.equal(await trigger.evaluate((e) => e === document.activeElement), true);
  // Close every left panel; H-frame hides the empty region and restores it via the 面板 menu.
  while (await page.locator('[data-side="left"] [role="tab"]').count()) {
    menu = await popup('左侧面板操作');
    await menu.getByRole('button', { name: '关闭面板', exact: true }).click();
  }
  await page.getByRole('button', { name: '面板', exact: true }).click();
  const restoreLeft = page.getByTestId('page-h-toggle-left');
  await restoreLeft.focus();
  await restoreLeft.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByRole('tabpanel', { name: '图层', exact: true }).waitFor();
  await popup('面板');
  await page.getByTestId('page-h-toggle-right').click();
  await page.keyboard.press('Escape');
  // Scheme 2 single-row toolbar eliminates #command-ribbon; 文件 menu opens & closes with Escape.
  assert.equal(await page.locator('#command-ribbon').count(), 0);
  const fileTrigger = page.getByRole('button', { name: '文件', exact: true });
  await fileTrigger.click();
  await page.getByRole('menu', { name: '文件菜单', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menu', { name: '文件菜单', exact: true }).count(), 0);
  assert.equal(await fileTrigger.evaluate((e) => e === document.activeElement), true);
  for (const zoom of [1, 1.25, 1.5]) {
    await app.evaluate(({ BrowserWindow }, zoom) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.isVisible());
      w.unmaximize();
      w.setSize(1000, 760);
      w.webContents.setZoomFactor(zoom);
    }, zoom);
    await page.waitForTimeout(150);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    menu = await popup('向右侧栏添加面板');
    const rect = await menu.boundingBox();
    const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    assert.ok(
      rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= size.w && rect.y + rect.height <= size.h,
    );
    await shot('narrow-' + zoom);
    await menu.press('Escape');
  }
  assert.deepEqual(errors, []);
  console.log('PASS visual and interaction', run);
} catch (error) {
  await shot('failure');
  throw error;
} finally {
  await app.close();
}
