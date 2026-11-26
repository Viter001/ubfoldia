import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const directory = new URL('./', import.meta.url);
const suffix = '-acceptance.mjs';
const names = (await readdir(directory))
  .filter((file) => file.endsWith(suffix))
  .map((file) => file.slice(0, -suffix.length))
  .sort();
const [selection = '--list', ...extra] = process.argv.slice(2);
if (extra.length || !['all', '--list', ...names].includes(selection)) {
  console.error('用法：npm run test:acceptance -- <专项名称|all|--list>');
  process.exit(2);
}
if (selection === '--list') {
  console.log(names.join('\n'));
} else {
  for (const name of selection === 'all' ? names : [selection]) {
    console.log('运行桌面专项', name);
    const script = fileURLToPath(new URL(name + suffix, directory));
    const result = spawnSync(process.execPath, [script], {
      cwd: fileURLToPath(new URL('../', directory)),
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
