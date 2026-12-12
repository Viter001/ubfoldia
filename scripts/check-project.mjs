import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import ts from 'typescript';

// Check the public checkout, even when local discussion logs exist beside it.
const files = new Set(
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean),
);
const errors = [];
const anchors = new Map();
let links = 0,
  core = 0;
function resolveLink(file, name) {
  return posix.normalize(posix.join(posix.dirname(file), name));
}
function imports(file) {
  return ts
    .preProcessFile(readFileSync(file, 'utf8'), true, true)
    .importedFiles.map((item) => item.fileName);
}
function headings(file) {
  if (!anchors.has(file)) {
    const md = readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*/gm, '');
    const ids = new Set(
      Array.from(md.matchAll(/<[^>]+\b(?:id|name)=["']([^"']+)["']/g), (m) => m[1]),
    );
    for (const [, title] of md.matchAll(/^#{1,6}\s+(.+)$/gm)) {
      const base = title
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
        .replaceAll(' ', '-');
      let slug = base;
      for (let i = 1; ids.has(slug); i++) slug = base + '-' + i;
      ids.add(slug);
    }
    anchors.set(file, ids);
  }
  return anchors.get(file);
}

for (const file of files) {
  if (/^src\/core\/.*\.tsx?$/.test(file)) {
    core++;
    for (const name of imports(file)) {
      if (
        isBuiltin(name) ||
        /^electron(?:\/|$)/.test(name) ||
        (name.startsWith('.') && !resolveLink(file, name).startsWith('src/core/'))
      ) {
        errors.push(file + ' 引入了核心层之外的模块 ' + name);
      }
    }
  }
  if (!file.endsWith('.md')) continue;
  // Ordinary inline Markdown links and images. Ignore fenced examples and web URLs.
  const md = readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*/gm, '');
  for (const [, link] of md.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:)/i.test(link)) continue;
    links++;
    const [name, anchor] = link.split('#');
    const target = name ? resolveLink(file, decodeURIComponent(name)) : file;
    const directory = target.replace(/\/$/, '') + '/';
    if (!files.has(target) && ![...files].some((path) => path.startsWith(directory))) {
      errors.push(file + ' → ' + link);
    } else if (
      anchor &&
      target.endsWith('.md') &&
      files.has(target) &&
      !headings(target).has(decodeURIComponent(anchor))
    ) {
      errors.push(file + ' → ' + link);
    }
  }
}
if (!imports('src/ui/Scene.tsx').includes('../player/Playback'))
  errors.push('编辑预览应复用 player/Playback');
console.log('核心模块', core, '相对链接', links, '错误', errors.length);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
