import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve('.');
const temp = resolve(root, process.env.STUDIO_TEST_TEMP || 'node_modules/.cache/test-temp');
await mkdir(temp, { recursive: true });

const cliArgs = process.argv.slice(2);
const hasExplicitTargets = cliArgs.some(
  (arg) => !arg.startsWith('-') && (/\.[cm]?[jt]sx?$/i.test(arg) || existsSync(resolve(root, arg))),
);
let targets = [];
if (!hasExplicitTargets) {
  const testsDir = join(root, 'tests');
  targets = (await readdir(testsDir))
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(testsDir, name));
}

const tsxCli = resolve(root, 'node_modules/tsx/dist/cli.mjs');
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
const result = spawnSync(process.execPath, [tsxCli, '--test', ...cliArgs, ...targets], {
  cwd: root,
  stdio: 'inherit',
  env,
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
