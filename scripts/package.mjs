import { packager } from '@electron/packager';
import { resolve, join, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, cp, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const root = resolve('.'),
  out = join(root, 'release'),
  temp = join(root, '.agent/runs/mvp/package-temp');
await mkdir(temp, { recursive: true });
process.env.TEMP = temp;
process.env.TMP = temp;
const paths = await packager({
  dir: root,
  name: 'Ubfoldia',
  icon: join(root, 'public/brand/ubfoldia.ico'),
  platform: 'win32',
  arch: 'x64',
  out,
  overwrite: true,
  tmpdir: false,
  asar: false,
  prune: true,
  electronVersion: '45.1.0',
  electronZipDir: process.env.ELECTRON_ZIP_DIR || undefined,
  ignore: (path) =>
    /^\/node_modules\/\.cache(?:\/|$)/.test(path) ||
    // The flow-only reference example does not distribute local source media.
    /^\/examples\/林基路在新疆-流程复刻\/assets(?:\/|$)/.test(path) ||
    (Boolean(path) &&
      !/^\/(dist(?:-electron)?|examples|node_modules)(?:\/|$)/.test(path) &&
      !/^\/(package\.json|README\.md)$/.test(path)),
});
for (const path of paths) {
  await cp(join(path, 'resources/app/dist-electron/build-info.json'), join(path, '构建信息.json'));
  await cp(join(root, 'examples'), join(path, '示例工程'), {
    recursive: true,
    filter: (source) => resolve(source) !== join(root, 'examples/林基路在新疆-流程复刻/assets'),
  });
  const bundledStatus = (await readFile(join(root, 'docs/product-status.md'), 'utf8'))
    .replaceAll('](agent-tools.md)', '](Agent接入说明.md)')
    .replace(/\[([^\]]+)\]\(product-(?:plan-mvp|roadmap)\.md\)/g, '$1');
  await writeFile(join(path, '产品版本状态.md'), bundledStatus);
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  await writeFile(
    join(path, '使用说明.md'),
    readme.replaceAll('](docs/product-status.md)', '](产品版本状态.md)'),
  );
  await cp(join(root, 'docs/agent-tools.md'), join(path, 'Agent接入说明.md'));
  await writeFile(
    join(path, '打开示例.cmd'),
    '@echo off\r\nchcp 65001 >nul\r\nstart "" "%~dp0Ubfoldia.exe" "--project=%~dp0示例工程\\林间来信"\r\n',
  );
  console.log(path);
  // ZIP carries application bytes, not the build workspace's Windows integrity labels.
  // Extract into a normal application directory; do not change workspace ACLs.
  const archive = join(out, `ubfoldia-${version}-win32-x64.zip`);
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath $env:STUDIO_ARCHIVE_SOURCE -DestinationPath $env:STUDIO_ARCHIVE_DESTINATION -Force",
    ],
    {
      env: { ...process.env, STUDIO_ARCHIVE_SOURCE: path, STUDIO_ARCHIVE_DESTINATION: archive },
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  console.log(`Portable archive: ${archive}`);
  const skipDeploy = process.env.STUDIO_SKIP_TEST_DEPLOY === '1';
  if (process.platform === 'win32' && !skipDeploy) {
    const customDeployDir = process.env.STUDIO_TEST_DIR?.trim();
    const deployDir = customDeployDir ? resolve(customDeployDir) : 'E:\\Test\\Ubfoldia';
    const deployParent = dirname(deployDir);
    if (!customDeployDir && !existsSync(deployParent)) {
      console.log(
        `Skip test deploy: ${deployParent} not accessible (run outside sandbox or set STUDIO_TEST_DIR to override)`,
      );
      continue;
    }
    await mkdir(deployParent, { recursive: true });
    const stamp = Date.now();
    const stageDir = join(deployParent, `.staging-Ubfoldia-${stamp}`);
    const oldDir = join(deployParent, `.old-Ubfoldia-${stamp}`);
    let movedOld = false;
    let installed = false;
    try {
      await mkdir(stageDir, { recursive: true });
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:STUDIO_ARCHIVE_DESTINATION -DestinationPath $env:STUDIO_DEPLOY_STAGE -Force",
        ],
        {
          env: {
            ...process.env,
            STUDIO_ARCHIVE_DESTINATION: archive,
            STUDIO_DEPLOY_STAGE: stageDir,
          },
          stdio: 'inherit',
          windowsHide: true,
        },
      );
      const extractedDir = join(stageDir, basename(path));
      if (!existsSync(extractedDir)) {
        throw new Error(`Expected extracted directory not found: ${extractedDir}`);
      }
      if (existsSync(deployDir)) {
        try {
          await rename(deployDir, oldDir);
          movedOld = true;
        } catch (error) {
          throw new Error(
            `无法替换 ${deployDir}（请先关闭正在运行的 Ubfoldia.exe 后重试）；便携包已保存于 ${archive}。原始错误: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      await rename(extractedDir, deployDir);
      installed = true;
      const exePath = join(deployDir, 'Ubfoldia.exe');
      const aclOutput = execFileSync('icacls', [exePath], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (/Low Mandatory Level/i.test(aclOutput)) {
        throw new Error(
          `部署目标 ${exePath} 仍带有 Low Mandatory Level，请将 STUDIO_TEST_DIR 指向低完整性工作区之外的普通目录`,
        );
      }
      if (movedOld)
        await rm(oldDir, { recursive: true, force: true }).catch(() => {
          console.warn('旧版本备份仍保留在', oldDir);
        });
      console.log(`Deployed runnable app: ${deployDir}`);
      console.log(`Executable: ${exePath}`);
    } catch (error) {
      if (installed) {
        // Keep the rejected install distinct from the previous known-good copy.
        await rename(deployDir, join(deployParent, `.failed-Ubfoldia-${stamp}`));
      }
      if (movedOld && !existsSync(deployDir) && existsSync(oldDir)) {
        await rename(oldDir, deployDir);
      }
      throw error;
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
