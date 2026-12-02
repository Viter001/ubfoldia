import {
  mkdir,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Asset } from '../core/project';
import {
  MAX_STUDIO_CANVAS,
  STUDIO_ID_PATTERN,
  STUDIO_PIXEL_KEY,
  parseStudioDocument,
  referencedAssetIdsInStudioDoc,
  studioPixelKey,
  type StudioDocument,
  type StudioDraft,
  type StudioLayer,
} from '../core/studio-model';

/**
 * `studio/<docId>/` 的磁盘边界（docs/design/asset-studio.md §3.1 / §7）。
 *
 * 所有公开函数都从工程根目录出发：
 * - docId / layerId 必须匹配 `[a-zA-Z0-9_-]{1,128}`；
 * - 任何真实路径都要 realpath 后仍落在 `<projectRoot>/studio/` 内，
 *   防止符号链接或 `..` 穿越；
 * - doc.json 最后原子写入，保证读到的文档不会引用尚未落盘的像素；
 * - 旧版本像素文件在写入成功后清理，避免草稿目录无限增长。
 */
const MAX_PIXEL_BYTES = 64 * 1024 * 1024;
const MAX_DOC_BYTES = 8 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/;
const ASSET_PATH = /^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|mp3|wav|m4a)$/;

function within(base: string, target: string) {
  const rel = relative(base, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function requireStudioId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !STUDIO_ID_PATTERN.test(value)) throw Error('INVALID_' + label);
  return value;
}

/** 解析并校验 PNG data URL；返回原始字节与 IHDR 尺寸。 */
export function decodePngDataUrl(value: unknown): { bytes: Buffer; width: number; height: number } {
  if (typeof value !== 'string') throw Error('INVALID_STUDIO_PIXEL');
  const match = PNG_DATA_URL.exec(value);
  if (!match) throw Error('INVALID_STUDIO_PIXEL');
  const bytes = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  if (bytes.length > MAX_PIXEL_BYTES) throw Error('STUDIO_PIXEL_TOO_LARGE');
  if (
    bytes.length < 33 ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw Error('INVALID_STUDIO_PIXEL');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > MAX_STUDIO_CANVAS || height > MAX_STUDIO_CANVAS)
    throw Error('INVALID_STUDIO_PIXEL_SIZE');
  return { bytes, width, height };
}

export function pngDataUrl(bytes: Buffer): string {
  return 'data:image/png;base64,' + bytes.toString('base64');
}

async function projectRootReal(root: string): Promise<string> {
  try {
    return await realpath(root);
  } catch {
    throw Error('PROJECT_ROOT_MISSING');
  }
}

/** 读取或懒创建 studio 根目录，并确认它仍是工程内的真实目录。 */
async function studioBase(rootReal: string, create: boolean): Promise<string | null> {
  const base = join(rootReal, 'studio');
  try {
    const actual = await realpath(base);
    if (!within(rootReal, actual)) throw Error('STUDIO_OUTSIDE_PROJECT');
    const info = await stat(actual);
    if (!info.isDirectory()) throw Error('INVALID_STUDIO_ROOT');
    return actual;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (!create) return null;
    await mkdir(base, { recursive: true });
    const actual = await realpath(base);
    if (!within(rootReal, actual)) throw Error('STUDIO_OUTSIDE_PROJECT');
    return actual;
  }
}

/** 打开单个处理稿目录并确认 realpath 仍位于 studio 根内。 */
async function existingDocDir(
  root: string,
  id: string,
): Promise<{ base: string; dir: string } | null> {
  const rootReal = await projectRootReal(root);
  const base = await studioBase(rootReal, false);
  if (!base) return null;
  const target = join(base, id);
  try {
    const actual = await realpath(target);
    if (relative(target, actual) !== '') throw Error('STUDIO_OUTSIDE_PROJECT');
    const info = await stat(actual);
    if (!info.isDirectory()) return null;
    return { base, dir: actual };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
const RENAME_ATTEMPTS = 6;

async function atomicWrite(file: string, data: Buffer | string): Promise<void> {
  const temp = file + '.' + randomUUID().slice(0, 8) + '.tmp';
  try {
    await writeFile(temp, data);
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, file);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!code || !RENAME_RETRY_CODES.has(code) || attempt === RENAME_ATTEMPTS - 1) throw error;
        // Windows 上浏览器/索引器可能短暂占用目标；有界重试后仍失败则保留 temp 清理。
        await new Promise((resolve) => setTimeout(resolve, 15 * 2 ** attempt));
      }
    }
  } finally {
    await unlink(temp).catch(() => {});
  }
}

