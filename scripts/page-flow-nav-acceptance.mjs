import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-flow-nav-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const project = JSON.parse(await readFile(projectFile, 'utf8'));
const [start, fork, fireflies, valley, end] = project.pages;
const makeExit = (label, target) => ({ id: randomUUID(), label, target });
fork.exits.push(makeExit('沿溪追随', fireflies.id), makeExit('尚未连线', null));
fork.music = { ...start.music };
start.exits.push(makeExit('沿林道到达', fork.id));
end.exits = [makeExit('尚未连线', null)];
const [firstExit, valleyExit, repeatedExit] = fork.exits;
const [returnExit] = fireflies.exits;
const audition = project.assets.find((asset) => asset.kind === 'audio');
await writeFile(projectFile, JSON.stringify(project));

const { app, page, close } = await launchProject(run, projectPath);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const navigator = page.getByTestId('page-flow-nav');
const previous = page.getByTestId('page-flow-prev');
const next = page.getByTestId('page-flow-next');
const current = page.getByTestId('page-flow-current');
const menu = page.getByRole('menu');
const items = menu.getByRole('menuitem');
const transport = page.getByTestId('canvas-play');
const timecode = page.getByTestId('canvas-timecode');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const invoke = (action, payload) =>
  page.evaluate(({ action, payload }) => window.studio.invoke(action, payload), {
    action,
    payload,
  });
const state = async () => {
  const result = await invoke('state');
  assert.equal(result.ok, true);
  return result.value;
};
const snapshot = async () => {
  const { dirty, canUndo, canRedo, project } = await state();
  return { dirty, canUndo, canRedo, project };
};
const expectPage = async (entry) => {
  await current.filter({ hasText: entry.name }).waitFor();
  await transport.waitFor();
  assert.equal(await current.getAttribute('title'), entry.name);
};
const expectFocus = (locator) => locator.evaluate((element) => element === document.activeElement);
const expectChoice = async (index, entry, labels) => {
  const item = items.nth(index);
  const text = await item.innerText();
  assert.match(text, new RegExp(entry.name));
  for (const label of labels) assert.ok(text.includes(label), '菜单项缺少出口 ' + label);
  return item;
};

