import type { Asset, Page, Project } from './project';

export function referencedAssetIdsInPages(pages: readonly Page[]): Set<string> {
  const ids = new Set<string>();
  for (const page of pages) {
    for (const layer of page.layers) {
      if (layer.assetId) ids.add(layer.assetId);
    }
    if (page.music?.assetId) ids.add(page.music.assetId);
    if (page.voice?.assetId) ids.add(page.voice.assetId);
    for (const clip of page.audioClips) {
      ids.add(clip.assetId);
    }
  }
  return ids;
}

/** Per-page citations of one asset, used by the assets panel and safe delete. */
export type AssetUsage = {
  totalRefs: number;
  pages: Array<{ pageId: string; pageName: string; count: number }>;
};

/**
 * Counts every reference to an asset across all pages (image layers, legacy
 * music/voice cues and timeline audio clips), keeping the pages that cite it.
 */
export function assetUsageInPages(pages: readonly Page[]): Map<string, AssetUsage> {
  const usage = new Map<string, AssetUsage>();
  const cite = (assetId: string | undefined, page: Page) => {
    if (!assetId) return;
    let entry = usage.get(assetId);
    if (!entry) {
      entry = { totalRefs: 0, pages: [] };
      usage.set(assetId, entry);
    }
    entry.totalRefs += 1;
    const cited = entry.pages.find((item) => item.pageId === page.id);
    if (cited) cited.count += 1;
    else entry.pages.push({ pageId: page.id, pageName: page.name, count: 1 });
  };
  for (const page of pages) {
    for (const layer of page.layers) cite(layer.assetId, page);
    cite(page.music?.assetId, page);
    cite(page.voice?.assetId, page);
    for (const clip of page.audioClips) cite(clip.assetId, page);
  }
  return usage;
}

export type UnusedAssetScan = {
  unused: Asset[];
  protectedByHistory: Asset[];
  /** 被「素材处理」草稿图片层引用的原图素材（即使未上页面也保留）。 */
  protectedByStudio: Asset[];
  protectedAssetPaths: Set<string>;
};

/**
 * Classifies project assets into safe-to-prune entries vs entries still needed
 * by studio drafts or undo/redo history, and collects every disk path that must
 * stay untouched.
 *
 * `studioAssetIds` 是主进程从 `studio/<docId>/doc.json` 汇总出的引用集合；它必须
 * 先于撤销历史判断，避免同一素材被两个保护原因重复计数。
 */
export function scanUnusedAssets({
  current,
  history = [],
  studioAssetIds = new Set<string>(),
}: {
  current: Project;
  history?: readonly Project[];
  studioAssetIds?: ReadonlySet<string>;
}): UnusedAssetScan {
  const usedInCurrent = referencedAssetIdsInPages(current.pages);
  const usedInHistory = new Set<string>();
  for (const version of history) {
    for (const id of referencedAssetIdsInPages(version.pages)) usedInHistory.add(id);
  }

  const unused: Asset[] = [];
  const protectedByHistory: Asset[] = [];
  const protectedByStudio: Asset[] = [];
  const unusedIds = new Set<string>();

  for (const asset of current.assets) {
    if (usedInCurrent.has(asset.id)) continue;
    if (studioAssetIds.has(asset.id)) protectedByStudio.push(asset);
    else if (usedInHistory.has(asset.id)) protectedByHistory.push(asset);
    else {
      unused.push(asset);
      unusedIds.add(asset.id);
    }
  }

  const protectedAssetPaths = new Set<string>();
  for (const asset of current.assets) {
    if (!unusedIds.has(asset.id)) protectedAssetPaths.add(asset.path);
  }
  for (const version of history) {
    // A deleted asset can still be restored by undo/redo. Its file must never
    // be treated as an orphan, or Ctrl+Z would resurrect a missing media path.
    for (const asset of version.assets) {
      if (!unusedIds.has(asset.id)) protectedAssetPaths.add(asset.path);
    }
  }

  return { unused, protectedByHistory, protectedByStudio, protectedAssetPaths };
}
