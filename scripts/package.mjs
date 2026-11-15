import { packager } from '@electron/packager';
import { resolve, join } from 'node:path';
import { mkdir, cp, writeFile, readFile } from 'node:fs/promises';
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
}
