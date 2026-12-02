import type { Command, Page, Project } from '../core/project';
import { AssetImportProgress, type ImportProgressProps } from './AssetImportProgress';
import { imageMissing } from './media';
export function LayersPanel({
  project,
  page,
  selectedLayerId,
  missing,
  onSelectLayer,
  onCommand,
  ...progress
}: ImportProgressProps & {
  project: Project;
  page: Page;
  selectedLayerId: string;
  missing: string[];
  onSelectLayer: (id: string) => void;
  onCommand: (command: Command) => void;
}) {
  return (
    <aside className="library">
      <AssetImportProgress {...progress} />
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
    </aside>
  );
}
