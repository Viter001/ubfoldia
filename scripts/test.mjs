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
  return result.status ?? 1;
}

if (desktop) {
  if (run('test-unit.mjs', '--test-concurrency=4') || run('build-app.mjs')) process.exit(1);
  const failed = ['smoke.mjs', 'integration.mjs', 'asset-studio-acceptance.mjs'].filter(
    (file) => run(file) !== 0,
  );
  if (failed.length) {
    console.error('Desktop checks failed:', failed.join(', '));
    process.exitCode = 1;
  }
} else {
  process.exitCode = run('test-unit.mjs', ...args);
}
