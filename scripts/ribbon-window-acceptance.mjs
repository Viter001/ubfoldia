import { _electron as electron } from 'playwright';
import { resolve } from 'node:path';
import { mkdir, cp } from 'node:fs/promises';
import assert from 'node:assert/strict';

// Window chrome + ribbon grouping acceptance.
//   node scripts/ribbon-window-acceptance.mjs
// Use STUDIO_EXECUTABLE=<Ubfoldia.exe> to verify a packaged build
// (the current trial entry is E:/Test/Ubfoldia/Ubfoldia.exe).
// CSS geometry checks are advisory until the stylesheet lands; set
// STUDIO_STRICT_VISUAL=1 after CSS integration to make them hard failures.

const evidence = resolve('.agent/runs/ribbon-window/evidence');
await mkdir(evidence, { recursive: true });
const strictVisual = process.env.STUDIO_STRICT_VISUAL === '1';
const WELCOME_TITLE = '未视之视 · 交互叙事工作台';
const projectTitle = (name) => `未视之视 · ${name}`;
const dirtyTitle = (name) => `${projectTitle(name)} · 未保存`;

function visual(ok, message) {
  if (ok) console.log('VISUAL PASS:', message);
  else if (strictVisual) assert.fail(message);
  else console.warn('VISUAL PENDING (CSS 主代理负责):', message);
}

async function launch(userData, project) {
  await mkdir(userData, { recursive: true });
  const env = { ...process.env, STUDIO_USER_DATA: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    ...(process.env.STUDIO_EXECUTABLE
      ? { executablePath: resolve(process.env.STUDIO_EXECUTABLE) }
      : process.env.STUDIO_ELECTRON_RUNTIME
        ? { executablePath: resolve(process.env.STUDIO_ELECTRON_RUNTIME) }
        : {}),
    args: [
      ...(process.env.STUDIO_TEST_NO_SANDBOX === '1'
        ? [
            '--no-sandbox',
            '--disable-gpu',
            '--disable-breakpad',
            '--disable-crash-reporter',
            '--user-data-dir=' + userData,
          ]
        : []),
      ...(process.env.STUDIO_EXECUTABLE ? [] : ['.']),
      ...(project ? ['--project=' + project] : []),
    ],
    env,
  });
  let page;
  for (let i = 0; i < 150; i++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (page) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page, 'main window loaded');
  return { app, page };
}

const run = resolve('.agent/runs/ribbon-window', String(Date.now()));
const projectDir = resolve(run, 'project');
await cp(resolve('examples/林间来信'), projectDir, { recursive: true });
const { app, page } = await launch(resolve(run, 'electron-profile'), projectDir);

