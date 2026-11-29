import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';

const runs = resolve('.agent/runs');
await mkdir(runs, { recursive: true });
const fixture = await mkdtemp(join(runs, 'timeline-selection-'));
const project = JSON.parse(await readFile('examples/林间来信/project.json', 'utf8'));
const first = project.pages[0];
const text = first.layers.find((layer) => layer.type === 'text');
project.pages = [first];
project.assets = project.assets.filter((asset) => asset.id === first.music.assetId);
await mkdir(join(fixture, 'assets'));
for (const asset of project.assets)
  await copyFile(join('examples/林间来信', asset.path), join(fixture, asset.path));
project.startPageId = first.id;
Object.assign(first, { voice: null, exits: [] });
first.layers = ['A', 'B', 'C'].map((name, index) => ({
  ...text,
  id: 'clip-' + name,
  name,
  text: name,
  appearAt: index * 2,
  duration: 1,
}));
Object.assign(first.layers[0], {
  opacity: { value: 0.25 },
  effect: { type: 'fade', duration: 0.1 },
  motion: { delay: 0, duration: 1, translate: [{ at: 0, x: 0, y: 0 }], scale: [], rotation: [] },
});
await writeFile(join(fixture, 'project.json'), JSON.stringify(project));
const env = { ...process.env, STUDIO_USER_DATA: join(fixture, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const packaged = env.STUDIO_EXECUTABLE;
const executablePath = packaged || env.STUDIO_ELECTRON_RUNTIME;
const app = await electron.launch({
  executablePath,
  args: [...(packaged ? [] : ['.']), '--project=' + fixture],
  env,
});
try {
  let page;
  for (let attempt = 0; attempt < 150 && !page; attempt++) {
    page = app.windows().find((window) => window.url().includes('index.html'));
    if (!page) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(page, 'editor window opened');
  page.setDefaultTimeout(8000);
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const previewLayer = page.locator('.player [data-layer="clip-A"]');
  await previewLayer.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('.player [data-layer="clip-A"]');
    return el && Math.abs(Number(getComputedStyle(el).opacity) - 0.25) < 0.01;
  });
  const opacity = await previewLayer.evaluate((element) =>
    Number(getComputedStyle(element).opacity),
  );
  assert.equal(opacity, 0.25);
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  const clip = (name) => page.locator('[data-layer-id="clip-' + name + '"]');
  const request = (action, payload) =>
    page.evaluate(([key, data]) => window.studio.invoke(key, data), [action, payload]);
  const state = async () => (await request('state')).value;
  const layers = async () => (await state()).project.pages[0].layers;
  async function drag(box, dx, dy) {
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  }
  await drag(await page.getByTestId('page-h-middle-bar').boundingBox(), 0, -180);
  await page.getByTestId('timeline-fit').click();
  await page.locator('[data-layer="clip-A"]').click();
  const beforeResize = (await layers()).find((layer) => layer.name === 'A');
  await drag(await page.getByRole('button', { name: '调整图层大小' }).boundingBox(), 22, 12);
  const afterResize = (await layers()).find((layer) => layer.name === 'A');
  assert.ok(afterResize.width > beforeResize.width && afterResize.height > beforeResize.height);
  assert.deepEqual(afterResize.motion, beforeResize.motion);
  await clip('A').click();
  await clip('B').click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('.timeline-clip.selected').count(), 2);
  await drag(await clip('C').boundingBox(), 24, 0);
  const positions = Object.fromEntries(
    (await layers()).map((layer) => [layer.name, layer.appearAt]),
  );
  assert.equal(positions.A, 0);
  assert.equal(positions.B, 2);
  assert.ok(positions.C > 4);
  await request('undo');
  const before = await state();
  assert.ok(before.canRedo);
  const field = page.getByRole('textbox', { name: '文字内容' });
  await field.focus();
  await field.blur();
  const after = await state();
  assert.ok(after.canRedo);
  assert.equal(after.project.revision, before.project.revision);
  await request('redo');
  assert.equal((await layers()).find((layer) => layer.name === 'C').appearAt, positions.C);
  await clip('A').press('Enter');
  await clip('A').press('Control+c');
  const trackId = (await layers()).find((layer) => layer.name === 'B').trackId;
  const lock = (locked) =>
    request('command', {
      type: 'track.patch',
      pageId: first.id,
      group: 'object',
      trackId,
      patch: { locked },
    });
  assert.ok((await lock(true)).ok);
  await clip('B').press('Enter');
  await clip('B').press('Control+x');
  assert.ok((await lock(false)).ok);
  const ruler = page.getByTestId('timeline-ruler');
  await ruler.press('End');
  await ruler.press('Control+v');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="timeline-object-clip"]').length === 4,
  );
  const pasted = (await layers()).find((layer) => !first.layers.some((old) => old.id === layer.id));
  assert.equal(pasted.text, 'A');
  const audio = page.getByTestId('timeline-audio-clip');
  await audio.scrollIntoViewIfNeeded();
  const music = async () => (await state()).project.pages[0].audioClips[0];
  const originalMusic = await music();
  assert.equal(originalMusic.untilPageExit, true);
  await drag(await audio.boundingBox(), 32, 0);
  const movedMusic = await music();
  assert.ok(movedMusic.startAt > originalMusic.startAt);
  assert.deepEqual(movedMusic, { ...originalMusic, startAt: movedMusic.startAt });
  assert.ok((await request('save')).ok);
  const saved = JSON.parse(await readFile(join(fixture, 'project.json'), 'utf8'));
  assert.deepEqual(saved.pages[0].audioClips[0], movedMusic);
  await drag(await audio.locator('.timeline-clip-handle.end').boundingBox(), -24, 0);
  const trimmedMusic = await music();
  assert.ok(trimmedMusic.duration < movedMusic.duration);
  assert.ok(!trimmedMusic.untilPageExit);
  console.log('通过：背景音乐平移、保存及实际裁剪；动画图层缩放；淡入终点', opacity);
  console.log('通过：拖动新片段、失焦后重做、锁定剪切后粘贴', positions);
} finally {
  await app
    .evaluate(({ app: desktop }) => {
      setImmediate(() => desktop.exit(0));
    })
    .catch(() => {});
  await app.close().catch(() => {});
}
