import { _electron as electron } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const run = resolve('.agent/runs/workspace-layout-acceptance', String(Date.now()));
const project = join(run, 'project');
const profile = join(run, 'profile');
await mkdir(profile, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: profile, TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
const key = 'ubfoldia.workspace-layout.v2';
let app;
let page;
const errors = [];
async function launch() {
  const executable = process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME;
  app = await electron.launch({
    ...(executable ? { executablePath: executable } : {}),
    args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + project],
    env,
  });
  for (let n = 0; n < 150; n++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (page) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page);
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.workspace-shell').waitFor();
  await mode('◇ 流程编排');
}
async function state() {
  return page.evaluate(async () => {
    const response = await window.studio.invoke('state');
    if (!response.ok) throw Error(response.error);
    const { sequence: _sequence, ...snapshot } = response.value;
    return snapshot;
  });
}
async function saved() {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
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
const PRESET_NAMES = { '▣ 页面编辑': '编辑', '◇ 流程编排': '流程' };
const SIDE_NAMES = { left: '左侧', right: '右侧' };
async function mode(name) {
  const button = page.getByRole('button', { name, exact: true }).first();
  if (await button.isDisabled()) await page.locator('.react-flow__node').first().click();
  await button.click();
}
async function collapse(side) {
  const name = SIDE_NAMES[side] + '面板操作';
  await page.getByRole('button', { name, exact: true }).click();
  await page
    .getByRole('dialog', { name, exact: true })
    .getByRole('button', { name: '收起' + SIDE_NAMES[side] + '栏', exact: true })
    .click();
}
async function expand(side) {
  await page.getByRole('button', { name: '展开' + SIDE_NAMES[side] + '栏', exact: true }).click();
}
async function expandPage(side) {
  await page.getByRole('tab', { name: '面板', exact: true }).click();
  await page.getByTestId('page-h-toggle-' + side).click();
  await page.getByRole('tab', { name: '开始', exact: true }).click();
}
async function resetLayout() {
  await page.getByRole('button', { name: '工作区', exact: true }).click();
  await page
    .getByRole('dialog', { name: '工作区', exact: true })
    .getByRole('button', { name: '重置当前布局', exact: true })
    .click();
}
try {
  await launch();
  await page.evaluate(async () => {
    const response = await window.studio.invoke('save');
    if (!response.ok) throw Error(response.error);
  });
  const baseline = await state();
  const divider = page.getByRole('separator', { name: '调整右侧栏宽度' });
  await divider.focus();
  await divider.press('ArrowLeft');
  assert.equal((await saved()).flow.rightWidth, 336);
  await page.getByRole('tab', { name: 'Agent', exact: true }).click();
  await page.getByRole('button', { name: '授权素材文件夹', exact: true }).waitFor();
  await collapse('right');
  assert.equal(await divider.count(), 0);
  await expand('right');
  await mode('▣ 页面编辑');
  await page.getByRole('tab', { name: '音频', exact: true }).click();
  await page
    .getByRole('tabpanel', { name: '音频', exact: true })
    .locator('.audio-track')
    .first()
    .waitFor();
  const left = page.getByTestId('page-h-left-bar');
  const box = await left.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + 60, { steps: 8 });
  await page.mouse.up();
  assert.equal((await saved()).page.leftWidth, 300);
  await collapse('left');
  assert.equal(await left.count(), 0);
  await expandPage('left');
  await page
    .getByRole('tablist', { name: '左侧面板' })
    .getByRole('tab', { name: '素材', exact: true })
    .click();
  await shot('page-audio');
  await mode('◇ 流程编排');
  assert.equal(
    await page.getByRole('tab', { name: 'Agent', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  await mode('▣ 页面编辑');
  assert.equal(
    await page.getByRole('tab', { name: '音频', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  assert.equal((await saved()).page.leftTab, 'assets');
  assert.deepEqual(
    await state(),
    baseline,
    'layout changes must not mutate project, dirty or undo',
  );
  for (const zoom of [1, 1.25, 1.5]) {
    await app.evaluate(({ BrowserWindow }, zoom) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
      win.setSize(1000, 760);
      win.webContents.setZoomFactor(zoom);
    }, zoom);
    await page.waitForTimeout(250);
    const bounds = await page.getByTestId('page-h-region-top').boundingBox();
    assert.ok(bounds.width > 200 && bounds.height > 100, 'canvas remains usable');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await shot('narrow-' + zoom);
  }
  const constrained = await left.boundingBox();
  const rememberedWidth = (await saved()).page.leftWidth;
  await page.mouse.move(constrained.x + 3, constrained.y + 40);
  await page.mouse.down();
  await page.mouse.move(constrained.x + 9, constrained.y + 40);
  await page.mouse.move(constrained.x + 3, constrained.y + 40);
  await page.mouse.up();
  assert.equal(
    (await saved()).page.leftWidth,
    rememberedWidth,
    'a round-trip drag at narrow width preserves the remembered width',
  );
  await collapse('left');
  await collapse('right');
  await app.close();
  await launch();
  assert.equal(
    await page.getByRole('tab', { name: 'Agent', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  await mode('▣ 页面编辑');
  await expandPage('left');
  await expandPage('right');
  assert.equal(
    await page.getByRole('tab', { name: '音频', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  assert.equal((await saved()).page.leftWidth, 300);
  await resetLayout();
  assert.equal((await saved()).page.leftWidth, 240);
  assert.equal((await saved()).page.rightTab, 'page');
  assert.equal((await saved()).flow.rightTab, 'agent');
  await collapse('left');
  await page.getByRole('button', { name: /添加图片/ }).click();
  await page.getByRole('button', { name: '左侧面板操作', exact: true }).waitFor();
  assert.equal((await saved()).page.leftTab, 'assets');
  await page.evaluate((key) => localStorage.setItem(key, '{corrupt'), key);
  await page.reload();
  await page.locator('.workspace-shell').waitFor();
  await mode('◇ 流程编排');
  assert.equal(
    await page.getByRole('tab', { name: '页面与出口', exact: true }).getAttribute('aria-selected'),
    'true',
  );
  assert.deepEqual(await state(), baseline);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: resize, keyboard, collapse, tabs, mode switching, restart, reset, corrupt storage, 100/125/150% narrow layout, project/dirty/undo isolation. Evidence:',
    run,
  );
} finally {
  await app?.close();
}
