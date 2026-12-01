import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const destination = 'dist/player';
await mkdir(destination, { recursive: true });
await build({
  entryPoints: ['src/player/reader.tsx'],
  outfile: destination + '/player.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
});
await copyFile('src/player/index.html', destination + '/index.html');
await build({
  entryPoints: ['src/player/reader.css'],
  outfile: destination + '/player.css',
  bundle: true,
  minify: true,
});
const licenses = await Promise.all(
  [
    ['Ubfoldia player runtime', 'src/player/LICENSE'],
    ...['react', 'react-dom', 'scheduler'].map((name) => [
      name,
      'node_modules/' + name + '/LICENSE',
    ]),
  ].map(async ([name, path]) => name + '\n\n' + (await readFile(path, 'utf8')).trim()),
);
await writeFile(destination + '/LICENSES.txt', licenses.join('\n\n') + '\n');
