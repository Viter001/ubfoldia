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
  const panelTrigger = page.getByRole('button', { name: '面板', exact: true });
  const panelPopover = page.getByRole('dialog', { name: '面板分区', exact: true });
  const openPanels = async () => {
    if (!(await panelPopover.isVisible())) await panelTrigger.click();
    await panelPopover.waitFor();
  };
  const closePanels = async () => {
    if (await panelPopover.isVisible()) await page.keyboard.press('Escape');
  };
  await openPanels();
  const canvas = page.locator('.page-stage');
  const ruler = page.getByTestId('timeline-ruler');
  const bottom = page.getByTestId('page-h-region-bottom');
  const toolsLeaf = bottom.locator('[data-page-modules~="tools"]');
  const assertPixels = (actual, expected, label) => {
    assert.ok(
      Math.abs(actual - expected) < 0.1,
      `${label}: expected ${expected}px, got ${actual}px`,
    );
  };
  await canvas.waitFor();
  await ruler.waitFor();
  const buttons = await panelPopover.getByRole('button').allTextContents();
  console.log('Panel menu commands', buttons);
  const frame = page.getByTestId('page-h-frame');
  const toggle = async (key) => {
    await openPanels();
    await panelPopover.getByTestId('page-h-toggle-' + key).click();
  };
  const revision = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project.revision);
  const before = await revision();
  await toggle('left');
  await toggle('right');
  await closePanels();
  assert.equal(await frame.locator('.page-h-bar').count(), 1);
  const top = page.getByTestId('page-h-region-top');
  const initial = await top.boundingBox();
  assert.ok(Math.abs(initial.width - (await frame.evaluate((el) => el.clientWidth))) < 2);
  const middleDivider = page.getByTestId('page-h-middle-bar');
  const divider = await middleDivider.boundingBox();
  const lineThickness = (separator, axis) =>
    separator.evaluate((el, axis) => parseFloat(getComputedStyle(el, '::after')[axis]), axis);
  assertPixels(divider.height, 6, 'H separator hit area');
  assertPixels(await lineThickness(middleDivider, 'height'), 1, 'H separator idle thickness');
  const x = divider.x + divider.width / 2;
  const y = divider.y + divider.height / 2;
  await page.mouse.move(x, y);
  await page.waitForFunction(() => {
    const separator = document.querySelector('[data-testid="page-h-middle-bar"]');
    return Math.abs(parseFloat(getComputedStyle(separator, '::after').height) - 2) < 0.1;
  });
  assertPixels(await lineThickness(middleDivider, 'height'), 2, 'H separator hover thickness');
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 6 });
  await page.mouse.up();
  assert.ok((await top.boundingBox()).height < initial.height - 5);
  await toggle('top');
  await toggle('bottom');
  await page.getByTestId('page-h-empty').waitFor();
  await openPanels();
  await panelPopover.getByTestId('page-h-toggle-all').click();
  await closePanels();
  await canvas.waitFor();
  await ruler.waitFor();
  assert.equal(await frame.locator('.page-h-region').count(), 4);
  const leaf = top.locator('.page-region-leaf').first();
  for (const direction of ['左右拆分', '上下拆分']) {
    await leaf.getByRole('button', { name: '添加分格' }).click();
    await page
      .getByRole('dialog', { name: '添加分格' })
      .getByRole('button', { name: direction })
      .click();
  }
  const localBar = top.locator('.lab-divider-y');
  const localBox = await localBar.boundingBox();
  assert.ok(localBox?.width > 8);
  assertPixels(localBox.height, 6, 'local separator hit area');
  assertPixels(await lineThickness(localBar, 'height'), 1, 'local separator idle thickness');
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
  await closePanels();
  assert.equal(await top.locator('.page-region-leaf').count(), 3);
  const blank = top.locator('.page-region-leaf').last();
  await blank.getByRole('button', { name: '面板操作', exact: true }).click();
  await page
    .getByRole('dialog', { name: '面板操作', exact: true })
    .getByRole('button', { name: '关闭面板' })
    .click();
  assert.equal(await top.locator('.page-region-leaf').count(), 2);
  const side = page.getByTestId('page-h-region-left');
  assert.equal(await side.locator('.workspace-panel-heading').count(), 1);
  for (const region of [side, top]) {
    const header = await region.locator('.workspace-panel-heading').first().boundingBox();
    assertPixels(header.height, 28, 'panel header');
  }
  await side.getByRole('button', { name: '向左侧栏添加面板' }).click();
  const sideMenu = page.getByRole('dialog', { name: '向左侧栏添加面板' });
  await sideMenu.getByRole('button', { name: '上下拆分' }).click();
  assert.equal(await side.locator('.page-region-leaf').count(), 2);
  assert.equal(await page.getByRole('button', { name: /布局实验/ }).count(), 0);
  await openPanels();
  await panelPopover.getByTestId('page-h-reset').click();
  await closePanels();
  assert.equal(await top.locator('.page-region-leaf').count(), 1);
  assert.equal(await toolsLeaf.getByRole('tab', { name: '工具', exact: true }).count(), 1);
  assert.equal(await bottom.getByRole('tab', { name: '音轨混合器', exact: true }).count(), 1);
  assertPixels((await toolsLeaf.boundingBox()).width, 44, 'default tools width');
  const compactHeader = toolsLeaf.locator('.workspace-panel-heading');
  assertPixels((await compactHeader.boundingBox()).height, 10, 'compact tools header');
  const fixedDivider = bottom.getByTestId('lab-divider');
  for (let count = 0; count < 8; count++) await fixedDivider.press('ArrowLeft');
  assertPixels((await toolsLeaf.boundingBox()).width, 38, 'minimum tools width');
  for (let count = 0; count < 9; count++) await fixedDivider.press('Shift+ArrowRight');
  assert.ok((await toolsLeaf.boundingBox()).width >= 72);
  assertPixels((await compactHeader.boundingBox()).height, 28, 'full tools header');
  await openPanels();
  await panelPopover.getByTestId('page-h-reset').click();
  await closePanels();
  await page.mouse.move(1, 1);
  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((id) => {
      document.documentElement.dataset.theme = id;
    }, theme);
    await page.screenshot({ path: join(dir, `m1-1-${theme}.png`) });
  }
  const grip = await toolsLeaf.getByRole('tab', { name: '工具', exact: true }).boundingBox();
  const sideGroup = await side.locator('.workspace-panel-group').boundingBox();
  assert.ok(grip && sideGroup, 'the toolbar grab strip and destination are visible');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(sideGroup.x + sideGroup.width / 2, sideGroup.y + sideGroup.height / 2, {
    steps: 16,
  });
  await page.mouse.up();
  await side.getByRole('tab', { name: '工具', exact: true }).waitFor();
  assert.equal(await toolsLeaf.count(), 0, 'docking elsewhere leaves no duplicate bottom slot');
  const toggleModule = async (id) => {
    await openPanels();
    await panelPopover.getByTestId('page-panel-toggle-' + id).click();
    await closePanels();
  };
  await toggleModule('tools');
  await toggleModule('mixer');
  assert.equal(await side.getByRole('tab', { name: '工具', exact: true }).count(), 0);
  assert.equal(await toolsLeaf.count(), 0);
  assert.equal(await bottom.getByRole('tab', { name: '音轨混合器', exact: true }).count(), 0);
  await page.reload();
  await frame.waitFor();
  await ruler.waitFor();
  assert.equal(await toolsLeaf.count(), 0);
  assert.equal(await bottom.getByRole('tab', { name: '音轨混合器', exact: true }).count(), 0);
  await toggleModule('tools');
  await toggleModule('mixer');
  assertPixels((await toolsLeaf.boundingBox()).width, 44, 'reopened tools width');
  await bottom.getByRole('tab', { name: '音轨混合器', exact: true }).waitFor();
  assert.equal(await revision(), before);
  await page.screenshot({ path: join(dir, 'main-page-panels.png') });
  await page.evaluate(() => {
    const key = 'ubfoldia.workspace-layout.v3';
    const stored = JSON.parse(localStorage.getItem(key));
    stored.page.leftPanels.push(...stored.page.rightPanels);
    stored.page.rightPanels = [];
    localStorage.setItem(key, JSON.stringify(stored));
  });
  await page.reload();
  if (await page.getByRole('button', { name: /页面编辑/ }).isVisible()) {
    const card = page.locator('.react-flow__node').first();
    if (await card.isVisible()) await card.click();
    await page.getByRole('button', { name: /页面编辑/ }).click();
  }
  await openPanels();
  assert.equal(
    await panelPopover.getByTestId('page-h-toggle-right').getAttribute('aria-pressed'),
    'false',
  );
  await toggle('right');
  await page.getByTestId('page-h-region-right').waitFor();
  assert.equal(
    await panelPopover.getByTestId('page-h-toggle-right').getAttribute('aria-pressed'),
    'true',
  );
  await closePanels();
  await page.getByRole('button', { name: /返回流程/ }).click();
  await page.locator('.react-flow__node').first().waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS main page H layout and panel ribbon', dir);
} finally {
  await app.close();
}
