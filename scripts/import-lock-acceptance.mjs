import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, copyFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// FB-023 import guard acceptance:
//   node scripts/import-lock-acceptance.mjs
// Covers both import entry points sharing one pre-picker lock, scan/per-file
// progress, duplicate clicks during the picker and import, cancel/error/success
// recovery, and the same progress bar in flow and page workspaces.
// Set STUDIO_TEST_NO_SANDBOX=1 only when the host sandbox requires it.

const COUNT = 120;
const run = resolve('.agent/runs/fb023-import', String(Date.now()));
const projectDir = join(run, 'project');
const profile = join(run, 'profile');
const sourceDir = join(run, 'source');
await mkdir(profile, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });
await mkdir(join(sourceDir, 'nested', 'deeper'), { recursive: true });
await mkdir(join(sourceDir, '.hidden'), { recursive: true });
const pngName = (await readdir(join(projectDir, 'assets'))).find((name) => name.endsWith('.png'));
assert.ok(pngName, 'example project ships a PNG used as the import source');
for (let index = 0; index < COUNT; index += 1) {
  const directory =
    index % 3 === 0
      ? join(sourceDir, 'nested', 'deeper')
      : index % 3 === 1
        ? join(sourceDir, 'nested')
        : sourceDir;
  await copyFile(
    join(projectDir, 'assets', pngName),
    join(directory, 'image-' + String(index).padStart(3, '0') + '.png'),
  );
}
await copyFile(join(projectDir, 'assets', pngName), join(sourceDir, '.hidden', 'secret.png'));
await writeFile(join(sourceDir, 'notes.txt'), 'ignored by folder import');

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
    '--project=' + projectDir,
  ],
  env,
});

