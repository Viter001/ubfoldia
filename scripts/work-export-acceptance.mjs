import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/work-export', String(Date.now()));
const source = join(run, 'author');
const directory = join(run, '交付');
const archive = join(run, '故事.zip');
const extracted = join(run, '解压作品');
await mkdir(directory, { recursive: true });
await writeFile(join(directory, '保留.txt'), '原有资料');
await cp('examples/林间来信', source, { recursive: true });
const projectFile = join(source, 'project.json');
const fixture = JSON.parse(await readFile(projectFile, 'utf8'));
const first = fixture.pages[0];
const musicAssetId = first.music.assetId;
const voiceAssetId = first.voice.assetId;
const privateName = '仅作者可见的草稿';
const studioDraftName = '仅素材处理可见的草稿';
const studioDraftDirectory = join(source, 'studio', 'export-private-draft');
await mkdir(studioDraftDirectory, { recursive: true });
await writeFile(
  join(studioDraftDirectory, 'doc.json'),
  JSON.stringify({
    version: 1,
    id: 'export-private-draft',
    name: studioDraftName,
    width: 100,
    height: 100,
    background: 'transparent',
    linkedAssetId: null,
    defaultTargetBinId: null,
    layers: [],
    updatedAt: new Date().toISOString(),
  }),
);
first.audioTracks = [
  { id: 'music', name: 'music', gainDb: 15 },
  { id: 'voice', name: 'voice' },
];
first.audioClips = ['music', 'voice'].map((kind) => ({
  id: kind + '-clip',
  trackId: kind,
  assetId: first[kind].assetId,
  volume: first[kind].volume,
  startAt: 0,
  duration: 2,
  loop: kind === 'music',
  legacyCue: kind,
  untilPageExit: kind === 'music',
  ...(kind === 'voice' ? { fadeIn: { duration: 0.5, curve: 'linear' } } : {}),
}));
first.music = null;
first.voice = null;
fixture.pages.push({
  ...fixture.pages.at(-1),
  id: 'draft-only',
  name: privateName,
  layers: [],
  exits: [],
  objectTracks: [],
  audioTracks: [],
  audioClips: [],
  markers: [],
  music: null,
  voice: null,
});
const ambient = {
  ...fixture.assets.find((asset) => asset.kind === 'audio'),
  id: 'forest-score',
  name: '林间配乐',
  path: 'assets/forest-score.wav',
};
await cp(
  join(source, fixture.assets.find((asset) => asset.kind === 'audio').path),
  join(source, ambient.path),
);
fixture.assets.push(ambient);
fixture.audioCues = [
  {
    id: 'forest-cue',
    name: '林间配乐',
    channel: 'bgm',
    mode: 'play',
    assetId: ambient.id,
    volumeDb: -4,
    loop: true,
    fadeIn: 0,
    fadeOut: 0.1,
    crossfade: 0.15,
    x: 110,
    y: 50,
    width: 320,
    color: '#554433',
  },
  {
    id: 'alternate-cue',
    name: '山谷配乐',
    channel: 'bgm',
    mode: 'play',
    assetId: fixture.assets.find((a) => a.kind === 'audio').id,
    volumeDb: -2,
    loop: true,
    fadeIn: 0,
    fadeOut: 0.1,
    crossfade: 0.15,
    x: 500,
    y: 50,
    width: 260,
  },
  {
    id: 'end-score',
    name: '音乐结束',
    channel: 'bgm',
    mode: 'stop',
    assetId: null,
    volumeDb: 0,
    loop: false,
    fadeIn: 0,
    fadeOut: 0.15,
    crossfade: 0.15,
    x: 800,
    y: 50,
    width: 260,
  },
];
first.globalAudio = { bgm: { cueId: 'forest-cue' } };
fixture.pages[1].globalAudio = { bgm: { override: 'duck', duckDb: -8 } };
fixture.pages[3].globalAudio = { bgm: { cueId: 'alternate-cue' } };
fixture.pages[4].globalAudio = { bgm: { cueId: 'end-score' } };
fixture.assets[0].relativePath = 'author-location/photo.png';
first.exits.push({ id: 'unconnected', label: '未定路线', target: null });
await writeFile(projectFile, JSON.stringify(fixture));
const session = await launchProject(run, source);
const editor = session.page;
const menu = async () => {
  await editor.getByRole('button', { name: '文件', exact: true }).click();
  await editor.getByRole('menuitem', { name: '导出作品…' }).click();
  await editor.getByRole('dialog', { name: '导出作品' }).waitFor();
};
const button = (name) => editor.getByRole('button', { name, exact: true });
async function pick(path) {
  await session.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: chosen });
  }, path);
}
let webDir;
try {
  await menu();
  await editor.getByRole('dialog').getByText(new RegExp(privateName)).waitFor();
  await editor
    .getByRole('dialog')
    .getByText(/(?=.*0\s*dB)(?=.*(?:HTTP|桌面))/i)
    .waitFor();
  await pick(source);
  await button('选择导出位置…').click();
  await editor.getByText('阻断', { exact: true }).first().waitFor();
  assert.equal(await button('确认导出').count(), 0);
  await button('取消').click();
  const media = join(source, fixture.assets[0].path);
  await rename(media, media + '.hold');
  await menu();
  await editor.getByText('阻断', { exact: true }).first().waitFor();
  assert.equal(await button('选择导出位置…').isDisabled(), true);
  await button('取消').click();
  await rename(media + '.hold', media);
  const node = editor.locator('.react-flow__node[data-id="' + first.id + '"]');
  await node.click();
  await node.press('ArrowDown');
  const before = await readFile(projectFile, 'utf8');
  await menu();
  await pick(directory);
  await button('选择导出位置…').click();
  await button('仅按当前状态导出').waitFor();
  await editor.screenshot({ path: join(run, 'preflight.png') });
  await button('仅按当前状态导出').click();
  await editor.getByRole('heading', { name: '作品已导出' }).waitFor();
  webDir = await editor.locator('.export-path').innerText();
  assert.equal(await readFile(projectFile, 'utf8'), before);
  assert.equal(await editor.locator('.save-status').count(), 1);
  assert.equal(await readFile(join(directory, '保留.txt'), 'utf8'), '原有资料');
  await button('关闭').click();
  await menu();
  await editor.getByRole('radio', { name: /网页压缩包/ }).check();
  await pick(archive);
  await button('选择导出位置…').click();
  await button('先保存再导出').click();
  await editor.getByRole('heading', { name: '作品已导出' }).waitFor();
  assert.notEqual(await readFile(projectFile, 'utf8'), before);
  await editor.locator('.save-status').waitFor({ state: 'detached' });
  assert.equal(await editor.locator('.export-path').innerText(), archive);
  await button('关闭').click();
  const noStart = await editor.evaluate(() =>
    window.studio.invoke('command', { type: 'start.set', pageId: null }),
  );
  assert.equal(noStart.ok, true);
  await menu();
  await editor
    .getByRole('dialog')
    .getByText(/未设置起点页/)
    .waitFor();
  assert.equal(await button('选择导出位置…').isDisabled(), true);
} finally {
  await session.close();
}
await mkdir(extracted);
execFileSync('tar', ['-xf', archive, '-C', extracted]);
const standalone = join(run, '离线作品');
await cp(webDir, standalone, { recursive: true });
const book = JSON.parse(await readFile(join(standalone, 'book.json'), 'utf8'));
assert.equal(book.pages.length, 5);
assert.equal(book.assets.length, 8);
assert.equal(book.audioCues.length, 3);
assert.equal(book.pages[0].audioTracks.find((track) => track.id === 'music').gainDb, 15);
assert.ok(
  book.audioCues.every((cue) => !['x', 'y', 'width', 'color'].some((field) => field in cue)),
);
const scorePath = book.assets.find((a) => a.id === ambient.id).path;
const musicPath = book.assets.find((a) => a.id === musicAssetId).path;
const voicePath = book.assets.find((a) => a.id === voiceAssetId).path;
for (const output of [standalone, extracted]) {
  assert.ok(!(await readdir(output)).includes('studio'));
  assert.doesNotMatch(
    await readFile(join(output, 'book.json'), 'utf8'),
    new RegExp(studioDraftName),
  );
}
assert.deepEqual(
  (await readdir(join(standalone, 'assets'))).sort(),
  book.assets.map((a) => a.path.slice(7)).sort(),
);
for (const file of ['book.json', 'book-data.js', 'manifest.json']) {
  const text = await readFile(join(standalone, file), 'utf8');
  assert.doesNotMatch(
    text,
    /book-asset:|relativePath|"markers"|"position"\s*:|"groupId"|"locked"|author-location|仅作者可见的草稿/,
  );
}
assert.equal(JSON.parse(await readFile(join(extracted, 'manifest.json'), 'utf8')).formatVersion, 1);
assert.match(await readFile(join(extracted, 'LICENSES.txt'), 'utf8'), /MIT License/);
await rename(source, source + '-已移走');
const mime = {
  html: 'text/html; charset=utf-8',
  js: 'application/javascript',
  css: 'text/css',
  png: 'image/png',
  wav: 'audio/wav',
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const name = decodeURIComponent(url.pathname).slice(1) || 'index.html';
    const path = resolve(extracted, name);
    if (!path.startsWith(extracted + sep)) throw Error();
    const data = await readFile(path);
    res
      .writeHead(200, { 'Content-Type': mime[name.split('.').pop()] || 'application/octet-stream' })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', ok);
});
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.WORK_BROWSER_CHANNEL || 'msedge',
    args: ['--autoplay-policy=user-gesture-required'],
  });
  for (const [protocol, url, viewport] of [
    ['file', pathToFileURL(join(standalone, 'index.html')).href, { width: 1200, height: 700 }],
    ['http', 'http://127.0.0.1:' + server.address().port + '/', { width: 390, height: 844 }],
  ]) {
    const context = await browser.newContext({ viewport, offline: protocol === 'file' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.status() + ' ' + r.url());
    });
    page.on('request', (r) => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith('http://127.0.0.1:'))
        errors.push(r.url());
    });
    await page.addInitScript(() => {
      window.testAudio = [];
      window.testAudioStarts = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        window.testAudioStarts.push({ src: this.src, volume: this.volume });
        return Reflect.apply(play, this, []);
      };
      if (location.protocol === 'http:') {
        window.testAudioGains = [];
        const connections = new Map();
        window.testMasterLimiter = null;
        const createGain = AudioContext.prototype.createGain;
        AudioContext.prototype.createGain = function () {
          const node = Reflect.apply(createGain, this, []);
          window.testAudioGains.push(node);
          return node;
        };
        const connect = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (...args) {
          const result = Reflect.apply(connect, this, args);
          const outputs = connections.get(this) ?? new Set();
          outputs.add(args[0]);
          connections.set(this, outputs);
          if (args[0] === this.context.destination) {
            const analyser = this.context.createAnalyser();
            Reflect.apply(connect, this, [analyser]);
            window.outputAnalyser = analyser;
            for (const source of connections.keys()) {
              if (!(source instanceof DynamicsCompressorNode)) continue;
              const pending = [source];
              const visited = new Set();
              while (pending.length) {
                const node = pending.pop();
                if (visited.has(node)) continue;
                visited.add(node);
                if (node === this) {
                  window.testMasterLimiter = source;
                  break;
                }
                pending.push(...(connections.get(node) ?? []));
              }
            }
          }
          return result;
        };
      }
      window.Audio = new Proxy(window.Audio, {
        construct(target, args) {
          const audio = Reflect.construct(target, args);
          window.testAudio.push(audio);
          return audio;
        },
      });
    });
    // Deliver the fixture server's exact bytes when the desktop HTTP stack injects
    // third-party scripts. The external-request assertion below stays active.
    if (protocol === 'http' && process.env.WORK_EXACT_HTTP_FIXTURE === '1') {
      await page.route(new URL(url).origin + '/**', async (route) => {
        const response = await fetch(route.request().url());
        await route.fulfill({
          status: response.status,
          contentType: response.headers.get('content-type') || 'application/octet-stream',
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
    }
    await page.goto(url);
    await page.getByRole('button', { name: '开始阅读' }).click();
    await page.waitForFunction(
      () =>
        window.testAudio.length === 3 &&
        window.testAudio.every((a) => !a.paused && a.currentTime > 0),
    );
    if (protocol === 'file') {
      const voiceStart = await page.evaluate(
        (path) =>
          window.testAudioStarts.find((audio) => new URL(audio.src).pathname.endsWith('/' + path)),
        voicePath,
      );
      assert.equal(voiceStart?.volume, 0, '离线播放中，旁白淡入从静音起播');
      const musicVolume = await page.evaluate(
        (path) =>
          window.testAudio.find((audio) => new URL(audio.src).pathname.endsWith('/' + path))
            ?.volume,
        musicPath,
      );
      assert.equal(musicVolume, 1, '+15 dB 的合成音量在离线元素上限幅为 1');
    }
    await page.evaluate((path) => {
      window.globalVoice = window.testAudio.find((a) =>
        new URL(a.src).pathname.endsWith('/' + path),
      );
      if (!window.globalVoice) throw Error('全局配乐未起播');
      window.globalVoicePauses = 0;
      window.globalVoice.addEventListener('pause', () => window.globalVoicePauses++);
    }, scorePath);
    if (protocol === 'http:')
      await page.waitForFunction(() => {
        const analyser = window.outputAnalyser;
        const limiter = window.testMasterLimiter;
        if (!analyser || !limiter) return false;
        const data = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        const positiveGain = window.testAudioGains.some(
          (node) => Math.abs(node.gain.value - Math.pow(10, 15 / 20)) < 0.05,
        );
        const peak = Math.max(...data.map(Math.abs));
        return (
          positiveGain &&
          limiter.threshold.value === -1 &&
          limiter.ratio.value === 12 &&
          peak > 0.0001 &&
          peak <= 1.0001
        );
      });
    await page.getByRole('button', { name: '静音', exact: true }).click();
    assert.ok(await page.evaluate(() => window.testAudio.every((a) => a.muted)));
    await page.getByRole('button', { name: '取消静音' }).click();
    assert.ok(await page.getByRole('button', { name: /未定路线/ }).isDisabled());
    await page.screenshot({ path: join(run, protocol + '-reader.png') });
    for (const label of [
      '展开信笺',
      '追随萤火',
      '回到岔路口',
      '走向山谷',
      '继续前行',
      '从头开始',
    ]) {
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('.player-scene img')).some(
          (i) => i.complete && i.naturalWidth > 0,
        ),
      );
      const fit = await page.evaluate(() => {
        const s = document.querySelector('.scene').getBoundingClientRect(),
          f = document.querySelector('footer').getBoundingClientRect();
        return [
          s.width / s.height,
          s.bottom <= f.top + 1,
          document.documentElement.scrollWidth <= innerWidth,
        ];
      });
      assert.ok(
        Math.abs(fit[0] - book.width / book.height) < 0.005 && fit[1] && fit[2],
        JSON.stringify(fit),
      );
      await page.getByRole('button', { name: label, exact: true }).click();
      if (label === '展开信笺' || label === '追随萤火' || label === '回到岔路口') {
        assert.equal(
          await page.evaluate(() => window.globalVoice.paused || window.globalVoicePauses > 0),
          false,
          '跨页沿用同一配乐声音',
        );
        if (protocol === 'file' && label === '展开信笺')
          await page.waitForFunction(
            () => Math.abs(window.globalVoice.volume - Math.pow(10, -12 / 20)) < 0.02,
          );
      }
      if (label === '走向山谷') await page.waitForFunction(() => window.globalVoice.paused);
    }
    await page.getByRole('button', { name: '展开信笺', exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser?.close();
  await new Promise((ok) => server.close(ok));
}
console.log(
  'PASS Electron 目录/ZIP，分级预检与保存，独立 Edge file/HTTP 全路径、真实音频和视口。',
  run,
);
