import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { MAX_PROJECT_ASSETS, type Asset, type CommandService } from '../core/project';
import { scanUnusedAssets } from '../core/assets-cleanup';
import { binPathKey, planFolderBins } from '../core/assets-model';
import type {
  CleanupAssetsPreview,
  ImportFolderResultValue,
  ImportProgress,
  ImportResult,
  ImportSource,
  OrphanAssetFile,
  UnusedAssetItem,
} from '../shared/studio';
import type { ProjectSession } from './session';
import { readStudioReferencedAssetIds } from './studio-storage';

const cleanupChanged = () => Error('CLEANUP_CHANGED：工程或清理清单已变化，请重新预览后确认');

async function diskFile(actual: string) {
  const info = await lstat(actual, { bigint: true });
  if (!info.isFile() || !info.ino) throw cleanupChanged();
  const key = String(info.dev) + ':' + info.ino;
  const stamp = [key, info.size, info.mtimeNs, info.ctimeNs, info.birthtimeNs].join(':');
  return { actual, size: Number(info.size), key, stamp };
}

export type MediaDecoder = {
  decodeImage(bytes: Buffer, mime: string): Promise<{ width: number; height: number }>;
  decodeAudio(bytes: Buffer, mime: string): Promise<{ duration: number }>;
};

const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

export type ImportProgressReporter = (progress: ImportProgress) => void;

/**
 * Optional destination bin for an import. `null`/undefined keeps the assets in
 * the project root, which is what old callers and the external agent use.
 */
export type ImportAssetsOptions = { targetBinId?: string | null };

/** Reject a dangling destination before any file is copied into the project. */
function targetBin(
  version: { assetBins: readonly { id: string }[] },
  binId: string | null,
): string | null {
  if (binId === null) return null;
  if (!version.assetBins.some((bin) => bin.id === binId)) throw Error('INVALID_BIN');
  return binId;
}

function reportProgress(
  reporter: ImportProgressReporter | undefined,
  progress: ImportProgress,
): void {
  if (!reporter) return;
  try {
    reporter(progress);
  } catch {
    // Progress is advisory; a renderer callback must never abort the import.
  }
}

/**
 * Copies user-selected media into the project, validates signatures through the
 * decoder window, and records each successful import as an asset command.
 */
export class AssetService {
  constructor(private readonly deps: { session: ProjectSession; decoder: MediaDecoder }) {}

  async importFile(source: string, relativePath?: string): Promise<Asset> {
    const root = this.deps.session.projectRoot;
    const sourceReal = await realpath(source),
      info = await stat(sourceReal);
    if (!info.isFile() || info.size > 50 * 1024 * 1024)
      throw Error('文件过大或不是普通文件（上限 50 MB）');
    const ext = extname(sourceReal).toLowerCase();
    const mime = MEDIA_TYPES[ext];
    if (!mime) throw Error('不支持此格式，请导入 PNG/JPEG/WebP 或 MP3/WAV/M4A');
    const bytes = await readFile(sourceReal);
    let meta: { width?: number; height?: number; duration?: number } = {};
    if (mime.startsWith('image')) {
      const signature =
        ext === '.png'
          ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : ext === '.webp'
            ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
            : bytes[0] === 255 && bytes[1] === 216;
      if (
        !signature ||
        bytes.includes(Buffer.from('acTL')) ||
        (ext === '.webp' && bytes.includes(Buffer.from('ANIM')))
      )
        throw Error('图片格式不匹配或是动画图片');
      meta = await this.deps.decoder.decodeImage(bytes, mime);
    } else {
      const signature =
        ext === '.wav'
          ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
          : ext === '.m4a'
            ? bytes.toString('ascii', 4, 8) === 'ftyp'
            : bytes.toString('ascii', 0, 3) === 'ID3' ||
              (bytes[0] === 255 && (bytes[1] & 224) === 224);
      if (!signature) throw Error('音频格式与扩展名不匹配');
      meta = await this.deps.decoder.decodeAudio(bytes, mime);
    }
    const asset: Asset = {
      id: crypto.randomUUID(),
      name: basename(sourceReal),
      kind: mime.startsWith('image') ? 'image' : 'audio',
      path: '',
      mime,
      ...(relativePath ? { relativePath } : {}),
      ...meta,
    };
    asset.path = `assets/${asset.id}${ext}`;
    await mkdir(join(root, 'assets'), { recursive: true });
    const assetsReal = await realpath(join(root, 'assets')),
      rootReal = await realpath(root),
      assetRel = relative(rootReal, assetsReal);
    if (assetRel.startsWith('..') || isAbsolute(assetRel)) throw Error('ASSET_OUTSIDE_PROJECT');
    await writeFile(join(assetsReal, basename(asset.path)), bytes, { flag: 'wx' });
    return asset;
  }

