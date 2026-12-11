import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { launchProject, waitForPredicate } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/page-presentation-acceptance', String(Date.now()));
const projectDir = join(run, 'project');
const exportParent = join(run, 'exports');
await mkdir(exportParent, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
const projectFile = join(projectDir, 'project.json');
const source = JSON.parse(await readFile(projectFile, 'utf8'));
const [intro, artwork, bridge, ending, extra] = source.pages;
const images = source.assets.filter((asset) => asset.kind === 'image');
assert.ok(images.length >= 2);
const [picture, backdrop] = images;
const moving = artwork.layers.find((layer) => layer.type === 'image');
const heading = artwork.layers.find((layer) => layer.type === 'text');
assert.ok(moving && heading);

function link(id, label, target) {
  return { id, label, target: target.id };
}
for (const page of source.pages) {
  Object.assign(page, {
    transition: { type: 'none', duration: 0.4 },
    background: '#fffaed',
    audioClips: [],
    layers: [],
    markers: [],
    music: null,
    voice: null,
  });
  delete page.minimumDuration;
  delete page.entryGuard;
  delete page.dialogue;
  delete page.interactionGraph;
  delete page.hotspots;
  delete page.globalAudio;
}
source.startPageId = intro.id;
source.audioCues = [];
intro.exits = [link('m41-exit-intro', '走进画廊', artwork)];
artwork.exits = [link('m41-exit-art', '离开画廊', bridge)];
bridge.exits = [link('m41-exit-bridge', '走到末页', ending)];
ending.exits = [link('m41-exit-end', '读下一幕', extra)];
extra.exits = [];
artwork.interactionGraph = {
  nodes: [
    { id: 'm41-enter', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
    {
      id: 'm41-notice',
      kind: 'action',
      x: 90,
      y: 0,
      action: { kind: 'show-notice', message: '画廊已开始' },
    },
  ],
  edges: [{ id: 'm41-entry-edge', source: 'm41-enter', sourceHandle: 'out', target: 'm41-notice' }],
};
Object.assign(moving, {
  x: 250,
  y: 480,
  width: 150,
  height: 95,
  appearAt: 0,
  duration: 3,
  crop: null,
  assetId: picture.id,
  flipX: true,
  visible: true,
  enabled: true,
  effect: { type: 'none', duration: 0.4 },
  motion: {
    delay: 0,
    duration: 2.5,
    rotation: [],
    scale: [],
    translate: [
      { at: 0, x: 0, y: 0, outHandle: { dx: 100, dy: -300 } },
      { at: 2.5, x: 500, y: 0, inHandle: { dx: -100, dy: -300 } },
    ],
  },
  enterAnimation: { preset: 'fade', duration: 0.25 },
  opacity: null,
});
Object.assign(heading, {
  x: 130,
  y: 90,
  width: 680,
  height: 125,
  appearAt: 0,
  duration: 3,
  text: '林间绘本逐字浮现明暗松风',
  color: '#c12e30',
  visible: true,
  enabled: true,
  effect: { type: 'none', duration: 0.4 },
  textStyle: {
    fontWeight: 'bold',
    strokeColor: '#172327',
    strokeWidth: 3,
    gradient: {
      angle: 70,
      stops: [
        { offset: 0, color: '#c12e30' },
        { offset: 1, color: '#553ad2' },
      ],
    },
    shadow: { color: '#19212b', blur: 5, offsetX: 3, offsetY: 5 },
  },
  enterAnimation: { preset: 'typewriter', duration: 1.5 },
  motion: null,
  opacity: null,
});
artwork.layers = [moving, heading];
artwork.minimumDuration = 3;
await writeFile(projectFile, JSON.stringify(source));
const fixtureBytes = await readFile(projectFile, 'utf8');

const { app, page, close } = await launchProject(run, projectDir);
const right = page.getByRole('tabpanel', { name: '页面与转场', exact: true });
const viewport = page.getByTestId('page-canvas-viewport');
const editScene = viewport.locator('.page-canvas-stage-anchor .scene');
const undo = page.getByRole('button', { name: '撤销', exact: true });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let browser;
let server;

const layerNode = (scene, id) => scene.locator('[data-layer="' + id + '"]');
function action(method, value) {
  return page.evaluate(([method, value]) => window.studio.invoke(method, value), [method, value]);
}
async function state() {
  const reply = await action('state');
  assert.equal(reply.ok, true);
  return reply.value;
}
async function command(data) {
  const reply = await action('command', data);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.value;
}
const docPage = (value, id) => value.project.pages.find((candidate) => candidate.id === id);
const waitRevision = (revision) =>
  waitForPredicate(
    page,
    async (expected) => (await window.studio.invoke('state')).value.project.revision === expected,
    revision,
  );
async function numberField(field, number) {
  await field.fill(String(number));
  await field.press('Enter');
}
async function theme(name, id) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByRole('tab', { name: /外观/ }).click();
  await dialog.locator('.theme-option').filter({ hasText: name }).click();
  await dialog.waitFor({ state: 'hidden' });
  await waitForPredicate(page, (id) => document.documentElement.dataset.theme === id, id);
}
async function backgroundPixels(scene) {
  return scene.evaluate((element) => ({
    color: getComputedStyle(element).backgroundColor,
    gradient: getComputedStyle(element).backgroundImage,
    images: [...element.querySelectorAll('img')].map((image) => ({
      source: image.currentSrc,
      fit: getComputedStyle(image).objectFit,
      loaded: image.complete && image.naturalWidth > 0,
    })),
  }));
}
async function testReader(host, name) {
  const reader = host.locator('.player');
  const incoming = reader.getByTestId('page-transition-incoming');
  const outgoing = reader.getByTestId('page-transition-outgoing');
  const curtain = reader.getByTestId('page-transition-curtain');
  if (name !== 'preview') await host.getByRole('button', { name: '开始阅读', exact: true }).click();
  const go = reader.getByRole('button', { name: '走进画廊', exact: true });
  await go.waitFor();
  await host.waitForTimeout(140);
  assert.ok(
    await go.isEnabled(),
    'an old page with one outlet holds until authorized by the reader',
  );
  await reader.evaluate((element) => {
    const title = element.querySelector('header .muted');
    const pageNameOf = () => title.textContent.trim().replace(/^\/\s*/, '');
    let lastPageName = pageNameOf();
    const visits = [];
    const transitions = {};
    window.__m41ReaderTimeline = { visits, transitions };
    new MutationObserver(() => {
      const pageName = pageNameOf();
      if (lastPageName !== pageName) {
        lastPageName = pageName;
        visits.push({ pageName, enteredAt: performance.now() });
      }
      const incoming = element.querySelector('[data-testid="page-transition-incoming"]');
      const outgoing = element.querySelector('[data-testid="page-transition-outgoing"]');
      if (incoming && outgoing && !transitions[incoming.dataset.pageId]) {
        const frame = incoming.closest('[data-transition-type]');
        const scene = incoming.querySelector('.scene');
        transitions[incoming.dataset.pageId] = {
          from: outgoing.dataset.pageId,
          type: frame.dataset.transitionType,
          background: getComputedStyle(scene).backgroundImage,
        };
      }
    }).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-page-id', 'data-transition-type'],
    });
  });
  await go.click();
  assert.equal(await go.count(), 0);
  await reader.getByRole('button', { name: '离开画廊', exact: true }).waitFor();
  await reader
    .getByRole('status')
    .filter({ hasText: /^画廊已开始$/ })
    .waitFor();
  await outgoing.waitFor();
  assert.equal(await outgoing.getAttribute('data-page-id'), intro.id);
  assert.equal(await incoming.getAttribute('data-page-id'), artwork.id);
  assert.equal(
    await curtain.evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgb(0, 0, 0)',
  );
  const painting = layerNode(incoming, moving.id);
  const text = layerNode(incoming, heading.id);
  await text.locator('svg linearGradient').waitFor({ state: 'attached' });
  await waitForPredicate(
    host,
    (id) => {
      const image = document.querySelector(
        '[data-testid="page-transition-incoming"] [data-layer="' + id + '"]',
      );
      if (!image) return false;
      const matrix = new DOMMatrixReadOnly(getComputedStyle(image).transform);
      return matrix.m41 > 10 && matrix.m42 < -15 && matrix.m11 < 0;
    },
    moving.id,
  );
  assert.ok(
    await painting.isVisible(),
    'flipped curved artwork is already moving during the transition',
  );
  await waitForPredicate(
    host,
    (id) => {
      const glyphs = [
        ...document.querySelectorAll(
          '[data-testid="page-transition-incoming"] [data-layer="' + id + '"] [data-text-unit]',
        ),
      ];
      return (
        glyphs.some((glyph) => Number(glyph.getAttribute('opacity')) === 1) &&
        glyphs.some((glyph) => Number(glyph.getAttribute('opacity')) === 0)
      );
    },
    heading.id,
  );
  await host.screenshot({ path: join(run, name + '-artwork.png') });
  await outgoing.waitFor({ state: 'detached' });
  const activeScene = reader.locator('.scene').first();
  assert.ok(
    (await backgroundPixels(activeScene)).images.some(
      (item) => item.loaded && item.fit === 'contain',
    ),
  );
  assert.equal(await layerNode(activeScene, heading.id).locator('linearGradient stop').count(), 2);
  if (name === 'preview' || name === 'file') {
    await host.screenshot({ path: join(run, name + '-artwork-settled.png') });
  }
  const next = reader.getByRole('button', { name: '走到末页', exact: true });
  await next.waitFor();
  await reader.getByRole('button', { name: '读下一幕', exact: true }).waitFor();
  const { visits, transitions } = await host.evaluate(() => window.__m41ReaderTimeline);
  assert.deepEqual(
    visits.map(({ pageName }) => pageName),
    [artwork.name, bridge.name, ending.name],
  );
  assert.ok(
    visits[1].enteredAt - visits[0].enteredAt >= 3250,
    'auto-next waits for the 3s timeline and 0.3s delay: ' + JSON.stringify(visits),
  );
  assert.ok(
    visits[2].enteredAt - visits[1].enteredAt >= 950,
    'a zero-length page still waits for its own delay: ' + JSON.stringify(visits),
  );
  assert.equal(transitions[bridge.id]?.from, artwork.id);
  assert.equal(transitions[bridge.id]?.type, 'push');
  assert.match(transitions[bridge.id].background, /radial-gradient/);
  assert.equal(transitions[ending.id]?.from, bridge.id);
  assert.equal(transitions[ending.id]?.type, 'wipe');
  await outgoing.waitFor({ state: 'detached' });
  assert.equal(await reader.locator('.player-scene').count(), 1);
  await host.waitForTimeout(300);
  assert.ok(await reader.getByRole('button', { name: '读下一幕', exact: true }).isEnabled());
  await host.screenshot({ path: join(run, name + '-hold.png') });
  console.log(
    name + ' 实测自动翻页间隔（毫秒）',
    visits.slice(1).map((item, index) => Math.round(item.enteredAt - visits[index].enteredAt)),
  );
}