/**
 * 在写入子目录前先确认 `studio/<docId>` 本身不是指向工程外的符号链接。
 * （若先 mkdir masks/paint，会跟随链接在工程外创建目录。）
 */
async function prepareDocDir(base: string, docId: string): Promise<string> {
  const candidate = join(base, docId);
  let actual: string;
  try {
    actual = await realpath(candidate);
    if (relative(candidate, actual) !== '') throw Error('STUDIO_OUTSIDE_PROJECT');
    const info = await stat(actual);
    if (!info.isDirectory()) throw Error('INVALID_STUDIO_ROOT');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(candidate, { recursive: true });
    actual = await realpath(candidate);
    if (relative(candidate, actual) !== '') throw Error('STUDIO_OUTSIDE_PROJECT');
  }
  return actual;
}

// Reads and commits share one queue so no observer sees the directory swap halfway through.
let storageQueue: Promise<unknown> = Promise.resolve();
function serialized<A extends unknown[], R>(operation: (root: string, ...args: A) => Promise<R>) {
  return (root: string, ...args: A): Promise<R> => {
    const result = storageQueue.then(async () => {
      const base = await studioBase(await projectRootReal(root), false);
      if (base) await recoverDrafts(base);
      return operation(root, ...args);
    });
    storageQueue = result.catch(() => {});
    return result;
  };
}
async function recoverDrafts(base: string) {
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = /^\.previous-([a-zA-Z0-9_-]{1,128})$/.exec(entry.name);
    if (!match) continue;
    const previous = join(base, entry.name),
      live = join(base, match[1]);
    try {
      await lstat(live);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      await rename(previous, live);
      continue;
    }
    await rm(previous, { recursive: true });
  }
}
async function containedFile(dir: string, path: string, maxBytes: number) {
  const full = await realpath(path);
  if (!within(dir, full)) throw Error('STUDIO_OUTSIDE_PROJECT');
  const info = await stat(full);
  if (!info.isFile() || info.size > maxBytes) throw Error('INVALID_STUDIO_FILE');
  return full;
}
async function readTextLimited(file: string): Promise<string> {
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_DOC_BYTES) throw Error('INVALID_STUDIO_DOC');
  return readFile(await containedFile(dirname(file), file, MAX_DOC_BYTES), 'utf8');
}

/** 列出工程内处理稿；损坏/不完整的条目跳过，列表动作本身不抛错。 */
export const listStudioDocuments = serialized(listStudioDocumentsUnlocked);
async function listStudioDocumentsUnlocked(
  root: string,
): Promise<Array<{ id: string; name: string; updatedAt: string }>> {
  const rootReal = await projectRootReal(root);
  const base = await studioBase(rootReal, false);
  if (!base) return [];
  const entries = await readdir(base, { withFileTypes: true });
  const result: Array<{ id: string; name: string; updatedAt: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !STUDIO_ID_PATTERN.test(entry.name)) continue;
    try {
      const doc = parseStudioDocument(
        JSON.parse(await readTextLimited(join(base, entry.name, 'doc.json'))),
      );
      if (doc.id !== entry.name) continue;
      result.push({ id: doc.id, name: doc.name, updatedAt: doc.updatedAt });
    } catch {
      // 半成品目录或损坏文档不阻塞其他处理稿的列表。
    }
  }
  result.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return result;
}

/** 读取全部 studio 文档（清理保护扫描用）；损坏文档抛错以阻止误删。 */
export const readStudioDocuments = serialized(readStudioDocumentsUnlocked);
async function readStudioDocumentsUnlocked(root: string): Promise<StudioDocument[]> {
  const rootReal = await projectRootReal(root);
  const base = await studioBase(rootReal, false);
  if (!base) return [];
  const entries = await readdir(base, { withFileTypes: true });
  const docs: StudioDocument[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !STUDIO_ID_PATTERN.test(entry.name)) continue;
    let text: string;
    try {
      text = await readTextLimited(join(base, entry.name, 'doc.json'));
    } catch (error) {
      // 没有 doc.json 的目录是上次保存中断留下的空壳；没有可保护的引用。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    try {
      const doc = parseStudioDocument(JSON.parse(text));
      docs.push(doc);
    } catch {
      // 清理是删除操作：任何一份文档读不懂都不能猜测它引用了什么。
      throw Error('STUDIO_DOC_INVALID：无法读取处理稿「' + entry.name + '」，已取消清理');
    }
  }
  return docs;
}