  private async importPaths(
    files: Array<{ path: string; relativePath?: string }>,
    options: {
      source: ImportSource;
      skipped?: number;
      onProgress?: ImportProgressReporter;
      /** Fixed destination for plain file imports. */
      binId?: string | null;
      /** Lazily resolved destination for folder imports (bins are created on demand). */
      binIdFor?: (relativePath: string) => string | null;
    },
  ): Promise<ImportResult[]> {
    const { source, skipped, onProgress } = options;
    const results: ImportResult[] = [];
    const total = files.length;
    reportProgress(onProgress, {
      source,
      phase: 'importing',
      completed: 0,
      total,
      ...(skipped === undefined ? {} : { skipped }),
    });
    for (const [index, file] of files.entries()) {
      try {
        const service = this.deps.session.active();
        const root = this.deps.session.projectRoot;
        if (service.version.assets.length >= MAX_PROJECT_ASSETS)
          throw Error('工程素材数量已达上限');
        const asset = await this.importFile(file.path, file.relativePath);
        try {
          // Folder imports create their bins right before the first successful
          // asset lands, so a fully failed import never leaves empty bins.
          if (options.binIdFor && file.relativePath !== undefined) {
            const binId = options.binIdFor(file.relativePath);
            if (binId) asset.binId = binId;
          } else if (options.binId) asset.binId = options.binId;
          service.execute({ type: 'asset.add', asset });
        } catch (error) {
          await unlink(join(root, asset.path));
          throw error;
        }
        results.push({
          path: file.path,
          ...(file.relativePath ? { relativePath: file.relativePath } : {}),
          assetId: asset.id,
          ok: true,
        });
      } catch (error) {
        results.push({
          path: file.path,
          ...(file.relativePath ? { relativePath: file.relativePath } : {}),
          ok: false,
          error: String(error),
        });
      }
      reportProgress(onProgress, {
        source,
        phase: 'importing',
        completed: index + 1,
        total,
        ...(skipped === undefined ? {} : { skipped }),
        current: file.relativePath ?? basename(file.path),
      });
    }
    return results;
  }

