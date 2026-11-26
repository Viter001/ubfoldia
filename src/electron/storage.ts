import { readFile, writeFile, mkdir, rename, unlink, realpath } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { validateProject, type Project, uid } from '../core/project';
const ASSET_FILE = /^assets\/([a-zA-Z0-9_-]+)\.(png|jpg|jpeg|webp|mp3|wav|m4a)$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const PROJECT_FILE = 'project.json';
const BACKUP_FILE = 'project.json.bak';
/** Windows can briefly hold a destination open during virus scans or indexing. */
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
/** Bounded retries cover brief antivirus/indexer holds: 15+30+60+120+240 ms. */
const RENAME_ATTEMPTS = 6;
const RENAME_BACKOFF_MS = 15;

/** The file primitives saveProject uses; focused tests can inject failures. */
export type ProjectFileIo = {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, encoding: 'utf8'): Promise<unknown>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
};

const fileIo: ProjectFileIo = {
  mkdir: (path, options) => mkdir(path, options),
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, encoding) => writeFile(path, data, encoding),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
};

function within(base: string, target: string) {
  const rel = relative(base, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
export function assetPath(root: string, path: string) {
  const match = ASSET_FILE.exec(path);
  if (!match || WINDOWS_DEVICE.test(match[1])) throw Error('INVALID_ASSET_PATH');
  const base = resolve(root),
    file = resolve(base, path);
  if (!within(base, file)) throw Error('INVALID_ASSET_PATH');
  return join(root, path);
}
export async function checkedAssetPath(root: string, path: string) {
  const file = assetPath(root, path),
    actual = await realpath(file),
    base = await realpath(root);
  if (!within(base, actual)) throw Error('ASSET_OUTSIDE_PROJECT');
  return actual;
}
export async function loadProject(root: string) {
  const file = join(root, PROJECT_FILE);
  return validateProject(JSON.parse(await readFile(file, 'utf8')));
}

function pause(ms: number) {
  return new Promise<void>((resolvePause) => setTimeout(resolvePause, ms));
}

/** Rename with bounded retries; the source survives every failed attempt. */
async function replaceFile(io: ProjectFileIo, from: string, to: string) {
  let last: unknown;
  for (let attempt = 0; attempt < RENAME_ATTEMPTS; attempt++) {
    try {
      await io.rename(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !RENAME_RETRY_CODES.has(code) || attempt === RENAME_ATTEMPTS - 1) throw error;
      await pause(RENAME_BACKOFF_MS * 2 ** attempt);
    }
  }
  throw last;
}

/**
 * A damaged or missing main file never replaces the last valid backup. A
 * transient read failure aborts the save instead of pretending the file is
 * invalid, so the current main file is never overwritten without a backup.
 */
async function previousValidProject(io: ProjectFileIo, file: string): Promise<Project | null> {
  let text: string;
  try {
    text = await io.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    return validateProject(JSON.parse(text));
  } catch {
    return null;
  }
}

async function writeBackup(io: ProjectFileIo, root: string, previous: Project) {
  const temp = join(root, `.project-${uid()}.bak.tmp`);
  try {
    await io.writeFile(temp, JSON.stringify(previous, null, 2), 'utf8');
    await replaceFile(io, temp, join(root, BACKUP_FILE));
  } finally {
    await io.unlink(temp).catch(() => {});
  }
}

/**
 * Validate, back up the previous valid project.json, then atomically replace
 * the main file. When the replace still fails after bounded retries the old
 * main file is untouched and the temp file is removed.
 */
export async function saveProject(
  root: string,
  project: Project,
  io: ProjectFileIo = fileIo,
): Promise<void> {
  const p = validateProject(project);
  await io.mkdir(root, { recursive: true });
  const main = join(root, PROJECT_FILE);
  const previous = await previousValidProject(io, main);
  if (previous) await writeBackup(io, root, previous);
  const temp = join(root, `.project-${uid()}.tmp`);
  try {
    await io.writeFile(temp, JSON.stringify(p, null, 2), 'utf8');
    await replaceFile(io, temp, main);
  } finally {
    await io.unlink(temp).catch(() => {});
  }
}
