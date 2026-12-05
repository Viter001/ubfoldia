import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForPredicate } from './lib/electron-harness.mjs';

const runs = resolve('.agent/runs');
await mkdir(runs, { recursive: true });
const run = await mkdtemp(join(runs, 'editor-audit-'));
const dir = join(run, 'original'),
  other = join(run, 'other');
await cp('examples/林间来信', dir, { recursive: true });
await cp(dir, other, { recursive: true });
const disk = async (root = dir) => JSON.parse(await readFile(join(root, 'project.json'), 'utf8'));
const alternate = await disk(other);
alternate.id = 'second-project';
await writeFile(join(other, 'project.json'), JSON.stringify(alternate));
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const packaged = env.STUDIO_EXECUTABLE;
const executablePath = packaged || env.STUDIO_ELECTRON_RUNTIME;
const prefix = packaged ? [] : ['.'];
const app = await electron.launch({ executablePath, args: [...prefix, '--project=' + dir], env });
try {
  let page;
  for (let attempt = 0; attempt < 150 && !page; attempt++) {
    page = app.windows().find((win) => win.url().includes('index.html'));
    if (!page) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(page);
  page.setDefaultTimeout(8000);
  const invoke = (action, payload) =>
    page.evaluate(([key, data]) => window.studio.invoke(key, data), [action, payload]);
  const state = async () => (await invoke('state')).value;
  const card = page.locator('.react-flow__node').first();
  await card.click();
  const id = await card.getAttribute('data-id');
  const position = (project) => project.pages.find((item) => item.id === id).position;
  const before = position((await state()).project);
  await card.press('ArrowDown');
  await waitForPredicate(
    page,
    async ([id, y]) =>
      (await window.studio.invoke('state')).value.project.pages.find((pg) => pg.id === id).position
        .y === y,
    [id, before.y + 5],
  );
  const moved = position((await state()).project);
  assert.equal(moved.y, before.y + 5);
  await invoke('save');
  assert.deepEqual(position(await disk()), moved);
  await invoke('undo');
  assert.deepEqual(position((await state()).project), before);
  await page.getByRole('button', { name: /页面编辑/ }).click();
  await page.locator('.layer-name').filter({ hasText: '故事文字' }).click();
  const width = page.getByRole('spinbutton', { name: '宽度', exact: true });
  const previousWidth = Number(await width.inputValue());
  const savedBefore = await disk();
  await width.fill('0');
  assert.equal((await invoke('save')).ok, false, 'invalid width must block save');
  assert.equal(await width.inputValue(), '0');
  assert.deepEqual(await disk(), savedBefore);
  assert.equal((await invoke('save')).ok, false, 'repeated save still fails');
  await width.fill(String(previousWidth + 1));
  assert.ok((await invoke('save')).ok);
  assert.ok(
    (await disk()).pages.some((pg) => pg.layers.some((layer) => layer.width === previousWidth + 1)),
  );
  const childPromise = app.waitForEvent('window');
  await page
    .getByTestId('page-h-region-bottom')
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const child = await childPromise;
  const ruler = child.getByTestId('timeline-ruler');
  await ruler.press('m');
  const marks = (project) => project.pages.find((pg) => pg.id === id).markers.length;
  const count = marks((await state()).project);
  await ruler.press('Control+s');
  await waitForPredicate(page, async () => !(await window.studio.invoke('state')).value.dirty);
  assert.equal(marks(await disk()), count);
  await ruler.press('Control+z');
  assert.equal(marks((await state()).project), count - 1);
  await ruler.press('Control+Shift+z');
  assert.equal(marks((await state()).project), count);
  await child.getByRole('button', { name: '回停时间线' }).click();
  assert.ok(
    (await invoke('command', { type: 'page.patch', pageId: id, patch: { name: '未保存' } })).ok,
  );
  async function secondLaunch() {
    const binary = executablePath ?? (await import('electron')).default;
    const second = spawn(binary, [...prefix, '--project=' + other], {
      env,
      windowsHide: true,
      stdio: 'ignore',
    });
    await new Promise((done, fail) => {
      second.once('error', fail);
      second.once('exit', done);
    });
  }
  await secondLaunch();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await state()).root, dir);
  await secondLaunch();
  await page.getByRole('button', { name: /不保存|放弃/ }).click();
  await waitForPredicate(
    page,
    async () => (await window.studio.invoke('state')).value.project.id === 'second-project',
  );
  console.log(
    'PASS invalid save, detached save/undo/redo, persistent arrow movement, second instance cancel/open',
  );
} finally {
  await app
    .evaluate(({ app: desktop }) => {
      setImmediate(() => desktop.exit(0));
    })
    .catch(() => {});
  await app.close().catch(() => {});
}
