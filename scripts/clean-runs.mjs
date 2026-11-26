import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, normalize, relative, resolve } from 'node:path';

const DEFAULT_KEEP = 5;
const RUNS_ROOT = resolve('.agent/runs');
const DOC_SOURCES = ['DEVLOG.md', 'README.md', 'QUESTIONS.md', 'FEEDBACK.md', 'docs'];

const PROFILE_DIR_NAMES = new Set([
  'profile',
  'welcome-profile',
  'electron-profile',
  'convert-profile',
  'browser',
]);

const TEMP_PROJECT_NAMES = new Set(['project', 'original', 'other', 'assets']);

const ONE_OFF_HEAVY_PATHS = [
  '.agent/runs/mvp/package-temp',
  '.agent/runs/mvp/temp',
  '.agent/runs/mvp/electron-profile',
  '.agent/runs/ribbon-window/electron-profile',
  '.agent/runs/ribbon-window/welcome-profile',
  '.agent/runs/2026-11-02-icon/convert-profile',
  '.agent/runs/titlebar-ribbon-20261030/baseline-profile',
  '.agent/runs/tmp-profile',
  '.agent/runs/regap16',
  '.agent/runs/startup/electron44',
  '.agent/runs/startup/downloads',
  '.agent/runs/startup/npm-cache',
  '.agent/runs/startup/python',
  '.agent/runs/startup/runtime.dmp',
];

function parseArgs(argv) {
  let dryRun = false;
  let keep = DEFAULT_KEEP;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run' || arg === '-n') {
      dryRun = true;
    } else if (arg === '--keep') {
      const parsed = Number(argv[index + 1]);
      if (!Number.isInteger(parsed) || parsed < 0)
        throw Error(`Invalid --keep value: ${argv[index + 1]}`);
      keep = parsed;
      index += 1;
    } else {
      throw Error(`Unknown option: ${arg}`);
    }
  }
  return { dryRun, keep };
}

async function collectMarkdownFiles(entryPath, results = []) {
  const info = await stat(entryPath).catch(() => null);
  if (!info) return results;
  if (info.isFile()) {
    if (entryPath.endsWith('.md')) results.push(entryPath);
    return results;
  }
  const children = await readdir(entryPath, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    if (child.isSymbolicLink()) continue;
    await collectMarkdownFiles(join(entryPath, child.name), results);
  }
  return results;
}

