import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { uid, type Asset } from '../core/project';
import { parseStudioDocument, type StudioDocument } from '../core/studio-model';
import type { State, StudioDraft, StudioPublishMode, StudioPublishResult } from '../shared/studio';
import type { ProjectSession } from './session';
import {
  saveStudioDraft,
  pngSizeFromDataUrl,
  versionedAssetPath,
  writePublishedPng,
} from './studio-storage';

/**
 * 「素材处理」成品发布（docs/design/asset-studio.md §5.5）。
 *
 * 三种模式共用一个入口：
 * - new：写 `assets/<assetId>.png` → 主工程 `asset.add`（附 sourceDocId）；
 *   若处理稿尚未绑定成品，则默认绑定这张新素材；
 * - update：为已链接成品生成新的不可变版本化路径并 `asset.patch`，
 *   Asset.id 保持不变，旧路径文件保留，撤销/重做都能恢复像素；
 * - part：写新素材并加进素材库，但不改 linkedAssetId。
 *
 * new / part 先写唯一 PNG，等 `asset.add` 成功后才一次性保存完整草稿
 * （doc.json + 蒙版/补色，含最终 linkedAssetId）；linkedAssetId 写盘失败时
 * 回滚命令并删除本次 PNG，旧处理稿在磁盘上原样保留。update 仍先保存草稿，
 * 再版本化写盘。发布成功后清媒体缓存并广播一次完整 State，使素材库、页面
 * 画布与阅读预览都按新 contentVersion 刷新。
 */
export type StudioPublishSession = Pick<
  ProjectSession,
  'active' | 'projectRoot' | 'clearMediaCache'
>;

export type StudioPublishDeps = {
  session: StudioPublishSession;
  /** 仅测试注入：替代“需要绑定新素材”时的完整草稿保存。 */
  saveLink?: typeof saveStudioDraft;
  publish: (options?: { broadcast?: boolean; refreshMedia?: boolean }) => Promise<State>;
  /** 成品路径切换后，旧路径的外部监听必须释放。 */
  externalWatch?: { stop(assetId: string): void };
};

const MODES = new Set<StudioPublishMode>(['new', 'update', 'part']);

function requireObject(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(code);
  return value as Record<string, unknown>;
}

function readPayload(input: unknown): {
  draft: StudioDraft;
  png: string;
  name: string;
  binId: string | null;
  mode: StudioPublishMode;
} {
  const value = requireObject(input, 'INVALID_STUDIO_PUBLISH');
  const draft = value.draft as StudioDraft;
  if (!draft || typeof draft !== 'object' || !draft.doc || typeof draft.pixels !== 'object')
    throw Error('INVALID_STUDIO_DRAFT');
  parseStudioDocument(draft.doc);
  if (typeof value.png !== 'string' || !value.png) throw Error('INVALID_STUDIO_PNG');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 300)
    throw Error('INVALID_ASSET_NAME');
  if (value.binId !== null && (typeof value.binId !== 'string' || !value.binId))
    throw Error('INVALID_BIN');
  if (typeof value.mode !== 'string' || !MODES.has(value.mode as StudioPublishMode))
    throw Error('INVALID_STUDIO_PUBLISH');
  return {
    draft,
    png: value.png,
    name: value.name.trim(),
    binId: (value.binId as string | null) ?? null,
    mode: value.mode as StudioPublishMode,
  };
}

export class StudioPublishService {
  constructor(private readonly deps: StudioPublishDeps) {}

  async publish(input: unknown): Promise<StudioPublishResult> {
    const inputData = readPayload(input);
    const { png, name, mode } = inputData;
    let { draft, binId } = inputData;
    const session = this.deps.session;
    const service = session.active();
    const root = session.projectRoot;
    const project = service.version;
    const previous = draft.doc.defaultTargetBinId;
    if (previous !== null && !project.assetBins.some((bin) => bin.id === previous)) {
      // The draft can outlive its destination. Do not accept unrelated invalid ids.
      if (binId === previous) binId = null;
      draft = { ...draft, doc: { ...draft.doc, defaultTargetBinId: null } };
    }
    if (binId !== null && !project.assetBins.some((bin) => bin.id === binId))
      throw Error('INVALID_BIN');
    const linked =
      mode === 'update' && draft.doc.linkedAssetId
        ? project.assets.find((asset) => asset.id === draft.doc.linkedAssetId)
        : null;
    if (mode === 'update' && (!linked || linked.kind !== 'image')) throw Error('STUDIO_NOT_LINKED');
    // 成品发布只写 PNG；链接到 JPG/WebP 的素材不能把 PNG 字节写进原扩展名。
    if (
      linked &&
      (linked.mime !== 'image/png' || !/^assets\/[a-zA-Z0-9_-]+\.png$/.test(linked.path))
    )
      throw Error('INVALID_ASSET_PATH');

    if (mode === 'update' && linked) {
      // 更新成品：仍先落盘完整草稿，避免发布成功但蒙版/补字仍留在内存里。
      const saved = await saveStudioDraft(root, draft);
      const size = pngSizeFromDataUrl(png);
      // 先停外部监听：版本化写入不应被自己的目录事件当成外部热刷新。
      this.deps.externalWatch?.stop(linked.id);
      const path = versionedAssetPath(linked);
      await writePublishedPng(root, path, png);
      try {
        service.execute({
          type: 'asset.patch',
          assetId: linked.id,
          patch: {
            path,
            width: size.width,
            height: size.height,
            contentVersion: (linked.contentVersion ?? 0) + 1,
            sourceDocId: saved.id,
          },
        });
      } catch (error) {
        await removeQuietly(join(root, path));
        throw error;
      }
      session.clearMediaCache();
      await this.deps.publish({ broadcast: true, refreshMedia: true });
      return { assetId: linked.id, draft: { doc: saved, pixels: draft.pixels } };
    }

    const assetId = uid();
    const path = 'assets/' + assetId + '.png';
    const bind =
      mode === 'new' && !project.assets.some((item) => item.id === draft.doc.linkedAssetId);
    const size = await writePublishedPng(root, path, png);
    const asset: Asset = {
      id: assetId,
      name,
      kind: 'image',
      path,
      mime: 'image/png',
      width: size.width,
      height: size.height,
      contentVersion: 0,
      sourceDocId: draft.doc.id,
      ...(binId === null ? {} : { binId }),
    };
    let saved: StudioDocument;
    try {
      saved = await service.withHistoryRollback(async () => {
        service.execute({ type: 'asset.add', asset });
        if (!bind) return saveStudioDraft(root, draft);
        const saveLink = this.deps.saveLink ?? saveStudioDraft;
        return saveLink(root, {
          doc: { ...draft.doc, linkedAssetId: assetId },
          pixels: draft.pixels,
        });
      });
    } catch (error) {
      await removeQuietly(join(root, path));
      throw error;
    }
    session.clearMediaCache();
    await this.deps.publish({ broadcast: true, refreshMedia: true });
    return { assetId, draft: { doc: saved, pixels: draft.pixels } };
  }
}

async function removeQuietly(path: string): Promise<void> {
  await unlink(path).catch(() => {});
}
