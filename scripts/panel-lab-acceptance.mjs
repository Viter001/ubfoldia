import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const dir = resolve('.agent/runs/20261115-panel-lab', 'check-' + Date.now());
await mkdir(dir, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: join(dir, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME,
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--no-sandbox'],
  env,
});
try {
  let page;
  for (let n = 0; n < 120 && !page; n++) {
    page = app.windows().find((window) => window.url().includes('index.html'));
    if (!page) await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  assert.ok(page);
  page.setDefaultTimeout(8000);
  await page.getByTestId('open-panel-lab').click();
  await page.getByTestId('panel-lab').waitFor();
  await page.getByTestId('lab-h-frame').waitFor();
  assert.equal(await page.locator('[data-lab-panel]').count(), 4, 'H frame has four regions');
  assert.equal(await page.getByTestId('lab-h-left-bar').count(), 1);
  assert.equal(await page.getByTestId('lab-h-right-bar').count(), 1);
  assert.equal(await page.getByTestId('lab-h-middle-bar').count(), 1);

  const dragBy = async (locator, dx, dy) => {
    const box = await locator.boundingBox();
    assert.ok(box?.width > 0 && box?.height > 0);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(120);
  };

  const leftRegion = page.getByTestId('lab-region-left');
  const topRegion = page.getByTestId('lab-region-top');
  const rightRegion = page.getByTestId('lab-region-right');
  const leftBefore = await leftRegion.boundingBox();
  const topBefore = await topRegion.boundingBox();
  const rightBefore = await rightRegion.boundingBox();
  assert.ok(leftBefore && topBefore && rightBefore);

  await dragBy(page.getByTestId('lab-h-left-bar'), 45, 0);
  const leftAfter = await leftRegion.boundingBox();
  const topAfter = await topRegion.boundingBox();
  assert.ok(leftAfter.width > leftBefore.width, 'left vertical bar widens the left region');
  assert.ok(topAfter.x > topBefore.x, 'left vertical bar moves the center region');
  assert.ok(topAfter.width < topBefore.width, 'left vertical bar narrows the center region');

  const topHeightBefore = (await topRegion.boundingBox()).height;
  const leftHeightBefore = (await leftRegion.boundingBox()).height;
  await dragBy(page.getByTestId('lab-h-middle-bar'), 0, 38);
  const topHeightAfter = (await topRegion.boundingBox()).height;
  const leftHeightAfter = (await leftRegion.boundingBox()).height;
  assert.ok(topHeightAfter > topHeightBefore, 'middle horizontal bar grows the upper center');
  assert.ok(
    Math.abs(leftHeightAfter - leftHeightBefore) < 1,
    'middle horizontal bar leaves sides intact',
  );

  await dragBy(page.getByTestId('lab-h-right-bar'), -35, 0);
  const rightAfter = await rightRegion.boundingBox();
  assert.ok(rightAfter.width > rightBefore.width, 'right vertical bar widens the right region');

  const middleBefore = Number(
    await page.getByTestId('lab-h-middle-bar').getAttribute('aria-valuenow'),
  );
  await page.getByTestId('lab-h-middle-bar').focus();
  await page.keyboard.press('ArrowDown');
  const middleAfter = Number(
    await page.getByTestId('lab-h-middle-bar').getAttribute('aria-valuenow'),
  );
  assert.ok(middleAfter > middleBefore, 'keyboard moves the middle horizontal bar');

  const regionsBefore = await page.locator('[data-lab-panel]').count();
  await page.getByRole('button', { name: /中上区.*向右拆分/ }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('[data-lab-panel]').length === count + 1,
    regionsBefore,
  );
  const leaves = topRegion.locator('[data-lab-panel]');
  const dragLocal = async (axis, dx, dy) => {
    const divider = topRegion.locator('.lab-divider-' + axis);
    const box = await divider.boundingBox();
    assert.ok(box && box.width >= 4 && box.height >= 4, axis + ' divider has a pointer target');
    const dimension = dx ? 'width' : 'height';
    const size = async (index) => (await leaves.nth(index).boundingBox())[dimension];
    const before = [await size(0), await size(1)];
    await dragBy(divider, dx, dy);
    assert.ok(await size(0) > before[0] + 5);
    assert.ok(await size(1) < before[1] - 5);
  };
  await dragLocal('x', 22, 0);
  const neighbor = await leaves.nth(1).boundingBox();
  await leaves.first().getByTitle('向下拆分').click();
  await dragLocal('y', 0, 18);
  assert.deepEqual(await leaves.nth(2).boundingBox(), neighbor, 'nested drag stays inside its subtree');
  await page.screenshot({ path: join(dir, 'panel-lab-h.png') });
  await page.getByRole('button', { name: '重置 H 型' }).click();
  await leftRegion.getByTitle('关闭面板').click();
  await rightRegion.getByTitle('关闭面板').click();
  const frame = page.getByTestId('lab-h-frame');
  const bottomRegion = page.getByTestId('lab-region-bottom');
  assert.equal(await frame.getByRole('separator').count(), 1, 'only the middle bar remains');
  const fullWidth = await frame.evaluate((el) => el.clientWidth);
  for (const region of [topRegion, bottomRegion]) {
    assert.ok(Math.abs((await region.boundingBox()).width - fullWidth) < 1, 'center fills width');
  }
  const height = (await topRegion.boundingBox()).height;
  await dragBy(page.getByTestId('lab-h-middle-bar'), 0, 30);
  assert.ok((await topRegion.boundingBox()).height > height + 10, 'full-width bar still drags');
  await page.screenshot({ path: join(dir, 'panel-lab-sides-closed.png') });
  await page.getByTestId('lab-toggle-left').click();
  await leftRegion.getByTitle('向下拆分').click();
  const ids = () => leftRegion.locator('[data-lab-panel]').evaluateAll((els) => els.map((el) => el.dataset.labPanel));
  const savedIds = await ids();
  for (const region of ['left', 'top', 'bottom']) {
    await page.getByTestId('lab-toggle-' + region).click();
  }
  assert.equal(await frame.locator('.lab-h-region').count(), 0, 'all regions can close');
  await page.getByTestId('lab-toggle-all').click();
  assert.deepEqual(await ids(), savedIds, 'restoring the hidden region retains both split leaves');
  assert.equal(await frame.locator('.lab-h-region').count(), 4);
  console.log('PASS H frame: three draggable bars, region isolation, inner split. ' + dir);
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
}