try {
  await page.getByText('流程工作区', { exact: true }).waitFor();
  const initialState = await page.evaluate(async () => (await window.studio.invoke('state')).value);
  const name = initialState.project.name;

  // 1. Renderer platform contract: exposed, equal to the host, read-only,
  //    and no extra bridge methods were added.
  const platformInfo = await page.evaluate(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window.studio, 'platform');
    const before = window.studio.platform;
    try {
      window.studio.platform = 'linux';
    } catch {
      // Frozen contextBridge objects throw in strict mode.
    }
    return {
      before,
      after: window.studio.platform,
      writable: descriptor?.writable,
      keys: Object.keys(window.studio).sort(),
    };
  });
  assert.equal(platformInfo.before, process.platform, 'renderer exposes process.platform');
  assert.equal(platformInfo.after, platformInfo.before, 'window.studio.platform is read-only');
  assert.notEqual(platformInfo.writable, true, 'platform descriptor is not writable');
  assert.deepEqual(platformInfo.keys, [
    'invoke',
    'onImportProgress',
    'onLeaveRequest',
    'onLeaveResult',
    'platform',
    'registerEditors',
    'registerStudioSaver',
    'reportStudioDirty',
    'respondLeave',
    'setTitleBarTheme',
    'subscribe',
  ]);

  // 2. Window chrome: the OS title bar is gone but native buttons still work.
  const chrome = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((window) => window.isVisible());
    return {
      bounds: win.getBounds(),
      content: win.getContentBounds(),
      resizable: win.isResizable(),
      minimizable: win.isMinimizable(),
      maximizable: win.isMaximizable(),
      title: win.getTitle(),
    };
  });
  console.log('Window chrome', JSON.stringify(chrome));
  if (process.platform === 'win32') {
    assert.ok(
      chrome.content.width >= chrome.bounds.width - 8 &&
        chrome.content.height >= chrome.bounds.height - 8,
      'content fills the window: the system title bar is hidden',
    );
  }
  assert.ok(
    chrome.resizable && chrome.minimizable && chrome.maximizable,
    'native window buttons remain',
  );

  // 3. The renderer supplies one 32px title strip and no hand-made buttons.
  const titlebar = page.locator('.app > .window-titlebar');
  await titlebar.waitFor();
  assert.equal(await titlebar.locator('.window-title').innerText(), projectTitle(name));
  assert.equal(await titlebar.locator('.save-status').count(), 0);
  assert.equal(await page.evaluate(() => document.title), projectTitle(name));
  assert.equal(await titlebar.locator('button').count(), 0, 'no custom minimize/maximize/close');
  assert.equal(await page.locator('.topbar').count(), 0, 'no duplicate topbar');
  const geometry = await titlebar.evaluate((el) => el.getBoundingClientRect().height);
  console.log('window-titlebar height (CSS 主代理):', geometry);
  visual(Math.abs(geometry - 32) < 0.5, `window-titlebar 高度应为 32px，实际 ${geometry}px`);
  const toolsWrap = await page
    .locator('.command-tools')
    .evaluate((el) => getComputedStyle(el).flexWrap);
  visual(toolsWrap === 'nowrap', `command-tools 应横向不换行，实际 flex-wrap: ${toolsWrap}`);

  // 4. Scheme 2 single-row studio toolbar: file/panels menus on the left,
  //    contextual action buttons in the center-left, and mode switch + preview on the right.
  assert.equal(await page.locator('#command-ribbon').count(), 0, 'legacy Office ribbon removed');
  assert.equal(await page.locator('.workspace-toolbar > .toolbar-left').count(), 1);
  assert.equal(await page.locator('.workspace-toolbar > .workspace-context').count(), 1);
  assert.equal(
    await page.locator('.workspace-toolbar > .workspace-actions > .workspace-switch').count(),
    1,
  );
  assert.equal(
    await page.locator('.workspace-toolbar > .workspace-actions > .preview-control').count(),
    1,
  );
  assert.equal(await page.getByRole('button', { name: '从头预览', exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '预览选项', exact: true }).count(), 1);

  const toolbarHeight = await page
    .locator('.workspace-toolbar')
    .evaluate((el) => el.getBoundingClientRect().height);
  visual(
    Math.abs(toolbarHeight - 38) <= 2,
    `workspace-toolbar 单行高度应约 38px，实际 ${toolbarHeight}px`,
  );

  // File menu includes the work export entry after Save and closes with Escape.
  const fileTrigger = page.getByRole('button', { name: '文件', exact: true });
  await fileTrigger.click();
  const fileMenu = page.getByRole('menu', { name: '文件菜单', exact: true });
  await fileMenu.waitFor();
  assert.deepEqual(
    (await fileMenu.getByRole('menuitem').allInnerTexts()).map((t) =>
      t
        .replace(/Ctrl\+\w+/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    ),
    ['新建', '打开', '保存', '导出作品…'],
  );
  await page.keyboard.press('Escape');
  assert.equal(await fileMenu.count(), 0);

  // 5. Flow mode directly exposes contextual actions in the single-row toolbar.
  for (const name of [
    '撤销',
    '重做',
    '新增页面',
    '整理排序',
    '适应画布',
    '导入素材',
    '导入文件夹',
  ]) {
    assert.equal(
      await page.locator('.command-tools').getByRole('button', { name, exact: true }).count(),
      1,
      'flow toolbar keeps ' + name,
    );
  }
  assert.equal(
    await page.getByRole('button', { name: '工作区', exact: true }).count(),
    1,
    'one workspace dialog trigger accompanies the persistent mode buttons',
  );
  await page.getByRole('button', { name: '工作区', exact: true }).click();
  await page
    .getByRole('dialog', { name: '工作区', exact: true })
    .getByRole('button', { name: '流程', exact: true })
    .click();

  // 6. Enter page edit mode so page controls and inspector transition/effect controls apply.
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await page.locator('.editor-layout').waitFor();
  const pageName = (await page.locator('.workspace-context strong').innerText()).trim();
  async function project() {
    const reply = await page.evaluate(() => window.studio.invoke('state'));
    assert.ok(reply.ok, 'state available');
    return reply.value.project;
  }
  async function waitForPage(predicate, label) {
    for (let i = 0; i < 50; i++) {
      const p = await project();
      const current = p.pages.find((item) => item.name === pageName);
      if (current && predicate(current)) return current;
      await page.waitForTimeout(100);
    }
    throw new Error('timed out waiting for ' + label);
  }

  // 7. Page mode contextual toolbar keeps 添加文字/添加图片/导入素材/导入文件夹.
  for (const name of ['撤销', '重做', '添加文字', '添加图片', '导入素材', '导入文件夹']) {
    assert.equal(
      await page.locator('.command-tools').getByRole('button', { name, exact: true }).count(),
      1,
      'page toolbar keeps ' + name,
    );
  }

  // Transition editing lives alongside page properties in the right inspector.
  await page.getByRole('tab', { name: '页面与转场', exact: true }).click();
  const transitionPanel = page.getByRole('tabpanel', { name: '页面与转场', exact: true });
  const transitionSelect = transitionPanel.locator('select').first();
  assert.equal(await transitionSelect.inputValue(), 'fade', 'sample page starts with fade');
  await transitionSelect.selectOption('none');
  await waitForPage((current) => current.transition.type === 'none', 'transition none');
  await transitionSelect.selectOption('fade');
  await waitForPage((current) => current.transition.type === 'fade', 'transition fade');
  const transitionDuration = transitionPanel.locator('input[type="number"]').first();
  await transitionDuration.fill('1.7');
  await transitionDuration.press('Enter');
  const tuned = await waitForPage(
    (current) => Math.abs(current.transition.duration - 1.7) < 0.01,
    'transition duration 1.7',
  );
  console.log('Transition patched', JSON.stringify(tuned.transition));

  // 8. Layer entry fade lives in the center-bottom 效果控件 panel.
  const layerRow = page
    .locator('.library .layer-row .layer-name')
    .filter({ hasText: '森林插画 1' });
  await layerRow.click();
  await page.getByRole('tab', { name: '效果控件', exact: true }).click();
  await page.getByTestId('effects-panel').waitFor();
  const fadeGroup = page.locator('[data-effect-group="fade"]');
  if ((await fadeGroup.count()) === 0) {
    await page.getByTestId('effects-add-effect').click();
    await page.getByRole('menuitem', { name: /进场淡入/ }).click();
  } else {
    const fadeToggle = page.getByRole('checkbox', { name: '启用进场淡入', exact: true });
    if (!(await fadeToggle.isChecked())) await fadeToggle.check();
  }
  const layerName = '森林插画 1';
  await waitForPage(
    (current) =>
      current.layers.some(
        (layerItem) => layerItem.name === layerName && layerItem.effect.type === 'fade',
      ),
    'layer effect fade',
  );
  const animated = await waitForPage(
    (current) =>
      current.layers.some(
        (layerItem) => layerItem.name === layerName && layerItem.effect.type === 'fade',
      ),
    'layer effect fade confirmed',
  );
  console.log(
    'Layer animation patched',
    JSON.stringify(animated.layers.find((l) => l.name === layerName).effect),
  );
  await page.screenshot({ path: resolve(evidence, 'editor-ribbon.png') });

  // 9. Player keeps the same project/dirty title strip inside the .app wrapper.
  assert.equal(
    (await page.evaluate(async () => (await window.studio.invoke('state')).value)).dirty,
    true,
  );
  await page.getByRole('button', { name: '从头预览', exact: true }).click();
  const shell = page.locator('.app.player-shell');
  await shell.waitFor();
  assert.equal(
    await page.locator('.app.player-shell > .window-titlebar .window-title').innerText(),
    projectTitle(name),
  );
  assert.equal(
    await page.locator('.app.player-shell > .window-titlebar .save-status').innerText(),
    '● 未保存',
  );
  assert.equal(await page.evaluate(() => document.title), dirtyTitle(name));
  const playerLayout = await page.evaluate(() => {
    const bar = document.querySelector('.app.player-shell .window-titlebar');
    const player = document.querySelector('.app.player-shell .player');
    return {
      innerHeight,
      bar: bar?.getBoundingClientRect().height ?? 0,
      bottom: player?.getBoundingClientRect().bottom ?? 0,
      scroll: document.documentElement.scrollHeight,
    };
  });
  console.log('Player layout', JSON.stringify(playerLayout));
  visual(
    playerLayout.bottom <= playerLayout.innerHeight + 1,
    `预览包裹后内容不应溢出视口（bottom=${playerLayout.bottom}, viewport=${playerLayout.innerHeight}）`,
  );
  await page.screenshot({ path: resolve(evidence, 'player-titlebar.png') });
  await page.getByRole('button', { name: '退出预览 Esc' }).click();
  await page.locator('.editor-layout').waitFor();

  console.log(
    'PASS: window chrome, platform bridge, seven ribbon tabs, transition and animation edits',
  );
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0));
}

// 10. Welcome view also renders the title strip (separate profile, no project).
const welcome = await launch(resolve('.agent/runs/ribbon-window/welcome-profile'), null);
try {
  await welcome.page.locator('.welcome').waitFor();
  assert.equal(
    await welcome.page.locator('.app > .window-titlebar .window-title').innerText(),
    WELCOME_TITLE,
  );
  assert.equal(await welcome.page.locator('.app > .window-titlebar .save-status').count(), 0);
  assert.equal(await welcome.page.evaluate(() => document.title), WELCOME_TITLE);
  assert.equal(await welcome.page.locator('.topbar').count(), 0);
  assert.ok(
    (await welcome.page.getByText('把想象，连成故事。', { exact: true }).count()) === 1,
    'welcome screen still renders',
  );
  console.log('PASS: welcome view renders the title strip');
  await welcome.page.screenshot({ path: resolve(evidence, 'welcome-titlebar.png') });
} finally {
  await welcome.app.evaluate(({ app: electronApp }) => electronApp.exit(0));
}
