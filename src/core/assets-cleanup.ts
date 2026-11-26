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

export type UnusedAssetScan = {
  unused: Asset[];
  protectedByHistory: Asset[];
  protectedAssetPaths: Set<string>;
};

/**
 * Classifies project assets into safe-to-prune entries vs entries still needed
 * by undo/redo history, and collects every disk path that must stay untouched.
 */
export function scanUnusedAssets({
  current,
  history = [],
}: {
  current: Project;
  history?: readonly Project[];
}): UnusedAssetScan {
  const usedInCurrent = referencedAssetIdsInPages(current.pages);
  const usedInHistory = new Set<string>();
  for (const version of history) {
    for (const id of referencedAssetIdsInPages(version.pages)) usedInHistory.add(id);
  }

  const unused: Asset[] = [];
  const protectedByHistory: Asset[] = [];
  const unusedIds = new Set<string>();

  for (const asset of current.assets) {
    if (usedInCurrent.has(asset.id)) continue;
    if (usedInHistory.has(asset.id)) protectedByHistory.push(asset);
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
    const versionRefs = referencedAssetIdsInPages(version.pages);
    for (const asset of version.assets) {
      if (versionRefs.has(asset.id)) protectedAssetPaths.add(asset.path);
    }
  }

  return { unused, protectedByHistory, protectedAssetPaths };
}