let page;
const errors = [];
try {
  for (let index = 0; index < 150 && !page; index += 1) {
    page = app.windows().find((window) => window.url().includes('index.html'));
    if (!page) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert.ok(page, 'main window loaded');
  page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('.workspace-shell').waitFor();

  // Deterministic per-file window: slow the hidden media decoder by 10 ms per
  // file, so the import phase lasts long enough to click both entries again.
  const decoderDelay = await app.evaluate(({ BrowserWindow }) => {
    try {
      const decoder = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().startsWith('data:text/html'),
      );
      if (!decoder) return false;
      const original = decoder.webContents.executeJavaScript.bind(decoder.webContents);
      decoder.webContents.executeJavaScript = async (code, userGesture) => {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
        return original(code, userGesture);
      };
      return true;
    } catch {
      return false;
    }
  });
  console.log('Decoder delay:', decoderDelay);

  await app.evaluate(({ dialog }) => {
    globalThis.__importLog = [];
    globalThis.__importAnswer = { canceled: true, filePaths: [] };
    globalThis.__importDelay = 0;
    dialog.showOpenDialog = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      globalThis.__importLog.push({ title: options?.title ?? '', at: Date.now() });
      const delay = globalThis.__importDelay;
      if (delay > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
      return globalThis.__importAnswer;
    };
  });

  await page.evaluate(() => {
    window.__importProgressEvents = [];
    window.__importProgressOff = window.studio.onImportProgress((progress) => {
      window.__importProgressEvents.push(progress);
    });
  });

  const ribbon = () => page.locator('#command-ribbon');
  const importFiles = () => ribbon().getByRole('button', { name: '导入素材', exact: true });
  const importFolder = () => ribbon().getByRole('button', { name: '导入文件夹', exact: true });

  async function setDialog(answer, delay) {
    await app.evaluate(
      (_, value) => {
        globalThis.__importAnswer = value.answer;
        globalThis.__importDelay = value.delay;
      },
      { answer, delay },
    );
  }
  async function dialogLog() {
    return app.evaluate(() => globalThis.__importLog);
  }
  async function waitFor(label, predicate, timeout = 30000) {
    const started = Date.now();
    let lastError = '';
    while (Date.now() - started < timeout) {
      try {
        if (await predicate()) return;
      } catch (error) {
        lastError = String(error);
      }
      await page.waitForTimeout(50);
    }
    throw Error('timed out waiting for ' + label + (lastError ? ': ' + lastError : ''));
  }
  async function waitReady() {
    await page.locator('.import-progress').waitFor({ state: 'hidden' });
    await waitFor('导入素材 enabled', () => importFiles().isEnabled());
    await waitFor('导入文件夹 enabled', () => importFolder().isEnabled());
  }
  async function clickBothEntries() {
    const clicked = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('#command-ribbon button')];
      let count = 0;
      for (const label of ['导入素材', '导入文件夹']) {
        const button = buttons.find((item) => item.textContent.trim() === label);
        if (!button) throw Error('missing ' + label);
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        count += 1;
      }
      return count;
    });
    assert.equal(clicked, 2);
  }

  // 1. Flow workspace: both entry points clicked in one task, before the first
  // picker resolves. One dialog, both controls disabled, no queued second one.
  await setDialog({ canceled: true, filePaths: [] }, 700);
  let calls = await dialogLog();
  await clickBothEntries();
  await page.locator('.import-progress').waitFor();
  assert.match(await page.locator('.import-progress').innerText(), /等待选择素材文件/);
  assert.equal(await importFiles().isDisabled(), true);
  assert.equal(await importFolder().isDisabled(), true);
  await waitFor('first import dialog', async () => (await dialogLog()).length === calls.length + 1);
  await page.waitForTimeout(150);
  await clickBothEntries();
  await waitReady();
  await page.waitForTimeout(700);
  calls = await dialogLog();
  assert.equal(calls.length, 1, 'cross-entry repeat clicks opened no second dialog');
  assert.equal(calls[0].title, '导入素材');
  assert.equal(await page.locator('.banner').count(), 0, 'cancelling the picker is silent');
  console.log('PASS: flow-mode cross-entry clicks share the pre-picker lock.');

  // 2. Folder import: scan prompt, real per-file progress, duplicate clicks
  // during the import phase, success unlock.
  const progressMark = await page.evaluate(() => window.__importProgressEvents.length);
  await setDialog({ canceled: false, filePaths: [sourceDir] }, 250);
  await importFolder().click();
  await page.locator('.import-progress').waitFor();
  await page.waitForFunction(
    () =>
      window.__importProgressEvents.some(
        (progress) => progress.phase === 'importing' && progress.completed > 0,
      ),
    null,
    { timeout: 30000 },
  );
  const mid = await page.evaluate(() => {
    const progress = document.querySelector('.import-progress');
    const bar = document.querySelector('.import-progress [role="progressbar"]');
    if (!progress || !bar) return null;
    const controls = [...document.querySelectorAll('#command-ribbon button')].filter((button) =>
      button.textContent.includes('导入'),
    );
    const busy = controls.length >= 2 && controls.every((button) => button.disabled);
    if (!busy) return { busy: false };
    for (const label of ['导入素材', '导入文件夹']) {
      const button = controls.find((item) => item.textContent.trim() === label);
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    return { busy: true, now: bar.getAttribute('aria-valuenow'), text: progress.innerText };
  });
  assert.ok(mid, 'progress bar was present during the import phase');
  assert.equal(mid.busy, true, 'both import controls stay disabled during real file progress');
  assert.ok(
    Number(mid.now) > 0 && Number(mid.now) <= 100,
    'progress bar carries a real percentage',
  );
  assert.match(mid.text, /正在导入 \d+\/120 个素材/);
  await page.screenshot({ path: join(run, 'folder-importing.png') });
  await page
    .getByRole('status')
    .filter({ hasText: /文件夹导入成功 120 个；跳过 2 个不支持或隐藏项/ })
    .waitFor({ timeout: 60000 });
  await waitReady();
  await page.waitForTimeout(700);
  calls = await dialogLog();
  assert.equal(calls.length, 2, 'clicks repeated during the import opened no dialog');
  assert.equal(calls[1].title, '导入素材文件夹');

  const events = await page.evaluate(
    (mark) => window.__importProgressEvents.slice(mark),
    progressMark,
  );
  const scans = events.filter((event) => event.phase === 'scanning');
  const imported = events.filter((event) => event.phase === 'importing');
  assert.ok(scans.length >= 2, 'scan progress is reported before the import');
  assert.equal(scans.at(-1).source, 'folder');
  assert.equal(scans.at(-1).scanned, COUNT);
  assert.equal(scans.at(-1).skipped, 2);
  assert.equal(imported.length, COUNT + 1, 'one progress event per imported file');
  assert.equal(imported[0].completed, 0);
  assert.equal(imported[0].total, COUNT);
  assert.deepEqual(
    imported.slice(1).map((event) => event.completed),
    Array.from({ length: COUNT }, (_, index) => index + 1),
  );
  assert.ok(imported.every((event) => event.source === 'folder' && event.total === COUNT));
  assert.ok(imported.slice(1).every((event) => typeof event.current === 'string' && event.current));
  console.log(
    'PASS: folder scan and 120 real per-file progress events; success unlocks both entries.',
  );

  // 3. A failing folder selection (a file instead of a directory) reports the
  // error and still releases the shared lock.
  await setDialog({ canceled: false, filePaths: [join(projectDir, 'project.json')] }, 100);
  await importFolder().click();
  await page.getByRole('status').filter({ hasText: '请选择一个素材文件夹' }).waitFor();
  await waitReady();
  calls = await dialogLog();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].title, '导入素材文件夹');
  console.log('PASS: import error unlocks both entries for the next request.');

  // 4. Page workspace: the same progress bar and lock are visible after a mode
  // switch; cancelling here recovers for another import later.
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await page.locator('.editor-layout').waitFor();
  await waitReady();
  await setDialog({ canceled: true, filePaths: [] }, 600);
  await importFolder().click();
  await page.locator('.import-progress').waitFor();
  assert.match(await page.locator('.import-progress').innerText(), /等待选择素材文件夹/);
  await waitFor('page-mode import dialog', async () => (await dialogLog()).length === 4);
  await waitReady();
  await page.waitForTimeout(700);
  calls = await dialogLog();
  assert.equal(calls.length, 4, 'page-mode cancel opened no extra dialog');
  assert.equal(calls[3].title, '导入素材文件夹');
  await page.screenshot({ path: join(run, 'page-idle.png') });

  assert.deepEqual(errors, []);
  await writeFile(
    join(run, 'evidence.json'),
    JSON.stringify(
      {
        count: COUNT,
        dialogs: calls.map((call) => call.title),
        scan: scans.at(-1),
        importingEvents: imported.length,
        midImportPercent: mid.now,
        errors,
      },
      null,
      2,
    ),
  );
  console.log('PASS: FB-023 import lock, progress, cancel/error/success recovery. Evidence:', run);
} catch (error) {
  if (page) {
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-4000),
    );
    await page.screenshot({ path: join(run, 'failure.png') }).catch(() => {});
  }
  console.error('Evidence:', run);
  throw error;
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
}
