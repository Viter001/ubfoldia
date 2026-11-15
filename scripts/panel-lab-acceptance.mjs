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
  assert.equal(await page.locator('[data-lab-panel]').count(), 4, 'H frame starts with A1-A4');
  assert.equal(await page.getByTestId('lab-mode-h').getAttribute('aria-pressed'), 'true');

  const localPanels = await page.locator('[data-lab-panel]').count();
  const leftHorizontal = page.locator('[data-testid="lab-divider"][data-split-id="local-left-split"]');
  const rightHorizontal = page.locator('[data-testid="lab-divider"][data-split-id="local-right-split"]');
  const leftBefore = Number(await leftHorizontal.getAttribute('aria-valuenow'));
  const rightBefore = Number(await rightHorizontal.getAttribute('aria-valuenow'));
  await rightHorizontal.focus();
  await page.keyboard.press('ArrowDown');
  const leftAfter = Number(await leftHorizontal.getAttribute('aria-valuenow'));
  const rightAfter = Number(await rightHorizontal.getAttribute('aria-valuenow'));
  assert.equal(leftAfter, leftBefore, 'right column horizontal does not move the left column');
  assert.ok(rightAfter > rightBefore, 'right column horizontal moves A1/A2');

  await page.getByRole('button', { name: /A1 右上.*向右拆分/ }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('[data-lab-panel]').length === count + 1,
    localPanels,
  );
  assert.equal(await page.locator('[data-lab-panel]').count(), localPanels + 1);

  const divider = page.locator('[data-testid="lab-divider"][aria-orientation="vertical"]').first();
  const before = Number(await divider.getAttribute('aria-valuenow'));
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  const after = Number(await divider.getAttribute('aria-valuenow'));
  assert.ok(after > before, 'keyboard moves a local split separator');

  const addedPanel = page.locator('[data-lab-panel]').last();
  const addedTitle = await addedPanel.locator('.lab-panel-head strong').innerText();
  await page.getByRole('button', { name: new RegExp(`关闭 ${addedTitle}`) }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('[data-lab-panel]').length === count,
    localPanels,
  );

  await page.screenshot({ path: join(dir, 'panel-lab-local.png') });

  await page.getByTestId('lab-mode-cross').click();
  await page.getByTestId('lab-shared-grid').waitFor();
  assert.equal(await page.locator('[data-lab-panel]').count(), 4);
  assert.equal(await page.getByTestId('lab-grid-row-divider').count(), 1);
  assert.equal(await page.getByTestId('lab-grid-column-divider').count(), 1);
  await page.getByTestId('lab-grid-row-divider').focus();
  await page.keyboard.press('ArrowDown');
  await page.getByTestId('lab-grid-column-divider').focus();
  await page.keyboard.press('ArrowRight');

  await page.screenshot({ path: join(dir, 'panel-lab-shared.png') });
  console.log('PASS panel lab: local split/add/close, keyboard resize, shared cross. ' + dir);
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
}
