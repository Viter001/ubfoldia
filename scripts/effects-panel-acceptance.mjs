import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { waitForPredicate } from './lib/electron-harness.mjs';

const dir = resolve('.agent/runs/20261115-effects', 'effects-panel-' + Date.now());
const projectDir = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const json = join(projectDir, 'project.json');
const project = JSON.parse(await readFile(json, 'utf8'));
const pageProject = project.pages[0];
const image = pageProject.layers.find((layer) => layer.type === 'image');
pageProject.layers = [image];
Object.assign(image, {
  x: 250,
  y: 120,
  width: 320,
  height: 180,
  appearAt: 0,
  motion: null,
  opacity: null,
  crop: null,
  effect: { type: 'none', duration: 0.5 },
});
await writeFile(json, JSON.stringify(project));

const env = { ...process.env, STUDIO_USER_DATA: join(dir, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME,
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + projectDir],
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
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  await page.locator('[data-layer="' + image.id + '"]').click();

  const state = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project);
  const readLayer = (snapshot) => snapshot.pages[0].layers[0];
  await page.getByRole('tab', { name: '效果', exact: true }).click();
  const effects = page.getByLabel('效果组件');
  await effects.waitFor();
  const effectText = await effects.innerText();
  for (const label of ['运动', '裁剪', '不透明度', '进场淡入', '添加效果']) {
    assert.match(effectText, new RegExp(label));
  }

  await effects.getByRole('checkbox', { name: /运动/ }).click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => Boolean(reply.value.project.pages[0].layers[0].motion)),
  );
  let snapshot = await state();
  assert.ok(readLayer(snapshot).motion, 'motion effect can be enabled');
  assert.equal(readLayer(snapshot).x, image.x, 'enabling motion does not move the layer');

  const ruler = page.getByTestId('timeline-ruler');
  await ruler.focus();
  await ruler.press('Home');
  await ruler.press('ArrowRight');
  const addPosition = page
    .locator('.timeline-keyframes-head')
    .filter({ hasText: '位置' })
    .getByRole('button');
  await addPosition.click();
  snapshot = await state();
  assert.equal(readLayer(snapshot).motion.translate.length, 1, 'position keyframe inserted');

  await ruler.focus();
  await ruler.press('Home');
  for (let index = 0; index < 10; index += 1) await ruler.press('ArrowRight');
  const baseBefore = readLayer(await state());
  const layer = page.locator('[data-layer="' + image.id + '"]');
  const box = await layer.boundingBox();
  assert.ok(box?.width > 0);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y + 12, { steps: 5 });
  await page.mouse.up();

  const edited = readLayer(await state());
  assert.equal(edited.x, baseBefore.x, 'paused keyframe drag keeps the base position');
  assert.equal(edited.y, baseBefore.y, 'paused keyframe drag keeps the base Y');
  assert.ok(edited.motion.translate.length > 1, 'drag adds a keyframe at the playhead');
  assert.ok(
    edited.motion.translate.some((key) => Math.abs(key.at - 1) < 0.15 && key.x > 0),
    'new keyframe lands near the current playhead time',
  );
  assert.equal(edited.motion.rotation.length, baseBefore.motion.rotation.length);
  assert.equal(edited.motion.scale.length, baseBefore.motion.scale.length);

  await page.evaluate(() => window.studio.invoke('undo'));
  const undone = readLayer(await state());
  assert.equal(undone.motion.translate.length, baseBefore.motion.translate.length);
  assert.equal(undone.x, baseBefore.x);

  await page.getByLabel('添加效果').selectOption('opacity');
  snapshot = await state();
  assert.equal(readLayer(snapshot).opacity?.value, 1, 'opacity effect can be added');
  await page.getByRole('checkbox', { name: /进场淡入/ }).click();
  await waitForPredicate(page, () =>
    window.studio
      .invoke('state')
      .then((reply) => reply.value.project.pages[0].layers[0].effect.type === 'fade'),
  );
  snapshot = await state();
  assert.equal(readLayer(snapshot).effect.type, 'fade', 'entry fade is managed as an effect');

  await page.screenshot({ path: join(dir, 'effects-panel.png') });
  console.log('PASS effect stack, add menu, current-time keyframe drag, opacity and fade. ' + dir);
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
}
