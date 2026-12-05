import { _electron as electron } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdir, cp, readFile, writeFile, chmod, unlink } from 'node:fs/promises';
import assert from 'node:assert/strict';
const run = resolve('.agent/runs/mvp/playback-' + Date.now()),
  dir = join(run, 'project'),
  profile = join(run, 'profile');
await mkdir(profile, { recursive: true });
await cp('examples/林间来信', dir, { recursive: true });
const env = { ...process.env, STUDIO_USER_DATA: profile, TEMP: run, TMP: run };
delete env.ELECTRON_RUN_AS_NODE;
const executable = process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME;
const app = await electron.launch({
  ...(executable ? { executablePath: resolve(executable) } : {}),
  args: [
    ...(process.env.STUDIO_TEST_NO_SANDBOX === '1'
      ? ['--no-sandbox', '--disable-gpu', '--disable-breakpad', '--disable-crash-reporter']
      : []),
    ...(process.env.STUDIO_EXECUTABLE ? [] : ['.']),
    `--project=${dir}`,
  ],
  env,
});
try {
  let page;
  for (let i = 0; i < 100; i++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (page) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page);
  page.setDefaultTimeout(10000);
  await page.getByText('流程工作区', { exact: true }).waitFor();
  await page.evaluate(() => {
    window.__audios = [];
    const next = new WeakMap(),
      sources = new WeakMap();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
      const outputs = next.get(this) ?? new Set();
      outputs.add(args[0]);
      next.set(this, outputs);
      if (this instanceof MediaElementAudioSourceNode) sources.set(this.mediaElement, this);
      return Reflect.apply(connect, this, args);
    };
    window.__effectiveGain = (element) => {
      function toMaster(node, level, seen) {
        if (!node || seen.has(node)) return NaN;
        if (node instanceof GainNode) level *= node.gain.value;
        if (node instanceof DynamicsCompressorNode || node === node.context?.destination)
          return level;
        const path = new Set(seen).add(node);
        // Meter branches end in a silent sink. Follow all connections so a
        // tap added after the audible connection cannot replace that path.
        const gains = [...(next.get(node) ?? [])]
          .map((output) => toMaster(output, level, path))
          .filter(Number.isFinite);
        return gains.length ? Math.max(...gains) : NaN;
      }
      return toMaster(sources.get(element), element.volume, new Set());
    };
    window.Audio = new Proxy(window.Audio, {
      construct(target, args) {
        const a = Reflect.construct(target, args);
        window.__audios.push(a);
        return a;
      },
    });
  });
  const invoke = (action, payload) =>
    page.evaluate(async ({ action, payload }) => window.studio.invoke(action, payload), {
      action,
      payload,
    });
  const command = (payload) => invoke('command', payload);
  const original = (await invoke('state')).value.project;
  const [p1, p2] = original.pages;
  const musicClip = p1.audioClips.find((c) => c.legacyCue === 'music') ?? p1.audioClips[0];
  const voiceClip = p1.audioClips.find((c) => c.legacyCue === 'voice') ?? p1.audioClips[1];
  await command({
    type: 'page.patch',
    pageId: p2.id,
    patch: {
      music: { assetId: musicClip.assetId, startAt: musicClip.startAt, volume: musicClip.volume },
      voice: { assetId: voiceClip.assetId, startAt: voiceClip.startAt, volume: voiceClip.volume },
    },
  });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await page.waitForFunction(
    () => window.__audios.filter((a) => !a.paused && a.currentTime > 0).length === 2,
  );
  await page.waitForFunction(() =>
    window.__audios.slice(-2).every((a) => Math.abs(window.__effectiveGain(a) - 0.25) < 0.005),
  );
  assert.deepEqual(await page.evaluate(() => window.__audios.slice(-2).map((a) => a.loop)), [
    true,
    false,
  ]);
  await page.getByRole('button', { name: '展开信笺', exact: true }).click();
  assert.ok(await page.getByRole('button', { name: '展开信笺', exact: true }).isDisabled());
  assert.ok(await page.evaluate(() => window.__audios.every((a) => a.paused)));
  await page.getByRole('button', { name: '追随萤火', exact: true }).waitFor();
  await page.waitForFunction(
    () => window.__audios.length >= 4 && window.__audios.slice(-2).every((a) => !a.paused),
  );
  await page.getByRole('button', { name: '追随萤火', exact: true }).click();
  await page.getByRole('button', { name: '回到岔路口', exact: true }).waitFor();
  assert.ok(await page.evaluate(() => window.__audios.every((a) => a.paused)));
  await page.getByRole('button', { name: '回到岔路口', exact: true }).click();
  await page.getByRole('button', { name: '追随萤火', exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      window.__audios.length >= 6 &&
      window.__audios.slice(-2).every((a) => a.currentTime > 0 && a.currentTime < 1),
  );
  await page.waitForFunction(() => {
    const layers = [...document.querySelectorAll('.player-stage .layer')];
    return layers.length > 0 && layers.every((l) => Number(getComputedStyle(l).opacity) >= 0.99);
  });
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  assert.ok(await page.evaluate(() => window.__audios.every((a) => a.paused)));
  assert.equal(await page.locator('.player-scene').count(), 0);
  await command({ type: 'start.set', pageId: null });
  assert.ok(await page.getByRole('button', { name: '从头预览', exact: true }).isDisabled());
  await command({ type: 'exit.add', pageId: p1.id, label: '未完成选择', target: null });
  await page.locator(`.react-flow__node[data-id="${p1.id}"]`).click();
  await page.getByRole('button', { name: '预览选项', exact: true }).click();
  await page.getByRole('menuitem', { name: '从当前页预览', exact: true }).click();
  assert.ok(
    await page.getByRole('button', { name: '未完成选择 · 未连接', exact: true }).isDisabled(),
  );
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  const file = join(dir, 'project.json'),
    before = await readFile(file, 'utf8');
  await chmod(file, 0o444);
  try {
    const failed = await invoke('save');
    assert.equal(failed.ok, false);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal((await invoke('state')).value.dirty, true);
  } finally {
    await chmod(file, 0o666);
  }
  await invoke('save');
  const image = original.assets.find((a) => a.kind === 'image');
  await unlink(join(dir, image.path));
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, file);
  await invoke('open');
  assert.ok((await invoke('state')).value.missing.includes(image.id));
  await page
    .locator(`.react-flow__node[data-id="${p1.id}"]`)
    .getByRole('button', { name: '编辑页面 ↗', exact: true })
    .click();
  await page.locator('.editor-canvas .scene-missing').waitFor();
  await page.screenshot({ path: join(run, 'missing.png') });
  console.log(
    'PASS: actual audio playback volume/loop, leave/exit cleanup, loop reentry, transition lock, fade config, no-start/dangling diagnostics, failed save preservation, missing-image placeholder.',
    run,
  );
} finally {
  await app.evaluate(({ app }) => app.exit(0));
}