try {
  await page.getByText('流程工作区', { exact: true }).waitFor();
  await page.evaluate(() => {
    window.__navigationAudio = [];
    window.Audio = new Proxy(window.Audio, {
      construct(target, args) {
        const element = Reflect.construct(target, args);
        window.__navigationAudio.push(element);
        return element;
      },
    });
  });
  const clean = await snapshot();
  assert.equal(clean.dirty, false);
  assert.equal(clean.canUndo, false);
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await navigator.waitFor({ timeout: 4000 });
  await expectPage(start);
  assert.equal(await previous.isDisabled(), true);
  assert.equal(await previous.getAttribute('title'), '当前页没有上游页面');

  // Repeated destinations are distinct forward choices and one grouped upstream.
  await page.getByTestId('canvas-step-forward').click();
  await transport.click();
  await page.waitForFunction(() => {
    const play = document.querySelector('[data-testid="canvas-play"]');
    return play?.getAttribute('aria-pressed') === 'true';
  });
  assert.notEqual(await timecode.inputValue(), '00:00:00.000');
  await page.waitForFunction(() =>
    window.__navigationAudio.some((media) => !media.paused && media.currentTime > 0),
  );
  await next.click();
  await menu.waitFor();
  assert.equal(await items.count(), 2);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await expectFocus(next), true);
  assert.equal(await transport.getAttribute('aria-pressed'), 'true', 'Esc 仅关闭导航菜单');
  await next.click();
  const openedAudioCount = await page.evaluate(() => window.__navigationAudio.length);
  await (await expectChoice(0, fork, [start.exits[0].label])).click();
  await expectPage(fork);
  assert.equal(await transport.getAttribute('aria-pressed'), 'false');
  assert.equal(await timecode.inputValue(), '00:00:00.000');
  await page.waitForFunction(() => window.__navigationAudio.every((media) => media.paused));
  assert.equal(
    await page.evaluate(() => window.__navigationAudio.length),
    openedAudioCount,
    '暂停切页时目标页的背景音不能被短暂启动',
  );
  assert.deepEqual(await snapshot(), clean);

  // Both incoming edges from the original page are grouped, then real arrival
  // from the other source switches the highlighted entry independently.
  await previous.click();
  await menu.waitFor();
  assert.equal(await items.count(), 2);
  const firstArrival = await expectChoice(
    0,
    start,
    start.exits.map((exit) => exit.label),
  );
  assert.match(await firstArrival.innerText(), /刚才来路/);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await expectFocus(previous), true);
  await previous.click();
  await menu.waitFor();
  await page.keyboard.press('Tab');
  await menu.waitFor({ state: 'hidden' });

  const assets = page.getByTestId('assets-panel');
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  await assets.getByLabel('搜索素材').fill(audition.name);
  const auditionRow = assets.locator(`[data-asset-id="${audition.id}"]`);
  await auditionRow.getByRole('button', { name: '试听', exact: true }).click();
  await auditionRow.getByRole('button', { name: '停止试听', exact: true }).waitFor();
  await page.waitForFunction(() => window.__navigationAudio.some((media) => !media.paused));

  await next.click();
  await menu.waitFor();
  assert.equal(await items.count(), 3);
  await expectChoice(0, fireflies, [firstExit.label]);
  await expectChoice(1, valley, [valleyExit.label]);
  await expectChoice(2, fireflies, [repeatedExit.label]);
  assert.equal(await expectFocus(items.first()), true);
  await page.keyboard.press('ArrowUp');
  assert.equal(await expectFocus(items.last()), true);
  await page.keyboard.press('Enter');
  await expectPage(fireflies);
  await auditionRow.getByRole('button', { name: '试听', exact: true }).waitFor();
  await page.waitForFunction(() => window.__navigationAudio.every((media) => media.paused));

  await next.click();
  await expectPage(fork);
  assert.equal(await menu.count(), 0, '单个出口应直接跳转');
  await previous.click();
  await menu.waitFor();
  const secondArrival = await expectChoice(0, fireflies, [returnExit.label]);
  assert.match(await secondArrival.innerText(), /刚才来路/);
  assert.doesNotMatch(await items.nth(1).innerText(), /刚才来路/);
  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await page.screenshot({ path: join(run, theme + '-upstream.png'), animations: 'disabled' });
  }
  await page.keyboard.press('ArrowDown');
  assert.equal(await expectFocus(items.nth(1)), true);
  await page.keyboard.press('Enter');
  await expectPage(start);
  assert.deepEqual(await snapshot(), clean);

  const editedName = start.name + ' · 已编辑';
  const edit = await invoke('command', {
    type: 'page.patch',
    pageId: start.id,
    patch: { name: editedName },
  });
  assert.equal(edit.ok, true);
  const dirty = await snapshot();
  assert.equal(dirty.dirty, true);
  assert.equal(dirty.canUndo, true);
  assert.deepEqual(
    dirty.project.pages.map((entry) => entry.exits),
    clean.project.pages.map((entry) => entry.exits),
  );
  await next.click();
  await (await expectChoice(1, fork, [start.exits[1].label])).click();
  await expectPage(fork);

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().includes('index.html'),
    );
    win.unmaximize();
    win.setSize(1000, 760);
    win.webContents.setZoomFactor(1.5);
  });
  await page.waitForFunction(() => innerWidth < 700);
  await expectPage(fork);
  const toolbarBounds = await page.evaluate(() => ({
    available: innerWidth,
    navigation: document.querySelector('[data-testid="page-flow-nav"]').getBoundingClientRect()
      .right,
    actionsStart: document.querySelector('.workspace-switch').getBoundingClientRect().left,
    actionsEnd: document.querySelector('.workspace-actions').getBoundingClientRect().right,
  }));
  assert.ok(toolbarBounds.navigation <= toolbarBounds.actionsStart, JSON.stringify(toolbarBounds));
  assert.ok(toolbarBounds.actionsEnd <= toolbarBounds.available + 1, JSON.stringify(toolbarBounds));
  const previewOptions = page.getByRole('button', { name: '预览选项', exact: true });
  await previewOptions.click({ timeout: 5000 });
  await page.getByRole('menu', { name: '预览选项', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await next.click();
  await menu.waitFor();
  const menuBounds = await menu.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(menuBounds, '窄窗分支菜单应可见');
  assert.ok(menuBounds.x >= 0 && menuBounds.y >= 0);
  assert.ok(menuBounds.x + menuBounds.width <= viewport.width + 1);
  assert.ok(menuBounds.y + menuBounds.height <= viewport.height + 1);
  // Capture the native content at zoom: the automation viewport screenshot
  // can crop the right edge when Chromium zoom and display scaling combine.
  const narrowScreenshot = await app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().includes('index.html'),
    ).webContents;
    return (await contents.capturePage()).toPNG().toString('base64');
  });
  await writeFile(join(run, 'narrow-forward.png'), Buffer.from(narrowScreenshot, 'base64'));
  await page.getByTestId('canvas-timecode').click();
  await menu.waitFor({ state: 'hidden' });
  await next.click();
  await (await expectChoice(1, valley, [valleyExit.label])).click();
  await expectPage(valley);
  await next.click();
  await expectPage(end);
  assert.equal(await next.isDisabled(), true);
  assert.equal(await next.getAttribute('title'), '当前页没有已连接的下一页出口');
  assert.deepEqual(await snapshot(), dirty);

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1);
  });
  await page.waitForFunction(() => innerWidth >= 950);
  const opened = app.waitForEvent('window');
  await page
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const timelineWindow = await opened;
  const dockTimeline = timelineWindow.getByRole('button', { name: '回停时间线', exact: true });
  await dockTimeline.waitFor();
  await previous.click();
  await expectPage(valley);
  assert.equal(await menu.count(), 0, '唯一上游应直接跳转');
  assert.equal(timelineWindow.isClosed(), false, '页间跳转应保留同一个独立时间线窗口');
  await dockTimeline.click();

  await undo.click();
  assert.equal((await state()).project.pages[0].name, start.name);
  assert.equal((await state()).dirty, false);
  assert.equal((await state()).canUndo, false);
  assert.equal((await state()).canRedo, true);

  await page.getByRole('button', { name: '返回流程', exact: true }).click();
  await navigator.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '交互设计', exact: true }).click();
  await page.getByRole('main', { name: '交互设计工作区' }).waitFor();
  assert.equal(await navigator.count(), 0);
  const interactionPage = page.getByRole('combobox', { name: '当前页面', exact: true });
  await interactionPage.selectOption(fork.id);
  assert.equal(await interactionPage.inputValue(), fork.id);
  assert.equal((await state()).dirty, false);
  assert.deepEqual(errors, []);
  console.log('PASS 页面流程导航、键盘与焦点、试听与播放停止、窄窗及历史完整性', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png'), animations: 'disabled' }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await close();
}
