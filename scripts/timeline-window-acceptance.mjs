import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dir = resolve('.agent/runs/20261116-timeline-v1', 'check-' + Date.now());
const project = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: join(dir, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: env.STUDIO_EXECUTABLE || env.STUDIO_ELECTRON_RUNTIME,
  args: [...(env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + project],
  env,
});
try {
  let page;
  for (let attempt = 0; attempt < 150 && !page; attempt++) {
    page = app.windows().find((win) => win.url().includes('index.html'));
    if (!page) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  const frame = page.getByTestId('page-h-frame');
  const top = page.getByTestId('page-h-region-top');
  const bottom = page.getByTestId('page-h-region-bottom');
  async function detach() {
    const created = app.waitForEvent('window');
    await bottom
      .locator('[data-page-leaf]')
      .first()
      .getByRole('button', { name: '面板操作' })
      .click();
    await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
    const child = await created;
    await child.getByRole('button', { name: '回停时间线' }).waitFor();
    await page.getByRole('slider', { name: '紧凑播放头' }).waitFor();
    return child;
  }
  const height = (await top.boundingBox()).height;
  let child = await detach();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((win) => win.getParentWindow() || win.webContents.getURL() === 'about:blank')
      ?.setSize(980, 760),
  );
  const group = child.getByTestId('timeline-object-group');
  const bounds = await group.boundingBox();
  const lastRow = await group.getByTestId('timeline-object-track').last().boundingBox();
  assert.ok(
    bounds.y + bounds.height > lastRow.y + lastRow.height + 2,
    'unoccupied group area is visible',
  );
  await child.mouse.click(bounds.x + 30, bounds.y + bounds.height - 3, { button: 'right' });
  await child.getByRole('menuitem', { name: '添加对象轨' }).click();
  await child.getByTestId('timeline-object-track-head').nth(3).waitFor();
  const head = child.getByTestId('timeline-object-track-head').first();
  await head.click({ button: 'right' });
  await child.getByRole('menuitem', { name: '锁定轨道' }).click();
  await head.click({ button: 'right' });
  assert.equal(await child.getByRole('menuitem', { name: '删除轨道' }).isDisabled(), true);
  await child.getByRole('menuitem', { name: '解锁轨道' }).click();
  await head.click({ button: 'right' });
  await child.getByRole('menuitem', { name: '删除轨道' }).click();
  await child.getByTestId('timeline-object-track-head').nth(3).waitFor({ state: 'detached' });
  assert.equal(await bottom.count(), 0);
  assert.ok((await top.boundingBox()).height > height + 30);
  const compact = page.getByRole('slider', { name: '紧凑播放头' });
  await compact.focus();
  await compact.press('ArrowRight');
  assert.ok(Number(await compact.inputValue()) > 0);
  await child.getByRole('button', { name: '回停时间线' }).click();
  await bottom.waitFor();
  await bottom.getByRole('button', { name: '添加分格' }).click();
  await page
    .getByRole('dialog', { name: '添加分格' })
    .getByRole('button', { name: '左右拆分' })
    .click();
  child = await detach();
  assert.equal(await bottom.locator('[data-page-leaf]').count(), 1, 'peer occupies the row');
  assert.ok(Math.abs((await top.boundingBox()).height - height) < 1);
  await child.close();
  await bottom.getByTestId('page-timeline').waitFor();
  assert.equal(await bottom.locator('[data-page-leaf]').count(), 2);
  assert.deepEqual(errors, []);
  console.log('PASS timeline detach, compact scrub, row reflow and native close/redock', dir);
} finally {
  await app.evaluate(({ app: isolated }) => isolated.exit(0)).catch(() => {});
}