/** 处理稿图片层引用的原图素材集合（供「清理未引用素材」保护）。 */
export async function readStudioReferencedAssetIds(root: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const doc of await readStudioDocuments(root)) {
    for (const id of referencedAssetIdsInStudioDoc(doc)) ids.add(id);
  }
  return ids;
}

/** 读取一份处理稿及其蒙版/补色像素。缺失的像素文件按未启用处理。 */
export const loadStudioDraft = serialized(loadStudioDraftUnlocked);
async function loadStudioDraftUnlocked(root: string, id: string): Promise<StudioDraft> {
  requireStudioId(id, 'STUDIO_ID');
  const found = await existingDocDir(root, id);
  if (!found) throw Error('STUDIO_NOT_FOUND');
  let text: string;
  try {
    text = await readTextLimited(join(found.dir, 'doc.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('STUDIO_NOT_FOUND');
    throw error;
  }
  const doc = parseStudioDocument(JSON.parse(text));
  if (doc.id !== id) throw Error('INVALID_STUDIO_DOC');
  const pixels: Record<string, string> = {};
  let changed = false;
  for (const layer of doc.layers) {
    if (layer.type === 'image' && layer.hasMask) {
      const key = studioPixelKey(layer.id, 'mask');
      const file = join(found.dir, 'masks', layer.id + '.png');
      try {
        pixels[key] = pngDataUrl(
          await readFile(await containedFile(found.dir, file, MAX_PIXEL_BYTES)),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        layer.hasMask = false;
        changed = true;
      }
    }
    if (layer.type === 'paint' && layer.hasPixels) {
      const key = studioPixelKey(layer.id, 'paint');
      const file = join(found.dir, 'paint', layer.id + '.png');
      try {
        pixels[key] = pngDataUrl(
          await readFile(await containedFile(found.dir, file, MAX_PIXEL_BYTES)),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        layer.hasPixels = false;
        changed = true;
      }
    }
  }
  return { doc: changed ? { ...doc, updatedAt: new Date().toISOString() } : doc, pixels };
}

/**
 * 保存完整草稿：像素先落盘，doc.json 最后原子替换；成功后删除不再被引用的
 * 旧像素文件。返回写入后的文档（layer 的 hasMask/hasPixels 已按实际像素校准）。
 */
export const saveStudioDraft = serialized(saveStudioDraftUnlocked);
async function saveStudioDraftUnlocked(root: string, draft: StudioDraft): Promise<StudioDocument> {
  if (!draft || typeof draft !== 'object' || !draft.doc || typeof draft.pixels !== 'object')
    throw Error('INVALID_STUDIO_DRAFT');
  const doc = parseStudioDocument(draft.doc);
  const rootReal = await projectRootReal(root);
  const base = await studioBase(rootReal, true);
  const live = join(base!, doc.id);
  const existing = await existingDocDir(root, doc.id);
  if (existing && relative(existing.dir, live) !== '') throw Error('STUDIO_OUTSIDE_PROJECT');
  const layers = new Map(doc.layers.map((layer) => [layer.id, layer]));
  const writes: Array<{ key: string; file: string; bytes: Buffer }> = [];
  for (const [key, value] of Object.entries(draft.pixels)) {
    const match = STUDIO_PIXEL_KEY.exec(key);
    if (!match) throw Error('INVALID_STUDIO_PIXEL_KEY');
    const layer = layers.get(match[2]);
    if (!layer) throw Error('INVALID_STUDIO_PIXEL_KEY');
    const isMask = match[1] === 'masks';
    if (isMask && layer.type !== 'image') throw Error('INVALID_STUDIO_PIXEL_KEY');
    if (!isMask && layer.type !== 'paint') throw Error('INVALID_STUDIO_PIXEL_KEY');
    const decoded = decodePngDataUrl(value);
    writes.push({
      key,
      file: key,
      bytes: decoded.bytes,
    });
  }

  // 文档里的标记以实际提交的像素为准，避免 UI 状态与磁盘分叉。
  const nextLayers: StudioLayer[] = doc.layers.map((layer) => {
    if (layer.type === 'image')
      return {
        ...layer,
        hasMask: writes.some((write) => write.key === studioPixelKey(layer.id, 'mask')),
      };
    if (layer.type === 'paint')
      return {
        ...layer,
        hasPixels: writes.some((write) => write.key === studioPixelKey(layer.id, 'paint')),
      };
    return layer;
  });
  const next: StudioDocument = { ...doc, layers: nextLayers, updatedAt: new Date().toISOString() };

  const stage = await mkdtemp(join(base!, '.staging-'));
  const previous = join(base!, '.previous-' + doc.id);
  try {
    await mkdir(join(stage, 'masks'));
    await mkdir(join(stage, 'paint'));
    for (const write of writes) await writeFile(join(stage, write.file), write.bytes);
    await writeFile(join(stage, 'doc.json'), JSON.stringify(next, null, 2));
    if (existing) await rename(live, previous);
    try {
      await rename(stage, live);
    } catch (e) {
      if (existing) await rename(previous, live);
      throw e;
    }
    if (existing) await rm(previous, { recursive: true }).catch(() => {});
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return next;
}

/** 只保存 doc.json（发布前同步元数据），不动已落盘的蒙版/补色像素。 */
export const saveStudioDocumentMetadata = serialized(saveStudioDocumentMetadataUnlocked);
async function saveStudioDocumentMetadataUnlocked(
  root: string,
  input: StudioDocument,
): Promise<StudioDocument> {
  const doc = parseStudioDocument(input);
  const rootReal = await projectRootReal(root);
  const base = await studioBase(rootReal, true);
  const actual = await prepareDocDir(base!, doc.id);
  const next = { ...doc, updatedAt: new Date().toISOString() };
  await atomicWrite(join(actual, 'doc.json'), JSON.stringify(next, null, 2));
  return next;
}

/** 删除一份处理稿目录；目录不存在视为成功。 */
export const deleteStudioDocument = serialized(deleteStudioDocumentUnlocked);
async function deleteStudioDocumentUnlocked(root: string, id: string): Promise<void> {
  requireStudioId(id, 'STUDIO_ID');
  const found = await existingDocDir(root, id);
  if (!found) return;
  await rm(found.dir, { recursive: true, force: true });
}

/**
 * 为已链接成品生成新的不可变版本化路径。素材 ID 不变，路径每次更新唯一，
 * 这样撤销/重做只切换 Asset.path 就能恢复旧像素，旧文件留给历史清理。
 */
export function versionedAssetPath(asset: Asset): string {
  return 'assets/' + asset.id + '-' + randomUUID() + '.png';
}

/**
 * 原子写入一张成品 PNG。只接受 `assets/<safe-name>.<ext>`；文件必须落在
 * 当前工程的 assets 真实目录内。用于发布新素材与版本化更新。
 */
export async function writePublishedPng(
  root: string,
  assetPath: string,
  dataUrl: unknown,
): Promise<{ width: number; height: number }> {
  if (typeof assetPath !== 'string' || !ASSET_PATH.test(assetPath))
    throw Error('INVALID_ASSET_PATH');
  const { bytes, width, height } = decodePngDataUrl(dataUrl);
  const rootReal = await projectRootReal(root);
  const assets = join(rootReal, 'assets');
  await mkdir(assets, { recursive: true });
  const assetsReal = await realpath(assets);
  if (!within(rootReal, assetsReal)) throw Error('ASSET_OUTSIDE_PROJECT');
  const target = resolve(rootReal, assetPath);
  if (!within(assetsReal, target)) throw Error('INVALID_ASSET_PATH');
  await atomicWrite(target, bytes);
  return { width, height };
}

/** 供发布流程把 data URL 直接交给解码器做宽高校验时的轻量封装。 */
export function pngSizeFromDataUrl(dataUrl: unknown): { width: number; height: number } {
  const { width, height } = decodePngDataUrl(dataUrl);
  return { width, height };
}
