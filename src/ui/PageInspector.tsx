import { useEffect, useRef, useState } from 'react';
import { PanelTabs } from './WorkspaceFrame';
import type { Command, Layer, Page, Project } from '../core/project';
import { DurationField, TransitionSelect } from './EffectControls';
import { pageExtent } from '../core/timeline-model';
import { EffectStack, LayerTimelineControls, AudioClipControls } from './TimelineInspectorControls';
import { imageMissing } from './media';
import { Field } from './RibbonControls';

/** Right inspector for the selected layer, or page properties when none is selected. */
export function PageInspector({
  tab,
  onTab,
  project,
  time = 0,
  onTime = () => {},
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
  time?: number;
  onTime?: (value: number) => void;
  page: Page;
  layer: Layer | undefined;
  missing: string[];
  onCommand: (command: Command) => void;
  onPlay: (assetId: string) => void;
  onStop: () => void;
  onSelectLayer: (layerId: string) => void;
}) {
  const [notice, setNotice] = useState('');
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
            ['animation', '效果'],
            ['audio', '音频'],
          ]}
          value={active}
          onChange={onTab}
        />
      )}
      {!layer && ['layer', 'animation'].includes(active) && (
        <p className="empty-note">选择一个图层以编辑属性或效果。</p>
      )}
      <div className="panel-title">
        {
          {
            page: '页面属性',
            layer: '图层属性',
            transition: '页面转场',
            animation: '效果组件',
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
            <EffectStack
              layer={layer}
              onPatch={(patch) =>
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: layer.id,
                  patch,
                })
              }
            />
            {active === 'animation' && (
              <LayerTimelineControls
                layer={layer}
                time={time}
                extent={pageExtent(page, 10)}
                trackName={
                  page.objectTracks.find((track) => track.id === layer.trackId)?.name ?? '对象轨'
                }
                locked={Boolean(
                  page.objectTracks.find((track) => track.id === layer.trackId)?.locked,
                )}
                onPatch={(patch) =>
                  onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch })
                }
                onSeek={onTime}
                onNotice={setNotice}
                onDelete={() =>
                  onCommand({ type: 'layer.delete', pageId: page.id, layerId: layer.id })
                }
              />
            )}
            {notice && <small role="status">{notice}</small>}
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
          {page.audioTracks.map((track, index) => {
            const clips = page.audioClips.filter((clip) => clip.trackId === track.id);
            return (
              <div className="audio-track" key={track.id}>
                <strong>♫ 音频 {index + 1}</strong>
                <small>
                  {track.locked ? '已锁定 · ' : ''}
                  {track.muted ? '已静音' : '可播放'}
                </small>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={track.muted}
                    onChange={(event) =>
                      onCommand({
                        type: 'track.patch',
                        pageId: page.id,
                        group: 'audio',
                        trackId: track.id,
                        patch: { muted: event.target.checked },
                      })
                    }
                  />
                  静音
                </label>
                {clips.length ? (
                  clips.map((clip) => {
                    const asset = project.assets.find((item) => item.id === clip.assetId);
                    return (
                      <details key={clip.id}>
                        <summary>
                          {asset?.name ?? '⚠ 素材缺失'} · {clip.startAt.toFixed(1)} 秒
                        </summary>
                        <AudioClipControls
                          clip={clip}
                          trackName={track.name}
                          assetName={asset?.name ?? '素材缺失'}
                          muted={track.muted}
                          locked={track.locked}
                          onPatch={(patch) =>
                            onCommand({
                              type: 'audio.patch',
                              pageId: page.id,
                              clipId: clip.id,
                              patch,
                            })
                          }
                          onRemove={() =>
                            onCommand({ type: 'audio.delete', pageId: page.id, clipId: clip.id })
                          }
                          onPlay={onPlay}
                          onStop={onStop}
                        />
                      </details>
                    );
                  })
                ) : (
                  <small>从下方时间线把音频拖入这条轨道。</small>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
