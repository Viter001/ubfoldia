import { spawnSync } from 'node:child_process';

// Explicit targets always stay focused. The Windows CI run also exercises the
// actual desktop app and stdio MCP bridge against disposable projects.
const args = process.argv.slice(2);
const desktop =
  args[0] === '--desktop' ||
  (args.length === 0 && process.platform === 'win32' && process.env.CI === 'true');

function run(file, ...parameters) {
  console.log('Running', file, ...parameters);
  const result = spawnSync(process.execPath, ['scripts/' + file, ...parameters], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (desktop) {
  run('test-unit.mjs', '--test-concurrency=4');
  run('build-app.mjs');
  run('smoke.mjs');
  run('integration.mjs');
  run('asset-studio-acceptance.mjs');
} else {
  run('test-unit.mjs', ...args);
}
