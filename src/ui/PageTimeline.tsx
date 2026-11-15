import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { Command, Layer, Motion, Page, Project, Track } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import { DEFAULT_PIVOT, pagePlaybackDuration, sampleMotion } from '../core/timeline';
import { Field } from './RibbonControls';
import { playTimelineSound } from './timeline-sound';

type AudioLane = 'music' | 'voice';
type TimelineSelection = { kind: 'layer'; id: string } | { kind: 'audio'; lane: AudioLane } | null;
type ClipDrag =
  | { kind: 'layer'; layerId: string; value: number }
  | { kind: 'audio'; lane: AudioLane; value: number };
type LayerPatch = Partial<Omit<Layer, 'id' | 'type'>>;

const AUDIO_LANES: Array<{ id: AudioLane; label: string; short: string }> = [
  { id: 'music', label: '背景音乐', short: '音乐' },
  { id: 'voice', label: '人物配音', short: '配音' },
];
const MIN_EXTENT_SECONDS = 6;
const DEFAULT_PX_PER_SECOND = 96;
const MIN_PX_PER_SECOND = 24;
const MAX_PX_PER_SECOND = 240;
const DEFAULT_VOLUME = 0.8;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function roundTime(value: number, step = 0.05) {
  return Math.round(value / step) * step;
}

function formatSeconds(value: number) {
  const rounded = Math.round(finite(value) * 100) / 100;
  return rounded + 's';
}

function formatTimecode(value: number) {
  const total = Math.max(0, Math.round(finite(value) * 10) / 10);
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  return minutes + ':' + seconds.toFixed(1).padStart(4, '0');
}

function percent(value: number) {
  return Math.round(finite(value) * 1000) / 10;
}

function chooseTickStep(pxPerSecond: number) {
  for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300])
    if (step * pxPerSecond >= 64) return step;
  return 600;
}

function layerPlaybackEnd(layer: Layer) {
  return layer.appearAt + (layer.motion ? layer.motion.delay + layer.motion.duration : 0);
}

function trackPlaybackEnd(project: Project, track: Track | null | undefined) {
  if (!track) return 0;
  const duration = project.assets.find((asset) => asset.id === track.assetId)?.duration;
  return track.startAt + (typeof duration === 'number' && duration > 0 ? duration : 3);
}

function timelineExtent(project: Project, page: Page) {
  let end = MIN_EXTENT_SECONDS;
  end = Math.max(end, pagePlaybackDuration(project, page));
  for (const layer of page.layers) end = Math.max(end, layerPlaybackEnd(layer));
  for (const track of [page.music, page.voice])
    end = Math.max(end, trackPlaybackEnd(project, track));
  return Math.min(PAGE_TIME_LIMIT, Math.max(MIN_EXTENT_SECONDS, Math.ceil(end * 2) / 2));
}

function blankMotion(): Motion {
  return { delay: 0, duration: 2, rotation: [], translate: [], scale: [] };
}

function enabledMotion(): Motion {
  return { delay: 0, duration: 2, rotation: [{ at: 0, angle: 0 }], translate: [], scale: [] };
}

function normalizeRotation(keys: Motion['rotation'], duration: number): Motion['rotation'] {
  const sorted = keys
    .filter((key) => Number.isFinite(key.at) && Number.isFinite(key.angle))
    .sort((left, right) => left.at - right.at);
  const result: Motion['rotation'] = [];
  for (const key of sorted) {
    const at = clamp(roundTime(key.at, 0.01), 0, duration);
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.at - at) < 0.005) result[result.length - 1] = { ...key, at };
    else result.push({ ...key, at });
    if (result.length >= 64) break;
  }
  return result;
}

function normalizeTranslate(keys: Motion['translate'], duration: number): Motion['translate'] {
  const sorted = keys
    .filter((key) => Number.isFinite(key.at) && Number.isFinite(key.x) && Number.isFinite(key.y))
    .sort((left, right) => left.at - right.at);
  const result: Motion['translate'] = [];
  for (const key of sorted) {
    const at = clamp(roundTime(key.at, 0.01), 0, duration);
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.at - at) < 0.005) result[result.length - 1] = { ...key, at };
    else result.push({ ...key, at });
    if (result.length >= 64) break;
  }
  return result;
}

function normalizeScale(keys: Motion['scale'], duration: number): Motion['scale'] {
  const sorted = keys
    .filter((key) => Number.isFinite(key.at) && Number.isFinite(key.value))
    .sort((left, right) => left.at - right.at);
  const result: Motion['scale'] = [];
  for (const key of sorted) {
    const at = clamp(roundTime(key.at, 0.01), 0, duration);
    const value = clamp(key.value, 0.01, 100);
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.at - at) < 0.005)
      result[result.length - 1] = { ...key, at, value };
    else result.push({ ...key, at, value });
    if (result.length >= 64) break;
  }
  return result;
}

function normalizeMotion(next: Motion): Motion | null {
  const duration = clamp(finite(next.duration, 2), 0.1, PAGE_TIME_LIMIT);
  const delay = clamp(finite(next.delay, 0), 0, PAGE_TIME_LIMIT);
  const rotation = normalizeRotation(next.rotation, duration);
  const translate = normalizeTranslate(next.translate, duration);
  const scale = normalizeScale(next.scale, duration);
  if (!rotation.length && !translate.length && !scale.length) return null;
  return { delay, duration, rotation, translate, scale };
}

