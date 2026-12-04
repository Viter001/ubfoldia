import { assetUsageInPages, type AssetUsage } from './assets-cleanup';
import {
  MAX_ASSET_BINS,
  MAX_BIN_DEPTH,
  uid,
  type Asset,
  type AssetBin,
  type Project,
} from './project';

export type { AssetUsage };

/**
 * Zero-DOM helpers for the assets panel: reference counts, bin tree maths,
 * filtering/sorting and the folder-import bin plan. Nothing here writes to the
 * project; the UI keeps every browse-only state outside the undo stack.
 */

export type AssetKindFilter = 'all' | 'image' | 'audio' | 'unused' | 'missing';
export type AssetSortBy = 'name' | 'kind' | 'metric' | 'order';
export type AssetSortDir = 'asc' | 'desc';

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

/** Every page and global audio card that cites the asset. */
export function buildAssetUsageMap(project: Project): Map<string, AssetUsage> {
  return assetUsageInPages(project.pages, project.audioCues, project.dialogueStyles);
}

/**
 * Breadcrumb path of a bin, ordered from the root bin to `binId`. A null or
 * unknown id yields an empty path; a broken cycle stops at its first repeat.
 */
export function binAncestors(bins: readonly AssetBin[], binId: string | null): AssetBin[] {
  if (!binId) return [];
  const byId = new Map(bins.map((bin) => [bin.id, bin]));
  const path: AssetBin[] = [];
  const seen = new Set<string>();
  let current = byId.get(binId);
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/** Depth of a bin, counting a root-level bin as 1 (null id = the root: 0). */
export function binDepth(bins: readonly AssetBin[], binId: string | null): number {
  return binAncestors(bins, binId).length;
}

/** Direct children of a bin, keeping the authored order. */
export function childBins(bins: readonly AssetBin[], parentId: string | null): AssetBin[] {
  return bins.filter((bin) => (bin.parentId ?? null) === (parentId ?? null));
}

function binSubtreeIds(bins: readonly AssetBin[], binId: string): Set<string> {
  const ids = new Set<string>([binId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const bin of bins) {
      if (bin.parentId && ids.has(bin.parentId) && !ids.has(bin.id)) {
        ids.add(bin.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** Deepest level inside a bin's subtree (1 for a leaf). Cycles cannot loop forever. */
function binSubtreeHeight(bins: readonly AssetBin[], binId: string): number {
  const visited = new Set<string>();
  let height = 0;
  let frontier = [binId];
  while (frontier.length) {
    height += 1;
    const next: string[] = [];
    for (const parent of frontier) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      for (const bin of bins)
        if (bin.parentId === parent && !visited.has(bin.id)) next.push(bin.id);
    }
    frontier = next;
  }
  return height;
}

/**
 * Whether a bin may be reparented: never into itself or a descendant, never
 * under a missing parent, and the moved subtree must still fit MAX_BIN_DEPTH.
 */
export function canMoveBin(
  bins: readonly AssetBin[],
  binId: string,
  targetParentId: string | null,
): boolean {
  if (binId === targetParentId) return false;
  if (!bins.some((bin) => bin.id === binId)) return false;
  if (targetParentId !== null && !bins.some((bin) => bin.id === targetParentId)) return false;
  if (targetParentId !== null && binSubtreeIds(bins, binId).has(targetParentId)) return false;
  return binDepth(bins, targetParentId) + binSubtreeHeight(bins, binId) <= MAX_BIN_DEPTH;
}

/**
 * Total assets inside a bin and all of its descendants. A null id counts the
 * whole library (the root "all assets" view).
 */
export function countBinItems(
  bins: readonly AssetBin[],
  assets: readonly Asset[],
  binId: string | null,
): number {
  if (binId === null) return assets.length;
  const ids = binSubtreeIds(bins, binId);
  return assets.filter((asset) => !!asset.binId && ids.has(asset.binId)).length;
}

/** Direct assets of one bin; null is the project root. */
export function binAssets(assets: readonly Asset[], binId: string | null): Asset[] {
  return assets.filter((asset) => (asset.binId ?? null) === (binId ?? null));
}

export type AssetBrowseOptions = {
  bins?: readonly AssetBin[];
  assets: readonly Asset[];
  usage?: ReadonlyMap<string, AssetUsage> | null;
  missing?: ReadonlySet<string> | readonly string[] | null;
  activeBinId?: string | null;
  search?: string;
  kindFilter?: AssetKindFilter;
  sortBy?: AssetSortBy;
  sortDir?: AssetSortDir;
};

export type AssetBrowseResult = {
  /** Direct child bins in bin scope; the deduplicated bin list in global scope. */
  bins: AssetBin[];
  assets: Asset[];
  /** True when search or the unused/missing filters widened the scope to the library. */
  globalScope: boolean;
};

function missingSet(missing: AssetBrowseOptions['missing']): ReadonlySet<string> {
  if (!missing) return new Set<string>();
  return missing instanceof Set ? missing : new Set(missing);
}

export function assetMatchesSearch(asset: Asset, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return (
    asset.name.toLowerCase().includes(needle) ||
    (asset.relativePath ?? '').toLowerCase().includes(needle)
  );
}

/** Search and the unused/missing filters intentionally look past the active bin. */
export function isGlobalAssetScope(kindFilter: AssetKindFilter, search: string): boolean {
  return search.trim() !== '' || kindFilter === 'unused' || kindFilter === 'missing';
}

function scopeAssets(options: AssetBrowseOptions): Asset[] {
  const { assets, activeBinId = null, search = '', kindFilter = 'all' } = options;
  return isGlobalAssetScope(kindFilter, search) ? [...assets] : binAssets(assets, activeBinId);
}

/** Filtering only: scope, keyword, kind and unused/missing state. */
export function filterAssets(options: AssetBrowseOptions): Asset[] {
  const { usage, kindFilter = 'all', search = '' } = options;
  const missing = missingSet(options.missing);
  return scopeAssets(options).filter((asset) => {
    if (kindFilter === 'image' && asset.kind !== 'image') return false;
    if (kindFilter === 'audio' && asset.kind !== 'audio') return false;
    if (kindFilter === 'unused' && (usage?.get(asset.id)?.totalRefs ?? 0) > 0) return false;
    if (kindFilter === 'missing' && !missing.has(asset.id)) return false;
    return assetMatchesSearch(asset, search);
  });
}

/** Pixel area for images, duration in seconds for audio. */
function assetMetric(asset: Asset): number {
  return asset.kind === 'image' ? (asset.width ?? 0) * (asset.height ?? 0) : (asset.duration ?? 0);
}

/**
 * Sorting only. Metric sort keeps images before audio (their units are not
 * comparable) and orders each group by area/duration; ties fall back to name
 * and original order so the result is stable across platforms.
 */
export function sortAssets(
  assets: readonly Asset[],
  options: Pick<AssetBrowseOptions, 'usage' | 'sortBy' | 'sortDir'> = {},
): Asset[] {
  const { sortBy = 'name', sortDir = 'asc' } = options;
  const direction = sortDir === 'desc' ? -1 : 1;
  const sortable = assets.map((asset, index) => ({ asset, index }));
  sortable.sort((left, right) => {
    const a = left.asset;
    const b = right.asset;
    let value: number;
    if (sortBy === 'order') value = left.index - right.index;
    else if (sortBy === 'kind') value = a.kind === b.kind ? 0 : a.kind === 'image' ? -1 : 1;
    else if (sortBy === 'metric')
      value = a.kind === b.kind ? assetMetric(a) - assetMetric(b) : a.kind === 'image' ? -1 : 1;
    else value = collator.compare(a.name, b.name);
    if (value === 0) value = collator.compare(a.name, b.name);
    if (value === 0) value = left.index - right.index;
    return value * direction;
  });
  return sortable.map((entry) => entry.asset);
}

/** Filter + sort a plain asset list, without bin scoping (menu "move to" lists). */
export function filterSortAssets(
  assets: readonly Asset[],
  options: Omit<AssetBrowseOptions, 'assets' | 'bins'> = {},
): Asset[] {
  return sortAssets(filterAssets({ ...options, assets }), options);
}

/** One call for the panel: scoped bins + filtered/sorted assets + scope flag. */
export function browseAssets(options: AssetBrowseOptions): AssetBrowseResult {
  const bins = options.bins ?? [];
  const globalScope = isGlobalAssetScope(options.kindFilter ?? 'all', options.search ?? '');
  const visibleBins = globalScope
    ? [...bins].sort(
        (left, right) =>
          collator.compare(
            binAncestors(bins, left.id)
              .map((bin) => bin.name)
              .join('/'),
            binAncestors(bins, right.id)
              .map((bin) => bin.name)
              .join('/'),
          ) || collator.compare(left.name, right.name),
      )
    : childBins(bins, options.activeBinId ?? null);
  return {
    bins: visibleBins,
    assets: sortAssets(filterAssets(options), {
      usage: options.usage,
      sortBy: options.sortBy,
      sortDir: options.sortDir,
    }),
    globalScope,
  };
}

export type FolderBinPlan = {
  /** Bins that still have to be created before the import can run. */
  newBins: AssetBin[];
  /** POSIX relative directory ('', 'a', 'a/b') -> bin id that should own the file. */
  pathToBinId: Map<string, string>;
  /** True when MAX_ASSET_BINS or MAX_BIN_DEPTH forced a folder onto an ancestor bin. */
  overflow: boolean;
};

/** Relative directory of a folder-import path, using the same POSIX form as the scan. */
export function binPathKey(relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

function planName(name: string): string {
  return name.trim().slice(0, 120);
}

/**
 * Plans the nested bins a folder import needs. Existing bins under the same
 * parent with the same name are reused; deeper-than-allowed paths and bins
 * beyond `maxBins` fold into the closest creatable ancestor so an import never
 * fails because of the bin limits.
 */
export function planFolderBins(
  existingBins: readonly AssetBin[],
  targetBinId: string | null,
  rootName: string,
  relativePaths: readonly string[],
  options: { maxBins?: number; idFactory?: () => string } = {},
): FolderBinPlan {
  const bins: AssetBin[] = [...existingBins];
  const newBins: AssetBin[] = [];
  const pathToBinId = new Map<string, string>();
  const maxBins = options.maxBins ?? MAX_ASSET_BINS;
  const idFactory = options.idFactory ?? uid;
  let overflow = false;

  const findOrCreate = (parentId: string | null, name: string, depth: number): string | null => {
    const label = planName(name);
    if (!label) return parentId;
    const existing = bins.find((bin) => (bin.parentId ?? null) === parentId && bin.name === label);
    if (existing) return existing.id;
    if (depth > MAX_BIN_DEPTH || bins.length >= maxBins) {
      overflow = true;
      return parentId;
    }
    const bin: AssetBin = { id: idFactory(), name: label, parentId };
    bins.push(bin);
    newBins.push(bin);
    return bin.id;
  };

  const rootDepth = binDepth(bins, targetBinId) + 1;
  const rootBinId = findOrCreate(targetBinId, rootName || '素材', rootDepth);
  if (!rootBinId) {
    overflow = true;
    return { newBins, pathToBinId, overflow };
  }
  pathToBinId.set('', rootBinId);

  for (const relativePath of relativePaths) {
    const segments = relativePath.split('/').filter(Boolean);
    segments.pop();
    let parentId = rootBinId;
    let depth = rootDepth;
    const walked: string[] = [];
    for (const segment of segments) {
      walked.push(segment);
      depth += 1;
      const childId = findOrCreate(parentId, segment, depth);
      const binId = childId ?? parentId;
      pathToBinId.set(walked.join('/'), binId);
      parentId = binId;
    }
  }

  return { newBins, pathToBinId, overflow };
}
