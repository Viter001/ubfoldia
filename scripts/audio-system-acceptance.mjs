import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/20261203-audio', 'desktop-' + Date.now());
const project = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', project, { recursive: true });
const { page, close } = await launchProject(run, project);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const button = (name) => page.getByRole('button', { name, exact: true });
const snapshot = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
try {
  await button('音频视图').waitFor();
  const before = await snapshot();
  await button('音频视图').click();
  assert.equal((await snapshot()).project.revision, before.project.revision);
  await button('＋ BGM 卡').click();
  const card = page.locator('.react-flow__node-cue').first();
  await card.waitFor();
  const cue = (await snapshot()).project.audioCues[0];
  const handle = card.locator('.react-flow__resize-control.right').first();
  const edge = await handle.boundingBox();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 + 145, edge.y + edge.height / 2, { steps: 10 });
  await page.mouse.up();
  await waitForPredicate(
    page,
    async (width) =>
      (await window.studio.invoke('state')).value.project.audioCues[0].width > width + 20,
    cue.width,
  );
  const pages = page.locator('.react-flow__node-audioPage');
  const first = await pages.nth(0).boundingBox(),
    second = await pages.nth(1).boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(first.x - 6, first.y - 6);
  await page.mouse.down();
  await page.mouse.move(second.x + second.width + 5, second.y + second.height + 5, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const floating = page.locator('.cue-floating');
  await floating.getByText('批量连接音频卡 · 已选 2 页').waitFor();
  await floating.getByRole('button', { name: '连接', exact: true }).first().click();
  const bound = async () =>
    (await snapshot()).project.pages.filter((p) => p.globalAudio?.bgm?.cueId === cue.id).length;
  await waitForPredicate(
    page,
    async (id) =>
      (await window.studio.invoke('state')).value.project.pages.filter(
        (p) => p.globalAudio?.bgm?.cueId === id,
      ).length === 2,
    cue.id,
  );
  await page.keyboard.press('Control+z');
  await waitForPredicate(
    page,
    async (id) =>
      (await window.studio.invoke('state')).value.project.pages.every(
        (p) => p.globalAudio?.bgm?.cueId !== id,
      ),
    cue.id,
  );
  await floating.getByRole('button', { name: '连接', exact: true }).first().click();
  await page.screenshot({ path: join(run, 'audio-flow.png') });
  const from = await card.locator('.react-flow__handle.source').boundingBox();
  const to = await pages.nth(2).locator('.react-flow__handle.target').boundingBox();
  assert.ok(
    await card.locator('.react-flow__handle.source').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    }),
    '音频输出端口应可命中',
  );
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 14 });
  await page.mouse.up();
  await waitForPredicate(
    page,
    async (id) =>
      (await window.studio.invoke('state')).value.project.pages[2].globalAudio?.bgm?.cueId === id,
    cue.id,
  );
  await page.keyboard.press('Control+z');
  await waitForPredicate(
    page,
    async (id) =>
      (await window.studio.invoke('state')).value.project.pages[2].globalAudio?.bgm?.cueId !== id,
    cue.id,
  );
  await button('流程视图').click();
  assert.equal(await card.count(), 0);
  assert.equal(await bound(), 2);
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  assert.equal(await page.getByRole('tab', { name: '音频', exact: true }).count(), 0);
  await page.getByTestId('page-timeline').waitFor();
  const duck = button('全局 BGM 压低');
  await duck.click();
  await waitForPredicate(
    page,
    async () =>
      (await window.studio.invoke('state')).value.project.pages[0].globalAudio?.bgm?.override ===
      'duck',
  );
  // A number draft must accept a leading minus and commit the clamped dB.
  const duckInput = page.getByLabel('全局 BGM 压低分贝');
  await duckInput.click();
  await duckInput.press('Control+a');
  await duckInput.press('Backspace');
  await duckInput.pressSequentially('-15');
  assert.equal(await duckInput.inputValue(), '-15');
  await duckInput.press('Enter');
  await waitForPredicate(
    page,
    async () =>
      (await window.studio.invoke('state')).value.project.pages[0].globalAudio?.bgm?.duckDb === -15,
  );
  // Re-clicking the already-selected follow button must not create an undo step.
  const follow = button('全局 BGM 跟随');
  await follow.click();
  await waitForPredicate(
    page,
    async () =>
      (await window.studio.invoke('state')).value.project.pages[0].globalAudio?.bgm?.override ===
      'follow',
  );
  const followRevision = (await snapshot()).project.revision;
  await follow.click();
  assert.equal((await snapshot()).project.revision, followRevision);
  const clip = page.getByTestId('timeline-audio-clip').first();
  await clip.focus();
  await clip.press('Enter');
  await page.getByRole('tab', { name: '效果控件', exact: true }).click();
  const effects = page.getByRole('region', { name: '音频效果控件' });
  await effects.waitFor();
  const gain = effects.getByLabel('增益（dB）', { exact: true });
  await gain.fill('-6');
  await gain.press('Enter');
  await effects.getByRole('button', { name: '音量关键帧', exact: true }).click();
  await waitForPredicate(page, async () =>
    (await window.studio.invoke('state')).value.project.pages[0].audioClips.some((c) =>
      c.audioEffects?.gainKeyframes?.some((k) => k.value === -6),
    ),
  );
  await effects.getByLabel('滤镜预设').selectOption('phone');
  await waitForPredicate(page, async () =>
    (await window.studio.invoke('state')).value.project.pages[0].audioClips.some(
      (c) => c.filter?.type === 'phone',
    ),
  );
  await page.screenshot({ path: join(run, 'audio-effects.png') });
  await page.getByRole('tab', { name: '时间线', exact: true }).click();
  const firstPage = (await snapshot()).project.pages[0];
  const target = firstPage.audioClips.find((c) => c.filter?.type === 'phone');
  const clipRow = page.locator(
    '[data-clip-id="' + target.id + '"][data-testid="timeline-audio-clip"]',
  );
  await clipRow.focus();
  await clipRow.press('Enter');
  // Solo switch and the fade-out corner handle are real pointer interactions.
  const solo = page.getByRole('button', { name: /^(关闭)?独奏音频轨 1$/ });
  await solo.click();
  await waitForPredicate(
    page,
    async () =>
      (await window.studio.invoke('state')).value.project.pages[0].audioTracks[0].solo === true,
  );
  await page.getByRole('button', { name: '关闭独奏音频轨 1', exact: true }).waitFor();
  assert.equal(await solo.getAttribute('aria-pressed'), 'true');
  await solo.click();
  await waitForPredicate(
    page,
    async () =>
      (await window.studio.invoke('state')).value.project.pages[0].audioTracks[0].solo !== true,
  );
  const fadeHandle = clipRow.locator('[data-fade-handle="out"]');
  const fadeBox = await fadeHandle.boundingBox();
  assert.ok(fadeBox, '淡出角拖手应可见');
  const initialFade = target.fadeOut?.duration ?? 0;
  await page.mouse.move(fadeBox.x + fadeBox.width / 2, fadeBox.y + fadeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(fadeBox.x + fadeBox.width / 2 - 60, fadeBox.y + fadeBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await waitForPredicate(
    page,
    async ({ id, initial }) => {
      const state = (await window.studio.invoke('state')).value;
      const clip = state.project.pages[0].audioClips.find((c) => c.id === id);
      return (clip?.fadeOut?.duration ?? 0) > initial + 0.01;
    },
    { id: target.id, initial: initialFade },
  );
  const clock = page.getByTestId('timeline-timecode');
  await clock.fill(String(target.startAt + 0.5));
  await clock.press('Enter');
  const split = page.getByTestId('timeline-split-audio');
  assert.ok(await split.isEnabled());
  await clipRow.focus();
  await clipRow.press('Control+k');
  await waitForPredicate(
    page,
    async (n) =>
      (await window.studio.invoke('state')).value.project.pages[0].audioClips.length === n + 1,
    firstPage.audioClips.length,
  );
  assert.deepEqual(errors, []);
  console.log('音频双视图、卡片拉伸、框选批量绑定与撤销、旧标签退役通过', run);
} finally {
  await close();
}
