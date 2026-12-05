import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-mixer-acceptance', String(Date.now()));
const projectPath = join(run, 'project');
await mkdir(run, { recursive: true });
await cp('examples/林间来信', projectPath, { recursive: true });
const projectFile = join(projectPath, 'project.json');
const project = JSON.parse(await readFile(projectFile, 'utf8'));
const bookPage = project.pages[0];
const sample = project.assets.find((asset) => asset.kind === 'audio');

function tone(frequency, amplitude, oppositeRight) {
  const sampleRate = 24000;
  const frameCount = sampleRate * 24;
  const channelCount = oppositeRight ? 2 : 1;
  const blockSize = channelCount * 2;
  const wav = Buffer.alloc(44 + frameCount * blockSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channelCount, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * blockSize, 28);
  wav.writeUInt16LE(blockSize, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frameCount * blockSize, 40);
  for (let i = 0; i < frameCount; i++) {
    const value = Math.round(
      Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude * 32767,
    );
    const offset = 44 + i * blockSize;
    wav.writeInt16LE(value, offset);
    if (oppositeRight) wav.writeInt16LE(-value, offset + 2);
  }
  return wav;
}

for (const [id, frequency, amplitude, oppositeRight] of [
  ['mix-tone-a', 300, 0.04],
  ['mix-tone-b', 450, 0.02, true],
  ['mix-tone-bgm', 500, 0.32],
  ['mix-tone-ambient', 700, 0.06],
]) {
  const assetPath = `assets/${id}.wav`;
  await writeFile(join(projectPath, assetPath), tone(frequency, amplitude, oppositeRight));
  project.assets.push({ ...sample, id, name: id, path: assetPath, duration: 24 });
}
project.audioCues = [];
delete bookPage.globalAudio;
bookPage.music = null;
bookPage.voice = null;
bookPage.minimumDuration = 60;
bookPage.audioTracks = [
  { id: 'mix-a', name: '主声道', gainDb: 0 },
  { id: 'mix-b', name: '次声道', gainDb: 0 },
  { id: 'mix-locked', name: '锁定声道', gainDb: -6, locked: true },
  ...Array.from({ length: 7 }, (_, i) => ({ id: `mix-extra-${i}`, name: `备用 ${i + 1}` })),
];
bookPage.audioClips = [
  { id: 'clip-a', trackId: 'mix-a', assetId: 'mix-tone-a', startAt: 0, duration: 60, loop: true },
  { id: 'clip-b', trackId: 'mix-b', assetId: 'mix-tone-b', startAt: 0, duration: 60, loop: true },
];
await writeFile(projectFile, JSON.stringify(project));

const { app, page, close } = await launchProject(run, projectPath);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const canvas = page.getByTestId('page-canvas-viewport');
const timeline = page.getByTestId('page-timeline');
const mixer = page.getByTestId('page-mixer-panel');
const mainTrack = mixer.locator('[data-testid="mixer-track"][data-track-id="mix-a"]');
const secondaryTrack = mixer.locator('[data-testid="mixer-track"][data-track-id="mix-b"]');
const bgm = mixer.locator('[data-testid="mixer-global-track"][data-channel="bgm"]');
const ambience = mixer.locator('[data-testid="mixer-global-track"][data-channel="ambience"]');
const play = page.getByTestId('canvas-play');
const tab = (name) => page.getByRole('tab', { name, exact: true });
const state = () => page.evaluate(async () => (await window.studio.invoke('state')).value);
const livePage = async () => (await state()).project.pages.find((item) => item.id === bookPage.id);
const gain = async () => (await livePage()).audioTracks.find((item) => item.id === 'mix-a').gainDb;

async function waitFor(check, label) {
  const end = Date.now() + 8000;
  do {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 40));
  } while (Date.now() < end);
  throw Error(label);
}

async function command(payload) {
  const result = await page.evaluate((action) => window.studio.invoke('command', action), payload);
  assert.equal(result.ok, true, JSON.stringify(result));
}

const peak = async (channel) =>
  Number(await channel.getByTestId('mixer-meter').getAttribute('data-peak'));

async function chooseMixerOverride(channel, mode, label) {
  const selector = channel.getByTestId('mixer-global-override');
  if ((await selector.evaluate((node) => node.tagName)) === 'SELECT') {
    await selector.selectOption(mode);
    return;
  }
  await selector.click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}

