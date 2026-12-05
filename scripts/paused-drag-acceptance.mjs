import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const dir = resolve('.agent/runs/20261115-workspace', 'paused-drag-' + Date.now());
const projectDir = join(dir, 'project');
await mkdir(dir, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const json = join(projectDir, 'project.json');
const original = JSON.parse(await readFile(json, 'utf8'));
const first = original.pages[0];
const img = first.layers.find((l) => l.type === 'image');
first.layers = [img];
Object.assign(img, {
  x: 250,
  y: 120,
  width: 320,
  height: 180,
  appearAt: 0,
  motion: null,
  effect: { type: 'none', duration: 0.5 },
});
await writeFile(json, JSON.stringify(original));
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
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (!page) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page);
  page.setDefaultTimeout(5000);
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  const ruler = page.getByTestId('timeline-ruler');
  const state = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project);
  const layer = page.locator('[data-layer="' + img.id + '"]');
  async function drag(target = layer) {
    const hit = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const fractions = [0.5, 0.25, 0.75];
      for (const x of fractions) {
        for (const y of fractions) {
          const point = { x: box.x + box.width * x, y: box.y + box.height * y };
          const hitLayer = document.elementFromPoint(point.x, point.y)?.closest('[data-layer]');
          if (hitLayer === element) return point;
        }
      }
      return null;
    });
    // A new image can land behind an existing layer at the centre of its bounds.
    assert.ok(hit, 'the layer has an unobstructed canvas point');
    const { x, y } = hit;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 12, { steps: 5 });
    await page.mouse.up();
  }
  const readLayer = (p) => p.pages[0].layers[0];
  await drag();
  const positioned = await state();
  assert.ok(readLayer(positioned).x > img.x, 'static image moves');
  await ruler.focus();
  await ruler.press('Home');
  await ruler.press('ArrowRight');
  assert.ok(Number(await ruler.getAttribute('aria-valuenow')) > 0, 'scrubbed to paused time');
  await drag();
  const moved = await state();
  assert.ok(readLayer(moved).x > readLayer(positioned).x, 'scrubbed, paused canvas accepts drag');
  assert.equal(moved.revision, positioned.revision + 1, 'single gesture is one command');
  await page.evaluate(() => window.studio.invoke('undo'));
  assert.equal(
    readLayer(await state()).x,
    readLayer(positioned).x,
    'undo restores previous placement',
  );
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  await page.getByRole('button', { name: '添加到页面', exact: true }).first().click();
  const added = (await state()).pages[0].layers.find((l) => l.id !== img.id);
  assert.ok(added, 'asset added to page');
  const addedTarget = page.locator('.layer.selected[data-layer="' + added.id + '"]');
  await addedTarget.waitFor();
  await drag(addedTarget);
  assert.ok(
    (await state()).pages[0].layers.find((l) => l.id === added.id).x > added.x,
    'newly added image can be dragged without leaving editing',
  );
  await page.screenshot({ path: join(dir, 'paused-canvas.png') });
  console.log('PASS static and paused drag, single undo. ' + dir);
} finally {
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
}