function CommitNumber({
  value,
  label,
  min,
  max,
  step = 0.01,
  onCommit,
}: {
  value: number;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: number) => void;
}) {
  return (
    <input
      key={value}
      className="timeline-number"
      type="number"
      defaultValue={Number(finite(value).toFixed(3))}
      aria-label={label}
      title={label}
      min={min}
      max={max}
      step={step}
      onBlur={(event) => {
        const next = Number(event.target.value);
        if (Number.isFinite(next)) onCommit(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

export function EffectStack({
  layer,
  onPatch,
}: {
  layer: Layer;
  onPatch: (patch: LayerPatch) => void;
}) {
  const motion = layer.motion;
  const crop = layer.crop;
  const opacity = layer.opacity;
  const fade = layer.effect.type === 'fade';

  function toggleMotion(enabled: boolean) {
    onPatch({ motion: enabled ? enabledMotion() : null });
  }
  function toggleCrop(enabled: boolean) {
    if (layer.type !== 'image') return;
    onPatch({ crop: enabled ? { x: 0, y: 0, width: 1, height: 1 } : null });
  }
  function toggleOpacity(enabled: boolean) {
    onPatch({ opacity: enabled ? { value: 1 } : null });
  }
  function toggleFade(enabled: boolean) {
    onPatch({ effect: { ...layer.effect, type: enabled ? 'fade' : 'none' } });
  }
  function addEffect(kind: string) {
    if (kind === 'motion' && !motion) toggleMotion(true);
    else if (kind === 'crop' && !crop) toggleCrop(true);
    else if (kind === 'opacity' && !opacity) toggleOpacity(true);
    else if (kind === 'fade' && !fade) toggleFade(true);
  }

  return (
    <section className="timeline-effect-stack" aria-label="效果组件">
      <div className="timeline-effect-head">
        <strong>效果</strong>
        <select
          aria-label="添加效果"
          value=""
          onChange={(event) => {
            addEffect(event.target.value);
            event.currentTarget.value = '';
          }}
        >
          <option value="">＋ 添加效果</option>
          {!motion && <option value="motion">运动</option>}
          {layer.type === 'image' && !crop && <option value="crop">裁剪</option>}
          {!opacity && <option value="opacity">不透明度</option>}
          {!fade && <option value="fade">进场淡入</option>}
          <option value="time-remap" disabled>
            时间重映射（后续）
          </option>
        </select>
      </div>
      <div className="timeline-effect-row">
        <label>
          <input
            type="checkbox"
            checked={Boolean(motion)}
            onChange={(event) => toggleMotion(event.target.checked)}
          />
          <span className="timeline-effect-fx">fx</span>
          <strong>运动</strong>
        </label>
        <small>位置 · 缩放 · 旋转 · 轴点</small>
      </div>
      {layer.type === 'image' && (
        <div className="timeline-effect-row">
          <label>
            <input
              type="checkbox"
              checked={Boolean(crop)}
              onChange={(event) => toggleCrop(event.target.checked)}
            />
            <span className="timeline-effect-fx">fx</span>
            <strong>裁剪</strong>
          </label>
          <small>非破坏取景</small>
        </div>
      )}
      <div className="timeline-effect-row">
        <label>
          <input
            type="checkbox"
            checked={Boolean(opacity)}
            onChange={(event) => toggleOpacity(event.target.checked)}
          />
          <span className="timeline-effect-fx">fx</span>
          <strong>不透明度</strong>
        </label>
        <small>{opacity ? Math.round(opacity.value * 100) + '%' : '未启用'}</small>
      </div>
      <div className="timeline-effect-row">
        <label>
          <input
            type="checkbox"
            checked={fade}
            onChange={(event) => toggleFade(event.target.checked)}
          />
          <span className="timeline-effect-fx">fx</span>
          <strong>进场淡入</strong>
        </label>
        <small>{fade ? formatSeconds(layer.effect.duration) : '未启用'}</small>
      </div>
      <p className="help">
        启用效果后，在下方面板编辑参数；运动位置只有开启关键帧后才会在播放头处写入动画。
      </p>
    </section>
  );
}

function LayerTimelineControls({
  layer,
  time,
  onPatch,
  onSeek,
  onNotice,
}: {
  layer: Layer;
  time: number;
  onPatch: (patch: LayerPatch) => void;
  onSeek: (time: number) => void;
  onNotice: (message: string) => void;
}) {
  const motion = layer.motion;
  const pivot = layer.pivot ?? DEFAULT_PIVOT;
  const crop = layer.crop;
  const opacity = layer.opacity;
  const localTime = motion ? clamp(time - layer.appearAt - motion.delay, 0, motion.duration) : 0;

  function commitMotion(next: Motion | null) {
    onPatch({ motion: next ? normalizeMotion(next) : null });
  }

  function addKeyframe(kind: 'rotation' | 'translate' | 'scale') {
    const base = motion ?? blankMotion();
    const at = clamp(roundTime(time - layer.appearAt - base.delay, 0.01), 0, base.duration);
    const existing =
      kind === 'rotation' ? base.rotation : kind === 'translate' ? base.translate : base.scale;
    if (existing.some((key) => Math.abs(key.at - at) < 0.005)) {
      onNotice('播放头处已有关键帧');
      return;
    }
    const sample = sampleMotion(base, time - layer.appearAt);
    if (kind === 'rotation')
      commitMotion({ ...base, rotation: [...base.rotation, { at, angle: sample.angle }] });
    else if (kind === 'translate')
      commitMotion({ ...base, translate: [...base.translate, { at, x: sample.x, y: sample.y }] });
    else commitMotion({ ...base, scale: [...base.scale, { at, value: sample.scale }] });
  }

  function patchRotation(index: number, patch: Partial<Motion['rotation'][number]>) {
    if (!motion) return;
    commitMotion({
      ...motion,
      rotation: motion.rotation.map((key, position) =>
        position === index ? { ...key, ...patch } : key,
      ),
    });
  }

  function patchTranslate(index: number, patch: Partial<Motion['translate'][number]>) {
    if (!motion) return;
    commitMotion({
      ...motion,
      translate: motion.translate.map((key, position) =>
        position === index ? { ...key, ...patch } : key,
      ),
    });
  }

  function patchScale(index: number, patch: Partial<Motion['scale'][number]>) {
    if (!motion) return;
    commitMotion({
      ...motion,
      scale: motion.scale.map((key, position) => (position === index ? { ...key, ...patch } : key)),
    });
  }

  function setCrop(field: 'x' | 'y' | 'width' | 'height', value: number) {
    if (!crop) return;
    const next = { ...crop };
    const amount = clamp(finite(value, 0) / 100, 0, 1);
    if (field === 'x') {
      next.x = clamp(amount, 0, 0.999);
      next.width = Math.min(next.width, 1 - next.x);
    } else if (field === 'y') {
      next.y = clamp(amount, 0, 0.999);
      next.height = Math.min(next.height, 1 - next.y);
    } else if (field === 'width') next.width = clamp(amount, 0.001, 1 - next.x);
    else next.height = clamp(amount, 0.001, 1 - next.y);
    onPatch({ crop: next });
  }

  return (
    <div className="timeline-controls-body" data-testid="timeline-layer-controls">
      <div className="timeline-controls-title">
        <strong title={layer.name}>{layer.name}</strong>
        <span>{layer.type === 'image' ? '图片' : '文字'}</span>
      </div>
      <div className="field-grid">
        <Field
          label="出现时间（秒）"
          type="number"
          min={0}
          max={PAGE_TIME_LIMIT}
          step={0.1}
          value={layer.appearAt}
          onChange={(value) =>
            onPatch({
              appearAt: clamp(roundTime(finite(Number(value)), 0.01), 0, PAGE_TIME_LIMIT),
            })
          }
        />
        <button
          type="button"
          className="timeline-seek-button"
          onClick={() => onSeek(layer.appearAt)}
          title="把播放头移到出现时间"
        >
          定位出现
        </button>
      </div>

      <section className="timeline-control-section">
        <div className="timeline-control-heading">轴点</div>
        <div className="field-grid">
          <Field
            label="轴点 X %"
            type="number"
            min={0}
            max={100}
            step={1}
            value={percent(pivot.x)}
            onChange={(value) =>
              onPatch({ pivot: { x: clamp(finite(Number(value), 50) / 100, 0, 1), y: pivot.y } })
            }
          />
          <Field
            label="轴点 Y %"
            type="number"
            min={0}
            max={100}
            step={1}
            value={percent(pivot.y)}
            onChange={(value) =>
              onPatch({ pivot: { x: pivot.x, y: clamp(finite(Number(value), 50) / 100, 0, 1) } })
            }
          />
        </div>
        <p className="help">旋转和平移围绕轴点发生；默认在图层中心。</p>
      </section>

      {layer.type === 'image' && crop && (
        <section className="timeline-control-section">
          <div className="timeline-control-heading">裁剪参数</div>
          <div className="field-grid timeline-crop-grid">
            <Field
              label="左 %"
              type="number"
              min={0}
              max={100}
              step={0.1}
              value={percent(crop.x)}
              onChange={(value) => setCrop('x', Number(value))}
            />
            <Field
              label="上 %"
              type="number"
              min={0}
              max={100}
              step={0.1}
              value={percent(crop.y)}
              onChange={(value) => setCrop('y', Number(value))}
            />
            <Field
              label="宽 %"
              type="number"
              min={0.1}
              max={100}
              step={0.1}
              value={percent(crop.width)}
              onChange={(value) => setCrop('width', Number(value))}
            />
            <Field
              label="高 %"
              type="number"
              min={0.1}
              max={100}
              step={0.1}
              value={percent(crop.height)}
              onChange={(value) => setCrop('height', Number(value))}
            />
          </div>
          <p className="help">裁剪只改变取景范围，不修改素材文件；图层框就是裁剪后的可见区域。</p>
        </section>
      )}

      {opacity && (
        <section className="timeline-control-section">
          <div className="timeline-control-heading">不透明度参数</div>
          <Field
            label="不透明度 %"
            type="number"
            min={0}
            max={100}
            step={1}
            value={percent(opacity.value)}
            onChange={(value) =>
              onPatch({
                opacity: { value: clamp(finite(Number(value), 100) / 100, 0, 1) },
              })
            }
          />
        </section>
      )}

      {layer.effect.type === 'fade' && (
        <section className="timeline-control-section">
          <div className="timeline-control-heading">进场淡入参数</div>
          <Field
            label="时长（秒）"
            type="number"
            min={0.1}
            max={3}
            step={0.1}
            value={layer.effect.duration}
            onChange={(value) =>
              onPatch({
                effect: {
                  ...layer.effect,
                  duration: clamp(finite(Number(value), 0.5), 0.1, 3),
                },
              })
            }
          />
        </section>
      )}

      <section className="timeline-control-section">
        <div className="timeline-control-heading">运动属性与关键帧</div>
        {motion ? (
          <>
            <div className="field-grid">
              <Field
                label="延迟（秒）"
                type="number"
                min={0}
                max={PAGE_TIME_LIMIT}
                step={0.1}
                value={motion.delay}
                onChange={(value) => commitMotion({ ...motion, delay: Number(value) })}
              />
              <Field
                label="时长（秒）"
                type="number"
                min={0.1}
                max={PAGE_TIME_LIMIT}
                step={0.1}
                value={motion.duration}
                onChange={(value) => commitMotion({ ...motion, duration: Number(value) })}
              />
            </div>
            <p className="help">
              播放头在运动内 {formatSeconds(localTime)}；关键帧之间线性过渡，结束保持末帧。
            </p>
            <div className="timeline-keyframes">
              <div className="timeline-keyframes-head">
                <strong>位置</strong>
                <button type="button" onClick={() => addKeyframe('translate')}>
                  ＋ 播放头处
                </button>
              </div>
              {motion.translate.map((key, index) => (
                <div className="timeline-keyframe-row" key={'translate-' + index}>
                  <CommitNumber
                    value={key.at}
                    label={'位置帧 ' + (index + 1) + ' 时间（秒）'}
                    min={0}
                    max={motion.duration}
                    onCommit={(at) => patchTranslate(index, { at })}
                  />
                  <span className="timeline-unit">秒</span>
                  <CommitNumber
                    value={key.x}
                    label={'位置帧 ' + (index + 1) + ' X（像素）'}
                    min={-20000}
                    max={20000}
                    step={1}
                    onCommit={(x) => patchTranslate(index, { x })}
                  />
                  <CommitNumber
                    value={key.y}
                    label={'位置帧 ' + (index + 1) + ' Y（像素）'}
                    min={-20000}
                    max={20000}
                    step={1}
                    onCommit={(y) => patchTranslate(index, { y })}
                  />
                  <button
                    type="button"
                    aria-label={'移除位置帧 ' + (index + 1)}
                    onClick={() =>
                      commitMotion({
                        ...motion,
                        translate: motion.translate.filter((_, position) => position !== index),
                      })
                    }
                  >
                    移除
                  </button>
                </div>
              ))}
              {!motion.translate.length && <p className="help">还没有位置关键帧。</p>}

              <div className="timeline-keyframes-head">
                <strong>缩放</strong>
                <button type="button" onClick={() => addKeyframe('scale')}>
                  ＋ 播放头处
                </button>
              </div>
              {motion.scale.map((key, index) => (
                <div className="timeline-keyframe-row" key={'scale-' + index}>
                  <CommitNumber
                    value={key.at}
                    label={'缩放帧 ' + (index + 1) + ' 时间（秒）'}
                    min={0}
                    max={motion.duration}
                    onCommit={(at) => patchScale(index, { at })}
                  />
                  <span className="timeline-unit">秒</span>
                  <CommitNumber
                    value={key.value * 100}
                    label={'缩放帧 ' + (index + 1) + ' 比例'}
                    min={1}
                    max={10000}
                    step={1}
                    onCommit={(value) =>
                      patchScale(index, { value: clamp(finite(value, 100) / 100, 0.01, 100) })
                    }
                  />
                  <span className="timeline-unit">%</span>
                  <button
                    type="button"
                    aria-label={'移除缩放帧 ' + (index + 1)}
                    onClick={() =>
                      commitMotion({
                        ...motion,
                        scale: motion.scale.filter((_, position) => position !== index),
                      })
                    }
                  >
                    移除
                  </button>
                </div>
              ))}
              {!motion.scale.length && <p className="help">还没有缩放关键帧。</p>}

              <div className="timeline-keyframes-head">
                <strong>旋转</strong>
                <button type="button" onClick={() => addKeyframe('rotation')}>
                  ＋ 播放头处
                </button>
              </div>
              {motion.rotation.map((key, index) => (
                <div className="timeline-keyframe-row" key={'rotation-' + index}>
                  <CommitNumber
                    value={key.at}
                    label={'旋转帧 ' + (index + 1) + ' 时间（秒）'}
                    min={0}
                    max={motion.duration}
                    onCommit={(at) => patchRotation(index, { at })}
                  />
                  <span className="timeline-unit">秒</span>
                  <CommitNumber
                    value={key.angle}
                    label={'旋转帧 ' + (index + 1) + ' 角度'}
                    min={-3600}
                    max={3600}
                    step={1}
                    onCommit={(angle) => patchRotation(index, { angle })}
                  />
                  <span className="timeline-unit">°</span>
                  <button
                    type="button"
                    aria-label={'移除旋转帧 ' + (index + 1)}
                    onClick={() =>
                      commitMotion({
                        ...motion,
                        rotation: motion.rotation.filter((_, position) => position !== index),
                      })
                    }
                  >
                    移除
                  </button>
                </div>
              ))}
              {!motion.rotation.length && <p className="help">还没有旋转关键帧。</p>}
            </div>
          </>
        ) : (
          <p className="help">在“效果”组件中启用运动后，才能编辑位置、缩放与旋转关键帧。</p>
        )}
      </section>
    </div>
  );
}

function AudioTimelineControls({
  lane,
  track,
  assetName,
  onPatch,
  onRemove,
  onPlay,
  onStop,
}: {
  lane: AudioLane;
  track: Track | null;
  assetName: string;
  onPatch: (patch: Partial<Track>) => void;
  onRemove: () => void;
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
}) {
  const label = lane === 'music' ? '背景音乐' : '人物配音';
  return (
    <div className="timeline-controls-body" data-testid="timeline-audio-controls">
      <div className="timeline-controls-title">
        <strong>{label}</strong>
        <span>{track ? '已放置' : '空轨'}</span>
      </div>
      {track ? (
        <>
          <p className="timeline-asset-name" title={assetName}>
            {assetName}
          </p>
          <Field
            label="起播（秒）"
            type="number"
            min={0}
            max={PAGE_TIME_LIMIT}
            step={0.1}
            value={track.startAt}
            onChange={(value) =>
              onPatch({
                startAt: clamp(roundTime(finite(Number(value)), 0.01), 0, PAGE_TIME_LIMIT),
              })
            }
          />
          <Field
            label="音量 0—1"
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={track.volume}
            onChange={(value) => onPatch({ volume: clamp(finite(Number(value), 0.8), 0, 1) })}
          />
          <div className="row">
            <button type="button" disabled={!onPlay} onClick={() => onPlay?.(track.assetId)}>
              试听
            </button>
            <button type="button" disabled={!onStop} onClick={onStop}>
              停止
            </button>
          </div>
          <button type="button" className="danger full" onClick={onRemove}>
            移除这条音频
          </button>
        </>
      ) : (
        <p className="help">
          从左侧素材库把音频拖到这条轨道，或在时间线工具栏选择素材后点“插入到播放头”。
        </p>
      )}
    </div>
  );
}

export type PageTimelineProps = {
  project: Project;
  page: Page;
  selectedLayerId: string;
  time: number;
  previewing: boolean;
  onPreviewTime: (time: number | null) => void;
  onSelectLayer: (layerId: string) => void;
  onCommand: (command: Command) => void;
  missing: string[];
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
};

export function PageTimeline({
  project,
  page,
  selectedLayerId,
  time,
  previewing,
  onPreviewTime,
  onSelectLayer,
  onCommand,
  onPlay,
  onStop,
}: PageTimelineProps) {
  const duration = useMemo(() => timelineExtent(project, page), [project, page]);
  const audioAssets = useMemo(
    () => project.assets.filter((asset) => asset.kind === 'audio'),
    [project.assets],
  );
  const [pxPerSecond, setPxPerSecond] = useState(DEFAULT_PX_PER_SECOND);
  const [playing, setPlaying] = useState(false);
  const [selection, setSelection] = useState<TimelineSelection>(
    selectedLayerId ? { kind: 'layer', id: selectedLayerId } : null,
  );
  const [audioAssetId, setAudioAssetId] = useState(audioAssets[0]?.id ?? '');
  const [audioLane, setAudioLane] = useState<AudioLane>('music');
  const [clipDrag, setClipDrag] = useState<ClipDrag | null>(null);
  const [dropLane, setDropLane] = useState<AudioLane | null>(null);
  const [notice, setNotice] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef(onPreviewTime);
  previewRef.current = onPreviewTime;

  const currentTime = clamp(time, 0, duration);
  const selectedLayer =
    selection?.kind === 'layer'
      ? page.layers.find((layer) => layer.id === selection.id)
      : undefined;
  const chosenAssetId = audioAssets.some((asset) => asset.id === audioAssetId)
    ? audioAssetId
    : (audioAssets[0]?.id ?? '');
  const contentWidth = Math.max(600, Math.ceil(duration * pxPerSecond));
  const tickStep = chooseTickStep(pxPerSecond);
  const tickCount = Math.floor(duration / tickStep);

  useEffect(() => {
    if (selectedLayerId) setSelection({ kind: 'layer', id: selectedLayerId });
    else setSelection((current) => (current?.kind === 'layer' ? null : current));
  }, [selectedLayerId]);

  useEffect(() => {
    if (!selectedLayerId) return;
    setSelection((current) =>
      current?.kind === 'layer' ? current : { kind: 'layer', id: selectedLayerId },
    );
  }, []);

  useEffect(() => {
    if (selection?.kind === 'layer' && !selectedLayer) setSelection(null);
  }, [selectedLayer, selection]);

  useEffect(() => {
    setPlaying(false);
    setNotice('');
    setClipDrag(null);
    setDropLane(null);
    setSelection(selectedLayerId ? { kind: 'layer', id: selectedLayerId } : null);
    // Page identity is the boundary; the current selection is re-seeded once.
  }, [page.id]);

  useEffect(() => {
    if (!audioAssets.length) {
      if (audioAssetId) setAudioAssetId('');
      return;
    }
    if (!audioAssets.some((asset) => asset.id === audioAssetId)) setAudioAssetId(audioAssets[0].id);
  }, [audioAssets, audioAssetId]);

  useEffect(() => {
    if (previewing && time > duration) onPreviewTime(duration);
  }, [previewing, time, duration, onPreviewTime]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  // Escape is a page-level preview shortcut: it must work even after focus
  // moves to the canvas or another panel.
  useEffect(() => {
    if (!previewing) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPlaying(false);
      onPreviewTime(null);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [previewing, onPreviewTime]);

  useEffect(() => {
    if (!playing) return;
    const from = currentTime >= duration ? 0 : currentTime;
    const stopSound = playTimelineSound(project, page, from, setNotice);
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(duration, from + (now - started) / 1000);
      previewRef.current(next);
      if (next >= duration - 0.0001) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stopSound();
    };
    // The current time is captured when play starts; playhead moves must not restart the clock.
  }, [playing, duration]);

  function isTyping(target: EventTarget | null) {
    const element = target as HTMLElement | null;
    return Boolean(
      element &&
      (element.tagName === 'INPUT' ||
        element.tagName === 'TEXTAREA' ||
        element.tagName === 'SELECT' ||
        element.isContentEditable),
    );
  }

  function seek(next: number) {
    setPlaying(false);
    onPreviewTime(clamp(roundTime(next, 0.01), 0, duration));
  }

  function exitPreview() {
    setPlaying(false);
    onPreviewTime(null);
  }

  function togglePlay() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (!previewing) onPreviewTime(currentTime >= duration ? 0 : currentTime);
    setPlaying(true);
  }

  function selectLayer(layerId: string) {
    setSelection({ kind: 'layer', id: layerId });
    setNotice('');
    onSelectLayer(layerId);
  }

  function selectAudio(lane: AudioLane) {
    setSelection({ kind: 'audio', lane });
    setNotice('');
  }

  function patchLayer(layer: Layer, patch: LayerPatch) {
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch });
  }

  function setTrack(lane: AudioLane, next: Track | null) {
    onCommand({
      type: 'page.patch',
      pageId: page.id,
      patch: lane === 'music' ? { music: next } : { voice: next },
    });
  }

  function updateTrack(lane: AudioLane, patch: Partial<Track>) {
    const current = page[lane];
    if (!current) return;
    setTrack(lane, { ...current, ...patch });
  }

  function removeTrack(lane: AudioLane) {
    setTrack(lane, null);
    setSelection((current) =>
      current?.kind === 'audio' && current.lane === lane ? null : current,
    );
    setNotice('已移除' + (lane === 'music' ? '背景音乐' : '人物配音'));
  }

  function insertAudio(lane: AudioLane) {
    const asset = audioAssets.find((item) => item.id === chosenAssetId);
    if (!asset) {
      setNotice('先在素材库导入音频素材');
      return;
    }
    setTrack(lane, {
      assetId: asset.id,
      volume: page[lane]?.volume ?? DEFAULT_VOLUME,
      startAt: clamp(roundTime(currentTime, 0.05), 0, PAGE_TIME_LIMIT),
    });
    selectAudio(lane);
    setNotice(
      '已把「' +
        asset.name +
        '」放到' +
        (lane === 'music' ? '音乐' : '配音') +
        '轨 ' +
        formatSeconds(currentTime),
    );
  }

  function seekFromClientX(clientX: number) {
    const content = contentRef.current;
    if (!content) return;
    const rect = content.getBoundingClientRect();
    const seconds = clamp((clientX - rect.left) / pxPerSecond, 0, duration);
    setPlaying(false);
    onPreviewTime(roundTime(seconds, 0.01));
  }

  function beginScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.focus();
    target.setPointerCapture(event.pointerId);
    seekFromClientX(event.clientX);
    const move = (next: PointerEvent) => seekFromClientX(next.clientX);
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  function beginClipDrag(event: ReactPointerEvent<HTMLDivElement>, payload: ClipDrag) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setPlaying(false);
    if (payload.kind === 'layer') selectLayer(payload.layerId);
    else selectAudio(payload.lane);
    const target = event.currentTarget;
    target.focus();
    const startX = event.clientX;
    const initial = payload.value;
    let nextValue = initial;
    let moved = false;
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      if (Math.abs(moveEvent.clientX - startX) > 2) moved = true;
      nextValue = clamp(initial + (moveEvent.clientX - startX) / pxPerSecond, 0, duration);
      setClipDrag({ ...payload, value: roundTime(nextValue, 0.05) });
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      setClipDrag(null);
      if (!moved) return;
      const value = clamp(roundTime(nextValue, 0.05), 0, PAGE_TIME_LIMIT);
      if (payload.kind === 'layer') {
        const layer = page.layers.find((item) => item.id === payload.layerId);
        if (layer) patchLayer(layer, { appearAt: value });
      } else updateTrack(payload.lane, { startAt: value });
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  function nudgeSelectedClip(delta: number) {
    if (selection?.kind === 'audio') {
      const track = page[selection.lane];
      if (track)
        updateTrack(selection.lane, {
          startAt: clamp(track.startAt + delta, 0, PAGE_TIME_LIMIT),
        });
      return;
    }
    const layer = selectedLayer;
    if (layer)
      patchLayer(layer, {
        appearAt: clamp(roundTime(layer.appearAt + delta, 0.01), 0, PAGE_TIME_LIMIT),
      });
  }

  function onTimelineKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (isTyping(event.target)) return;
    const target = event.target as HTMLElement;
    if (event.key === ' ' && !target.closest('button') && !target.closest('[role="button"]')) {
      event.preventDefault();
      togglePlay();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      if (event.altKey) {
        event.preventDefault();
        nudgeSelectedClip(direction * (event.shiftKey ? 1 : 0.1));
        return;
      }
      event.preventDefault();
      seek(currentTime + direction * (event.shiftKey ? 1 : 0.1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      seek(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      seek(duration);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selection?.kind === 'audio') {
        event.preventDefault();
        removeTrack(selection.lane);
      }
    }
  }

  function allowAudioDrop(event: ReactDragEvent<HTMLDivElement>, lane: AudioLane) {
    const types = Array.from(event.dataTransfer.types);
    if (!types.includes('application/x-ubfoldia-asset') && !types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropLane(lane);
  }

  function dropAudio(event: ReactDragEvent<HTMLDivElement>, lane: AudioLane) {
    event.preventDefault();
    setDropLane(null);
    const id =
      event.dataTransfer.getData('application/x-ubfoldia-asset') ||
      event.dataTransfer.getData('text/plain');
    const asset = audioAssets.find((item) => item.id === id);
    if (!asset) {
      setNotice('只能把音频素材拖到音轨');
      return;
    }
    const content = contentRef.current;
    const startAt = content
      ? clamp(
          (event.clientX - content.getBoundingClientRect().left) / pxPerSecond,
          0,
          PAGE_TIME_LIMIT,
        )
      : 0;
    setTrack(lane, {
      assetId: asset.id,
      volume: page[lane]?.volume ?? DEFAULT_VOLUME,
      startAt: roundTime(startAt, 0.05),
    });
    selectAudio(lane);
    setNotice('已放入「' + asset.name + '」');
  }

  function fitTimeline() {
    const host = scrollRef.current;
    if (!host) return;
    const available = Math.max(240, host.clientWidth - 190);
    setPxPerSecond(clamp(available / duration, MIN_PX_PER_SECOND, MAX_PX_PER_SECOND));
  }

  const rows: Array<
    { kind: 'layer'; layer: Layer } | { kind: 'audio'; lane: AudioLane; track: Track | null }
  > = [
    ...[...page.layers].reverse().map((layer) => ({ kind: 'layer' as const, layer })),
    ...AUDIO_LANES.map((lane) => ({
      kind: 'audio' as const,
      lane: lane.id,
      track: page[lane.id],
    })),
  ];

  return (
    <section
      className={'page-timeline' + (previewing ? ' previewing' : '')}
      aria-label="页内时间线"
      data-testid="page-timeline"
      onKeyDown={onTimelineKeyDown}
    >
      <header className="timeline-header">
        <div className="timeline-heading">
          <strong>页内时间线</strong>
          <span className={previewing ? 'timeline-mode preview' : 'timeline-mode'}>
            {previewing ? '预览中' : '编辑态'}
          </span>
        </div>
        <div className="timeline-clock" role="status" aria-live="off">
          {formatTimecode(currentTime)} / {formatTimecode(duration)}
        </div>
        <div className="timeline-toolbar">
          <button
            type="button"
            className="timeline-play"
            data-testid="timeline-play"
            aria-label={playing ? '暂停预览' : '播放预览'}
            title={playing ? '暂停（空格）' : '播放（空格）'}
            onClick={togglePlay}
          >
            {playing ? '❚❚' : '▶'}
          </button>
          <button
            type="button"
            data-testid="timeline-exit-preview"
            disabled={!previewing}
            onClick={exitPreview}
            title="退出预览（Esc）"
          >
            退出预览
          </button>
          <span className="timeline-zoom">
            <button
              type="button"
              data-testid="timeline-zoom-out"
              aria-label="缩小时间线"
              onClick={() =>
                setPxPerSecond((value) => clamp(value - 16, MIN_PX_PER_SECOND, MAX_PX_PER_SECOND))
              }
            >
              −
            </button>
            <span>{Math.round((pxPerSecond / DEFAULT_PX_PER_SECOND) * 100)}%</span>
            <button
              type="button"
              data-testid="timeline-zoom-in"
              aria-label="放大时间线"
              onClick={() =>
                setPxPerSecond((value) => clamp(value + 16, MIN_PX_PER_SECOND, MAX_PX_PER_SECOND))
              }
            >
              ＋
            </button>
            <button type="button" onClick={fitTimeline} title="缩放以显示整页">
              适应
            </button>
          </span>
        </div>
        <div className="timeline-insert" role="group" aria-label="插入音频">
          <label>
            <span>音频</span>
            <select
              aria-label="选择音频素材"
              value={chosenAssetId}
              onChange={(event) => setAudioAssetId(event.target.value)}
              disabled={!audioAssets.length}
            >
              {!audioAssets.length && <option value="">先导入音频</option>}
              {audioAssets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>轨道</span>
            <select
              aria-label="选择音轨"
              value={audioLane}
              onChange={(event) => setAudioLane(event.target.value as AudioLane)}
            >
              {AUDIO_LANES.map((lane) => (
                <option key={lane.id} value={lane.id}>
                  {lane.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="timeline-insert-audio"
            disabled={!audioAssets.length}
            onClick={() => insertAudio(audioLane)}
            title="把所选音频放到播放头位置"
          >
            插入到播放头
          </button>
        </div>
        {notice && (
          <span className="timeline-notice" role="status" aria-live="polite">
            {notice}
          </span>
        )}
      </header>

      <div className="timeline-body">
        <div className="timeline-scroll" ref={scrollRef}>
          <div className="timeline-grid">
            <div className="timeline-headers">
              <div className="timeline-ruler-spacer">对象 / 音频</div>
              {rows.map((row) =>
                row.kind === 'layer' ? (
                  <button
                    key={'head-layer-' + row.layer.id}
                    type="button"
                    className={
                      'timeline-lane-head object' +
                      (selection?.kind === 'layer' && selection.id === row.layer.id
                        ? ' selected'
                        : '') +
                      (row.layer.visible ? '' : ' muted')
                    }
                    onClick={() => selectLayer(row.layer.id)}
                    title={row.layer.name}
                  >
                    <span>{row.layer.type === 'image' ? '▧' : 'T'}</span>
                    <strong>{row.layer.name}</strong>
                    <small>{formatSeconds(row.layer.appearAt)}</small>
                  </button>
                ) : (
                  <div
                    key={'head-audio-' + row.lane}
                    className={
                      'timeline-lane-head audio' +
                      (selection?.kind === 'audio' && selection.lane === row.lane
                        ? ' selected'
                        : '')
                    }
                  >
                    <button
                      type="button"
                      className="timeline-lane-title"
                      onClick={() => selectAudio(row.lane)}
                      title={row.lane === 'music' ? '背景音乐' : '人物配音'}
                    >
                      <span>{row.lane === 'music' ? '♫' : '♩'}</span>
                      <strong>{row.lane === 'music' ? '音乐' : '配音'}</strong>
                    </button>
                    <button
                      type="button"
                      className="timeline-lane-add"
                      aria-label={'在播放头处插入' + (row.lane === 'music' ? '音乐' : '配音')}
                      title="插入所选音频到播放头"
                      onClick={() => insertAudio(row.lane)}
                      disabled={!audioAssets.length}
                    >
                      ＋
                    </button>
                  </div>
                ),
              )}
            </div>

            <div className="timeline-content" ref={contentRef} style={{ width: contentWidth }}>
              <div
                className="timeline-ruler"
                data-testid="timeline-ruler"
                role="slider"
                tabIndex={0}
                aria-label="播放头"
                aria-valuemin={0}
                aria-valuemax={duration}
                aria-valuenow={Number(currentTime.toFixed(2))}
                aria-valuetext={formatTimecode(currentTime)}
                onPointerDown={beginScrub}
              >
                {Array.from({ length: tickCount + 1 }, (_, index) => {
                  const tick = index * tickStep;
                  return (
                    <span key={tick} className="timeline-tick" style={{ left: tick * pxPerSecond }}>
                      {formatSeconds(tick)}
                    </span>
                  );
                })}
                <span
                  className="timeline-playhead-handle"
                  style={{ left: currentTime * pxPerSecond }}
                  aria-hidden="true"
                />
              </div>
              <div className="timeline-lanes" style={{ backgroundSize: pxPerSecond + 'px 100%' }}>
                {rows.map((row) => {
                  if (row.kind === 'layer') {
                    const layer = row.layer;
                    const drag =
                      clipDrag?.kind === 'layer' && clipDrag.layerId === layer.id
                        ? clipDrag.value
                        : layer.appearAt;
                    const clipStart = clamp(drag, 0, duration);
                    const clipEnd = Math.max(clipStart + 0.2, duration);
                    const motionStart = layer.appearAt + (layer.motion?.delay ?? 0);
                    const motionEnd = layer.motion
                      ? layer.appearAt + layer.motion.delay + layer.motion.duration
                      : 0;
                    return (
                      <div
                        key={'lane-layer-' + layer.id}
                        className={'timeline-lane object' + (layer.visible ? '' : ' muted')}
                        data-testid="timeline-object-track"
                        data-layer-id={layer.id}
                      >
                        <div
                          className="timeline-lane-body"
                          onPointerDown={(event) => {
                            if (event.target === event.currentTarget) selectLayer(layer.id);
                          }}
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            className={
                              'timeline-clip object-clip' +
                              (selection?.kind === 'layer' && selection.id === layer.id
                                ? ' selected'
                                : '')
                            }
                            data-testid="timeline-object-clip"
                            data-layer-id={layer.id}
                            aria-label={
                              '图层 ' + layer.name + '，出现于 ' + formatSeconds(layer.appearAt)
                            }
                            onPointerDown={(event) =>
                              beginClipDrag(event, {
                                kind: 'layer',
                                layerId: layer.id,
                                value: layer.appearAt,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectLayer(layer.id);
                              }
                            }}
                            style={{
                              left: clipStart * pxPerSecond,
                              width: Math.max(16, (clipEnd - clipStart) * pxPerSecond),
                            }}
                          >
                            <span className="timeline-clip-label">{layer.name}</span>
                            {layer.motion && (
                              <span
                                className="timeline-motion-range"
                                style={{
                                  left: Math.max(0, (motionStart - clipStart) * pxPerSecond),
                                  width: Math.max(
                                    2,
                                    (motionEnd - Math.max(motionStart, clipStart)) * pxPerSecond,
                                  ),
                                }}
                              />
                            )}
                          </div>
                          {layer.motion &&
                            (
                              [
                                ...layer.motion.rotation.map((key) => ({
                                  kind: 'rotation' as const,
                                  key,
                                  at: layer.appearAt + layer.motion!.delay + key.at,
                                })),
                                ...layer.motion.translate.map((key) => ({
                                  kind: 'translate' as const,
                                  key,
                                  at: layer.appearAt + layer.motion!.delay + key.at,
                                })),
                                ...layer.motion.scale.map((key) => ({
                                  kind: 'scale' as const,
                                  key,
                                  at: layer.appearAt + layer.motion!.delay + key.at,
                                })),
                              ] as const
                            ).map((mark) => (
                              <button
                                key={mark.kind + '-' + mark.at}
                                type="button"
                                className={'timeline-keyframe ' + mark.kind}
                                data-testid="timeline-keyframe"
                                data-keyframe-kind={mark.kind}
                                aria-label={
                                  mark.kind === 'rotation'
                                    ? '旋转关键帧 ' + formatSeconds(mark.at)
                                    : mark.kind === 'scale'
                                      ? '缩放关键帧 ' + formatSeconds(mark.at)
                                      : '位置关键帧 ' + formatSeconds(mark.at)
                                }
                                title={
                                  mark.kind === 'rotation'
                                    ? '旋转 ' +
                                      (mark.key as { angle: number }).angle +
                                      '° @ ' +
                                      formatSeconds(mark.at)
                                    : mark.kind === 'scale'
                                      ? '缩放 ' +
                                        Math.round((mark.key as { value: number }).value * 100) +
                                        '% @ ' +
                                        formatSeconds(mark.at)
                                      : '位置 ' +
                                        (mark.key as { x: number; y: number }).x +
                                        ', ' +
                                        (mark.key as { x: number; y: number }).y +
                                        ' @ ' +
                                        formatSeconds(mark.at)
                                }
                                style={{ left: mark.at * pxPerSecond }}
                                onClick={() => {
                                  selectLayer(layer.id);
                                  seek(mark.at);
                                }}
                              />
                            ))}
                        </div>
                      </div>
                    );
                  }
                  const track = row.track;
                  const lane = row.lane;
                  const asset = track
                    ? project.assets.find((item) => item.id === track.assetId)
                    : undefined;
                  const trackLength = asset?.duration && asset.duration > 0 ? asset.duration : 5;
                  const drag =
                    clipDrag?.kind === 'audio' && clipDrag.lane === lane
                      ? clipDrag.value
                      : (track?.startAt ?? 0);
                  return (
                    <div
                      key={'lane-audio-' + lane}
                      className={
                        'timeline-lane audio' +
                        (dropLane === lane ? ' drop-target' : '') +
                        (selection?.kind === 'audio' && selection.lane === lane ? ' selected' : '')
                      }
                      data-testid="timeline-audio-track"
                      data-audio-lane={lane}
                      onDragOver={(event) => allowAudioDrop(event, lane)}
                      onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node))
                          setDropLane(null);
                      }}
                      onDrop={(event) => dropAudio(event, lane)}
                    >
                      <div className="timeline-lane-body">
                        {track ? (
                          <div
                            role="button"
                            tabIndex={0}
                            className="timeline-clip audio-clip"
                            data-testid="timeline-audio-clip"
                            data-audio-lane={lane}
                            aria-label={
                              (lane === 'music' ? '音乐' : '配音') +
                              ' ' +
                              (asset?.name ?? '缺失素材') +
                              '，从 ' +
                              formatSeconds(track.startAt)
                            }
                            onPointerDown={(event) =>
                              beginClipDrag(event, {
                                kind: 'audio',
                                lane,
                                value: track.startAt,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectAudio(lane);
                              }
                            }}
                            style={{
                              left: clamp(drag, 0, duration) * pxPerSecond,
                              width: Math.max(24, trackLength * pxPerSecond),
                            }}
                          >
                            <span className="timeline-clip-label">
                              {asset ? asset.name : '⚠ 素材缺失'}
                            </span>
                            <span className="timeline-clip-time">
                              {formatSeconds(clamp(drag, 0, duration))}
                            </span>
                          </div>
                        ) : (
                          <span className="timeline-lane-empty">拖入音频，或使用右上角插入</span>
                        )}
                        {track && (
                          <button
                            type="button"
                            className="timeline-clip-delete"
                            aria-label={'移除' + (lane === 'music' ? '音乐' : '配音')}
                            title="移除这条音频"
                            style={{
                              left: (clamp(drag, 0, duration) + trackLength) * pxPerSecond - 22,
                            }}
                            onClick={(event) => {
                              event.stopPropagation();
                              removeTrack(lane);
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <span
                className="timeline-playhead"
                data-testid="timeline-playhead"
                style={{ left: currentTime * pxPerSecond }}
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        <aside className="timeline-controls" aria-label="时间线属性">
          {selection?.kind === 'layer' && selectedLayer ? (
            <LayerTimelineControls
              layer={selectedLayer}
              time={currentTime}
              onPatch={(patch) => patchLayer(selectedLayer, patch)}
              onSeek={seek}
              onNotice={setNotice}
            />
          ) : selection?.kind === 'audio' ? (
            <AudioTimelineControls
              lane={selection.lane}
              track={page[selection.lane]}
              assetName={
                page[selection.lane]
                  ? (project.assets.find((asset) => asset.id === page[selection.lane]!.assetId)
                      ?.name ?? '⚠ 素材缺失')
                  : ''
              }
              onPatch={(patch) => updateTrack(selection.lane, patch)}
              onRemove={() => removeTrack(selection.lane)}
              onPlay={onPlay}
              onStop={onStop}
            />
          ) : (
            <div className="timeline-controls-empty">
              <strong>选择对象或音频</strong>
              <p>点上方对象轨编辑出现时间、裁剪、轴点和关键帧；点下方音轨编辑起播位置与音量。</p>
            </div>
          )}
          <details className="timeline-shortcuts">
            <summary>键盘快捷键</summary>
            <ul>
              <li>空格：播放 / 暂停预览</li>
              <li>← / →：播放头 0.1 秒；Shift 为 1 秒</li>
              <li>Alt + ← / →：移动选中的片段</li>
              <li>Home / End：跳到页首 / 页尾</li>
              <li>Delete / Backspace：删除选中的音频轨</li>
              <li>Esc：退出预览，回到编辑态</li>
            </ul>
          </details>
        </aside>
      </div>
    </section>
  );
}