try {
  await page.evaluate(() => {
    const voices = [];
    const compressors = [];
    const automation = new WeakMap();
    let draggedParam;
    let destinationAnalyser;
    const counts = new WeakMap();
    const source = AudioContext.prototype.createMediaElementSource;
    const compressor = AudioContext.prototype.createDynamicsCompressor;
    const connect = AudioNode.prototype.connect;
    const targetAtTime = AudioParam.prototype.setTargetAtTime;
    const playMedia = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      counts.set(this, (counts.get(this) ?? 0) + 1);
      return Reflect.apply(playMedia, this, []);
    };
    AudioContext.prototype.createMediaElementSource = function (element) {
      voices.push(element);
      return Reflect.apply(source, this, [element]);
    };
    AudioContext.prototype.createDynamicsCompressor = function () {
      const node = Reflect.apply(compressor, this, []);
      compressors.push(node);
      return node;
    };
    AudioParam.prototype.setTargetAtTime = function (value, time, constant) {
      if (value > 3.4 && value < 4.5) draggedParam = this;
      if (draggedParam === this) {
        const history = automation.get(this) ?? [];
        history.push(value);
        automation.set(this, history);
      }
      return Reflect.apply(targetAtTime, this, [value, time, constant]);
    };
    AudioNode.prototype.connect = function (...args) {
      const result = Reflect.apply(connect, this, args);
      if (args[0] === this.context.destination) {
        destinationAnalyser = this.context.createAnalyser();
        Reflect.apply(connect, this, [destinationAnalyser]);
      }
      return result;
    };
    window.mixerProbe = () => {
      const output = destinationAnalyser ? new Float32Array(destinationAnalyser.fftSize) : [];
      destinationAnalyser?.getFloatTimeDomainData(output);
      return {
        voices: voices.map((voice) => ({
          assetId: new URL(voice.src).pathname.split('/').at(-1),
          starts: counts.get(voice) ?? 0,
          paused: voice.paused,
          time: voice.currentTime,
        })),
        compressors: compressors.map((node) =>
          ['threshold', 'knee', 'ratio', 'attack', 'release'].map((key) => node[key].value),
        ),
        reduction: compressors[0]?.reduction ?? 0,
        outputPeak: output.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0),
        faderTargets: automation.get(draggedParam) ?? [],
      };
    };
  });
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await timeline.waitFor();
  const toggle = timeline.getByTestId('timeline-global-audio-collapse-toggle');
  const blankRevision = (await state()).project.revision;
  await timeline.getByTestId('timeline-global-audio-collapsed').waitFor();
  assert.match(await toggle.innerText(), /未绑定/);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await timeline.getByTestId('timeline-global-audio-head').count(), 2);
  await toggle.click();
  await timeline.getByTestId('timeline-global-audio-collapsed').waitFor();
  assert.equal((await state()).project.revision, blankRevision);

  for (const [channel, assetId, name] of [
    ['bgm', 'mix-tone-bgm', '混音配乐'],
    ['ambience', 'mix-tone-ambient', '混音环境'],
  ]) {
    const cueId = `cue-${channel}`;
    await command({
      type: 'audioCue.add',
      id: cueId,
      channel,
      assetId,
      name,
      volumeDb: channel === 'bgm' ? 15 : 0,
      fadeIn: 0,
    });
    await command({ type: 'globalAudio.assign', pageIds: [bookPage.id], channel, cueId });
  }
  const globalHead = timeline.locator(
    '[data-testid="timeline-global-audio-head"][data-channel="bgm"]',
  );
  const globalLane = timeline.locator(
    '[data-testid="timeline-global-audio-lane"][data-channel="bgm"]',
  );
  const localHead = timeline.locator(
    '[data-testid="timeline-audio-track-head"][data-track-id="mix-a"]',
  );
  const localLane = timeline.locator('[data-testid="timeline-audio-track"][data-track-id="mix-a"]');
  await globalLane.waitFor();
  const rowSample = async () =>
    Promise.all([globalHead, globalLane, localHead, localLane].map((row) => row.boundingBox()));
  const originalRows = await rowSample();
  for (const [head, lane] of [originalRows.slice(0, 2), originalRows.slice(2)]) {
    assert.ok(Math.abs(head.y - lane.y) < 0.6 && Math.abs(head.height - lane.height) < 0.6);
  }
  assert.ok(Math.abs(originalRows[0].height - originalRows[2].height) < 0.6);
  assert.equal(await localHead.locator('input[type=range]').count(), 0);
  await timeline.getByTestId('timeline-audio-group').hover();
  await page.mouse.wheel(0, 75);
  await waitFor(async () => {
    const rows = await rowSample();
    return rows[0].y < originalRows[0].y - 10 && rows[2].y < originalRows[2].y - 10;
  }, 'global and local rows must share scrolling');
  const scrolled = await rowSample();
  assert.ok(Math.abs(scrolled[0].y - scrolled[1].y) < 0.6);
  assert.ok(Math.abs(scrolled[2].y - scrolled[3].y) < 0.6);
  await page.mouse.wheel(0, -1200);
  const audioRange = timeline.getByTestId('timeline-vbar-audio');
  for (let i = 0; i < 3; i++) await audioRange.press('-');
  const compactOverride = globalHead.getByRole('combobox', { name: '全局 BGM 单页覆写' });
  await compactOverride.selectOption('duck');
  await waitFor(
    async () => (await livePage()).globalAudio?.bgm?.override === 'duck',
    'global menu remains operable at the smallest row height',
  );
  await compactOverride.selectOption('follow');
  for (let i = 0; i < 3; i++) await audioRange.press('+');
  const gainField = localHead.getByTestId('timeline-track-gain');
  await gainField.dblclick();
  const exact = localHead.getByRole('textbox');
  await exact.fill('-∞');
  await exact.press('Enter');
  await waitFor(async () => (await gain()) === -60, 'compact gain accepts infinity');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitFor(async () => (await gain()) === 0, 'one undo restores track gain');

  await tab('音轨混合器').click();
  await mixer.waitFor();
  const slider = mainTrack.getByTestId('mixer-track-fader');
  const faderBox = await slider.boundingBox();
  assert.ok(faderBox.height >= 120, 'fader has at least 120 CSS pixels of vertical travel');
  assert.deepEqual(await slider.locator('.mixer-fader-tick > span').allTextContents(), [
    '+15',
    '+6',
    '0',
    '-6',
    '-12',
    '-24',
    '-48',
    '-∞',
  ]);
  const mixerLock = mixer.locator('[data-testid="mixer-track"][data-track-id="mix-locked"]');
  const lockedFader = mixerLock.getByTestId('mixer-track-fader');
  assert.ok(
    (await lockedFader.isDisabled()) ||
      (await lockedFader.getAttribute('aria-disabled')) === 'true',
  );
  const master = mixer.getByTestId('mixer-master');
  assert.equal(await peak(mainTrack), 0);
  assert.equal(await peak(master), 0);
  await chooseMixerOverride(bgm, 'duck', '压低');
  await waitFor(
    async () => (await livePage()).globalAudio?.bgm?.override === 'duck',
    'mixer writes duck',
  );
  await tab('时间线').click();
  await waitFor(
    async () => (await globalHead.getAttribute('data-override')) === 'duck',
    'timeline reflects mixer duck',
  );
  await tab('音轨混合器').click();
  await chooseMixerOverride(bgm, 'follow', '跟随');
  await waitFor(
    async () => (await livePage()).globalAudio?.bgm?.override === 'follow',
    'mixer restores follow',
  );

  const probe = () => page.evaluate(() => window.mixerProbe());
  const voice = (info, id) => info.voices.find((item) => item.assetId.includes(id));
  await canvas.press('Space');
  await waitFor(
    async () => (await play.getAttribute('aria-pressed')) === 'true',
    'page transport starts',
  );
  await waitFor(
    async () =>
      (await peak(mainTrack)) > 0.02 &&
      (await peak(secondaryTrack)) > 0.01 &&
      (await peak(master)) > 0.1,
    'actual track and master meters move',
  );
  const starting = await probe();
  assert.equal(starting.compressors.length, 1);
  assert.ok(
    starting.compressors[0].every(
      (value, i) => Math.abs(value - [-1, 3, 12, 0.003, 0.1][i]) < 0.00001,
    ),
  );
  await waitFor(async () => {
    const measured = await probe();
    return measured.reduction < -2 && measured.outputPeak > 0.1 && measured.outputPeak <= 1.0001;
  }, 'master limiter attenuates the actually overloaded mix before output');
  await waitFor(
    async () => (await bgm.getByTestId('mixer-meter').getAttribute('data-overload')) !== null,
    'the overloaded input lights its peak hold',
  );
  const beforeDragRevision = (await state()).project.revision;
  const beforeGainPeak = await peak(mainTrack);
  await waitFor(
    async () => (await peak(secondaryTrack)) > 0.01,
    'secondary reference is live before the drag',
  );
  const beforeOtherPeak = await peak(secondaryTrack);
  const sliderBox = await slider.boundingBox();
  const x = sliderBox.x + sliderBox.width / 2;
  await page.mouse.move(x, sliderBox.y + sliderBox.height * 0.6);
  await page.mouse.down();
  let top = sliderBox.y + 1;
  let bottom = sliderBox.y + sliderBox.height - 1;
  let draft;
  for (let i = 0; i < 9; i++) {
    const y = (top + bottom) / 2;
    await page.mouse.move(x, y);
    draft = Number(await slider.getAttribute('aria-valuenow'));
    if (Math.abs(draft - 12) <= 0.45) break;
    if (draft > 12) top = y;
    else bottom = y;
  }
  assert.ok(Math.abs(draft - 12) <= 0.45, `actual fader drag reached ${draft} dB`);
  assert.equal((await state()).project.revision, beforeDragRevision);
  await waitFor(
    async () => (await peak(mainTrack)) > beforeGainPeak * 3.3,
    'actual signal gain changes while held',
  );
  await waitFor(async () => {
    const secondaryPeak = await peak(secondaryTrack);
    return secondaryPeak > 0.01 && Math.abs(secondaryPeak - beforeOtherPeak) < 0.006;
  }, 'the other track retains its live signal during the drag');
  const targetsBeforeRelease = (await probe()).faderTargets;
  assert.ok(targetsBeforeRelease.some((value) => value > 3.4));
  await page.mouse.up();
  await waitFor(async () => Math.abs((await gain()) - draft) < 0.05, 'fader commits on release');
  assert.equal((await state()).project.revision, beforeDragRevision + 1);
  const afterDrag = await probe();
  assert.ok(
    afterDrag.faderTargets.slice(targetsBeforeRelease.length).every((target) => target > 3.4),
    'releasing the drag never switches the bus back to the old gain before the save arrives',
  );
  assert.equal(afterDrag.voices.length, starting.voices.length);
  const startVoice = voice(starting, 'mix-tone-a');
  const nextVoice = voice(afterDrag, 'mix-tone-a');
  assert.equal(nextVoice.starts, startVoice.starts);
  assert.equal(nextVoice.paused, false);
  assert.ok(nextVoice.time > startVoice.time, 'same media voice keeps its play position');
  await canvas.press('Control+s');
  await waitFor(async () => {
    const saved = JSON.parse(await readFile(projectFile, 'utf8'));
    const savedTrack = saved.pages[0].audioTracks.find((track) => track.id === 'mix-a');
    return Math.abs(savedTrack.gainDb - draft) < 0.05 && !(await state()).dirty;
  }, 'saving persists the fader gain without interrupting playback');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitFor(async () => (await gain()) === 0, 'single undo restores fader');
  await waitFor(
    async () => (await peak(mainTrack)) < beforeGainPeak * 1.2,
    'undo also hot-updates the fader',
  );
  assert.equal((await probe()).voices.length, starting.voices.length);

  const gainInput = mainTrack.getByTestId('mixer-track-gain-input');
  await gainInput.fill('12');
  await gainInput.press('Enter');
  await waitFor(async () => (await gain()) === 12, 'precise mixer gain keeps +12 dB');
  const beforeReset = (await state()).project.revision;
  await slider.locator('.mixer-fader-cap').dblclick();
  await waitFor(async () => (await gain()) === 0, 'double click resets the fader cap');
  assert.equal((await state()).project.revision, beforeReset + 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitFor(async () => (await gain()) === 12, 'one undo recalls the prior exact gain');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitFor(async () => (await gain()) === 0, 'undo restores the previous gain');

  const monitorRevision = (await state()).project.revision;
  await waitFor(async () => (await peak(ambience)) > 0.02, 'ambience meter updates after undo');
  const ambientBefore = await peak(ambience);
  assert.ok(ambientBefore > 0.02);
  await bgm.getByTestId('mixer-global-monitor').click();
  await waitFor(
    async () => (await peak(bgm)) < 0.01,
    'BGM monitoring toggle actually silences only BGM',
  );
  assert.notEqual(
    await bgm.getByTestId('mixer-meter').getAttribute('data-overload'),
    null,
    'overload holds briefly after the instantaneous peak falls',
  );
  assert.ok((await peak(ambience)) > ambientBefore * 0.8);
  assert.equal((await state()).project.revision, monitorRevision);
  assert.equal((await probe()).voices.length, starting.voices.length);
  await bgm.getByTestId('mixer-global-monitor').click();
  await waitFor(async () => (await peak(bgm)) > 0.1, 'BGM monitor restores same voice');

  await bgm.getByTestId('mixer-global-monitor').click();
  await ambience.getByTestId('mixer-global-monitor').click();
  await gainInput.fill('-60');
  await gainInput.press('Enter');
  await waitFor(async () => (await gain()) === -60, 'mixer precise gain can silence the track');
  await waitFor(async () => {
    const value = await peak(master);
    return (
      value > 0.01 &&
      value < 0.04 &&
      (await peak(mainTrack)) < 0.001 &&
      (await peak(bgm)) < 0.001 &&
      (await peak(ambience)) < 0.001
    );
  }, 'the anti-phase stereo source alone still reads its master peak');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitFor(async () => (await gain()) === 0, 'undo restores the precise mixer input');
  await bgm.getByTestId('mixer-global-monitor').click();
  await ambience.getByTestId('mixer-global-monitor').click();
  await waitFor(
    async () => (await peak(bgm)) > 0.1 && (await peak(mainTrack)) > 0.02,
    'mix returns to its original state',
  );

  for (const theme of ['tui-lime', 'porcelain-cyan']) {
    await page.evaluate((id) => {
      document.documentElement.dataset.theme = id;
    }, theme);
    await page.screenshot({ path: join(run, `mixer-${theme}.png`), animations: 'disabled' });
  }
  await canvas.press('Space');
  await waitFor(async () => (await peak(master)) === 0, 'meter clears when paused');

  await bgm.getByTestId('mixer-global-monitor').click();
  await ambience.getByTestId('mixer-global-monitor').click();
  await canvas.press('Space');
  await waitFor(
    async () => (await peak(mainTrack)) > 0.02,
    'local track still plays with both monitors muted',
  );
  assert.ok((await peak(bgm)) < 0.001 && (await peak(ambience)) < 0.001);
  await bgm.getByTestId('mixer-global-monitor').click();
  await waitFor(
    async () => (await peak(bgm)) > 0.1,
    'one monitor can resume after transport starts with both muted',
  );
  assert.ok((await peak(ambience)) < 0.001);
  await ambience.getByTestId('mixer-global-monitor').click();
  await canvas.press('Space');
  await waitFor(
    async () => (await peak(master)) === 0,
    'transport can pause again after monitor switches',
  );

  const handoff = app.waitForEvent('window');
  await tab('时间线').click();
  await page
    .locator('[data-page-leaf="content-bottom"]')
    .getByRole('button', { name: '面板操作' })
    .click();
  await page.getByRole('button', { name: '拆出时间线', exact: true }).click();
  const child = await handoff;
  child.on('pageerror', (error) => errors.push(error.message));
  await child.getByTestId('page-timeline').waitFor();
  await tab('音轨混合器').click();
  await mixer.waitFor();
  await child.getByRole('button', { name: '回停时间线' }).click();

  const rightDock = page.getByTestId('page-h-region-right').locator('.workspace-panel-group');
  const fromBox = await tab('音轨混合器').boundingBox();
  const target = await rightDock.boundingBox();
  await page.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 18 });
  await page.mouse.up();
  await rightDock.getByTestId('page-mixer-panel').waitFor();
  await master.scrollIntoViewIfNeeded();
  assert.equal(await master.isVisible(), true);
  assert.deepEqual(errors, []);
  console.log(
    'PASS page mixer layout, sample-backed meters, drag without restart, global monitoring, undo and detached timeline',
    run,
  );
} finally {
  await close();
}