async function serve(path) {
  const mimes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.wav': 'audio/wav',
  };
  const http = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const leaf = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
      const file = resolve(path, leaf);
      if (!file.startsWith(path + sep)) return res.writeHead(404).end();
      const bytes = await readFile(file);
      res
        .writeHead(200, { 'Content-Type': mimes[extname(file)] ?? 'application/octet-stream' })
        .end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  return http;
}

try {
  await page
    .locator('.react-flow__node[data-id="' + artwork.id + '"]')
    .getByRole('button', { name: '编辑页面 ↗', exact: true })
    .click();
  await viewport.waitFor();
  await right.waitFor();
  const modes = right.getByTestId('page-background-mode');
  const initial = await state();
  await modes.selectOption('gradient');
  await waitRevision(initial.project.revision + 1);
  assert.equal(docPage(await state(), artwork.id).backgroundStyle.kind, 'gradient');
  assert.match((await backgroundPixels(editScene)).gradient, /linear-gradient/);
  const beforeImage = (await state()).project.revision;
  await modes.selectOption('image');
  assert.equal((await state()).project.revision, beforeImage);
  // Switching back to the already-stored mode without picking an image must not dirty the project.
  await modes.selectOption('gradient');
  assert.equal((await state()).project.revision, beforeImage);
  await modes.selectOption('image');
  assert.equal((await state()).project.revision, beforeImage);
  const backgroundAsset = right.getByTestId('page-background-asset');
  await backgroundAsset.selectOption(picture.id);
  await waitRevision(beforeImage + 1);
  await backgroundAsset.selectOption(backdrop.id);
  await right.getByTestId('page-background-fit').selectOption('contain');
  await waitForPredicate(
    page,
    async ({ id, assetId }) => {
      const state = (await window.studio.invoke('state')).value;
      const style = state.project.pages.find((page) => page.id === id).backgroundStyle;
      return style?.assetId === assetId && style.fit === 'contain';
    },
    { id: artwork.id, assetId: backdrop.id },
  );
  await right.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.screenshot({ path: join(run, 'panel-bg-dark.png') });
  const authored = await state();
  await right.getByTestId('transition-preset-fade-black').click();
  await waitRevision(authored.project.revision + 1);
  const darkCardContrast = await right.evaluate((element) => {
    const active = element.querySelector('[data-testid="transition-preset-fade-black"]');
    const idle = element.querySelector('[data-testid="transition-preset-none"]');
    const a = getComputedStyle(active);
    const b = getComputedStyle(idle);
    return {
      activeBg: a.backgroundColor,
      idleBg: b.backgroundColor,
      activeBorder: a.borderColor,
      idleBorder: b.borderColor,
    };
  });
  assert.notEqual(
    darkCardContrast.activeBg,
    darkCardContrast.idleBg,
    JSON.stringify(darkCardContrast),
  );
  assert.notEqual(
    darkCardContrast.activeBorder,
    darkCardContrast.idleBorder,
    JSON.stringify(darkCardContrast),
  );
  await numberField(right.getByTestId('transition-duration'), 0.6);
  await right.getByTestId('transition-easing').selectOption('ease-out');
  const fade = docPage(await state(), artwork.id).transition;
  assert.equal(fade.type, 'fade-black');
  assert.equal(fade.duration, 0.6);
  assert.equal(fade.easing, 'ease-out');
  const beforePreview = (await state()).project.revision;
  await right.getByTestId('transition-preview').click();
  await right.getByTestId('page-transition-outgoing').waitFor();
  assert.equal(await right.locator('[data-layer]').count(), 0);
  assert.equal(docPage(await state(), artwork.id).transition.duration, 0.6);
  await page.screenshot({ path: join(run, 'panel-dark.png') });
  assert.equal((await state()).project.revision, beforePreview);

  const beforeReuse = await state();
  const apply = right.getByTestId('transition-apply');
  await apply.click();
  const chooser = page.getByTestId('transition-apply-dialog');
  await chooser.waitFor();
  assert.equal(
    await chooser.evaluate((element) => element.parentElement?.parentElement === document.body),
    true,
    'TransitionApplyDialog portals cleanly to document.body outside .inspector',
  );
  assert.ok(await chooser.getByTestId('transition-apply-confirm').isDisabled());
  await chooser.getByRole('button', { name: '取消', exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await chooser.locator(':focus').textContent(), '全选');
  await page.keyboard.press('Escape');
  await chooser.waitFor({ state: 'hidden' });
  assert.equal((await state()).project.revision, beforeReuse.project.revision);
  await waitForPredicate(page, () => document.activeElement?.dataset.testid === 'transition-apply');
  await apply.click();
  for (const candidate of [bridge, ending]) {
    await chooser.getByRole('checkbox', { name: candidate.name, exact: true }).check();
  }
  await chooser.getByTestId('transition-apply-confirm').click();
  await waitRevision(beforeReuse.project.revision + 1);
  const afterReuse = await state();
  assert.deepEqual(docPage(afterReuse, bridge.id).transition, fade);
  assert.deepEqual(docPage(afterReuse, ending.id).transition, fade);
  await undo.click();
  await waitRevision(beforeReuse.project.revision + 2);
  const afterUndo = await state();
  assert.deepEqual(
    docPage(afterUndo, bridge.id).transition,
    beforeReuse.project.pages.find(({ id }) => id === bridge.id).transition,
  );
  assert.deepEqual(
    docPage(afterUndo, ending.id).transition,
    beforeReuse.project.pages.find(({ id }) => id === ending.id).transition,
  );
  assert.deepEqual(docPage(afterUndo, artwork.id).transition, fade);

  const endMode = right.getByTestId('page-end-mode');
  const endDelay = right.getByTestId('page-end-delay');
  await endMode.selectOption('auto-next');
  await numberField(endDelay, 0.3);
  const autoNext = {
    mode: 'auto-next',
    delay: 0.3,
  };
  assert.deepEqual(docPage(await state(), artwork.id).endBehavior, autoNext);
  await endMode.selectOption('hold');
  await endDelay.waitFor({ state: 'detached' });
  await endMode.selectOption('auto-next');
  await endDelay.waitFor();
  assert.equal(await endDelay.inputValue(), '0.3');
  assert.deepEqual(docPage(await state(), artwork.id).endBehavior, autoNext);
  await theme('冰瓷青白', 'porcelain-cyan');
  const lightCardContrast = await right.evaluate((element) => {
    const active = element.querySelector('[data-testid="transition-preset-fade-black"]');
    const idle = element.querySelector('[data-testid="transition-preset-none"]');
    const a = getComputedStyle(active);
    const b = getComputedStyle(idle);
    return {
      activeBg: a.backgroundColor,
      idleBg: b.backgroundColor,
      activeBorder: a.borderColor,
      idleBorder: b.borderColor,
    };
  });
  assert.notEqual(
    lightCardContrast.activeBg,
    lightCardContrast.idleBg,
    JSON.stringify(lightCardContrast),
  );
  assert.notEqual(
    lightCardContrast.activeBorder,
    lightCardContrast.idleBorder,
    JSON.stringify(lightCardContrast),
  );
  await page.screenshot({ path: join(run, 'panel-light.png') });
  await right.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.screenshot({ path: join(run, 'panel-bg-light.png') });
  await theme('TUI 酸黄', 'tui-lime');

  await page.getByRole('button', { name: '返回流程', exact: true }).click();
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: '全选页面', exact: true }).click();
  const batchPanel = page.getByRole('tabpanel', { name: '页面与出口', exact: true });
  await batchPanel.getByLabel('批量转场效果', { exact: true }).selectOption('wipe');
  await numberField(batchPanel.getByLabel('时长（秒）', { exact: true }), 1.65);
  const flowStart = await state();
  await batchPanel.getByRole('button', { name: /应用转场到 5 页/ }).click();
  await waitRevision(flowStart.project.revision + 1);
  for (const changed of (await state()).project.pages) {
    assert.equal(changed.transition.type, 'wipe');
    assert.equal(changed.transition.duration, 1.65);
  }
  await undo.click();
  await waitRevision(flowStart.project.revision + 2);
  assert.deepEqual(docPage(await state(), artwork.id).transition, fade);

  await command({
    type: 'page.patch',
    pageId: artwork.id,
    patch: { transition: { ...fade, duration: 1.4 } },
  });
  await command({
    type: 'page.patch',
    pageId: bridge.id,
    patch: {
      transition: { type: 'push', duration: 0.45, direction: 'left', easing: 'linear' },
      backgroundStyle: {
        kind: 'gradient',
        mode: 'radial',
        angle: 0,
        from: '#ffffee',
        to: '#576583',
      },
      endBehavior: { mode: 'auto-next', delay: 1 },
    },
  });
  await command({
    type: 'page.patch',
    pageId: ending.id,
    patch: {
      transition: { type: 'wipe', duration: 0.3, direction: 'down' },
      endBehavior: { mode: 'hold' },
    },
  });
  const blocked = await action('command', { type: 'asset.delete', assetIds: [backdrop.id] });
  assert.equal(blocked.ok, false);
  assert.ok(JSON.stringify(blocked).includes('ASSET_IN_USE'));

  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await testReader(page, 'preview');
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  assert.equal(await page.locator('.player-scene').count(), 0);

  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, exportParent);
  const target = await action('work-target', { format: 'directory' });
  assert.equal(target.ok, true);
  const exported = await action('work-export', { token: target.value.token, saveFirst: false });
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.equal(await readFile(projectFile, 'utf8'), fixtureBytes);
  const output = exported.value.path;
  const book = JSON.parse(await readFile(join(output, 'book.json'), 'utf8'));
  const art = book.pages.find(({ id }) => id === artwork.id);
  assert.deepEqual(art.backgroundStyle, docPage(await state(), artwork.id).backgroundStyle);
  assert.deepEqual(art.endBehavior, { mode: 'auto-next', delay: 0.3 });
  assert.equal(art.transition.type, 'fade-black');
  assert.deepEqual(
    art.layers.find(({ id }) => id === moving.id).motion.translate,
    moving.motion.translate,
  );
  assert.equal(art.layers.find(({ id }) => id === moving.id).flipX, true);
  assert.equal(art.layers.find(({ id }) => id === heading.id).enterAnimation.preset, 'typewriter');
  assert.ok(book.assets.some(({ id }) => id === backdrop.id));
  for (const object of [book, art, ...art.layers]) {
    for (const editorField of ['guides', 'rulers', 'showGrid', 'canvasPreferences', 'locked'])
      assert.equal(Object.hasOwn(object, editorField), false, editorField);
  }

  server = await serve(output);
  browser = await chromium.launch({ channel: process.env.WORK_BROWSER_CHANNEL || 'msedge' });
  for (const [protocol, url] of [
    ['file', pathToFileURL(join(output, 'index.html')).href],
    ['http', 'http://127.0.0.1:' + server.address().port + '/'],
  ]) {
    const context = await browser.newContext({
      offline: protocol === 'file',
      viewport: { width: 1280, height: 820 },
    });
    const tab = await context.newPage();
    tab.on('pageerror', (error) => errors.push(protocol + ' ' + error.message));
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(protocol + ' ' + message.text());
    });
    tab.on('response', (response) => {
      if (response.status() >= 400)
        errors.push(protocol + ' ' + response.status() + ' ' + response.url());
    });
    tab.on('request', (request) => {
      if (/^https?:/.test(request.url()) && !request.url().startsWith('http://127.0.0.1:'))
        errors.push(protocol + ' external request ' + request.url());
    });
    if (protocol === 'http' && process.env.WORK_EXACT_HTTP_FIXTURE === '1') {
      await tab.route(new URL(url).origin + '/**', async (route) => {
        const response = await fetch(route.request().url());
        await route.fulfill({
          status: response.status,
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
    }
    await tab.goto(url);
    await testReader(tab, protocol);
    await context.close();
  }

  // ── 实时 Player 回归：零延时环路熔断、page-enter 竞态、交替死循环与从头开始清场 ──
  // 1) 从头开始清场：startPage 自身配置了转场，点击「从头开始」必须立即清场不播离场冻结层。
  await command({
    type: 'page.patch',
    pageId: intro.id,
    patch: { transition: { type: 'fade-black', duration: 1.5, easing: 'linear' } },
  });
  await command({ type: 'exit.delete', pageId: ending.id, exitId: 'm41-exit-end' });
  await command({ type: 'start.set', pageId: intro.id });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const restartPlayer = page.locator('.player');
  await restartPlayer.getByRole('button', { name: '走进画廊', exact: true }).click();
  await restartPlayer.getByRole('button', { name: '离开画廊', exact: true }).click();
  await restartPlayer.getByRole('button', { name: '走到末页', exact: true }).click();
  const restartBtn = restartPlayer.getByRole('button', { name: '从头开始', exact: true });
  await restartBtn.waitFor();
  await restartBtn.click();
  await restartPlayer.getByRole('button', { name: '走进画廊', exact: true }).waitFor();
  assert.equal(await restartPlayer.getByTestId('page-transition-outgoing').count(), 0);
  await page.getByRole('button', { name: '退出预览 Esc' }).click();

  // 2) page-enter 打开对白 + 零时长 delay:0 auto-next 竞态：对白必须先阻塞，推进结束后再自动跳页。
  await command({
    type: 'page.patch',
    pageId: intro.id,
    patch: {
      transition: { type: 'none', duration: 0.4 },
      endBehavior: { mode: 'auto-next', delay: 0 },
    },
  });
  await command({
    type: 'exit.patch',
    pageId: intro.id,
    exitId: 'm41-exit-intro',
    label: '自动下一幕',
    target: extra.id,
  });
  await command({
    type: 'dialogue.patch',
    pageId: intro.id,
    dialogue: {
      enabled: true,
      autoStart: false,
      beats: [
        {
          id: 'race-beat-1',
          speaker: '旁白',
          text: '先读完这句话再自动翻页',
          afterBeat: 'close',
        },
      ],
    },
  });
  await command({
    type: 'interactionGraph.set',
    pageId: intro.id,
    graph: {
      nodes: [
        { id: 'race-ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        {
          id: 'race-act',
          kind: 'action',
          x: 120,
          y: 0,
          action: { kind: 'jump-beat', beatId: 'race-beat-1' },
        },
      ],
      edges: [{ id: 'race-e1', source: 'race-ev', sourceHandle: 'out', target: 'race-act' }],
    },
  });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const racePlayer = page.locator('.player');
  await racePlayer.getByText('先读完这句话再自动翻页').waitFor();
  await page.waitForTimeout(180);
  assert.ok(
    await racePlayer.getByText('先读完这句话再自动翻页').isVisible(),
    'page-enter jump-beat must block delay:0 auto-next until the reader closes dialogue',
  );
  // First Space reveals typewriter text (if needed), second advances and closes dialogue.
  await page.keyboard.press('Space');
  await page.waitForTimeout(60);
  if (await racePlayer.locator('.dialogue-overlay').count()) {
    await page.keyboard.press('Space');
  }
  await racePlayer.getByText('本次阅读结束').waitFor();
  await page.getByRole('button', { name: '退出预览 Esc' }).click();

  // 3) 零时长 delay:0 双页环路 + page-enter 交替环路：必须走异步 64 步熔断，零 React 更新深度崩溃。
  await command({ type: 'dialogue.patch', pageId: intro.id, dialogue: null });
  await command({
    type: 'interactionGraph.set',
    pageId: intro.id,
    graph: { nodes: [], edges: [] },
  });
  await command({
    type: 'exit.add',
    pageId: extra.id,
    label: '回 A',
    target: intro.id,
  });
  await command({
    type: 'page.patch',
    pageId: extra.id,
    patch: { endBehavior: { mode: 'auto-next', delay: 0 } },
  });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await page.waitForTimeout(550);
  const settledCycleTitle = await page.locator('.player header .muted').textContent();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.player header .muted').textContent(), settledCycleTitle);
  assert.equal(await page.locator('.player-stage').count(), 1);
  await page.getByRole('button', { name: '退出预览 Esc' }).click();

  // 交替环路：intro (auto-next -> extra) <-> extra (page-enter navigate -> intro)
  const extraLoopExitId = docPage(await state(), extra.id).exits[0].id;
  await command({ type: 'exit.delete', pageId: extra.id, exitId: extraLoopExitId });
  await command({
    type: 'page.patch',
    pageId: extra.id,
    patch: { endBehavior: { mode: 'hold' } },
  });
  await command({
    type: 'interactionGraph.set',
    pageId: extra.id,
    graph: {
      nodes: [
        { id: 'alt-ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        {
          id: 'alt-nav',
          kind: 'navigate',
          x: 120,
          y: 0,
          target: { kind: 'page', pageId: intro.id },
        },
      ],
      edges: [{ id: 'alt-e1', source: 'alt-ev', sourceHandle: 'out', target: 'alt-nav' }],
    },
  });
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  await page.waitForTimeout(550);
  const settledAltTitle = await page.locator('.player header .muted').textContent();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.player header .muted').textContent(), settledAltTitle);
  assert.equal(await page.locator('.player-stage').count(), 1);
  await page.getByRole('button', { name: '退出预览 Esc' }).click();

  assert.deepEqual(errors, []);
  console.log('PASS 页面背景与转场作者工具、批量撤销、三端转场/自动翻页/停留与作品导出', run);
} catch (error) {
  await page.screenshot({ path: join(run, 'failure.png') }).catch(() => {});
  console.error('证据目录', run);
  throw error;
} finally {
  await browser?.close();
  if (server) await new Promise((done) => server.close(done));
  await close();
}
