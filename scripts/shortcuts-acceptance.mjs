import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/shortcut-acceptance', String(Date.now()));
const projectDir = join(run, 'book');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const projectFile = join(projectDir, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const first = fixture.pages[0];
const image = first.layers.find((layer) => layer.type === 'image');
Object.assign(image, {
  x: 160,
  y: 95,
  width: 310,
  height: 200,
  duration: 5,
  appearAt: 0,
  motion: null,
  opacity: null,
});
await writeFile(projectFile, JSON.stringify(fixture));

let session = await launchProject(run, projectDir);
let page = session.page;
const row = (id) => page.locator('[data-shortcut="' + id + '"]');
const slot = (id, i = 0) => row(id).locator('.shortcut-key').nth(i);
const state = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function expectState(check, message) {
  const until = Date.now() + 5000;
  do {
    const current = await state();
    if (check(current)) return current;
    await sleep(40);
  } while (Date.now() < until);
  throw new Error(message);
}
async function settings() {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: /快捷键/ }).click();
  await row('global.save').waitFor();
}
async function bind(id, chord, index = 0) {
  await slot(id, index).click();
  await page.keyboard.press(chord);
}
const closeSettings = () => page.getByRole('button', { name: '关闭设置' }).click();
const beforeDirty = () => state().then((s) => s.dirty);
const markers = (s) => s.project.pages[0].markers.length;
const layer = (s) => s.project.pages[0].layers.find((l) => l.id === image.id);

