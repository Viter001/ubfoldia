import { useEffect, useRef } from 'react';
import { PanelTabs } from './WorkspaceFrame';
import type { Command, Layer, Page, Project } from '../core/project';
import { DurationField, LayerEffectSelect, TransitionSelect } from './EffectControls';
import { imageMissing } from './media';
import { Field } from './RibbonControls';

/** Right inspector for the selected layer, or page properties when none is selected. */
export function PageInspector({
  tab,
  onTab,
  project,
  page,
  layer,
  missing,
  onCommand,
  onPlay,
  onStop,
  onSelectLayer,
}: {
  tab?: string;
  onTab?: (tab: string) => void;
  project: Project;
  page: Page;
  layer: Layer | undefined;
  missing: string[];
  onCommand: (command: Command) => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onSelectLayer: (layerId: string) => void;
}) {
  const previousLayer = useRef(layer?.id);
  useEffect(() => {
    if (previousLayer.current !== layer?.id && onTab) onTab(layer ? 'layer' : 'page');
    previousLayer.current = layer?.id;
  }, [layer?.id, onTab]);
  const active = tab ?? (layer ? 'layer' : 'page');
  return (
    <aside className="inspector">
      {onTab && (
        <PanelTabs
          items={[
            ['page', '页面'],
            ['layer', '图层'],
            ['transition', '转场'],
            ['animation', '动画'],
            ['audio', '音频'],
          ]}
          value={active}
          onChange={onTab}
        />
      )}
      {!layer && ['layer', 'animation'].includes(active) && (
        <p className="empty-note">选择一个图层以编辑属性或动画。</p>
      )}
      <div className="panel-title">
        {
          {
            page: '页面属性',
            layer: '图层属性',
            transition: '页面转场',
            animation: '进场动画',
            audio: '页面音频',
          }[active]
        }
        {layer && active === 'layer' && (
          <button
            onClick={() => {
              onSelectLayer('');
              onTab?.('page');
            }}
          >
            页面
          </button>
        )}
      </div>
      {layer && (
        <div hidden={active !== 'layer' && active !== 'animation'}>
          <div hidden={active !== 'layer'}>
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
                    onBlur={(event) =>
                      onCommand({
                        type: 'layer.patch',
                        pageId: page.id,
                        layerId: layer.id,
                        patch: { text: event.target.value },
                      })
                    }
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
                  {(!layer.assetId ||
                    !project.assets.some((asset) => asset.id === layer.assetId)) && (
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
          </div>
          <div hidden={active !== 'animation'}>
            <LayerEffectSelect
              value={layer.effect.type}
              onChange={(type) =>
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: layer.id,
                  patch: { effect: { ...layer.effect, type } },
                })
              }
            />
            {layer.effect.type === 'fade' && (
              <DurationField
                value={layer.effect.duration}
                onChange={(duration) =>
                  onCommand({
                    type: 'layer.patch',
                    pageId: page.id,
                    layerId: layer.id,
                    patch: { effect: { ...layer.effect, duration } },
                  })
                }
              />
            )}
          </div>
          <div hidden={active !== 'layer'}>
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
              onClick={() =>
                onCommand({ type: 'layer.delete', pageId: page.id, layerId: layer.id })
              }
            >
              删除图层
            </button>
          </div>
        </div>
      )}
      <div>
        <div hidden={active !== 'page'}>
          <Field
            label="页面名称"
            value={page.name}
            onChange={(name) => onCommand({ type: 'page.patch', pageId: page.id, patch: { name } })}
          />
          <Field
            label="背景颜色"
            type="color"
            value={page.background}
            onChange={(background) =>
              onCommand({ type: 'page.patch', pageId: page.id, patch: { background } })
            }
          />
        </div>
        <div hidden={active !== 'transition'}>
          <TransitionSelect
            value={page.transition.type}
            onChange={(type) =>
              onCommand({
                type: 'page.patch',
                pageId: page.id,
                patch: { transition: { ...page.transition, type } },
              })
            }
          />
          {page.transition.type === 'fade' && (
            <DurationField
              value={page.transition.duration}
              onChange={(duration) =>
                onCommand({
                  type: 'page.patch',
                  pageId: page.id,
                  patch: { transition: { ...page.transition, duration } },
                })
              }
            />
          )}
        </div>
        <div hidden={active !== 'audio'}>
          {(['music', 'voice'] as const).map((kind) => (
            <div className="audio-track" key={kind}>
              <strong>{kind === 'music' ? '♫ 背景音频' : '♩ 人物配音'}</strong>
              <small>
                {page[kind] ? `从第 ${page[kind]?.startAt ?? 0} 秒开始` : '从时间线指定的位置开始'}{' '}
                · {kind === 'music' ? '循环播放' : '播放一次'}
              </small>
              <select
                aria-label={kind === 'music' ? '背景音频' : '人物配音'}
                value={page[kind]?.assetId ?? ''}
                onChange={(event) =>
                  onCommand({
                    type: 'page.patch',
                    pageId: page.id,
                    patch: {
                      [kind]: event.target.value
                        ? {
                            ...page[kind],
                            assetId: event.target.value,
                            volume: page[kind]?.volume ?? 0.8,
                          }
                        : null,
                    },
                  })
                }
              >
                <option value="">未绑定音频</option>
                {project.assets
                  .filter((asset) => asset.kind === 'audio')
                  .map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.name}
                    </option>
                  ))}
              </select>
              {page[kind] && (
                <>
                  <Field
                    label="音量 0—1"
                    type="number"
                    min={0}
                    max={1}
                    step={0.1}
                    value={page[kind]!.volume}
                    onChange={(volume) =>
                      onCommand({
                        type: 'page.patch',
                        pageId: page.id,
                        patch: { [kind]: { ...page[kind]!, volume } },
                      })
                    }
                  />
                  <div className="row">
                    <button onClick={() => onPlay(page[kind]!.assetId)}>试听</button>
                    <button onClick={onStop}>停止</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
