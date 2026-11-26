import type { Command, Page, Project } from '../core/project';
import { assetURL } from './api';
import { imageMissing } from './media';
import type { LibraryTab } from './interaction';

/** Left library: layers and imported assets for the current page. */
export function AssetLibrary({
  showTabs = true,
  project,
  page,
  selectedLayerId,
  tab,
  missing,
  onTab,
  onSelectLayer,
  onAddLayer,
  onImport,
  onImportFolder,
  onCleanupAssets,
  onPlay,
  onStop,
  onCommand,
  importBusy = false,
  importHint,
  importPercent,
}: {
  showTabs?: boolean;
  project: Project;
  page: Page;
  selectedLayerId: string;
  tab: LibraryTab;
  missing: string[];
  onTab: (tab: LibraryTab) => void;
  onSelectLayer: (layerId: string) => void;
  onAddLayer: (kind: 'text' | 'image', assetId?: string) => void;
  onImport: () => void;
  onImportFolder: () => void;
  onCleanupAssets?: () => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onCommand: (command: Command) => void;
  /** Shared import lock, wired from the page workspace when the host provides it. */
  importBusy?: boolean;
  /** Progress label supplied by the shared import controller. */
  importHint?: string;
  /** 0..100 while importing, null/undefined while picking or scanning. */
  importPercent?: number | null;
}) {
  const statusPercent =
    typeof importPercent === 'number' && Number.isFinite(importPercent)
      ? Math.max(0, Math.min(100, importPercent))
      : null;
  const importTitle = importBusy ? '导入进行中，请等待本次导入完成' : undefined;
  return (
    <aside className="library">
      {showTabs && (
        <div className="tabs">
          <button className={tab === 'layers' ? 'active' : ''} onClick={() => onTab('layers')}>
            图层
          </button>
          <button className={tab === 'assets' ? 'active' : ''} onClick={() => onTab('assets')}>
            素材
          </button>
        </div>
      )}
      {importBusy && (importHint || importPercent !== undefined) && (
        <div
          className="asset-import-status"
          role="status"
          aria-live="polite"
          aria-label="素材导入进度"
          data-testid="asset-import-status"
        >
          <span>{importHint || '正在导入素材，请稍候…'}</span>
          <div
            className={'asset-import-track' + (statusPercent === null ? ' indeterminate' : '')}
            role="progressbar"
            aria-label="素材导入进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={statusPercent ?? undefined}
            aria-valuetext={importHint || '正在导入素材'}
          >
            <i
              className="asset-import-fill"
              style={statusPercent === null ? undefined : { width: statusPercent + '%' }}
            />
          </div>
        </div>
      )}
      {tab === 'layers' ? (
        <>
          <p className="help padded">上方图层显示在前。隐藏后仍可从列表恢复。</p>
          {[...page.layers].reverse().map((layer) => {
            const trackIndex = page.objectTracks.findIndex((track) => track.id === layer.trackId);
            const track = trackIndex >= 0 ? page.objectTracks[trackIndex] : undefined;
            return (
              <div
                className={
                  'layer-row' +
                  (layer.id === selectedLayerId ? ' active' : '') +
                  (track && !track.visible ? ' muted' : '') +
                  (track?.locked ? ' locked' : '')
                }
                key={layer.id}
              >
                <button className="layer-name" onClick={() => onSelectLayer(layer.id)}>
                  <span>{layer.type === 'image' ? '▧' : 'T'}</span>
                  {layer.name}
                  {imageMissing(project, layer, missing) && (
                    <span className="layer-warn" title="图片文件缺失，需要替换">
                      ⚠
                    </span>
                  )}
                  {track && (
                    <span
                      className="layer-track"
                      title={track.visible ? '所在对象轨' : '所在对象轨已隐藏'}
                    >
                      对象 {page.objectTracks.length - trackIndex}
                      {track.locked ? ' · 锁' : ''}
                    </span>
                  )}
                </button>
                {imageMissing(project, layer, missing) && (
                  <button
                    className="layer-replace"
                    title="在右侧替换这张图片"
                    onClick={() => onSelectLayer(layer.id)}
                  >
                    替换
                  </button>
                )}
                <button
                  aria-label={`${layer.visible ? '隐藏' : '显示'} ${layer.name}`}
                  title={layer.visible ? '隐藏图层' : '显示图层'}
                  onClick={() =>
                    onCommand({
                      type: 'layer.patch',
                      pageId: page.id,
                      layerId: layer.id,
                      patch: { visible: !layer.visible },
                    })
                  }
                >
                  {layer.visible ? '◉' : '○'}
                </button>
              </div>
            );
          })}
          {!page.layers.length && (
            <p className="empty-note">添加文字或从素材库选择图片，开始制作这一页。</p>
          )}
          <button className="full padded" onClick={() => onSelectLayer('')}>
            页面属性
          </button>
        </>
      ) : (
        <>
          <button
            className="full"
            onClick={onImport}
            disabled={importBusy}
            title={importTitle}
            data-testid="asset-import"
          >
            ＋ 导入图片与音频
          </button>
          <button
            className="full"
            onClick={onImportFolder}
            disabled={importBusy}
            title={importTitle}
            data-testid="asset-import-folder"
          >
            ＋ 导入素材文件夹
          </button>
          {onCleanupAssets && (
            <button
              className="full"
              onClick={onCleanupAssets}
              disabled={importBusy}
              title={importTitle}
              data-testid="asset-cleanup"
            >
              清理未引用素材
            </button>
          )}
          <div className="asset-list">
            {project.assets.map((asset) => (
              <div
                className="asset-item"
                key={asset.id}
                draggable={asset.kind === 'audio'}
                onDragStart={(event) => {
                  if (asset.kind !== 'audio') return;
                  event.dataTransfer.setData('application/x-ubfoldia-asset', asset.id);
                  event.dataTransfer.setData('text/plain', asset.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                title={asset.kind === 'audio' ? '可拖到下方时间线的音轨' : undefined}
              >
                {asset.kind === 'image' ? (
                  <img src={assetURL(project, asset.id)} alt={asset.name} />
                ) : (
                  <div className="audio-icon">♫</div>
                )}
                <strong title={asset.relativePath || asset.name}>{asset.name}</strong>
                {asset.relativePath && <small className="asset-path">{asset.relativePath}</small>}
                <small>
                  {missing.includes(asset.id)
                    ? '⚠ 素材缺失'
                    : asset.kind === 'image'
                      ? `${asset.width} × ${asset.height}`
                      : `音频 · ${asset.duration?.toFixed(1)} 秒`}
                </small>
                {asset.kind === 'audio' && <small className="asset-drag-hint">拖到下方音轨</small>}
                {asset.kind === 'image' ? (
                  <button onClick={() => onAddLayer('image', asset.id)}>添加到页面</button>
                ) : (
                  <button onClick={() => onPlay(asset.id)}>试听</button>
                )}
              </div>
            ))}
          </div>
          <button onClick={onStop}>停止试听</button>
        </>
      )}
    </aside>
  );
}
