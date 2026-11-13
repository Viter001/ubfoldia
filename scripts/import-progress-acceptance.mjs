import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, cp, copyFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const run = resolve('.agent/runs/20261112-timeline', 'import-' + Date.now());
const dir = join(run, 'project'),
  folder = join(run, 'source');
await mkdir(folder, { recursive: true });
await cp('examples/林间来信', dir, { recursive: true });
const wav = (await readdir(join(dir, 'assets'))).find((x) => x.endsWith('.wav'));
for (let i = 0; i < 32; i++) await copyFile(join(dir, 'assets', wav), join(folder, i + '.wav'));
const env = { ...process.env, STUDIO_USER_DATA: join(run, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: process.env.STUDIO_EXECUTABLE || process.env.STUDIO_ELECTRON_RUNTIME,
  args: [...(process.env.STUDIO_EXECUTABLE ? [] : ['.']), '--project=' + dir],
  env,
});
try {
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    page = app.windows().find((w) => w.url().includes('index.html'));
    if (!page) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(page);
  await page.locator('.workspace-shell').waitFor();
  await app.evaluate(({ dialog }, folder) => {
    globalThis.importDialogs = 0;
    dialog.showOpenDialog = async () => ({
      canceled: ++globalThis.importDialogs > 1,
      filePaths: globalThis.importDialogs === 1 ? [folder] : [],
    });
  }, folder);
  await page.locator('.react-flow__node').first().click();
  await page.getByRole('button', { name: /页面编辑/ }).click();
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  await page.evaluate(() => {
    window.importEvidence = { repeated: false, disabled: false, progress: [] };
    new MutationObserver(() => {
      const bar = document.querySelector('[role="progressbar"]');
      if (!bar) return;
      const n = bar.getAttribute('aria-valuenow');
      if (!n) return;
      window.importEvidence.progress.push(+n);
      if (+n <= 0 || +n >= 100 || window.importEvidence.repeated) return;
      const controls = [...document.querySelectorAll('button')].filter(
        (b) => b.textContent.includes('导入') && b.getClientRects().length,
      );
      window.importEvidence.disabled = controls.length >= 2 && controls.every((b) => b.disabled);
      window.importEvidence.repeated = true;
      for (let i = 0; i < 4; i++) controls.forEach((b) => b.click());
    }).observe(document.body, {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    });
  });
  await page.getByRole('button', { name: '＋ 导入素材文件夹', exact: true }).click();
  await page.getByText(/文件夹导入成功 32 个/).waitFor();
  const evidence = await page.evaluate(() => window.importEvidence);
  assert.ok(
    evidence.repeated && evidence.disabled,
    'both import controls disabled during real file progress',
  );
  assert.ok(evidence.progress.some((n) => n > 0 && n < 100));
  assert.equal(
    await app.evaluate(() => globalThis.importDialogs),
    1,
    'queued clicks opened no extra dialog',
  );
  await page.getByRole('button', { name: '＋ 导入图片与音频', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[role="progressbar"]'));
  assert.equal(
    await app.evaluate(() => globalThis.importDialogs),
    2,
    'fresh request possible after completion',
  );
  await writeFile(join(run, 'evidence.json'), JSON.stringify(evidence));
  console.log(
    'PASS: selected folder → 32 real imports with progress → repeated clicks suppressed → entries available again.',
  );
} finally {
  // This instance owns a disposable copy; a dirty-project prompt would stall teardown.
  await app.evaluate(({ app: isolatedApp }) => isolatedApp.exit(0)).catch(() => {});
}
