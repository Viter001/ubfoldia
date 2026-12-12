import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
await build({
  entryPoints: ['src/electron/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: 'dist-electron/main.cjs',
});
await build({
  entryPoints: ['src/electron/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: 'dist-electron/preload.cjs',
});
await build({
  entryPoints: ['src/electron/decoder-preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: 'dist-electron/decoder-preload.cjs',
});
await build({
  entryPoints: ['src/electron/bridge.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile: 'dist-electron/bridge.mjs',
});

// A source archive without .git is still buildable. Never attribute it to an
// enclosing repository or label unverified source as a clean release.
const { version, devDependencies } = JSON.parse(await readFile('package.json', 'utf8'));
const info = {
  version,
  commit: null,
  trackedChanges: null,
  builtAt: new Date().toISOString(),
  node: process.version,
  electron: devDependencies.electron,
};
try {
  const git = (...args) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  if (!git('rev-parse', '--show-prefix')) {
    info.commit = git('rev-parse', 'HEAD');
    info.trackedChanges = !!git('status', '--porcelain', '--untracked-files=no');
  }
} catch {
  console.warn('无法读取 Git 版本，构建信息将标注未知项。');
}
await writeFile('dist-electron/build-info.json', JSON.stringify(info, null, 2) + '\n');
