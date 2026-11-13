import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const run = resolve('.agent/runs/20261112-timeline', 'ui-' + Date.now());
const dir = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', dir, { recursive: true });
const file = join(dir, 'project.json');
const project = JSON.parse(await readFile(file, 'utf8'));
const first = project.pages[0];
const image = first.layers.find((layer) => layer.type === 'image');
Object.assign(image, {
  crop: { x: 0.1, y: 0.1, width: 0.75, height: 0.75 },
  pivot: { x: 0.25, y: 0.7 },
  motion: {
    delay: 1.25,
    duration: 0.5,
    rotation: [
      { at: 0, angle: 0 },
      { at: 0.5, angle: 30 },
    ],
    translate: [
      { at: 0, x: 0, y: 0 },
      { at: 0.5, x: 80, y: 20 },
    ],
  },
});
const text = first.layers.find((layer) => layer.type === 'text');
text.appearAt = 1.25;
const nextPage = project.pages.find((p) => p.id === first.exits[0].target);
assert.ok(nextPage);
nextPage.music = nextPage.voice = null;
nextPage.transition.type = 'none';
first.music = null;
first.voice = {
  assetId: project.assets.find((a) => a.kind === 'audio').id,
  volume: 0.5,
  startAt: 1.25,
};
await writeFile(file, JSON.stringify(project));
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile'), TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME,
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + dir],
  env,
});
try {
  let page;
  for (let i = 0; i < 120 && !page; i++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (!page) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page, 'renderer loaded');
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('.workspace-shell').waitFor();
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  await page.locator('.workspace-shell[data-workspace="page"]').waitFor();
  const timeline = page.getByTestId('page-timeline');
  await timeline.waitFor();
  const ruler = page.getByTestId('timeline-ruler');
  await ruler.focus();
  await ruler.press('ArrowRight');
  assert.ok(
    Number(await ruler.getAttribute('aria-valuenow')) > 0,
    'keyboard scrub advances playhead',
  );
  await ruler.press('Home');
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  const source = page
    .locator('.asset-item[draggable="true"]')
    .filter({ hasText: project.assets.find((a) => a.kind === 'audio').name })
    .first();
  const lane = page.locator('[data-testid="timeline-audio-track"][data-audio-lane="voice"]');
  const box = await lane.boundingBox();
  assert.ok(box && box.width > 60, 'audio lane visible');
  await source.dragTo(lane, {
    targetPosition: {
      x: Math.floor(box.width * 0.65),
      y: Math.max(1, Math.floor(box.height * 0.5)),
    },
  });
  const readProject = () =>
    page.evaluate(async () => (await window.studio.invoke('state')).value.project);
  const edited = (await readProject()).pages[0].voice;
  assert.ok(edited.startAt > 0 && edited.startAt !== 1.25, 'drag changes audio start time');
  await page.evaluate(() => window.studio.invoke('save'));
  const disk = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(disk.pages[0].voice, edited, 'edited cue saved in project');
  assert.deepEqual(disk.pages[0].layers[0].crop, image.crop);
  await page.evaluate(
    ({ id, voice }) =>
      window.studio.invoke('command', { type: 'page.patch', pageId: id, patch: { voice } }),
    { id: first.id, voice: first.voice },
  );
  await page.screenshot({ path: join(run, 'timeline.png') });
  await page.evaluate(() => {
    window.__timedAudio = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.__timedAudio.push(this);
      return play.call(this);
    };
  });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const surface = page.locator('.player-stage');
  const obj = surface.locator('[data-layer="' + image.id + '"]');
  const label = surface.locator('[data-layer="' + text.id + '"]');
  await obj.waitFor();
  assert.equal(await label.isVisible(), false, 'later object hidden on entry');
  assert.equal(await page.evaluate(() => window.__timedAudio.length), 0, 'no sound on entry');
  const position = () =>
    obj.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.transform, s.left, s.top, el.innerHTML];
    });
  const before = await position();
  await label.waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.__timedAudio.some((a) => a.currentTime > 0));
  await page.waitForTimeout(650);
  const after = await position();
  assert.notDeepEqual(after.slice(0, 3), before.slice(0, 3), 'visible layer actually moves');
  await page.waitForTimeout(120);
  assert.deepEqual((await position()).slice(0, 3), after.slice(0, 3), 'final pose held');
  await page.screenshot({ path: join(run, 'preview.png') });
  await surface.locator('..').getByRole('button', { name: '退出预览 Esc' }).click();
  await page.waitForFunction(() => window.__timedAudio.every((a) => a.paused));
  const played = await page.evaluate(() => window.__timedAudio.length);
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await page.locator('.choices button').first().click();
  await page.waitForTimeout(1450);
  assert.equal(
    await page.evaluate(() => window.__timedAudio.length),
    played,
    'leaving before cue cancels pending sound',
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS: delayed layer, combined motion, timed audio, final pose and preview cleanup. ' + run,
  );
} finally {
  // This instance owns a disposable copy; a dirty-project prompt would stall teardown.
  await app.evaluate(({ app: isolatedApp }) => isolatedApp.exit(0)).catch(() => {});
}
