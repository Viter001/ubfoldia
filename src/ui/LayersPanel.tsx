import type { Command, Layer, Page, Project } from '../core/project';
import { AssetImportProgress, type ImportProgressProps } from './AssetImportProgress';
import { imageMissing } from './media';
import { Field } from './RibbonControls';

/**
 * Basic layer properties rendered inside the same 「图层」 tab as the list, so the retired
 * right-side 「图层属性」 tab never duplicates the same widgets. Every operation is the same
 * `layer.patch` / `layer.move` / `layer.delete` command the old inspector issued.
 */
function LayerProperties({
  project,
  page,
  layer,
  missing,
  onCommand,
}: {
  project: Project;
  page: Page;
  layer: Layer;
  missing: string[];
  onCommand: (command: Command) => void;
}) {
  return (
    <div className="layer-properties" data-testid="layer-properties">
      <div className="panel-title">图层属性 · {layer.name}</div>
      <Field
        label="图层名称"
        value={layer.name}
        onChange={(name) =>
          onCommand({
            type: 'layer.patch',
            pageId: page.id,
            layerId: layer.id,
            patch: { name },
          })
        }
      />
      <div className="field-grid">
        {(['x', 'y', 'width', 'height'] as const).map((key, index) => (
          <Field
            key={key}
            label={['X', 'Y', '宽度', '高度'][index]}
            type="number"
            value={Math.round(layer[key])}
            onChange={(value) =>
              onCommand({
                type: 'layer.patch',
                pageId: page.id,
                layerId: layer.id,
                patch: { [key]: value },
              })
            }
          />
        ))}
      </div>
      {layer.type === 'text' ? (
        <>
          <label className="field">
            <span>文字内容</span>
            <textarea
              key={layer.text}
              defaultValue={layer.text}
              onBlur={(event) => {
                if (event.currentTarget.value === (layer.text ?? '')) return;
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: layer.id,
                  patch: { text: event.currentTarget.value },
                });
              }}
            />
          </label>
          <Field
            label="字号"
            type="number"
            min={1}
            max={500}
            value={layer.fontSize}
            onChange={(fontSize) =>
              onCommand({
                type: 'layer.patch',
                pageId: page.id,
                layerId: layer.id,
                patch: { fontSize },
              })
            }
          />
          <Field
            label="文字颜色"
            type="color"
            value={layer.color}
            onChange={(color) =>
              onCommand({
                type: 'layer.patch',
                pageId: page.id,
                layerId: layer.id,
                patch: { color },
              })
            }
          />
          <label className="field">
            <span>对齐</span>
            <select
              value={layer.align}
              onChange={(event) =>
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: layer.id,
                  patch: { align: event.target.value as Layer['align'] },
                })
              }
            >
              <option value="left">左对齐</option>
              <option value="center">居中</option>
              <option value="right">右对齐</option>
            </select>
          </label>
        </>
      ) : (
        <label className="field">
          <span>替换图片</span>
          <select
            value={layer.assetId ?? ''}
            onChange={(event) =>
              onCommand({
                type: 'layer.patch',
                pageId: page.id,
                layerId: layer.id,
                patch: { assetId: event.target.value },
              })
            }
          >
            {(!layer.assetId || !project.assets.some((asset) => asset.id === layer.assetId)) && (
              <option value={layer.assetId ?? ''}>⚠ 当前图片缺失</option>
            )}
            {project.assets
              .filter((asset) => asset.kind === 'image')
              .map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {layer.type === 'image' && imageMissing(project, layer, missing) && (
        <p className="help">图片文件缺失或引用失效：从上方图片列表选择其他素材即可替换。</p>
      )}
      <label className="checkbox">
        <input
          type="checkbox"
          checked={layer.visible}
          onChange={(event) =>
            onCommand({
              type: 'layer.patch',
              pageId: page.id,
              layerId: layer.id,
              patch: { visible: event.target.checked },
            })
          }
        />
        显示图层
      </label>
      <div className="row">
        <button
          onClick={() =>
            onCommand({
              type: 'layer.move',
              pageId: page.id,
              layerId: layer.id,
              delta: 1,
            })
          }
        >
          上移一层
        </button>
        <button
          onClick={() =>
            onCommand({
              type: 'layer.move',
              pageId: page.id,
              layerId: layer.id,
              delta: -1,
            })
          }
        >
          下移一层
        </button>
      </div>
      <button
        className="danger full"
        onClick={() => onCommand({ type: 'layer.delete', pageId: page.id, layerId: layer.id })}
      >
        删除图层
      </button>
    </div>
  );
}

export function LayersPanel({
  project,
  page,
  layer,
  selectedLayerId,
  missing,
  onSelectLayer,
  onCommand,
  ...progress
}: ImportProgressProps & {
  project: Project;
  page: Page;
  /** Selected layer, when one is selected; its basic properties render in this same tab. */
  layer?: Layer;
  selectedLayerId: string;
  missing: string[];
  onSelectLayer: (id: string) => void;
  onCommand: (command: Command) => void;
}) {
  return (
    <aside className="library">
      <AssetImportProgress {...progress} />
      <p className="help padded">上方图层显示在前。隐藏后仍可从列表恢复。</p>
      {[...page.layers].reverse().map((item) => {
        const trackIndex = page.objectTracks.findIndex((track) => track.id === item.trackId);
        const track = trackIndex >= 0 ? page.objectTracks[trackIndex] : undefined;
        return (
          <div
            className={
              'layer-row' +
              (item.id === selectedLayerId ? ' active' : '') +
              (track && !track.visible ? ' muted' : '') +
              (track?.locked ? ' locked' : '')
            }
            key={item.id}
          >
            <button className="layer-name" onClick={() => onSelectLayer(item.id)}>
              <span>{item.type === 'image' ? '▧' : 'T'}</span>
              {item.name}
              {imageMissing(project, item, missing) && (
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
            {imageMissing(project, item, missing) && (
              <button
                className="layer-replace"
                title="在下方替换这张图片"
                onClick={() => onSelectLayer(item.id)}
              >
                替换
              </button>
            )}
            <button
              aria-label={`${item.visible ? '隐藏' : '显示'} ${item.name}`}
              title={item.visible ? '隐藏图层' : '显示图层'}
              onClick={() =>
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: item.id,
                  patch: { visible: !item.visible },
                })
              }
            >
              {item.visible ? '◉' : '○'}
            </button>
          </div>
        );
      })}
      {!page.layers.length && (
        <p className="empty-note">添加文字或从素材库选择图片，开始制作这一页。</p>
      )}
      {layer && (
        <LayerProperties
          project={project}
          page={page}
          layer={layer}
          missing={missing}
          onCommand={onCommand}
        />
      )}
      <button className="full padded" onClick={() => onSelectLayer('')}>
        页面属性
      </button>
    </aside>
  );
}