try {
  const node = page.locator('.react-flow__node[data-id="' + first.id + '"]');
  await node.click();
  await node.press('ArrowRight');
  await expectState(
    (s) => s.dirty && s.project.pages[0].position.x !== first.position.x,
    '流程卡片未移动',
  );
  await node.press('Control+o');
  const leave = page.getByRole('dialog', { name: '继续前保存更改？' });
  await leave.waitFor();
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  await leave.waitFor({ state: 'detached' });
  assert.equal(await beforeDirty(), true, '离开确认时后台命令必须挂起');
  await settings();
  const search = page.getByRole('searchbox', { name: '搜索快捷键' });
  await search.fill('移动关键帧');
  assert.deepEqual(
    await page
      .locator('[data-shortcut]')
      .evaluateAll((rows) => rows.map((r) => r.dataset.shortcut)),
    ['effects.move'],
  );
  await page.getByRole('button', { name: '按键查找', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(
    (
      await page
        .locator('[data-shortcut]')
        .evaluateAll((rows) => rows.map((r) => r.dataset.shortcut))
    ).sort(),
    ['canvas.move', 'effects.move', 'flow.move', 'timeline.step'],
  );
  await page.screenshot({ path: join(run, 'lookup.png') });
  for (const key of ['Control+s', 'Control+z', 'Space', 'Escape']) await page.keyboard.press(key);
  assert.equal(await beforeDirty(), true, '按键反查阻止后台保存和撤销');
  await row('global.save').waitFor();

  await bind('canvas.hand', 'Space');
  await page.screenshot({ path: join(run, 'conflict.png') });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await slot('canvas.hand').innerText(), 'H');
  await bind('canvas.hand', 'Space');
  await page.getByRole('button', { name: '替换并清空旧绑定' }).click();
  assert.equal(await slot('page.play').innerText(), '未绑定');
  await row('page.play').getByRole('button', { name: '恢复默认' }).click();
  await page.getByRole('button', { name: '替换并清空旧绑定' }).click();
  assert.equal(await slot('canvas.hand').innerText(), '未绑定');
  await bind('canvas.hand', 'm');
  await bind('global.redo', 'Delete', 1);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await slot('global.redo', 1).click();
  await page.getByRole('button', { name: '清空此键位' }).click();
  assert.equal(await slot('global.redo', 1).innerText(), '未绑定');
  await row('global.redo').getByRole('button', { name: '恢复默认' }).click();
  await slot('global.open').click();
  await page.keyboard.press('Tab');
  await page.getByText(/请使用非系统保留的键/).waitFor();
  await page.keyboard.press('Escape');
  await bind('global.save', 'Control+Shift+s');
  await page.screenshot({ path: join(run, 'bindings.png') });
  await closeSettings();
  await page.getByRole('button', { name: '文件', exact: true }).click();
  assert.match(
    await page.getByRole('menuitem', { name: '保存', exact: true }).innerText(),
    /Ctrl\+Shift\+S/i,
  );
  await page.keyboard.press('Escape');

  await node.click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  const canvas = page.getByTestId('page-canvas');
  const hand = page.getByTestId('page-tool-hand');
  assert.match(await hand.getAttribute('title'), /M/);
  await canvas.press('m');
  assert.equal(await hand.getAttribute('aria-pressed'), 'true');
  await canvas.press('m');
  assert.equal(await hand.getAttribute('aria-pressed'), 'false');
  await settings();
  await bind('canvas.hand', 'Space');
  await page.getByRole('button', { name: '替换并清空旧绑定' }).click();
  await closeSettings();
  await canvas.press('Space');
  assert.equal(await hand.getAttribute('aria-pressed'), 'true');
  const snap = page.getByTestId('canvas-toggle-snap');
  const previousSnap = await snap.getAttribute('aria-pressed');
  await snap.press('Space');
  assert.notEqual(
    await snap.getAttribute('aria-pressed'),
    previousSnap,
    '按钮的空格应激活按钮本身',
  );
  assert.equal(await hand.getAttribute('aria-pressed'), 'true', '按钮空格不应触发抓手');
  await canvas.press('Space');
  await settings();
  await bind('canvas.hand', 'm');
  await row('page.play').getByRole('button', { name: '恢复默认' }).click();
  await closeSettings();
  await page
    .locator('.scene [data-layer="' + image.id + '"]')
    .click({ position: { x: 18, y: 18 } });
  await canvas.press('ArrowRight');
  await expectState((s) => layer(s).x === image.x + 1, '画布方向键必须且只能微调 1 像素');
  const input = page.getByTestId('canvas-timecode');
  await input.focus();
  for (const key of ['ArrowRight', 'h', 'a', 'm', 'Space']) await input.press(key);
  assert.equal(await hand.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByTestId('canvas-play').getAttribute('aria-pressed'), 'false');
  await input.press('Control+s');
  assert.equal(await beforeDirty(), true, '旧保存键仍能保存');
  await input.press('Control+Shift+s');
  await expectState((s) => !s.dirty, '当前保存键应能在文本框内保存');
  await canvas.dispatchEvent('keydown', {
    key: 'm',
    code: 'KeyM',
    isComposing: true,
    bubbles: true,
  });
  assert.equal(await hand.getAttribute('aria-pressed'), 'false');

  const bottom = page.getByTestId('page-h-region-bottom');
  await bottom.getByRole('tab', { name: '效果控件', exact: true }).click();
  await page.getByTestId('stopwatch-opacity').click();
  const panel = page.getByTestId('effects-panel');
  const key = panel.locator('[data-testid="effects-keyframe"][data-property="opacity"]').first();
  await key.click();
  const before = layer(await state()).opacity.keyframes[0].at;
  await panel.press('ArrowRight');
  await expectState(
    (s) => Math.abs(layer(s).opacity.keyframes[0].at - before - 0.01) < 0.0001,
    '效果控件步进不准确',
  );
  assert.equal(layer(await state()).x, image.x + 1);

  await bottom.getByRole('tab', { name: '时间线', exact: true }).click();
  const created = session.app.waitForEvent('window');
  await bottom
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const child = await created;
  const ruler = child.getByTestId('timeline-ruler');
  await ruler.focus();
  const time = Number(await ruler.getAttribute('aria-valuenow'));
  await ruler.press('ArrowRight');
  assert.ok(Math.abs(Number(await ruler.getAttribute('aria-valuenow')) - time - 0.1) < 0.0001);
  const count = markers(await state());
  await settings();
  await ruler.press('m');
  await ruler.press('Space');
  assert.equal(markers(await state()), count, '主窗设置应挂起副窗面板键');
  assert.equal(await child.getByTestId('timeline-play').getAttribute('aria-pressed'), 'false');
  await closeSettings();
  await ruler.press('m');
  await expectState((s) => markers(s) === count + 1, '副窗 M 增加一个标记');
  assert.equal(await hand.getAttribute('aria-pressed'), 'false');
  await ruler.press('Control+z');
  await expectState((s) => markers(s) === count && s.canRedo, '副窗撤销只执行一次');
  await child.evaluate(() => {
    document.activeElement?.blur();
  });
  assert.equal(await child.evaluate(() => document.activeElement === document.body), true);
  await child.keyboard.press('Control+y');
  await expectState((s) => markers(s) === count + 1, '副窗 Ctrl+Y 必须重做');
  await ruler.press('Space');
  await child.locator('[data-testid="timeline-play"][aria-pressed="true"]').waitFor();
  await ruler.press('Escape');
  await child.locator('[data-testid="timeline-play"][aria-pressed="false"]').waitFor();
  await child.locator('[data-layer-id="' + image.id + '"].object-clip').click();
  await child.keyboard.press('Delete');
  await expectState((s) => !layer(s), '副窗 Delete 应删除所选片段');
  await child.keyboard.press('Control+z');
  await expectState((s) => !!layer(s), '副窗撤销可恢复片段');
  await ruler.press('Control+Shift+s');
  await expectState((s) => !s.dirty, '副窗应能执行自定义全局保存');
  await child.getByRole('button', { name: '回停时间线' }).click();
  await page.keyboard.press('Control+n');
  await page.getByRole('heading', { name: '给故事一个起点' }).waitFor();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await session.close();

  session = await launchProject(run, projectDir);
  page = session.page;
  await settings();
  assert.equal(await slot('canvas.hand').innerText(), 'M');
  assert.equal(await slot('global.save').innerText(), 'Ctrl+Shift+S');
  await closeSettings();
  await page.evaluate(() => {
    localStorage.setItem('ubfoldia.shortcuts.version', '1');
    localStorage.setItem(
      'ubfoldia.shortcuts',
      JSON.stringify({
        'canvas.hand': ['M'],
        'canvas.pivot': ['Q'],
        'global.save': ['Ctrl+Shift+S'],
      }),
    );
  });
  await page.reload();
  await settings();
  assert.equal(await slot('canvas.hand').innerText(), 'M');
  assert.equal(await slot('canvas.pivot').innerText(), 'Q');
  assert.equal(await slot('global.save').innerText(), 'Ctrl+Shift+S');
  assert.equal(await page.evaluate(() => localStorage.getItem('ubfoldia.shortcuts.version')), '2');
  await page.getByRole('button', { name: '全部恢复默认' }).click();
  assert.equal(await slot('canvas.hand').innerText(), 'H');
  assert.equal(await slot('canvas.pivot').innerText(), 'G');
  assert.equal(await slot('global.save').innerText(), 'Ctrl+S');
  assert.equal(await row('canvas.hand').getByRole('button', { name: '恢复默认' }).count(), 0);
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.isVisible())
      .setSize(1000, 700),
  );
  await page.waitForFunction(() => window.innerWidth <= 1000);
  const bounds = await page.locator('.shortcut-scroll').evaluate((el) => ({
    w: el.clientWidth,
    scroll: el.scrollWidth,
    h: el.clientHeight,
    total: el.scrollHeight,
  }));
  assert.ok(
    bounds.scroll <= bounds.w + 1 && bounds.total > bounds.h,
    '列表应独立纵向滚动且无横向溢出',
  );
  await page.screenshot({ path: join(run, 'settings-1000.png') });
  console.log(
    'PASS shortcut settings, input/IME, four panel scopes, detached window, conflicts, persisted remaps and resets.',
    run,
  );
} finally {
  await session.close();
}
