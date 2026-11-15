import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dir = resolve('.agent/runs/20261116-page-h', 'check-' + Date.now());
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
  const panelTab = page
    .getByRole('tablist', { name: '命令分组' })
    .getByRole('tab', { name: '面板', exact: true });
  await panelTab.click();
  const ribbon = page.getByRole('tabpanel', { name: '面板', exact: true });
  const canvas = page.locator('.page-stage');
  const ruler = page.getByTestId('timeline-ruler');
  await canvas.waitFor();
  await ruler.waitFor();
  const buttons = await ribbon.getByRole('button').allTextContents();
  console.log('Panel ribbon commands', buttons);
  const frame = page.getByTestId('page-h-frame');
  const toggle = (key) => ribbon.getByTestId('page-h-toggle-' + key).click();
  const revision = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project.revision);
  const before = await revision();
  await toggle('left');
  await toggle('right');
  assert.equal(await frame.locator('.page-h-bar').count(), 1);
  const top = page.getByTestId('page-h-region-top');
  const initial = await top.boundingBox();
  assert.ok(Math.abs(initial.width - (await frame.evaluate((el) => el.clientWidth))) < 2);
  const divider = await page.getByTestId('page-h-middle-bar').boundingBox();
  const x = divider.x + divider.width / 2;
  const y = divider.y + divider.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 6 });
  await page.mouse.up();
  assert.ok((await top.boundingBox()).height < initial.height - 5);
  await toggle('top');
  await toggle('bottom');
  await page.getByTestId('page-h-empty').waitFor();
  await ribbon.getByTestId('page-h-toggle-all').click();
  await canvas.waitFor();
  await ruler.waitFor();
  assert.equal(await frame.locator('.page-h-region').count(), 4);
  const leaf = top.locator('.page-region-leaf').first();
  for (const direction of ['左右拆分', '上下拆分']) {
    await leaf.locator('summary').click();
    await leaf.getByRole('button', { name: direction }).click();
  }
  const localBar = top.locator('.lab-divider-y');
  const localBox = await localBar.boundingBox();
  assert.ok(localBox?.width > 8 && localBox.height >= 4);
  const firstHeight = (await leaf.boundingBox()).height;
  const localX = localBox.x + localBox.width / 2;
  const localY = localBox.y + localBox.height / 2;
  await page.mouse.move(localX, localY);
  await page.mouse.down();
  await page.mouse.move(localX, localY + 18, { steps: 5 });
  await page.mouse.up();
  assert.ok((await leaf.boundingBox()).height > firstHeight);
  await toggle('top');
  await toggle('top');
  assert.equal(await top.locator('.page-region-leaf').count(), 3);
  await ribbon.getByTestId('page-h-reset').click();
  assert.equal(await top.locator('.page-region-leaf').count(), 1);
  assert.equal(await revision(), before);
  await page.screenshot({ path: join(dir, 'main-page-panels.png') });
  await page.getByRole('button', { name: /返回流程/ }).click();
  await page.locator('.react-flow__node').first().waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS main page H layout and panel ribbon', dir);
} finally {
  await app.close();
}
