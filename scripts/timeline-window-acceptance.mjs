import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dir = resolve('.agent/runs/20261116-timeline-v1', 'check-' + Date.now());
const project = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const projectFile = join(project, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
for (const layer of fixture.pages[0].layers) layer.duration = null;
await writeFile(projectFile, JSON.stringify(fixture));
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
  const ruler = page.getByTestId('timeline-ruler');
  const clock = page.getByRole('textbox', { name: '当前时间' });
  assert.equal(Number(await ruler.getAttribute('aria-valuemax')), 300);
  await ruler.hover();
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.timeline-clock-row input').count(), 1);
  assert.match(await ruler.innerText(), /00:0[1-5]:00/);
  const initialRuler = await ruler.boundingBox();
  const initialEdge = initialRuler.x + initialRuler.width - 2;
  await page.mouse.move(initialEdge - 15, initialRuler.y + 8);
  await page.mouse.down();
  await page.mouse.move(initialEdge, initialRuler.y + 8);
  await page.waitForTimeout(350);
  await page.mouse.up();
  assert.equal(Number(await ruler.getAttribute('aria-valuemax')), 300);
  assert.ok(Number(await ruler.getAttribute('aria-valuenow')) > 240);
  const trim = page.getByTestId('timeline-object-clip').last().locator('.timeline-clip-handle.end');
  const trimBox = await trim.boundingBox();
  await page.mouse.move(trimBox.x + trimBox.width / 2, trimBox.y + trimBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(initialEdge, trimBox.y + trimBox.height / 2, { steps: 12 });
  await page.waitForTimeout(500);
  await page.mouse.up();
  const extended = await page.evaluate(async () => Math.max(...(await window.studio.invoke('state')).value.project.pages[0].layers.map(layer => layer.appearAt + (layer.duration ?? 0))));
  assert.ok(extended > 300, 'trimming at the edge extends content beyond five minutes');
  await page.mouse.move(initialEdge - 18, initialRuler.y + 8);
  await page.mouse.down();
  await page.mouse.move(initialEdge, initialRuler.y + 8);
  await page.waitForTimeout(1000);
  await page.mouse.up();
  const edgeTime = Number(await ruler.getAttribute('aria-valuenow'));
  assert.ok(Math.abs(edgeTime - extended - 60) < 3, 'playhead scroll stops one minute past extended content: ' + [edgeTime, extended]);
  await page.getByRole('button', { name: /撤销/ }).first().click();
  await ruler.press('Home');
  await page.getByRole('button', {name:'适应整页'}).click();
  // A page containing only "until page exit" objects must be extensible at time zero.
  const endHandle = page.locator('.timeline-range-handle.end');
  const handle = await endHandle.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 80, handle.y + handle.height / 2);
  await page.mouse.up();
  assert.ok(
    Number(await ruler.getAttribute('aria-valuemax')) > 6,
    'range can grow past six seconds',
  );
  assert.equal(Number(await ruler.getAttribute('aria-valuenow')), 0);
  await page.getByTestId('timeline-settings').click();
  const length = page.getByRole('textbox', { name: '页面时长', exact: true });
  await length.fill('12');
  await length.press('Enter');
  await page.waitForFunction(
    () => document.querySelector('[aria-label="页面时长"]').value === '00:00:12.000',
  );
  await page.evaluate(() => window.studio.invoke('save'));
  const stored = JSON.parse(await readFile(projectFile, 'utf8')).pages[0];
  assert.equal(stored.minimumDuration, 12);
  assert.ok(stored.layers.every((layer) => layer.duration === null));
  await clock.fill('00:00:05.900');
  await clock.press('Enter');
  await top.locator('.canvas-caption').click();
  await page.keyboard.press('Space');
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[data-testid="timeline-ruler"]').getAttribute('aria-valuenow'),
      ) > 6.2,
  );
  await page.keyboard.press('Space');
  await page.evaluate(() => window.studio.invoke('undo'));
  await page.getByTestId('timeline-settings').click();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="页面时长"]').value === '00:00:06.000',
  );
  await page.getByRole('button', { name: '适应整页' }).click();
  const rulerBox = await ruler.boundingBox();
  const edge = rulerBox.x + rulerBox.width - 2;
  await page.mouse.move(edge - 40, rulerBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(edge, rulerBox.y + 12, { steps: 4 });
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[data-testid="timeline-ruler"]')?.getAttribute('aria-valuenow'),
      ) >= 8,
    null,
    { timeout: 5000 },
  );
  await page.mouse.up();
  await page.locator('button:visible').filter({ hasText: '添加文字' }).first().click();
  await clock.fill('00:00:05.900');
  await clock.press('Enter');
  await top.locator('.canvas-caption').click();
  await page.keyboard.press('Space');
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[data-testid="timeline-ruler"]')?.getAttribute('aria-valuenow'),
      ) > 6.1,
    null,
    { timeout: 3500 },
  );
  await page.keyboard.press('Space');
  assert.equal(await page.getByTestId('timeline-play').getAttribute('aria-pressed'), 'false');
  assert.ok(Number(await ruler.getAttribute('aria-valuemax')) >= 12);
  const middleBar = await page.getByTestId('page-h-middle-bar').boundingBox();
  await page.mouse.move(middleBar.x + middleBar.width / 2, middleBar.y + middleBar.height / 2);
  await page.mouse.down();
  await page.mouse.move(middleBar.x + middleBar.width / 2, middleBar.y - 90, { steps: 6 });
  await page.mouse.up();
  const objectBottom = await page.getByTestId('timeline-object-track').last().boundingBox();
  const divider = await page.getByTestId('timeline-divider').boundingBox();
  assert.ok(
    Math.abs(objectBottom.y + objectBottom.height - divider.y) < 3,
    'object 1 meets divider after resizing the dock',
  );
  const height = (await top.boundingBox()).height;
  let child = await detach();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((win) => win.getParentWindow() || win.webContents.getURL() === 'about:blank')
      ?.setSize(980, 760),
  );
  await child.getByTestId('timeline-ruler').focus();
  await child.keyboard.press('Space');
  await child.locator('[data-testid="timeline-play"][aria-pressed="true"]').waitFor();
  await page.locator('.canvas-caption').click();
  await page.keyboard.press('Space');
  await child.locator('[data-testid="timeline-play"][aria-pressed="false"]').waitFor();
  const group = child.getByTestId('timeline-object-group');
  await child.waitForFunction(() => {
    const g = document.querySelector('[data-testid="timeline-object-group"]');
    const last = g?.querySelector('[data-testid="timeline-object-track"]:last-child');
    return (
      last && Math.abs(g.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom) < 3
    );
  });
  const bounds = await group.boundingBox();
  const lastRow = await group.getByTestId('timeline-object-track').last().boundingBox();
  assert.ok(lastRow.y > bounds.y + 2, 'unoccupied group area is visible');
  await child.mouse.click(bounds.x + 30, bounds.y + 3, { button: 'right' });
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