  /**
   * Recursively imports supported files from a user-selected folder. Hidden
   * directories and symlinks are skipped, unsupported files are counted, and
   * every candidate is reported independently so a bad file cannot abort the
   * batch. Assets always get a fresh generated path, so duplicate names never
   * overwrite each other.
   */
  async importFolder(
    folder: string,
    onProgress?: ImportProgressReporter,
    options: ImportAssetsOptions = {},
  ): Promise<ImportFolderResultValue> {
    const root = await realpath(folder);
    const info = await stat(root);
    if (!info.isDirectory()) throw Error('请选择一个素材文件夹');
    const files: Array<{ path: string; relativePath: string }> = [];
    let skipped = 0;
    let visited = 0;
    const reportScan = () =>
      reportProgress(onProgress, {
        source: 'folder',
        phase: 'scanning',
        completed: 0,
        total: 0,
        scanned: files.length,
        skipped,
      });
    reportScan();
    const walk = async (directory: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        visited += 1;
        if (visited % 20 === 0) reportScan();
        if (entry.isSymbolicLink()) {
          skipped++;
          continue;
        }
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.')) skipped++;
          else await walk(join(directory, entry.name));
          continue;
        }
        if (!entry.isFile() || !MEDIA_TYPES[extname(entry.name).toLowerCase()]) {
          skipped++;
          continue;
        }
        const path = join(directory, entry.name);
        files.push({
          path,
          relativePath: relative(root, path).split(sep).join('/'),
        });
      }
    };
    await walk(root);
    reportScan();
    const requested = options.targetBinId ?? null;
    const targetBinId =
      requested === null ? null : targetBin(this.deps.session.active().version, requested);
    // The bin plan is only materialised before the first successful file, so an
    // import that fails on every candidate leaves the project untouched.
    let plan: ReturnType<typeof planFolderBins> | null = null;
    const binIdFor = (relativePath: string): string | null => {
      if (!plan) {
        const service = this.deps.session.active();
        const generated = planFolderBins(
          service.version.assetBins,
          targetBinId,
          basename(root),
          files.map((file) => file.relativePath),
        );
        if (generated.newBins.length)
          service.execute({
            type: 'bins.add',
            bins: generated.newBins.map(({ id, name, parentId }) => ({ id, name, parentId })),
          });
        // Only a committed plan is cached; a failed bins.add is retried on the
        // next candidate instead of leaving dangling bin ids behind.
        plan = generated;
      }
      return plan.pathToBinId.get(binPathKey(relativePath)) ?? targetBinId;
    };
    return {
      folder: root,
      results: await this.importPaths(files, {
        source: 'folder',
        skipped,
        onProgress,
        binIdFor,
      }),
      skipped,
    };
  }

  async importMany(
    paths: string[],
    onProgress?: ImportProgressReporter,
    options: ImportAssetsOptions = {},
  ): Promise<ImportResult[]> {
    const requested = options.targetBinId ?? null;
    const binId =
      requested === null ? null : targetBin(this.deps.session.active().version, requested);
    return this.importPaths(
      paths.map((path) => ({ path })),
      { source: 'files', onProgress, binId },
    );
  }

  private readonly confirmations = new WeakMap<CommandService, { token: string; plan: string }>();

  private async inspectCleanup(liveIds: readonly string[]) {
    const service = this.deps.session.active();
    const root = this.deps.session.projectRoot;
    // 处理稿图片层引用的原图必须先于清理扫描读取；文档损坏时直接失败，
    // 绝不在无法确认引用关系的情况下删除素材。
    const studioAssetIds = await readStudioReferencedAssetIds(root);
    for (const id of liveIds) studioAssetIds.add(id);
    const scan = scanUnusedAssets({
      current: service.version,
      history: service.historyVersions,
      studioAssetIds,
    });
    const diskFiles = new Map<string, Awaited<ReturnType<typeof diskFile>>>();
    try {
      const rootReal = await realpath(root);
      const assetsReal = await realpath(join(root, 'assets'));
      const relAssets = relative(rootReal, assetsReal);
      if (relAssets && !relAssets.startsWith('..') && !isAbsolute(relAssets)) {
        const entries = await readdir(assetsReal, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.isSymbolicLink() || !entry.isFile()) continue;
          const actual = await realpath(join(assetsReal, entry.name));
          const relFile = relative(assetsReal, actual);
          if (!relFile || relFile.startsWith('..') || isAbsolute(relFile)) continue;
          diskFiles.set(`assets/${entry.name}`, await diskFile(actual));
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    // Resolve aliases against the actual volume. Lowercasing would conflate distinct
    // files on case-sensitive volumes. Only a genuinely missing reference is ignored.
    const keyFor = async (path: string) => {
      const exact = diskFiles.get(path);
      if (exact) return exact.key;
      try {
        const info = await stat(join(root, path), { bigint: true });
        if (!info.isFile() || !info.ino) throw cleanupChanged();
        return String(info.dev) + ':' + info.ino;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    };
    const protectedKeys = new Set<string>();
    for (const path of scan.protectedAssetPaths) {
      const key = await keyFor(path);
      if (key) protectedKeys.add(key);
    }
    const unusedPaths = new Set<string>();
    const names = new Map([...diskFiles].map(([path, file]) => [file.key, path]));
    const unusedAssets: UnusedAssetItem[] = [];
    for (const asset of scan.unused) {
      const key = await keyFor(asset.path);
      const path = diskFiles.has(asset.path) ? asset.path : (key && names.get(key)) || asset.path;
      unusedPaths.add(path);
      unusedAssets.push({
        id: asset.id,
        name: asset.name,
        path: asset.path,
        kind: asset.kind,
        bytes: key && !protectedKeys.has(key) ? (diskFiles.get(path)?.size ?? 0) : 0,
      });
    }
    const orphanFiles: OrphanAssetFile[] = [];
    for (const [relPath, file] of diskFiles) {
      if (protectedKeys.has(file.key) || unusedPaths.has(relPath)) continue;
      orphanFiles.push({ path: relPath, bytes: file.size });
    }
    const targetPaths = [...diskFiles.values()].filter((file) => !protectedKeys.has(file.key));
    const totalBytes = targetPaths.reduce((sum, item) => sum + item.size, 0);
    return {
      service,
      plan: JSON.stringify([
        root,
        service.version.revision,
        unusedAssets,
        orphanFiles,
        targetPaths,
      ]),
      unusedAssets,
      orphanFiles,
      protectedCount: scan.protectedByHistory.length,
      studioProtectedCount: scan.protectedByStudio.length,
      totalBytes,
      dirty: this.deps.session.dirty(),
      targetPaths,
    };
  }

  async previewCleanup(liveIds: readonly string[] = []): Promise<CleanupAssetsPreview> {
    const {
      service,
      plan,
      unusedAssets,
      orphanFiles,
      protectedCount,
      studioProtectedCount,
      totalBytes,
      dirty,
    } = await this.inspectCleanup(liveIds);
    const confirmation = randomUUID();
    this.confirmations.set(service, { token: confirmation, plan });
    return {
      confirmation,
      unusedAssets,
      orphanFiles,
      protectedCount,
      studioProtectedCount,
      totalBytes,
      dirty,
    };
  }

  async cleanupUnused(
    confirmation: string,
    liveIds: readonly string[] = [],
  ): Promise<{
    removedAssets: number;
    removedFiles: number;
    freedBytes: number;
  }> {
    const service = this.deps.session.active();
    const approved = this.confirmations.get(service);
    if (!approved || approved.token !== confirmation) throw cleanupChanged();
    this.confirmations.delete(service);
    const { plan, unusedAssets, targetPaths } = await this.inspectCleanup(liveIds);
    if (approved.plan !== plan || service !== this.deps.session.active()) throw cleanupChanged();
    const pruned = await service.withHistoryRollback(async () => {
      const removed = service.pruneAssets(unusedAssets.map((item) => item.id));
      if (removed.length !== unusedAssets.length) throw cleanupChanged();
      if (removed.length || this.deps.session.dirty()) await this.deps.session.save();
      return removed;
    });
    if (pruned.length) this.deps.session.clearMediaCache();
    let removedFiles = 0;
    let freedBytes = 0;
    for (const target of targetPaths) {
      try {
        if ((await diskFile(target.actual)).stamp !== target.stamp) throw cleanupChanged();
        await unlink(target.actual);
        removedFiles += 1;
        freedBytes += target.size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return { removedAssets: pruned.length, removedFiles, freedBytes };
  }
}
