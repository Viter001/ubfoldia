import './ts-loader.mjs';
import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const root = resolve('.');
const temp = resolve(root, process.env.STUDIO_TEST_TEMP || 'node_modules/.cache/test-temp');
await mkdir(temp, { recursive: true });
process.env.TEMP = temp;
process.env.TMP = temp;
process.env.TMPDIR = temp;
const cliArgs = process.argv.slice(2);
let files;

if (cliArgs.length > 0) {
  files = cliArgs.map((arg) => resolve(root, arg));
  for (const file of files) {
    if (!existsSync(file)) {
      console.error(`Test file not found: ${file}`);
      process.exit(1);
    }
  }
} else {
  const testsDir = join(root, 'tests');
  files = (await readdir(testsDir))
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(testsDir, name));
}

let failed = false;
const stream = run({ files, isolation: 'none' });
stream.on('test:fail', () => {
  failed = true;
});
stream.on('error', (error) => {
  failed = true;
  console.error(error);
});

const reporter = stream.compose(spec);
reporter.pipe(process.stdout);

await new Promise((resolveDone) => {
  reporter.on('end', resolveDone);
  reporter.on('close', resolveDone);
});

if (failed) {
  process.exitCode = 1;
}
