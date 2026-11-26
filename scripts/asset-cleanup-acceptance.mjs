import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProject } from './lib/electron-harness.mjs';

const run = resolve('.agent/runs/asset-cleanup', String(Date.now()));
const projectDir = join(run, 'project');
const strayDir = join(run, 'stray');
await mkdir(strayDir, { recursive: true });
await cp('examples/林间来信', projectDir, { recursive: true });

// Plant an unreferenced project asset entry + file and a disk-only orphan file.
const disk = JSON.parse(await readFile(join(projectDir, 'project.json'), 'utf8'));
const usedAsset = disk.assets.find((item) => item.kind === 'image');
const unusedId = 'unused-asset-001';
const unusedRel = 'assets/unused-asset-001.png';
const orphanRel = 'assets/orphan-stray-001.png';
await cp(join(projectDir, usedAsset.path), join(projectDir, unusedRel));
await cp(join(projectDir, usedAsset.path), join(projectDir, orphanRel));
disk.assets.push({
  ...usedAsset,
  id: unusedId,
  name: '多余插画.png',
  path: unusedRel,
});
await writeFile(join(projectDir, 'project.json'), JSON.stringify(disk, null, 2));

const { page, close } = await launchProject(run, projectDir);
try {
  await page.locator('.react-flow__node').first().waitFor();
  await page.getByRole('button', { name: '编辑页面 ↗', exact: true }).first().click();
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  await page.getByTestId('asset-cleanup').click();

  const dialog = page.getByRole('dialog', { name: '清理未引用素材', exact: true });
  await dialog.waitFor();
  const dialogText = await dialog.innerText();
  assert.match(dialogText, /多余插画\.png/);
  assert.match(dialogText, /orphan-stray-001\.png/);

  await dialog.getByRole('button', { name: '确认清理', exact: true }).click();
  await page
    .getByRole('status')
    .filter({ hasText: /已清理 1 个未引用素材与 2 个磁盘文件/ })
    .waitFor();

  const afterDisk = JSON.parse(await readFile(join(projectDir, 'project.json'), 'utf8'));
  assert.equal(
    afterDisk.assets.some((item) => item.id === unusedId),
    false,
  );
  await assert.rejects(stat(join(projectDir, unusedRel)));
  await assert.rejects(stat(join(projectDir, orphanRel)));
  const remainingFiles = await readdir(join(projectDir, 'assets'));
  assert.equal(remainingFiles.length, disk.assets.length - 1);
  console.log('PASS asset cleanup preview, confirmation, library prune and disk unlink.');
} finally {
  await close();
}