/** Collects normalized `.agent/runs/...` references mentioned in repository docs. */
async function collectProtectedDocRefs() {
  const mdFiles = [];
  for (const source of DOC_SOURCES) await collectMarkdownFiles(resolve(source), mdFiles);
  const refs = new Set();
  const pattern = /\.agent\/runs\/[A-Za-z0-9._\-\/\u4e00-\u9fff]+/g;
  for (const file of mdFiles) {
    const text = await readFile(file, 'utf8').catch(() => '');
    for (const match of text.matchAll(pattern)) {
      const cleaned = match[0].replace(/[)`"',。；：]+$/, '').replace(/\/+$/, '');
      refs.add(resolve(cleaned));
    }
  }
  return refs;
}

function isProtectedByDocs(targetPath, protectedRefs) {
  const resolved = resolve(targetPath);
  for (const ref of protectedRefs) {
    if (resolved === ref || resolved.startsWith(ref + '\\') || resolved.startsWith(ref + '/'))
      return true;
    if (ref.startsWith(resolved + '\\') || ref.startsWith(resolved + '/')) return true;
  }
  return false;
}

function classifyRunSubdir(name) {
  let match = /^(\d{10,})$/.exec(name);
  if (match) return { group: 'default', sortKey: Number(match[1]) };
  match = /^([a-z0-9-]+?)-(\d{10,})$/i.exec(name);
  if (match) return { group: match[1], sortKey: Number(match[2]) };
  match = /^(editor-audit|timeline-selection|fb014-debug2?)-([A-Za-z0-9]+)$/.exec(name);
  if (match) return { group: match[1], sortKey: null };
  return null;
}

async function dirSize(targetPath) {
  const linkInfo = await lstat(targetPath).catch(() => null);
  if (!linkInfo || linkInfo.isSymbolicLink()) return 0;
  if (!linkInfo.isDirectory()) return linkInfo.size;
  let total = 0;
  const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    total += await dirSize(join(targetPath, entry.name));
  }
  return total;
}

async function findSuiteContainers(rootDir, out = []) {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = join(rootDir, entry.name);
    const parsed = classifyRunSubdir(entry.name);
    if (parsed) {
      const mtime = (await stat(fullPath).catch(() => ({ mtimeMs: 0 }))).mtimeMs;
      const list = groups.get(parsed.group) ?? [];
      list.push({ path: fullPath, name: entry.name, sortKey: parsed.sortKey ?? mtime, mtime });
      groups.set(parsed.group, list);
    } else if (
      entry.name !== 'backup' &&
      !PROFILE_DIR_NAMES.has(entry.name) &&
      !TEMP_PROJECT_NAMES.has(entry.name)
    ) {
      await findSuiteContainers(fullPath, out);
    }
  }
  if (groups.size > 0) out.push({ container: rootDir, groups });
  return out;
}

async function pruneOldRunDir(runPath, runName, protectedRefs, dryRun, stats) {
  const isStandaloneProfile =
    PROFILE_DIR_NAMES.has(runName) ||
    /^(?:electron-|pointer-|baseline-|welcome-|convert-)?profile(?:-\d+)?$/.test(runName);
  if (isStandaloneProfile && !isProtectedByDocs(runPath, protectedRefs)) {
    const bytes = await dirSize(runPath);
    if (!dryRun) await rm(runPath, { recursive: true, force: true });
    stats.removedBytes += bytes;
    stats.removedItems.push(relative(process.cwd(), runPath));
    return;
  }
  const entries = await readdir(runPath, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const childPath = join(runPath, entry.name);
    if (entry.isDirectory()) {
      const isProfile =
        PROFILE_DIR_NAMES.has(entry.name) || entry.name.startsWith('electron-profile');
      const isTempProject = TEMP_PROJECT_NAMES.has(entry.name);
      if (isProfile) {
        const bytes = await dirSize(childPath);
        if (!dryRun) await rm(childPath, { recursive: true, force: true });
        stats.removedBytes += bytes;
        stats.removedItems.push(relative(process.cwd(), childPath));
      } else if (isTempProject) {
        if (isProtectedByDocs(childPath, protectedRefs)) {
          // Keep referenced project fixtures intact; remove nested caches only if any.
          continue;
        }
        const bytes = await dirSize(childPath);
        if (!dryRun) await rm(childPath, { recursive: true, force: true });
        stats.removedBytes += bytes;
        stats.removedItems.push(relative(process.cwd(), childPath));
      }
    } else if (
      (entry.name === 'project.json' || entry.name === 'project.json.bak') &&
      !isProtectedByDocs(childPath, protectedRefs)
    ) {
      const fileStat = await lstat(childPath).catch(() => null);
      if (fileStat && !fileStat.isSymbolicLink()) {
        if (!dryRun) await rm(childPath, { force: true });
        stats.removedBytes += fileStat.size;
        stats.removedItems.push(relative(process.cwd(), childPath));
      }
    }
  }

  // Remove empty run directories after cleaning caches/temp projects (unless doc-protected).
  const remaining = await readdir(runPath).catch(() => []);
  if (!dryRun && remaining.length === 0 && !isProtectedByDocs(runPath, protectedRefs)) {
    await rm(runPath, { recursive: true, force: true });
  }
}

async function main() {
  const { dryRun, keep } = parseArgs(process.argv.slice(2));
  const protectedRefs = await collectProtectedDocRefs();
  const containers = await findSuiteContainers(RUNS_ROOT);
  const stats = {
    removedBytes: 0,
    removedItems: [],
    keptRecentRuns: 0,
    cleanedOldRuns: 0,
  };

  for (const rel of ONE_OFF_HEAVY_PATHS) {
    const abs = resolve(rel);
    const linkInfo = await lstat(abs).catch(() => null);
    if (!linkInfo || linkInfo.isSymbolicLink() || isProtectedByDocs(abs, protectedRefs)) continue;
    const bytes = await dirSize(abs);
    if (!dryRun) await rm(abs, { recursive: true, force: true });
    stats.removedBytes += bytes;
    stats.removedItems.push(normalize(rel));
  }

  for (const { groups } of containers) {
    for (const runs of groups.values()) {
      runs.sort((left, right) => right.sortKey - left.sortKey || right.mtime - left.mtime);
      const recent = runs.slice(0, keep);
      const expired = runs.slice(keep);
      stats.keptRecentRuns += recent.length;
      for (const oldRun of expired) {
        stats.cleanedOldRuns += 1;
        await pruneOldRunDir(oldRun.path, oldRun.name, protectedRefs, dryRun, stats);
      }
    }
  }

  const remainingBytes = await dirSize(RUNS_ROOT);
  const freedMB = (stats.removedBytes / 1048576).toFixed(2);
  const remainingMB = (remainingBytes / 1048576).toFixed(2);
  console.log(
    `${dryRun ? '[DRY-RUN] ' : ''}Kept latest ${keep} runs/group (${stats.keptRecentRuns} runs), ` +
      `cleaned ${stats.cleanedOldRuns} older runs + heavy caches; ` +
      `${dryRun ? 'would free' : 'freed'} ${freedMB} MB across ${stats.removedItems.length} paths; ` +
      `current .agent/runs size: ${remainingMB} MB.`,
  );
}

await main();
