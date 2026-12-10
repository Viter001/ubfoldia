import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const run = resolve('.agent/runs/20261119-track-order', 'desktop-' + Date.now());
const project = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const file = join(project, 'project.json');
const fixture = JSON.parse(await readFile(file, 'utf8'));
const first = fixture.pages[0];
first.objectTracks = ['字幕', '插画', '底色'].map((name, i) => ({
  id: 'object-' + i,
  name,
  visible: true,
  locked: false,
}));
const [art, caption] = first.layers;
art.trackId = 'object-1';
caption.trackId = 'object-0';
await writeFile(file, JSON.stringify(fixture));
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile') };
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
  const bar = await page.getByTestId('page-h-middle-bar').boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2, bar.y - 145, { steps: 6 });
  await page.mouse.up();
  const heads = page.getByTestId('timeline-object-track-head');
  const head = (id) =>
    page.locator('[data-testid="timeline-object-track-head"][data-track-id="' + id + '"]');
  const title = head(caption.trackId);
  const picture = head(art.trackId);
  const foreground = async (id) => {
    await page.waitForFunction(
      (expected) => {
        const stage = document.querySelector('.page-stage');
        const layer = stage.querySelector('[data-layer="' + expected + '"]');
        if (!layer) return false;
        const rect = layer.getBoundingClientRect();
        return (
          document
            .elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            .find((el) => el.matches('[data-layer]'))
            ?.getAttribute('data-layer') === expected
        );
      },
      id,
      { timeout: 4000 },
    );
  };
  assert.ok(
    await heads
      .first()
      .getByRole('button', { name: /上移一层/ })
      .isDisabled(),
  );
  assert.ok(
    await heads
      .last()
      .getByRole('button', { name: /下移一层/ })
      .isDisabled(),
  );
  await foreground(caption.id);
  await title.getByRole('button', { name: /下移一层/ }).click();
  await title.getByRole('button', { name: '对象 2 上移一层' }).waitFor();
  await foreground(art.id);
  const source = await title.locator('strong').boundingBox();
  const destination = await picture.boundingBox();
  await page.mouse.move(source.x + 3, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + 20, destination.y + destination.height / 2, { steps: 8 });
  assert.equal(await picture.getAttribute('data-insert'), 'before');
  await page.mouse.up();
  await title.getByRole('button', { name: '对象 3 下移一层' }).waitFor();
  await foreground(caption.id);
  assert.equal(await title.locator('strong').textContent(), '字幕');

  await title.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '下移一层' }).click();
  await foreground(art.id);
  const audio = page.getByTestId('timeline-audio-track-head');
  const audioId = await audio.first().getAttribute('data-track-id');
  await audio
    .first()
    .getByRole('button', { name: /下移一层/ })
    .click();
  await page.waitForFunction(
    (id) =>
      document.querySelectorAll('[data-testid="timeline-audio-track-head"]')[1]?.dataset.trackId ===
      id,
    audioId,
  );
  await title.getByRole('button', { name: /锁定对象轨/ }).click();
  const ruler = page.getByTestId('timeline-ruler');
  const initial = await ruler.boundingBox();
  const clip = page.locator(
    '[data-testid="timeline-object-clip"][data-layer-id="' + caption.id + '"]',
  );
  const pressed = await clip.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    for (const fraction of [0.5, 0.7, 0.3, 0.85, 0.15]) {
      const y = bounds.top + bounds.height * fraction;
      const target = element.ownerDocument.elementFromPoint(x, y);
      if (element.contains(target) && !target.closest('[data-animation-handle]')) return { x, y };
    }
    return null;
  });
  assert.ok(pressed, 'a visible clip move or trim target remains available');
  await page.mouse.move(pressed.x, pressed.y);
  await page.mouse.down();
  const notice = page.locator('.timeline-notice');
  await notice.waitFor();
  assert.match(await notice.innerText(), /已锁定，先解锁再移动或裁剪/);
  assert.deepEqual(await ruler.boundingBox(), initial);
  const clipBox = await clip.boundingBox();
  const tip = await notice.boundingBox();
  assert.ok(Math.abs(tip.y - (clipBox.y + clipBox.height / 2)) < 60);
  const palette = await notice.evaluate((element) => {
    const reference = element.ownerDocument.createElement('span');
    reference.style.backgroundColor = 'var(--panel)';
    reference.style.color = 'var(--text)';
    element.append(reference);
    const actual = getComputedStyle(element);
    const theme = getComputedStyle(reference);
    const result = {
      actual: [actual.backgroundColor, actual.color],
      theme: [theme.backgroundColor, theme.color],
    };
    reference.remove();
    return result;
  });
  assert.deepEqual(palette.actual, palette.theme, 'lock notice follows the active theme');
  await page.screenshot({ path: join(run, 'locked-track.png') });
  await page.waitForTimeout(2200);
  assert.ok(await notice.isVisible());
  await page.mouse.up();
  await notice.waitFor({ state: 'detached', timeout: 400 });
  assert.ok(await title.getByRole('button', { name: /上移一层/ }).isDisabled());
  await title.locator('.timeline-track-select').dblclick();
  const field = page.getByRole('textbox', { name: '轨道名称' });
  await field.fill('对白');
  await field.press('Enter');
  await page.evaluate(() => window.studio.invoke('save'));
  const saved = JSON.parse(await readFile(file, 'utf8')).pages[0];
  assert.deepEqual(
    saved.objectTracks.map((t) => t.name),
    ['插画', '对白', '底色'],
  );
  assert.equal(saved.audioTracks[1].id, audioId);
  assert.equal(saved.layers.find((l) => l.id === caption.id).trackId, caption.trackId);
  await clip.focus();
  await clip.press('Enter');
  await clip.press('Alt+ArrowRight');
  await notice.waitFor();
  assert.equal(await clip.evaluate((el) => el === el.ownerDocument.activeElement), true);
  assert.ok(Math.abs((await notice.boundingBox()).x - clipBox.x) < 24);
  await picture.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除轨道' }).click();
  const dialog = page.getByRole('dialog', { name: '删除轨道' });
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await heads.count(), 3);
  await picture.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除轨道' }).click();
  await dialog.getByRole('button', { name: '删除', exact: true }).click();
  await picture.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(
    'PASS track header arrows, drag, menu, canvas hit order, audio order, lock feedback and save',
    run,
  );
} finally {
  await app.evaluate(({ app: studio }) => studio.exit(0)).catch(() => {});
}
