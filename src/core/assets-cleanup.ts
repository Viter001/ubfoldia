import type { Asset, AudioCue, GlobalAudioChannel, Page, Project } from './project';

/** One global audio card that cites an asset, shown by the assets panel. */
export type AssetCueUsage = {
  cueId: string;
  cueName: string;
  channel: GlobalAudioChannel;
};

export function referencedAssetIdsInPages(
  pages: readonly Page[],
  audioCues: readonly AudioCue[] = [],
): Set<string> {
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
  // Global audio cards keep their BGM/ambience file alive even when no page clip
  // cites it; stop cards carry no asset.
  for (const cue of audioCues) if (cue.assetId) ids.add(cue.assetId);
  return ids;
}

/** Per-page and per-card citations of one asset, used by the assets panel. */
export type AssetUsage = {
  totalRefs: number;
  pages: Array<{ pageId: string; pageName: string; count: number }>;
  /** Global audio cards citing the asset; optional so older callers still typecheck. */
  cues?: AssetCueUsage[];
};

/**
 * Counts every reference to an asset across all pages (image layers, legacy
 * music/voice cues and timeline audio clips) plus global audio cards, keeping
 * the pages and cards that cite it.
 */
export function assetUsageInPages(
  pages: readonly Page[],
  audioCues: readonly AudioCue[] = [],
): Map<string, AssetUsage> {
  const usage = new Map<string, AssetUsage>();
  const entryFor = (assetId: string): AssetUsage => {
    let entry = usage.get(assetId);
    if (!entry) {
      entry = { totalRefs: 0, pages: [], cues: [] };
      usage.set(assetId, entry);
    }
    return entry;
  };
  const cite = (assetId: string | undefined, page: Page) => {
    if (!assetId) return;
    const entry = entryFor(assetId);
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
  for (const cue of audioCues) {
    if (!cue.assetId) continue;
    const entry = entryFor(cue.assetId);
    entry.totalRefs += 1;
    const cues = (entry.cues ??= []);
    cues.push({ cueId: cue.id, cueName: cue.name, channel: cue.channel });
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
 * stay untouched. Global audio cards count as live references in both the
 * current project and every undo/redo version.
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
  const usedInCurrent = referencedAssetIdsInPages(current.pages, current.audioCues);
  const usedInHistory = new Set<string>();
  for (const version of history) {
    for (const id of referencedAssetIdsInPages(version.pages, version.audioCues))
      usedInHistory.add(id);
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
